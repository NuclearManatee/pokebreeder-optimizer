import type { QueryExecutionTrace } from '@pokebreeder/core';

import { toPlainText } from '../../lib/sanitize';
import { useSession } from '../../state/sessionStore';

const TIMING_ROWS: ReadonlyArray<{
  key: keyof QueryExecutionTrace['timingsMs'];
  label: string;
}> = [
  { key: 'llmTaskA', label: 'LLM Task A' },
  { key: 'compile', label: 'Compile' },
  { key: 'db', label: 'RelateDB' },
  { key: 'solve', label: 'Solve' },
  { key: 'llmTaskB', label: 'LLM Task B' },
];

function traceText(value: string | null): string {
  return value === null ? '(none)' : toPlainText(value);
}

/**
 * Read-only transparency strip (domain-ui-decoupling §2.1 Pattern D).
 *
 * Renders `turn.trace` verbatim as text nodes: `dslText` / `cypherQuery` are
 * opaque strings, never parsed. Hidden when a turn has no trace.
 */
export function TraceStrip() {
  const { turn } = useSession();
  const trace = turn?.trace;

  if (!turn || !trace) return null;

  return (
    <details className="rounded-sm border-2 border-crt-border bg-crt-bg p-3 text-crt-text">
      <summary className="min-h-11 cursor-pointer select-none font-display text-xs font-bold tracking-[0.15em] text-crt-text uppercase">
        Live trace · DSL -&gt; read-only Cypher
      </summary>

      <div className="mt-3 space-y-3">
        {trace.activeOverrides.length > 0 ? (
          <div role="list" aria-label="Turn overrides" className="flex flex-wrap gap-2">
            {trace.activeOverrides.map((key) => (
              <span
                key={key}
                role="listitem"
                className="rounded-sm border border-status-warn bg-status-warn px-2 py-0.5 font-mono text-[11px] font-bold text-ink-on-warn"
              >
                Turn override · {key}
              </span>
            ))}
          </div>
        ) : null}

        {trace.maxHopsAdjustment ? (
          <p className="border-l-4 border-status-warn pl-2 font-mono text-[11px] text-status-warn">
            MAXHOPS ADJUSTED · requested {trace.maxHopsAdjustment.requested} -&gt; effective{' '}
            {trace.maxHopsAdjustment.effective} ({trace.maxHopsAdjustment.direction})
          </p>
        ) : null}

        <div>
          <p className="font-display text-[11px] font-bold tracking-[0.15em] text-crt-muted uppercase">DSL</p>
          <pre
            data-testid="trace-dsl"
            className="mt-1 overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs text-crt-text"
          >
            {traceText(trace.dslText)}
          </pre>
        </div>

        <div>
          <p className="font-display text-[11px] font-bold tracking-[0.15em] text-crt-muted uppercase">Cypher 25</p>
          <pre
            data-testid="trace-cypher"
            className="mt-1 overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs text-crt-text"
          >
            {traceText(trace.cypherQuery)}
          </pre>
        </div>

        <div>
          <p className="font-display text-[11px] font-bold tracking-[0.15em] text-crt-muted uppercase">Timings</p>
          <dl className="mt-1 grid grid-cols-[max-content_1fr] gap-x-3 font-mono text-xs">
            {TIMING_ROWS.map(({ key, label }) => {
              const ms = trace.timingsMs[key];
              if (ms === undefined) return null;
              return (
                <div key={key} className="contents">
                  <dt className="text-crt-muted">{label}</dt>
                  <dd className="text-crt-text">{ms} ms</dd>
                </div>
              );
            })}
          </dl>
        </div>
      </div>
    </details>
  );
}
