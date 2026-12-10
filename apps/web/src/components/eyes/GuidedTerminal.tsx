import type {
  ActiveQueryDraft,
  BreederQueryIR,
  SessionSettings,
  TerminalFieldDescriptor,
  TerminalPreset,
  TerminalSection,
} from '@pokebreeder/core';
import { useSession } from '../../state/sessionStore';
import { GuidedField, buildFieldPatch, type GuidedFieldValue } from './GuidedField';

/**
 * Guided Breeder surface (step-b08a D5). Renders the engine-owned
 * TerminalFieldDescriptor schema grouped by section plus preset chips.
 * Fully zero-LLM: preset picks, every field edit, and the submit button call
 * session.solve(), which re-solves the draft through the port immediately
 * (ui-decoupling.md §3.1) with stale-request cancellation in the store.
 */

const SECTION_ORDER: readonly TerminalSection[] = ['target', 'requirements', 'constraints'];

const SECTION_LABELS: Record<TerminalSection, string> = {
  target: 'Target',
  requirements: 'Requirements',
  constraints: 'Constraints',
};

const CONSTRAINT_KEYS = ['allowMirrorHerb', 'allowDitto', 'forbidTrade', 'forbidEvoItems'] as const;

function cloneDraft(draft: ActiveQueryDraft): ActiveQueryDraft {
  return {
    ...draft,
    entities: { ...draft.entities },
    constraints: {
      ...draft.constraints,
      excludedFamilies: [...draft.constraints.excludedFamilies],
    },
    overrides: { ...draft.overrides },
  };
}

function isVisible(field: TerminalFieldDescriptor, draft: ActiveQueryDraft): boolean {
  return !field.visibleWhen || field.visibleWhen(draft);
}

function isOverridden(
  key: (typeof CONSTRAINT_KEYS)[number],
  draft: ActiveQueryDraft,
  settings: SessionSettings,
  activeOverrides: readonly (keyof BreederQueryIR['overrides'])[]
): boolean {
  return draft.constraints[key] !== settings[key] || activeOverrides.includes(key);
}

export function GuidedTerminal() {
  const session = useSession();
  const schema = session.engine.getTerminalSchema();
  const presets = session.engine.getPresets();
  const activeOverrides = session.turn?.trace?.activeOverrides ?? [];
  const solving = session.status === 'solving';

  const hasOverrides = CONSTRAINT_KEYS.some((key) =>
    isOverridden(key, session.draft, session.settings, activeOverrides)
  );

  const groups = SECTION_ORDER.map((section) => ({
    section,
    fields: schema.filter((field) => field.section === section && isVisible(field, session.draft)),
  })).filter((group) => group.fields.length > 0);

  function handleFieldChange(fieldId: string, value: GuidedFieldValue) {
    const field = schema.find((candidate) => candidate.id === fieldId);
    if (!field) return;
    // Zero-LLM Manual Tweaking (ui-decoupling.md §3.1): every field edit mutates
    // only ActiveQueryDraft and invokes solveStructured() immediately — no
    // debounce. The store's per-sequence request ids + abort cancel the stale
    // request so late results are discarded.
    session.updateDraft(buildFieldPatch(session.draft, field, value, session.settings));
    void session.solve();
  }

  function handlePreset(preset: TerminalPreset) {
    const next = cloneDraft(preset.ir);
    session.replaceDraft(next);
    void session.solve(next);
  }

  function handleSubmit() {
    void session.solve(session.draft);
  }

  function handleReset() {
    session.resetDraftToSettings();
  }

  return (
    <section
      aria-labelledby="guided-terminal-title"
      className="rounded-sm border-2 border-ink-border bg-chassis-surface p-3 shadow-cel-md"
    >
      <header className="flex flex-wrap items-start justify-between gap-2 border-b-2 border-ink-border pb-2">
        <div className="grid gap-0.5">
          <h2
            id="guided-terminal-title"
            className="font-display text-sm font-bold uppercase tracking-[0.16em] text-scope-text"
          >
            Guided Breeder
          </h2>
          <p className="font-mono text-[11px] text-ink-muted">
            Structured query builder · zero-LLM · solves against the local graph.
          </p>
        </div>
        {hasOverrides ? (
          <button
            type="button"
            onClick={handleReset}
            className="min-h-[44px] rounded-sm border-2 border-ink-border bg-status-warn px-3 py-2 font-display text-[11px] font-bold uppercase tracking-[0.12em] text-ink-on-warn shadow-cel-sm"
          >
            [ Reset to Settings ]
          </button>
        ) : null}
      </header>

      <div role="group" aria-label="Query presets" className="flex flex-wrap gap-1.5 py-2">
        {presets.map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={() => handlePreset(preset)}
            title={preset.description}
            className="min-h-[44px] rounded-sm border border-scope-grid bg-scope-bg px-2.5 py-1.5 font-mono text-[11px] text-scope-text hover:bg-scope-grid"
          >
            {preset.label}
          </button>
        ))}
      </div>

      {groups.map((group) => {
        const headingId = `guided-section-${group.section}`;
        return (
          <section key={group.section} aria-labelledby={headingId} className="pt-2">
            <h3
              id={headingId}
              className="font-display text-[11px] font-bold uppercase tracking-[0.18em] text-ink-muted"
            >
              {SECTION_LABELS[group.section]}
            </h3>
            {group.fields.map((field) => (
              <GuidedField
                key={field.id}
                field={field}
                draft={session.draft}
                overridden={
                  (CONSTRAINT_KEYS as readonly string[]).includes(field.id) &&
                  isOverridden(
                    field.id as (typeof CONSTRAINT_KEYS)[number],
                    session.draft,
                    session.settings,
                    activeOverrides
                  )
                }
                engine={session.engine}
                onValueChange={handleFieldChange}
              />
            ))}
          </section>
        );
      })}

      <footer className="flex flex-wrap items-center gap-2 pt-3">
        <button
          type="button"
          onClick={handleSubmit}
          disabled={solving}
          className="min-h-[44px] rounded-sm border-2 border-ink-border bg-deck-cobalt px-4 py-2 font-display text-xs font-bold uppercase tracking-[0.14em] text-ink-light shadow-cel-sm disabled:cursor-not-allowed disabled:opacity-60"
        >
          [ Solve Draft ]
        </button>
        <p role="status" aria-live="polite" className="font-mono text-[11px] text-ink-muted">
          {solving ? 'SOLVING DRAFT…' : (session.lastError ?? '')}
        </p>
      </footer>
    </section>
  );
}
