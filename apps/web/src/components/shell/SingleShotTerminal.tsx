import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { EngineTurnResult } from '@pokebreeder/core';

import { toPlainText } from '../../lib/sanitize';
import { useBrainStore } from '../../state/brainStore';
import { useSession } from '../../state/sessionStore';
import { BrainChatPanel } from '../brain/BrainChatPanel';
import { Modal } from './Modal';

/** ASK is enabled only once the local Brain worker is online (B09a). */
const ASK_DISABLED_REASON = 'Boot CPU-B from the Hardware Bay to enable Brain';
const ASK_READY_REASON = 'Brain online · Ctrl/Cmd+Enter asks once';
const HELP_TITLE_ID = 'terminal-help-title';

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
        SYSTEM STANDBY · Type a question and press Ctrl/Cmd+Enter. Boot CPU-B in Active Modules to
        enable Brain, or open the Guided Breeder tab to solve now.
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
  const brain = useBrainStore();
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const [prompt, setPrompt] = useState('');
  const [outputCleared, setOutputCleared] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  const { turn } = session;
  const canAsk = brain.status === 'online';

  useEffect(() => {
    setOutputCleared(false);
  }, [turn]);

  useEffect(() => {
    const textarea = promptRef.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    const maxHeight = 144;
    textarea.style.height = `${Math.max(44, Math.min(textarea.scrollHeight, maxHeight))}px`;
    textarea.style.overflowY = textarea.scrollHeight > maxHeight ? 'auto' : 'hidden';
  }, [prompt]);

  const visibleTurn = outputCleared ? null : turn;
  const isSolving = session.status === 'solving';

  function submitPrompt(): void {
    if (!canAsk || prompt.trim().length === 0) return;
    void session.ask?.(prompt, { brainTier: brain.tier });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    submitPrompt();
  }

  function handleClear(): void {
    setPrompt('');
    setOutputCleared(true);
  }

  function handleStop(): void {
    session.abort();
  }

  function handlePromptKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      submitPrompt();
    }
  }

  return (
    <section
      aria-label="CLI conversation"
      className="rounded-sm border-2 border-ink-border bg-chassis-surface p-3 shadow-cel-md"
    >
      <section
        aria-live="polite"
        aria-label="CLI output"
        className="crt-scanlines min-h-40 rounded-sm border-2 border-crt-border bg-crt-bg p-3 text-crt-text"
      >
        <TurnOutput turn={visibleTurn} />
        {brain.status !== 'ejected' || turn?.trace?.origin === 'brain' ? <BrainChatPanel /> : null}
      </section>

      <p className="sr-only" aria-live="polite">
        {isSolving ? 'Solving. Stop is available.' : 'Idle. Stop is unavailable.'}
      </p>

      <form onSubmit={handleSubmit} noValidate className="mt-3 flex flex-col gap-2">
        <label htmlFor="terminal-prompt" className="sr-only">
          Ask a Gen 9 breeding question (press / to focus, Ctrl/Cmd+Enter to ask)
        </label>
        <textarea
          ref={promptRef}
          id="terminal-prompt"
          data-hotkey-target="terminal"
          rows={2}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={handlePromptKeyDown}
          placeholder="Ask a Gen 9 breeding question... ( / to focus )"
          autoComplete="off"
          className="min-h-11 max-h-36 w-full resize-none overflow-y-hidden rounded-sm border-2 border-crt-border bg-chassis-bg px-3 py-2 font-mono text-sm text-ink-light placeholder:text-ink-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-scope-text"
        />
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={!canAsk}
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
            onClick={() => setHelpOpen(true)}
            aria-haspopup="dialog"
            aria-label="CLI help"
            className="min-h-11 min-w-11 rounded-sm border-2 border-ink-border bg-chassis-surface px-3 font-mono text-xs font-bold text-ink-light hover:brightness-110"
          >
            [ ? ]
          </button>
        </div>
      </form>

      <p id="ask-unavailable-reason" className="mt-1 font-mono text-[11px] text-ink-muted">
        {canAsk ? ASK_READY_REASON : ASK_DISABLED_REASON}
      </p>

      <Modal
        open={helpOpen}
        titleId={HELP_TITLE_ID}
        onClose={() => setHelpOpen(false)}
        footer={
          <button
            type="button"
            onClick={() => setHelpOpen(false)}
            className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-bg px-3 font-mono text-xs font-bold text-ink-light hover:brightness-110"
          >
            [ CLOSE ]
          </button>
        }
      >
        <h2 id={HELP_TITLE_ID} className="font-display text-base font-bold text-deck-cyan">
          CLI Help
        </h2>
        <div className="mt-2 font-mono text-xs text-ink-muted">
          <p>/ focuses the prompt. Ctrl/Cmd+Enter asks once CPU-B is online; use the Guided Breeder tab anytime.</p>
          <p className="mt-1">[ CLEAR ] resets the prompt and terminal output. [ STOP ] aborts the active turn. Escape closes this dialog.</p>
        </div>
      </Modal>
    </section>
  );
}
