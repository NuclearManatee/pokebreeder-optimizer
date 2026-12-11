import type { ReactNode } from 'react';

import { BRANDING } from '../../config/branding';
import { brainStore, useBrainStore, type BrainStore } from '../../state/brainStore';
import { useSession } from '../../state/sessionStore';
import { ExecutionTraceDrawer } from './ExecutionTraceDrawer';
import { StreamingMessage } from './StreamingMessage';

export interface BrainChatPanelProps {
  store?: BrainStore;
}

/**
 * Brain chat surface (D4): rAF-throttled Markdown prose, instant static abstain
 * card (never a streaming state) and the read-only DSL -> Cypher trace drawer.
 */
export function BrainChatPanel({ store = brainStore }: BrainChatPanelProps): ReactNode {
  const brain = useBrainStore(store);
  const session = useSession();
  const turn = session.turn;
  const brainTurn = turn && turn.trace?.origin === 'brain' ? turn : null;
  const abstain = brainTurn?.kind === 'abstained' ? brainTurn : null;
  const streaming = brain.inferring;
  // The final prose is rendered by SingleShotTerminal's TurnOutput; the stream
  // buffer persists until the next inference, so it must never repaint then.
  const proseOnTurn = brainTurn?.kind === 'solved' && Boolean(brainTurn.prose);
  const showStream = streaming && !abstain && !proseOnTurn;

  return (
    <section data-testid="brain-chat" aria-label="Brain chat" className="mt-2 space-y-2">
      <p className="font-mono text-[10px] tracking-[0.08em] text-crt-muted uppercase">
        BRAIN {brain.status} · {brain.tier === 'silly' ? 'SILLY BRAIN' : 'SMART BRAIN'}
        {streaming ? ' · STREAMING' : ''}
      </p>

      <p data-testid="brain-model-disclaimer" className="font-mono text-[11px] text-status-warn">
        {brain.tier === 'silly' ? BRANDING.modelDisclaimers.sillyBrain : BRANDING.modelDisclaimers.brainPlus}
      </p>

      {showStream ? <StreamingMessage text={brain.streamingText} streaming={streaming} /> : null}

      {abstain ? (
        <div
          data-testid="brain-abstain-card"
          role="status"
          className="rounded-sm border-2 border-status-warn bg-scope-bg p-2 font-mono text-xs text-scope-text"
        >
          <p className="font-display font-bold text-status-warn">STATIC REFUSAL · {abstain.reason}</p>
          <p className="mt-1 whitespace-pre-wrap break-words">{abstain.staticMessage}</p>
        </div>
      ) : null}

      <ExecutionTraceDrawer trace={brainTurn?.trace ?? null} />
    </section>
  );
}
