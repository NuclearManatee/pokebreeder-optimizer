// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { ModelSwitchControl } from './ModelSwitchControl';

describe('BRAIN model choices (Silly Brain / Smart Brain)', () => {
  it('shows only the two model buttons with exact labels, then the explanation', () => {
    render(<ModelSwitchControl selectedTier="plus" status="ejected" onSelect={vi.fn()} />);

    const group = screen.getByRole('group', { name: 'Brain model tier' });
    const labels = Array.from(group.querySelectorAll('button')).map((button) => button.textContent);
    expect(labels).toEqual(['[ Silly Brain ]', '[ Smart Brain ]']);
    expect(screen.getByTestId('brain-model-explanation').textContent).toBe(
      'Silly Brain uses a generic model. Smart Brain uses a fine-tuned model.'
    );
    expect(screen.queryByText(/Brain Plus/i)).toBeNull();
  });

  it('marks only the selected tier with aria-pressed and keeps internal ids untouched', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<ModelSwitchControl selectedTier="plus" status="ejected" onSelect={onSelect} />);

    expect(screen.getByTestId('brain-switch-plus').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('brain-switch-silly').getAttribute('aria-pressed')).toBe('false');

    await user.click(screen.getByTestId('brain-switch-silly'));
    expect(onSelect).toHaveBeenCalledWith('silly');
  });

  it('explains single-slot replacement only while a model is loaded', () => {
    const { unmount } = render(<ModelSwitchControl selectedTier="plus" status="online" onSelect={vi.fn()} />);
    expect(screen.getByTestId('brain-switch-replacement').textContent).toBe(
      'Changing models stops the current inference and removes the current model before downloading the selected model. Only one model is kept to avoid doubling storage use.'
    );
    unmount();

    render(<ModelSwitchControl selectedTier="plus" status="ejected" onSelect={vi.fn()} />);
    expect(screen.queryByTestId('brain-switch-replacement')).toBeNull();
  });

  it('disables both choices while a lifecycle step is busy or guarded', () => {
    const { unmount } = render(<ModelSwitchControl selectedTier="plus" status="downloading" onSelect={vi.fn()} />);
    for (const id of ['brain-switch-silly', 'brain-switch-plus']) {
      expect((screen.getByTestId(id) as HTMLButtonElement).disabled).toBe(true);
    }
    unmount();

    render(<ModelSwitchControl selectedTier="plus" status="safe-guard" onSelect={vi.fn()} />);
    expect((screen.getByTestId('brain-switch-silly') as HTMLButtonElement).disabled).toBe(true);
  });

  it('renders 44px minimum touch targets', () => {
    render(<ModelSwitchControl selectedTier="silly" status="ejected" onSelect={vi.fn()} />);
    const group = screen.getByRole('group', { name: 'Brain model tier' });
    const buttons = Array.from(group.querySelectorAll('button')) as HTMLButtonElement[];
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      expect(button.className).toContain('min-h-11');
    }
  });
});
