import { useEffect, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { EngineTurnResult } from '@pokebreeder/core';

import { toPlainText } from '../../lib/sanitize';
import { useSession } from '../../state/sessionStore';

/** DECISION 2B: ASK stays disabled in B08a; Brain is wired in B09a. */
const ASK_DISABLED_REASON = 'Brain arrives in B09a - use Guided Breeder';

function openGuidedTab(): void {
  window.dispatchEvent(new CustomEvent('eyes:open-tab', { detail: 'guided' }));
}

function SolvedOutput({ turn }: { turn: Extract<EngineTurnResult, { kind: 'solved' }> }): ReactNode {
  if (turn.prose) {
    return <p className="text-sm whitespace-pre-wrap break-words">{toPlainText(turn.prose)}</p>;
  }

  const card = turn.cards[0];
  if (!card) {
    return <p className="text-sm">Solved. Inspect the result cards for the ranked routes.</p>;
  }

  return (
    <div>
      <p className="font-display text-sm font-bold">{toPlainText(card.title)}</p>
      {card.steps.length > 0 ? (
        <ol className="mt-2 list-decimal space-y-1 pl-5 font-mono text-xs">
          {card.steps.map((step, index) => (
            <li key={`${card.id}-${index}`}>{toPlainText(step)}</li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

function TurnOutput({ turn }: { turn: EngineTurnResult | null }): ReactNode {
  if (!turn) {
    return (
      <p className="text-sm text-crt-muted">
        SYSTEM STANDBY · Type a question and press Ctrl/Cmd+Enter. Brain arrives in B09a — open the
        Guided Breeder tab to solve now.
      </p>
    );
  }

  switch (turn.kind) {
    case 'solved':
      return <SolvedOutput turn={turn} />;
    case 'empty':
      return (
        <div>
          <p className="font-display text-sm font-bold">[] NO ROUTE FOUND</p>
          <p className="mt-1 text-sm">
            {toPlainText(turn.solve.emptyReason ?? 'No route satisfies the active constraints.')}
          </p>
        </div>
      );
    case 'abstained':
      return <p className="text-sm whitespace-pre-wrap break-words">{toPlainText(turn.staticMessage)}</p>;
    case 'error':
      return (
        <div role="alert" aria-live="assertive" className="space-y-2">
          <p className="font-display text-sm font-bold text-status-error">{turn.errorCode}</p>
          <p className="text-sm whitespace-pre-wrap break-words">{toPlainText(turn.message)}</p>
          <button
            type="button"
            onClick={openGuidedTab}
            className="min-h-11 rounded-sm border-2 border-crt-border bg-status-warn px-3 font-mono text-xs font-bold text-ink-on-warn hover:brightness-110"
          >
            [ Switch to Guided Breeder ]
          </button>
        </div>
      );
    default:
      return null;
  }
}

/**
 * Left Deck single-shot terminal. Owns only ephemeral input/help/output-dismiss
 * state; every engine interaction flows through `useSession()`.
 */
export function SingleShotTerminal() {
  const session = useSession();
  const [prompt, setPrompt] = useState('');
  const [outputCleared, setOutputCleared] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  const { turn } = session;

  useEffect(() => {
    setOutputCleared(false);
  }, [turn]);

  const visibleTurn = outputCleared ? null : turn;
  const isSolving = session.status === 'solving';

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    // DECISION 2B: no engine call while ASK is disabled.
  }

  function handleClear(): void {
    setPrompt('');
    setOutputCleared(true);
  }

  function handleStop(): void {
    session.abort();
  }

  function handlePromptKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      // DECISION 2B: keep the value; ASK is disabled in B08a.
    }
  }

  function handleSectionKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.key === 'Escape' && helpOpen) {
      event.stopPropagation();
      setHelpOpen(false);
    }
  }

  return (
    <section
      aria-labelledby="single-shot-title"
      onKeyDown={handleSectionKeyDown}
      className="rounded-sm border-2 border-ink-border bg-chassis-surface p-3 shadow-cel-md"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="single-shot-title" className="font-display text-sm font-bold tracking-[0.15em] text-deck-cyan uppercase">
          Breeder Terminal · Single-Shot
        </h2>
        <span className="font-mono text-[11px] text-ink-muted">LEFT DECK · MEM-A STANDBY</span>
      </div>

      <section
        aria-live="polite"
        aria-label="Single-shot terminal output"
        className="crt-scanlines mt-3 min-h-24 rounded-sm border-2 border-crt-border bg-crt-bg p-3 text-crt-text"
      >
        <TurnOutput turn={visibleTurn} />
      </section>

      <p className="sr-only" aria-live="polite">
        {isSolving ? 'Solving. Stop is available.' : 'Idle. Stop is unavailable.'}
      </p>

      <form onSubmit={handleSubmit} noValidate className="mt-3 flex flex-wrap items-stretch gap-2">
        <label htmlFor="terminal-prompt" className="sr-only">
          Ask a Gen 9 breeding question (press / to focus, Ctrl/Cmd+Enter to ask)
        </label>
        <input
          id="terminal-prompt"
          data-hotkey-target="terminal"
          type="text"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={handlePromptKeyDown}
          placeholder="Ask a Gen 9 breeding question... ( / to focus )"
          autoComplete="off"
          className="min-h-11 min-w-0 flex-1 rounded-sm border-2 border-crt-border bg-chassis-bg px-3 font-mono text-sm text-ink-light placeholder:text-ink-muted"
        />
        <button
          type="submit"
          disabled
          aria-describedby="ask-unavailable-reason"
          className="min-h-11 rounded-sm border-2 border-crt-border bg-status-warn px-3 font-mono text-xs font-bold text-ink-on-warn disabled:cursor-not-allowed disabled:opacity-50"
        >
          [ ASK ]
        </button>
        <button
          type="button"
          onClick={handleClear}
          className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-surface px-3 font-mono text-xs font-bold text-ink-light hover:brightness-110"
        >
          [ CLEAR ]
        </button>
        <button
          type="button"
          onClick={handleStop}
          disabled={!isSolving}
          className="min-h-11 rounded-sm border-2 border-status-error bg-status-error/20 px-3 font-mono text-xs font-bold text-ink-light disabled:cursor-not-allowed disabled:opacity-50"
        >
          [ STOP ]
        </button>
        <button
          type="button"
          onClick={() => setHelpOpen((open) => !open)}
          aria-expanded={helpOpen}
          aria-controls="terminal-help-panel"
          aria-label="Toggle single-shot terminal help"
          className="min-h-11 min-w-11 rounded-sm border-2 border-ink-border bg-chassis-surface px-3 font-mono text-xs font-bold text-ink-light hover:brightness-110"
        >
          [ ? ]
        </button>
      </form>

      <p id="ask-unavailable-reason" className="mt-1 font-mono text-[11px] text-ink-muted">
        {ASK_DISABLED_REASON}
      </p>

      {helpOpen ? (
        <div
          id="terminal-help-panel"
          role="region"
          aria-label="Single-shot terminal help"
          className="mt-3 rounded-sm border-2 border-deck-cyan-deep bg-chassis-bg p-3 font-mono text-xs text-ink-muted"
        >
          <p>/ focuses the prompt. Ctrl/Cmd+Enter asks once Brain is wired (B09a); use the Guided Breeder tab to solve now.</p>
          <p className="mt-1">[ CLEAR ] resets the prompt and terminal output. [ STOP ] aborts the active turn. Press Escape to close this panel.</p>
        </div>
      ) : null}
    </section>
  );
}
