// @vitest-environment jsdom
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { Modal } from './Modal';

function Harness({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = useState(false);
  function close(): void {
    setOpen(false);
    onClose();
  }
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Open dialog
      </button>
      <Modal
        open={open}
        titleId="test-dialog-title"
        onClose={close}
        footer={
          <button type="button" onClick={close}>
            Footer close
          </button>
        }
      >
        <h2 id="test-dialog-title">Test Dialog</h2>
        <button type="button">First</button>
        <button type="button">Second</button>
      </Modal>
    </div>
  );
}

describe('Modal', () => {
  it('unmounts while closed and exposes the ARIA dialog contract when open', async () => {
    const user = userEvent.setup();
    render(<Harness onClose={vi.fn()} />);

    expect(screen.queryByRole('dialog')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Open dialog' }));

    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBe('test-dialog-title');
    expect(screen.getByText('Test Dialog')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Footer close' })).not.toBeNull();
  });

  it('closes on Escape and restores focus to the invoking element', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);

    const opener = screen.getByRole('button', { name: 'Open dialog' });
    await user.click(opener);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'First' }));

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('closes on backdrop click but not on clicks inside the dialog', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);

    await user.click(screen.getByRole('button', { name: 'Open dialog' }));
    await user.click(screen.getByText('Test Dialog'));
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('modal-backdrop'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('leaves Tab navigation untouched while no modal is open', async () => {
    const user = userEvent.setup();
    render(<Harness onClose={vi.fn()} />);

    // With every modal closed, a capture-phase trap must not exist at all:
    // the Tab keydown reaches the page un-prevented and focus moves naturally.
    const opener = screen.getByRole('button', { name: 'Open dialog' });
    opener.focus();
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    opener.dispatchEvent(tab);

    expect(tab.defaultPrevented).toBe(false);
    await user.tab();
    expect(document.activeElement).not.toBe(opener);
  });

  it('traps Tab and Shift+Tab inside the dialog in both directions', async () => {
    const user = userEvent.setup();
    render(<Harness onClose={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Open dialog' }));
    const first = screen.getByRole('button', { name: 'First' });
    const second = screen.getByRole('button', { name: 'Second' });
    const footer = screen.getByRole('button', { name: 'Footer close' });

    expect(document.activeElement).toBe(first);
    await user.tab();
    expect(document.activeElement).toBe(second);
    await user.tab();
    expect(document.activeElement).toBe(footer);
    await user.tab();
    expect(document.activeElement).toBe(first);

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(footer);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(second);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(first);
  });
});
