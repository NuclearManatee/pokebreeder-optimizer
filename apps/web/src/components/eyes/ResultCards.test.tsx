// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ResultCard } from '@pokebreeder/core';
import { ResultCards } from './ResultCards';

function card(rank: number): ResultCard {
  return {
    id: `card-${rank}`,
    rank,
    pathId: `path-${rank}`,
    isTop1: rank === 1,
    title: `Route ${rank}`,
    subtitle: `${rank} hop · Water 1`,
    badges: [{ text: rank === 1 ? 'TOP 1' : 'Alt', tone: rank === 1 ? 'accent' : 'neutral' }],
    steps: [`Step ${rank} A`, `Step ${rank} B`],
    notes: [`NOTE ${rank}`],
  };
}

const cards = [card(1), card(2), card(3)];

describe('ResultCards', () => {
  it('renders 100% of the ranked cards with rank, badges, steps and notes', () => {
    render(<ResultCards cards={cards} activePathId="path-1" onSelectPath={vi.fn()} />);

    const rendered = screen.getAllByRole('button');
    expect(rendered).toHaveLength(cards.length);
    for (const entry of cards) {
      const cardText = rendered[entry.rank - 1]!.textContent ?? '';
      expect(screen.getByText(`#${entry.rank}`)).toBeTruthy();
      expect(screen.getByText(entry.title)).toBeTruthy();
      expect(screen.getByText(entry.subtitle!)).toBeTruthy();
      expect(cardText).toContain(entry.badges[0]!.text);
      for (const step of entry.steps) expect(cardText).toContain(step);
      for (const note of entry.notes) expect(cardText).toContain(note);
    }
  });

  it('marks only the Top-1 card with aria-current="true" and accent classes', () => {
    render(<ResultCards cards={cards} activePathId="path-2" onSelectPath={vi.fn()} />);

    const rendered = screen.getAllByRole('button');
    expect(rendered[0]!.getAttribute('aria-current')).toBe('true');
    expect(rendered[0]!.className).toContain('border-scope-text');
    expect(rendered[1]!.getAttribute('aria-current')).toBeNull();
    expect(rendered[2]!.getAttribute('aria-current')).toBeNull();

    expect(rendered[0]!.getAttribute('aria-pressed')).toBe('false');
    expect(rendered[1]!.getAttribute('aria-pressed')).toBe('true');
  });

  it('selects every card via onSelectPath without any solver call', () => {
    const onSelectPath = vi.fn();
    render(<ResultCards cards={cards} activePathId="path-1" onSelectPath={onSelectPath} />);

    const rendered = screen.getAllByRole('button');
    rendered.forEach((button, index) => {
      fireEvent.click(button);
      expect(onSelectPath).toHaveBeenCalledTimes(index + 1);
      expect(onSelectPath).toHaveBeenLastCalledWith(cards[index]!.pathId);
    });
    expect(onSelectPath).toHaveBeenCalledTimes(cards.length);
  });

  it('shows an explicit empty readout when there are no cards', () => {
    render(<ResultCards cards={[]} activePathId={null} onSelectPath={vi.fn()} />);
    expect(screen.getByText('No ranked routes to display.')).toBeTruthy();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});
