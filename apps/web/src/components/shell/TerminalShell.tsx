import { useSession } from '../../state/sessionStore';
import { HardwareBay } from './HardwareBay';
import { SingleShotTerminal } from './SingleShotTerminal';
import { TraceStrip } from '../eyes/TraceStrip';

export type TerminalScenario = 'multi-hop' | 'mirror-herb' | 'empty' | 'abstain';

export interface TerminalShellProps {
  onBootEyes(): void;
  onScenario(scenario: TerminalScenario): void;
  bootMs?: number;
  nodesVisited?: number;
  contractVersion?: string | null;
}

const SCENARIOS: ReadonlyArray<{ id: TerminalScenario; label: string }> = [
  { id: 'multi-hop', label: 'MULTI-HOP CHAIN' },
  { id: 'mirror-herb', label: 'MIRROR HERB 0-HOP' },
  { id: 'empty', label: 'EMPTY []' },
  { id: 'abstain', label: 'ABSTAIN' },
];

/** Left Deck: cold-landing hero, quick scenarios, single-shot CRT, trace and 4-slot bay. */
export function TerminalShell({ onBootEyes, onScenario, bootMs, nodesVisited, contractVersion }: TerminalShellProps) {
  const session = useSession();
  const cold = session.turn === null;

  return (
    <div className="flex flex-col gap-3">
      <section
        aria-labelledby="left-deck-title"
        className="cel-frame flex flex-col gap-3 bg-deck-cyan p-3 text-ink-on-cyan"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="left-deck-title" className="font-display text-sm font-bold tracking-[0.12em]">
            BREEDER TERMINAL · SINGLE-SHOT
          </h2>
          <span className="font-mono text-[10px] font-bold">MEM-A {cold ? 'STANDBY' : 'ONLINE'}</span>
        </div>

        {cold ? (
          <button
            type="button"
            onClick={onBootEyes}
            data-testid="hero-cta"
            className="min-h-12 rounded-sm border-2 border-ink-border bg-status-warn px-3 font-display text-sm font-bold text-ink-on-warn shadow-cel-md hover:brightness-110"
          >
            [ BOOT EYES + RUN SAMPLE CHAIN ]
          </button>
        ) : null}

        <div className="flex flex-wrap gap-1" role="group" aria-label="Quick scenarios">
          {SCENARIOS.map((scenario) => (
            <button
              key={scenario.id}
              type="button"
              onClick={() => onScenario(scenario.id)}
              className="min-h-11 rounded-sm border-2 border-ink-border bg-deck-cyan-deep px-2 font-mono text-[10px] font-bold text-ink-light shadow-cel-sm hover:brightness-110"
            >
              [ {scenario.label} ]
            </button>
          ))}
        </div>

        <SingleShotTerminal />
        <TraceStrip />
      </section>

      <HardwareBay
        onBootEyes={onBootEyes}
        bootMs={bootMs}
        nodesVisited={nodesVisited}
        contractVersion={contractVersion}
      />
    </div>
  );
}
