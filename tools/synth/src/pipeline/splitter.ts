import type { DatasetRow } from '../types.ts';
import { compareCodeUnit } from '../code-unit-compare.ts';

export interface SplitResult {
  train: DatasetRow[];
  val: DatasetRow[];
  test: DatasetRow[];
  splitStats: {
    trainGroups: number;
    valGroups: number;
    testGroups: number;
    trainRows: number;
    valRows: number;
    testRows: number;
    trainTaskA: number;
    trainTaskB: number;
    valTaskA: number;
    valTaskB: number;
    testTaskA: number;
    testTaskB: number;
  };
}

/**
 * Synchronized 90/5/5 grouped splitter stratified across `(intent, category)`.
 * Assigns split strictly at `split_group_key` level first so Task A and Task B rows
 * for the same scenario and same entity pair never leak across `train`, `val`, and `test`,
 * while capping minority-intent budgets (keeping `egg_bridge <= 20%` in `val`/`test`) and
 * preferring compact groups so oversized groups do not skew small pilot validation/test splits.
 */
export function splitGroupedRows(
  rows: DatasetRow[],
  valRatio: number = 0.05,
  testRatio: number = 0.05
): SplitResult {
  const byGroup = new Map<string, DatasetRow[]>();
  for (const row of rows) {
    const key = row.trace.split_group_key;
    const list = byGroup.get(key) ?? [];
    list.push(row);
    byGroup.set(key, list);
  }

  interface GroupEntry {
    key: string;
    intent: DatasetRow['intent'];
    category: DatasetRow['category'];
    stratum: string;
    rows: DatasetRow[];
    teacher: string;
  }

  const byStratum = new Map<string, GroupEntry[]>();
  const allGroups: GroupEntry[] = [];
  const globalIntentRows = new Map<DatasetRow['intent'], number>();

  for (const [key, grpRows] of byGroup.entries()) {
    const rep = grpRows[0]!;
    const stratum = `${rep.intent}::${rep.category}`;
    const entry: GroupEntry = {
      key,
      intent: rep.intent,
      category: rep.category,
      stratum,
      rows: grpRows,
      teacher: rep.teacher_model ?? '',
    };
    allGroups.push(entry);
    const list = byStratum.get(stratum) ?? [];
    list.push(entry);
    byStratum.set(stratum, list);
    globalIntentRows.set(rep.intent, (globalIntentRows.get(rep.intent) ?? 0) + grpRows.length);
  }

  const sortedStrataKeys = Array.from(byStratum.keys()).sort();
  for (const sk of sortedStrataKeys) {
    // Prefer compact groups first inside each stratum so small val/test splits avoid multi-row group spikes
    byStratum.get(sk)!.sort((a, b) => {
      if (a.rows.length !== b.rows.length) return a.rows.length - b.rows.length;
      if (a.teacher !== b.teacher) return compareCodeUnit(a.teacher, b.teacher);
      return compareCodeUnit(a.key, b.key);
    });
  }

  const targetValRows = rows.length >= 2 ? Math.max(1, Math.round(rows.length * valRatio)) : 0;
  const targetTestRows =
    testRatio > 0 && rows.length >= 3 ? Math.max(1, Math.round(rows.length * testRatio)) : 0;

  const buildIntentBudget = (targetRows: number) => {
    const targetMap = new Map<DatasetRow['intent'], number>();
    const capMap = new Map<DatasetRow['intent'], number>();
    for (const [intent, gRows] of globalIntentRows.entries()) {
      const share = rows.length > 0 ? gRows / rows.length : 0;
      const t = Math.max(1, Math.round(targetRows * share));
      targetMap.set(intent, t);
      if (share < 0.3 && targetRows >= 12) {
        capMap.set(intent, Math.max(2, Math.floor(targetRows * Math.min(0.2, share + 0.08))));
      } else if (share < 0.3) {
        capMap.set(intent, Math.max(1, Math.ceil(targetRows * 0.25)));
      } else {
        capMap.set(intent, targetRows);
      }
    }
    return { targetMap, capMap };
  };

  const valBudget = buildIntentBudget(targetValRows);
  const testBudget = buildIntentBudget(targetTestRows);

  const assignment = new Map<string, 'val' | 'test'>();
  const valIntentRows = new Map<DatasetRow['intent'], number>();
  const testIntentRows = new Map<DatasetRow['intent'], number>();
  const valCats = new Set<DatasetRow['category']>();
  const testCats = new Set<DatasetRow['category']>();
  let valRowCount = 0;
  let testRowCount = 0;

  const canPlace = (
    entry: GroupEntry,
    dest: 'val' | 'test',
    allowAboveTarget: boolean
  ): boolean => {
    if (assignment.has(entry.key)) return false;
    // Keep >= 1 group overall (and >= 1 group in multi-group strata) in train
    const stratumList = byStratum.get(entry.stratum)!;
    const unassignedInStratum = stratumList.filter((g) => !assignment.has(g.key)).length;
    if (stratumList.length >= 2 && unassignedInStratum <= 1) return false;
    if (allGroups.length - assignment.size <= 1) return false;

    const targetTotal = dest === 'val' ? targetValRows : targetTestRows;
    const curTotal = dest === 'val' ? valRowCount : testRowCount;
    if (curTotal >= targetTotal) return false;

    const budget = dest === 'val' ? valBudget : testBudget;
    const curMap = dest === 'val' ? valIntentRows : testIntentRows;
    const curIntent = curMap.get(entry.intent) ?? 0;
    const cap = budget.capMap.get(entry.intent) ?? targetTotal;
    const target = budget.targetMap.get(entry.intent) ?? targetTotal;

    if (curIntent + entry.rows.length > cap && !(curIntent === 0 && entry.rows.length <= cap + 1 && targetTotal < 12)) {
      return false;
    }
    if (!allowAboveTarget && curIntent >= target) return false;
    return true;
  };

  const placeGroup = (entry: GroupEntry, dest: 'val' | 'test'): void => {
    assignment.set(entry.key, dest);
    if (dest === 'val') {
      valRowCount += entry.rows.length;
      valIntentRows.set(entry.intent, (valIntentRows.get(entry.intent) ?? 0) + entry.rows.length);
      valCats.add(entry.category);
    } else {
      testRowCount += entry.rows.length;
      testIntentRows.set(entry.intent, (testIntentRows.get(entry.intent) ?? 0) + entry.rows.length);
      testCats.add(entry.category);
    }
  };

  // Pass 0: Guarantee every category is covered at least once in val & test first (within cap)
  // Pick scarcest categories (fewest strata/groups) first so single-intent categories like multi_hop_hard
  // and out_of_scope_abstain aren't crowded out before reaching targetTotal.
  const allCategories = Array.from(new Set(allGroups.map((g) => g.category))).sort((a, b) => {
    const aCount = allGroups.filter((g) => g.category === a).length;
    const bCount = allGroups.filter((g) => g.category === b).length;
    if (aCount !== bCount) return aCount - bCount;
    return compareCodeUnit(a, b);
  });

  for (const cat of allCategories) {
    for (const dest of ['val', 'test'] as const) {
      const seenCats = dest === 'val' ? valCats : testCats;
      const curIntentMap = dest === 'val' ? valIntentRows : testIntentRows;
      const budget = dest === 'val' ? valBudget : testBudget;
      if (seenCats.has(cat)) continue;

      const catCandidates = allGroups
        .filter((g) => g.category === cat && canPlace(g, dest, true))
        .sort((a, b) => {
          const aZero = (curIntentMap.get(a.intent) ?? 0) === 0 ? 1 : 0;
          const bZero = (curIntentMap.get(b.intent) ?? 0) === 0 ? 1 : 0;
          if (aZero !== bZero) return bZero - aZero;
          const aDef = (budget.targetMap.get(a.intent) ?? 0) - (curIntentMap.get(a.intent) ?? 0);
          const bDef = (budget.targetMap.get(b.intent) ?? 0) - (curIntentMap.get(b.intent) ?? 0);
          if (aDef !== bDef) return bDef - aDef;
          if (a.rows.length !== b.rows.length) return a.rows.length - b.rows.length;
          return compareCodeUnit(a.key, b.key);
        });
      const pick = catCandidates[0];
      if (pick) placeGroup(pick, dest);
    }
  }

  // Pass 1: Cover remaining (intent, category) strata proportionally within per-intent target
  for (const sk of sortedStrataKeys) {
    const list = byStratum.get(sk)!;
    for (const dest of ['val', 'test'] as const) {
      if ((dest === 'val' ? targetValRows : targetTestRows) === 0) continue;
      for (const entry of list) {
        if (canPlace(entry, dest, false)) {
          placeGroup(entry, dest);
          break;
        }
      }
    }
  }

  // Pass 2: Guarantee uncovered categories/intents & fill remaining val/test row targets cleanly
  for (const dest of ['val', 'test'] as const) {
    const targetTotal = dest === 'val' ? targetValRows : targetTestRows;
    const seenCats = dest === 'val' ? valCats : testCats;
    const curIntentMap = dest === 'val' ? valIntentRows : testIntentRows;
    const budget = dest === 'val' ? valBudget : testBudget;

    // Prioritize missing intents first, then missing categories, then largest intent deficit (e.g. breeding_plan)
    let madeProgress = true;
    while ((dest === 'val' ? valRowCount : testRowCount) < targetTotal && madeProgress) {
      madeProgress = false;
      const candidates = allGroups
        .filter((g) => canPlace(g, dest, true))
        .sort((a, b) => {
          const aZeroIntent = (curIntentMap.get(a.intent) ?? 0) === 0 ? 1 : 0;
          const bZeroIntent = (curIntentMap.get(b.intent) ?? 0) === 0 ? 1 : 0;
          if (aZeroIntent !== bZeroIntent) return bZeroIntent - aZeroIntent;
          const aMissCat = !seenCats.has(a.category) ? 1 : 0;
          const bMissCat = !seenCats.has(b.category) ? 1 : 0;
          if (aMissCat !== bMissCat) return bMissCat - aMissCat;
          const aDef = (budget.targetMap.get(a.intent) ?? 0) - (curIntentMap.get(a.intent) ?? 0);
          const bDef = (budget.targetMap.get(b.intent) ?? 0) - (curIntentMap.get(b.intent) ?? 0);
          if (aDef !== bDef) return bDef - aDef;
          if (a.rows.length !== b.rows.length) return a.rows.length - b.rows.length;
          return compareCodeUnit(a.key, b.key);
        });

      const pick = candidates[0];
      if (pick) {
        placeGroup(pick, dest);
        madeProgress = true;
      }
    }
  }

  const orderedGroups = [...allGroups].sort((a, b) => {
    if (a.stratum !== b.stratum) return compareCodeUnit(a.stratum, b.stratum);
    if (a.teacher !== b.teacher) return compareCodeUnit(a.teacher, b.teacher);
    return compareCodeUnit(a.key, b.key);
  });

  const train: DatasetRow[] = [];
  const val: DatasetRow[] = [];
  const test: DatasetRow[] = [];
  const trainGroupKeys = new Set<string>();
  const valGroupKeys = new Set<string>();
  const testGroupKeys = new Set<string>();

  for (const entry of orderedGroups) {
    const dest = assignment.get(entry.key);
    if (dest === 'val') {
      valGroupKeys.add(entry.key);
      val.push(...entry.rows);
    } else if (dest === 'test') {
      testGroupKeys.add(entry.key);
      test.push(...entry.rows);
    } else {
      trainGroupKeys.add(entry.key);
      train.push(...entry.rows);
    }
  }

  return {
    train,
    val,
    test,
    splitStats: {
      trainGroups: trainGroupKeys.size,
      valGroups: valGroupKeys.size,
      testGroups: testGroupKeys.size,
      trainRows: train.length,
      valRows: val.length,
      testRows: test.length,
      trainTaskA: train.filter((r) => r.task === 'dsl').length,
      trainTaskB: train.filter((r) => r.task === 'prose').length,
      valTaskA: val.filter((r) => r.task === 'dsl').length,
      valTaskB: val.filter((r) => r.task === 'prose').length,
      testTaskA: test.filter((r) => r.task === 'dsl').length,
      testTaskB: test.filter((r) => r.task === 'prose').length,
    },
  };
}
