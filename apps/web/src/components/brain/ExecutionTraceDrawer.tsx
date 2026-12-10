import type { ReactNode } from 'react';
import type { QueryExecutionTrace } from '@pokebreeder/core';

import { toPlainText } from '../../lib/sanitize';

const TIMING_ROWS: ReadonlyArray<{ key: keyof QueryExecutionTrace['timingsMs']; label: string }> = [
  { key: 'llmTaskA', label: 'LLM Task A' },
  { key: 'compile', label: 'Compile' },
  { key: 'db', label: 'RelateDB' },
  { key: 'solve', label: 'Solve' },
  { key: 'llmTaskB', label: 'LLM Task B' },
];

export interface ExecutionTraceDrawerProps {
  trace?: QueryExecutionTrace | null;
  defaultOpen?: boolean;
}

/**
 * Collapsible read-only Brain transparency drawer (D4):
 * DSL -> Cypher, turn overrides and per-stage timings as opaque text.
 */
export function ExecutionTraceDrawer({ trace, defaultOpen = false }: ExecutionTraceDrawerProps): ReactNode {
  if (!trace) return null;

  return (
    <details
      open={defaultOpen}
      data-testid="execution-trace-drawer"
      className="rounded-sm border-2 border-crt-border bg-crt-bg p-2 text-crt-text"
    >
      <summary className="min-h-11 cursor-pointer select-none font-display text-xs font-bold tracking-[0.14em] uppercase">
        Brain trace · DSL -&gt; Cypher
      </summary>

      <div className="mt-2 space-y-2">
        {trace.activeOverrides.length > 0 ? (
          <div role="list" aria-label="Turn overrides" className="flex flex-wrap gap-1.5">
            {trace.activeOverrides.map((key) => (
              <span
                key={key}
                role="listitem"
                data-testid="turn-override"
                className="rounded-sm border border-status-warn bg-status-warn px-2 py-0.5 font-mono text-[10px] font-bold text-ink-on-warn"
              >
                TURN OVERRIDE · {key}
              </span>
            ))}
          </div>
        ) : null}

        {trace.maxHopsAdjustment ? (
          <p className="border-l-4 border-status-warn pl-2 font-mono text-[11px] text-status-warn">
            MAXHOPS {trace.maxHopsAdjustment.requested} -&gt; {trace.maxHopsAdjustment.effective} (
            {trace.maxHopsAdjustment.direction})
          </p>
        ) : null}

        <div>
          <p className="font-display text-[10px] font-bold tracking-[0.16em] text-crt-muted uppercase">DSL</p>
          <pre data-testid="trace-dsl" className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-[11px]">
            {trace.dslText === null ? '(none)' : toPlainText(trace.dslText)}
          </pre>
        </div>

        <div>
          <p className="font-display text-[10px] font-bold tracking-[0.16em] text-crt-muted uppercase">Cypher</p>
          <pre data-testid="trace-cypher" className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-[11px]">
            {trace.cypherQuery === null ? '(none)' : toPlainText(trace.cypherQuery)}
          </pre>
        </div>

        <dl className="grid grid-cols-[max-content_1fr] gap-x-3 font-mono text-[11px]">
          {TIMING_ROWS.map(({ key, label }) => {
            const ms = trace.timingsMs[key];
            if (ms === undefined) return null;
            return (
              <div key={key} className="contents">
                <dt className="text-crt-muted">{label}</dt>
                <dd>{ms} ms</dd>
              </div>
            );
          })}
        </dl>
      </div>
    </details>
  );
}
