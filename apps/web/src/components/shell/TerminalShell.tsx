import { useState, type ReactNode } from 'react';

import { useBrainStore } from '../../state/brainStore';
import { useSession } from '../../state/sessionStore';
import { ExamplesRow } from './ExamplesRow';
import { SingleShotTerminal } from './SingleShotTerminal';
import { TraceStrip } from '../eyes/TraceStrip';

/**
 * CLI: MEMORY readiness cue, the Examples area (only once MEMORY is ready),
 * the single-shot chat box (which carries the Brain notices) and the trace.
 * MEMORY is loaded only from its Service Manual in MODULES.
 */
export function TerminalShell(): ReactNode {
  const session = useSession();
  const brain = useBrainStore();
  const memReady = session.memAReady;
  const [prompt, setPrompt] = useState('');

  function askBrainExample(text: string): void {
    setPrompt(text);
    void session.ask(text, { brainTier: brain.tier });
  }

  return (
    <div className="flex flex-col gap-3">
      <section
        aria-labelledby="left-deck-title"
        className="cel-frame flex flex-col gap-3 bg-deck-cyan p-3 text-ink-on-cyan"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="left-deck-title" className="font-display text-sm font-bold tracking-[0.12em]">
            CLI
          </h2>
          <span data-testid="mem-a-status" className="flex items-center gap-2 font-mono text-[10px] font-bold">
            <span
              aria-hidden="true"
              className={`inline-block h-2.5 w-2.5 rounded-full ${memReady ? 'bg-status-online' : 'bg-status-warn cel-blink'}`}
            />
            MEMORY {memReady ? 'ONLINE' : 'EJECTED'}
          </span>
        </div>

        <ExamplesRow onAskBrain={askBrainExample} />

        <SingleShotTerminal prompt={prompt} onPromptChange={setPrompt} />
        <TraceStrip />
      </section>
    </div>
  );
}
