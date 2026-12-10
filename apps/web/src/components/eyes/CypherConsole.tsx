import { useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { ReadOnlyCypherError } from '@pokebreeder/core';

import { toResultTable } from '../../lib/cypher-result';
import type { CypherResultView } from '../../lib/cypher-result';
import { toPlainText } from '../../lib/sanitize';
import { useSession } from '../../state/sessionStore';

/**
 * Read-only Cypher 25 console (`step-b08a-ui-eyes-mock` D7).
 *
 * The component never parses DSL/Cypher: it forwards the editor text to
 * `useSession().runCypher()` (the `BreederEnginePort` boundary) and renders
 * whatever `unknown` comes back via the pure `toResultTable` normalizer.
 * Read-only enforcement lives in `packages/core`'s `assertReadOnlyCypher`;
 * this surface only reports the guard's rejection inline.
 */

export interface CypherTemplate {
  readonly id: string;
  readonly label: string;
  readonly query: string;
  readonly guardDemo?: boolean;
}

/** Starter queries that are meaningful against the deterministic Mock GraphRunner. */
export const CYPHER_TEMPLATES: readonly CypherTemplate[] = [
  {
    id: 'natures',
    label: 'Natures',
    query: 'MATCH (n:Nature) RETURN n.slug AS slug, n.name AS name ORDER BY slug LIMIT 10',
  },
  {
    id: 'abilities',
    label: 'Pokémon abilities',
    query:
      'MATCH (n:Pokemon)-[:HAS_ABILITY]->(a:Ability) RETURN n.slug AS pokemon, a.slug AS ability LIMIT 10',
  },
  {
    id: 'adamant',
    label: 'Adamant lookup',
    query: "MATCH (n:Nature) WHERE n.slug = 'adamant' RETURN n",
  },
  {
    id: 'speed-natures',
    label: 'Speed natures',
    query:
      "MATCH (n:Nature) WHERE n.increasedStat = 'speed' RETURN n.slug AS slug, n.name AS name LIMIT 10",
  },
  {
    id: 'guard-demo',
    label: 'Write attempt (guard demo)',
    query: 'CREATE (n:Exploit) RETURN n',
    guardDemo: true,
  },
] as const;

function isReadOnlyGuardError(error: unknown): error is Error {
  if (error instanceof ReadOnlyCypherError) return true;
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'ReadOnlyCypherError'
  );
}

function describeError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

/** Retry hint shown alongside the sanitized failure detail. */
const CYPHER_RETRY_HINT = 'Check the query and press RUN or Ctrl/Cmd + Enter to retry.';

function describeRowCount(count: number): string {
  return `${count} ${count === 1 ? 'row' : 'rows'}`;
}

