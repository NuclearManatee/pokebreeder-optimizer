import type { GraphNodeBadge, ResultCard } from '@pokebreeder/core';

const TONE_CLASS: Record<GraphNodeBadge['tone'], string> = {
  neutral: 'border-ink-muted text-ink-muted',
  accent: 'border-scope-text text-scope-text',
  warn: 'border-status-warn text-status-warn',
  blocked: 'border-status-error text-status-error',
};

export interface ResultCardsProps {
  cards: readonly ResultCard[];
  activePathId: string | null;
  onSelectPath(pathId: string): void;
}

/**
 * Ranked Eyes strip. Every deduplicated solution is rendered; selecting a card
 * only re-highlights the graph locally (zero solver re-execution).
 */
export function ResultCards({ cards, activePathId, onSelectPath }: ResultCardsProps) {
  return (
    <section aria-label="Ranked results" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-scope-secondary">
        <span>Full in Eyes ({cards.length} ranked {cards.length === 1 ? 'route' : 'routes'}) · Top-1 (K=1) in Brain</span>
        <span>Select a route to highlight it locally</span>
      </div>

      {cards.length === 0 ? (
        <p role="status" className="font-mono text-xs text-scope-secondary">
          No ranked routes to display.
        </p>
      ) : (
        <div
          role="group"
          aria-label="Ranked breeding routes"
          className="flex gap-2 overflow-x-auto pb-2 md:flex-wrap"
        >
          {cards.map((card) => {
            const selected = activePathId === card.pathId;
            return (
              <button
                key={card.id}
                type="button"
                aria-pressed={selected}
                aria-current={card.isTop1 ? 'true' : undefined}
                aria-label={`Route ${card.rank}: ${card.title}. ${card.subtitle ?? ''}`}
                onClick={() => onSelectPath(card.pathId)}
                className={`flex min-h-11 min-w-[180px] flex-1 flex-col gap-1 rounded-sm border-2 px-3 py-2 text-left font-mono transition-colors ${
                  card.isTop1
                    ? 'border-scope-text bg-scope-text/15 text-scope-text'
                    : 'border-scope-grid bg-scope-bg/60 text-scope-secondary'
                }`}
              >
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-bold">#{card.rank}</span>
                  <span className="font-bold">{card.title}</span>
                </span>
                {card.subtitle ? <span className="text-[11px]">{card.subtitle}</span> : null}
                {card.badges.length > 0 ? (
                  <span className="flex flex-wrap gap-1" role="list" aria-label="Route badges">
                    {card.badges.map((badge, index) => (
                      <span
                        key={`${badge.text}-${index}`}
                        role="listitem"
                        className={`rounded-sm border px-1 text-[10px] font-bold ${TONE_CLASS[badge.tone]}`}
                      >
                        {badge.text}
                      </span>
                    ))}
                  </span>
                ) : null}
                {card.steps.length > 0 ? (
                  <span className="text-[11px]">
                    {card.steps.map((step, index) => (
                      <span key={`${step}-${index}`} className="block">
                        {index + 1}. {step}
                      </span>
                    ))}
                  </span>
                ) : null}
                {card.notes.length > 0 ? (
                  <span className="text-[10px] text-crt-muted">
                    {card.notes.map((note, index) => (
                      <span key={`${note}-${index}`} className="block">
                        NOTE: {note}
                      </span>
                    ))}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
