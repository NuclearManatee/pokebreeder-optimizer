import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { EngineTurnResult } from '@pokebreeder/core';

import { resolveDeviceTier } from '../../infra/tiering';
import { toPlainText } from '../../lib/sanitize';
import { useBrainStore } from '../../state/brainStore';
import { useSession } from '../../state/sessionStore';
import { BrainChatPanel } from '../brain/BrainChatPanel';
import { Modal } from './Modal';

/** Brain notices are shown as the chat input placeholder, never as terminal output. */
const HELP_TITLE_ID = 'terminal-help-title';

/** Chat-box notices (UX spec item 4). Only one is ever shown. */
export const SAFE_GUARD_NOTICE =
  'SAFE_GUARD is active. Brain chat is unavailable on this device. Use the Guided Breeder, Graph, or Cypher Console.';
export const LOAD_MEMORY_NOTICE = 'Load MEMORY in MODULES before asking.';
export const ACTIVATE_BRAIN_NOTICE = 'Activate Brain to chat in MODULES.';

/** Brain-turn phase copy (UX spec item 7); `idle` shows nothing. */
const PHASE_COPY: Record<string, string | null> = {
  'task-a': 'Interpreting query…',
  solving: 'Finding breeding routes…',
  'task-b': 'Preparing explanation…',
  idle: null,
};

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
        SYSTEM STANDBY · Type a question and press Ctrl/Cmd+Enter, or open the Guided Breeder tab to solve now.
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
      // A Brain refusal is rendered once by BrainChatPanel's static refusal card.
      if (turn.trace?.origin === 'brain') return null;
      return <p className="text-sm whitespace-pre-wrap break-words">{toPlainText(turn.staticMessage)}</p>;
    case 'error':
      return (
        <div className="space-y-2">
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

export interface SingleShotTerminalProps {
  /** Controlled prompt (the CLI owns it so Brain examples can fill it). */
  prompt?: string;
  onPromptChange?(value: string): void;
}

/**
 * Left Deck single-shot terminal. Owns only ephemeral help/output-dismiss state
 * (and the prompt when uncontrolled); every engine interaction flows through
 * `useSession()`. The CRT output is the one live region for the chat.
 */
export function SingleShotTerminal({ prompt: controlledPrompt, onPromptChange }: SingleShotTerminalProps = {}) {
  const session = useSession();
  const brain = useBrainStore();
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const [localPrompt, setLocalPrompt] = useState('');
  const prompt = controlledPrompt ?? localPrompt;
  const setPrompt = onPromptChange ?? setLocalPrompt;
  const [outputCleared, setOutputCleared] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  const { turn } = session;
  const memReady = session.memAReady;
  const safeGuard = brain.status === 'safe-guard' || resolveDeviceTier(session.capabilities) === 'SAFE_GUARD';
  const canAsk = memReady && brain.status === 'online' && !safeGuard;

  let notice: string | null = null;
  if (safeGuard) notice = SAFE_GUARD_NOTICE;
  else if (!memReady) notice = LOAD_MEMORY_NOTICE;
  else if (brain.status === 'ejected') notice = ACTIVATE_BRAIN_NOTICE;

  const promptPlaceholder = canAsk
    ? 'Ask a Gen 9 breeding question... ( / to focus )'
    : (notice ?? 'Loading the local core...');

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
  const phaseCopy = isSolving ? (PHASE_COPY[session.turnPhase] ?? null) : null;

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
    // CLEAR resets both the CLI and the GUI surface (graph/result).
    session.clearTurn?.();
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
        {!outputCleared && session.lastPrompt ? (
          <p data-testid="cli-echo" className="mb-2 break-words font-mono text-xs text-crt-muted">
            <span className="font-display font-bold">YOU » </span>
            {toPlainText(session.lastPrompt)}
          </p>
        ) : null}
        <TurnOutput turn={visibleTurn} />
        {phaseCopy ? (
          <p data-testid="cli-phase" className="mt-2 font-mono text-xs text-crt-muted">
            {phaseCopy}
          </p>
        ) : null}
        {!visibleTurn && session.lastError ? (
          <p data-testid="cli-error" className="mt-2 break-words font-mono text-xs text-status-warn">
            {toPlainText(session.lastError)}
          </p>
        ) : null}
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
          disabled={!canAsk}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={handlePromptKeyDown}
          placeholder={promptPlaceholder}
          autoComplete="off"
          className="min-h-11 max-h-36 w-full resize-none overflow-y-hidden rounded-sm border-2 border-crt-border bg-chassis-bg px-3 py-2 font-mono text-sm text-ink-light placeholder:text-ink-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-scope-text disabled:cursor-not-allowed disabled:opacity-60"
        />
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={!canAsk || isSolving}
            className="min-h-11 rounded-sm border-2 border-crt-border bg-status-warn px-3 font-mono text-xs font-bold text-ink-on-warn disabled:cursor-not-allowed disabled:bg-ink-muted disabled:text-ink-light disabled:opacity-50"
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
          <p>/ focuses the prompt. Ctrl/Cmd+Enter asks once BRAIN is online; use the Guided Breeder tab anytime.</p>
          <p className="mt-1">[ CLEAR ] resets the prompt and terminal output. [ STOP ] aborts the active turn. Escape closes this dialog.</p>
        </div>
      </Modal>
    </section>
  );
}
