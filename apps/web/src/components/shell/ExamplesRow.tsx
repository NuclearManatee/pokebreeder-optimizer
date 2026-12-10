import type { ReactNode } from 'react';

import { resolveDeviceTier } from '../../infra/tiering';
import { useBrainStore } from '../../state/brainStore';
import { useSession } from '../../state/sessionStore';
import { BRAIN_EXAMPLES, STRUCTURED_EXAMPLES } from './examples';

export interface ExamplesRowProps {
  /** Fills the CLI prompt with the exact example text and asks once (Brain examples). */
  onAskBrain(prompt: string): void;
}

const BUTTON_CLASS =
  'flex min-h-11 max-w-full flex-col items-start gap-0.5 rounded-sm border-2 border-ink-border bg-deck-cyan-deep px-2 py-1 text-left shadow-cel-sm hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-scope-text';

/**
 * The single Examples area, shown only once MEMORY is ready. It holds examples
 * and nothing else: no upload or boot control, no activation notice. Structured
 * examples are deterministic IR solves; Brain examples appear only while the
 * Brain is online (and never in SAFE_GUARD), so a click cannot boot the seed.
 */
export function ExamplesRow({ onAskBrain }: ExamplesRowProps): ReactNode {
  const session = useSession();
  const brain = useBrainStore();
  const memReady = session.memAReady;
  const safeGuard = brain.status === 'safe-guard' || resolveDeviceTier(session.capabilities) === 'SAFE_GUARD';
  const brainOnline = brain.status === 'online' && !safeGuard;

  if (!memReady) return null;

  return (
    <section aria-labelledby="examples-title" data-testid="examples-row" className="flex flex-col gap-2">
      <h3 id="examples-title" className="font-display text-[11px] font-bold tracking-[0.12em] text-ink-light">
        Examples
      </h3>

      {brainOnline ? (
        <div role="group" aria-labelledby="examples-brain-title" className="flex flex-col gap-1">
          <p id="examples-brain-title" className="font-mono text-[10px] font-bold text-ink-muted">
            BRAIN · CHAT
          </p>
          <div className="flex flex-wrap gap-1">
            {BRAIN_EXAMPLES.map((example) => (
              <button
                key={example.id}
                type="button"
                data-testid={`example-${example.id}`}
                onClick={() => onAskBrain(example.prompt)}
                className={BUTTON_CLASS}
              >
                <span className="font-display text-[11px] font-bold tracking-[0.06em]">{example.description}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div role="group" aria-labelledby="examples-structured-title" className="flex flex-col gap-1">
          <p id="examples-structured-title" className="font-mono text-[10px] font-bold text-ink-muted">
            MEMORY · STRUCTURED
          </p>
          <div className="flex flex-wrap gap-1">
            {STRUCTURED_EXAMPLES.map((example) => (
              <button
                key={example.id}
                type="button"
                data-testid={`example-${example.id}`}
                onClick={() => session.runExample(example.prompt, example.make())}
                className={BUTTON_CLASS}
              >
                <span className="font-display text-[11px] font-bold tracking-[0.06em]">{example.label}</span>
                <span className="break-words font-mono text-[10px] leading-snug text-ink-light/80">{example.prompt}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