function ResultView({ view }: { view: CypherResultView }) {
  if ('raw' in view) {
    return (
      <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words border-2 border-scope-grid bg-chassis-bg p-2 font-mono text-xs text-scope-text">
        {view.raw}
      </pre>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="font-mono text-xs font-bold text-scope-secondary">{describeRowCount(view.rows.length)}</p>
      {view.columns.length === 0 ? (
        <p className="font-mono text-xs text-scope-secondary">Query returned no rows.</p>
      ) : (
        <div className="overflow-x-auto border-2 border-scope-grid bg-chassis-bg">
          <table className="w-full border-collapse text-left font-mono text-xs text-scope-text">
            <caption className="border-b-2 border-scope-grid px-2 py-1 text-left font-display text-[11px] font-bold uppercase tracking-[0.15em] text-scope-secondary">
              Read-only Cypher result
            </caption>
            <thead>
              <tr className="border-b-2 border-scope-grid">
                {view.columns.map((column) => (
                  <th
                    key={column}
                    scope="col"
                    className="whitespace-nowrap border-r border-scope-grid px-2 py-1 font-bold uppercase tracking-wide text-scope-secondary"
                  >
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className="border-b border-scope-grid last:border-b-0">
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} className="max-w-[24rem] truncate border-r border-scope-grid px-2 py-1 align-top">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function CypherConsole() {
  const { runCypher, abortCypher, status } = useSession();
  const baseId = useId();
  const editorId = `${baseId}-editor`;
  const hintId = `${baseId}-hint`;
  const shortcutId = `${baseId}-shortcut`;
  const headingId = `${baseId}-heading`;
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const [editorText, setEditorText] = useState('');
  const [result, setResult] = useState<CypherResultView | null>(null);
  const [guardError, setGuardError] = useState<string | null>(null);
  const [genericError, setGenericError] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);

  const isSolving = status === 'solving';
  const runDisabled = isSolving || isRunning || editorText.trim().length === 0;

  const execute = async (): Promise<void> => {
    if (runDisabled) return;
    setGuardError(null);
    setGenericError(null);
    setResult(null);
    setIsRunning(true);
    try {
      const value: unknown = await runCypher(editorText);
      setResult(toResultTable(value));
    } catch (error: unknown) {
      if (isReadOnlyGuardError(error)) {
        setGuardError(describeError(error));
      } else {
        // Non-guard failures keep the sanitized underlying message (control
        // chars stripped, length capped) so operators can diagnose the cause.
        setGenericError(`Cypher execution failed: ${toPlainText(describeError(error), 300)} — ${CYPHER_RETRY_HINT}`);
      }
    } finally {
      setIsRunning(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void execute();
    }
  };

  const applyTemplate = (template: CypherTemplate): void => {
    setEditorText(template.query);
    setGuardError(null);
    setGenericError(null);
    textareaRef.current?.focus();
  };

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 rounded-sm border-2 border-ink-border bg-scope-bg p-3 shadow-cel-md"
    >
      <h2
        id={headingId}
        className="font-display text-sm font-bold uppercase tracking-[0.2em] text-scope-secondary"
      >
        CYPHER CONSOLE
      </h2>

      <div role="group" aria-label="Starter Cypher templates" className="flex flex-wrap gap-2">
        {CYPHER_TEMPLATES.map((template) => (
          <button
            key={template.id}
            type="button"
            title={template.query}
            onClick={() => applyTemplate(template)}
            className={`min-h-[44px] min-w-[44px] border-2 border-ink-border px-3 py-1 font-mono text-[11px] font-bold uppercase tracking-wide shadow-cel-sm focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-status-warn ${
              template.guardDemo
                ? 'bg-chassis-surface text-status-error'
                : 'bg-chassis-surface text-scope-secondary'
            }`}
          >
            {template.label}
          </button>
        ))}
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor={editorId} className="font-mono text-xs font-bold uppercase tracking-wide text-scope-secondary">
          Cypher 25 query
        </label>
        <textarea
          id={editorId}
          ref={textareaRef}
          value={editorText}
          onChange={(event) => setEditorText(event.target.value)}
          onKeyDown={handleKeyDown}
          aria-describedby={`${hintId} ${shortcutId}`}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          rows={6}
          placeholder="MATCH (n:Nature) RETURN n LIMIT 10"
          className="min-h-[132px] w-full resize-y border-2 border-scope-grid bg-chassis-bg p-2 font-mono text-xs text-scope-text placeholder:text-status-off focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-status-warn"
        />
        <p id={hintId} className="font-mono text-[11px] text-scope-secondary">
          Read-only queries only. Write clauses are rejected by the compiler guard.
        </p>
        <p id={shortcutId} className="font-mono text-[11px] text-scope-secondary">
          Keyboard: press Ctrl/Cmd + Enter while the editor is focused to run the query.
        </p>
      </div>

      <div role="group" aria-label="Cypher execution controls" className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void execute()}
          disabled={runDisabled}
          className="min-h-[44px] min-w-[44px] border-2 border-ink-border bg-deck-cyan px-4 py-1 font-display text-xs font-bold uppercase tracking-[0.15em] text-ink-on-cyan shadow-cel-md focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-status-warn disabled:cursor-not-allowed disabled:bg-status-off disabled:text-chassis-surface"
        >
          [ RUN ]
        </button>
        <button
          type="button"
          onClick={() => {
            // Scoped stop: cancels only this Cypher request. An in-flight
            // structured solve (separate sequence) must never be aborted here.
            abortCypher();
            setIsRunning(false);
          }}
          className="min-h-[44px] min-w-[44px] border-2 border-ink-border bg-status-error px-4 py-1 font-display text-xs font-bold uppercase tracking-[0.15em] text-ink-light shadow-cel-md focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-status-warn"
        >
          [ STOP ]
        </button>
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="font-display text-xs font-bold uppercase tracking-[0.15em] text-scope-secondary">
          RESULTS
        </h3>

        {guardError !== null ? (
          <p
            role="alert"
            aria-live="assertive"
            className="border-2 border-status-error bg-chassis-bg px-2 py-1 font-mono text-xs text-status-error"
          >
            {guardError}
          </p>
        ) : null}

        {genericError !== null ? (
          <p
            role="alert"
            aria-live="assertive"
            className="border-2 border-status-error bg-chassis-bg px-2 py-1 font-mono text-xs text-status-error"
          >
            {genericError}
          </p>
        ) : null}

        <div
          aria-live="polite"
          aria-atomic="true"
          aria-busy={isRunning || isSolving}
          className="min-h-[44px] font-mono text-xs text-scope-text"
        >
          {result !== null ? (
            <ResultView view={result} />
          ) : guardError === null && genericError === null ? (
            <p className="text-scope-secondary">No query executed yet.</p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
