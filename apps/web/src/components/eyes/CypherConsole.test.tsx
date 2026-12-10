// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReadOnlyCypherError } from '@pokebreeder/core';

import { CYPHER_TEMPLATES, CypherConsole } from './CypherConsole';

const mocks = vi.hoisted(() => {
  const runCypher = vi.fn();
  const abort = vi.fn();
  const abortCypher = vi.fn();
  const state: { status: 'idle' | 'solving' | 'error' } = { status: 'idle' };
  return { runCypher, abort, abortCypher, state };
});

vi.mock('../../state/sessionStore', () => ({
  useSession: () => ({
    runCypher: mocks.runCypher,
    abort: mocks.abort,
    abortCypher: mocks.abortCypher,
    status: mocks.state.status,
  }),
}));

const naturesTemplate = CYPHER_TEMPLATES.find((template) => template.id === 'natures')!;
const guardTemplate = CYPHER_TEMPLATES.find((template) => template.id === 'guard-demo')!;

function editor(): HTMLTextAreaElement {
  return screen.getByLabelText('Cypher 25 query') as HTMLTextAreaElement;
}

function runButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: '[ RUN ]' }) as HTMLButtonElement;
}

async function typeAndRun(query: string): Promise<void> {
  fireEvent.change(editor(), { target: { value: query } });
  fireEvent.click(runButton());
}

beforeEach(() => {
  mocks.runCypher.mockReset();
  mocks.abort.mockReset();
  mocks.abortCypher.mockReset();
  mocks.state.status = 'idle';
});

describe('CypherConsole', () => {
  it('exposes at least four read-only starter templates plus a guard demo', () => {
    const safeTemplates = CYPHER_TEMPLATES.filter((template) => template.guardDemo !== true);
    expect(safeTemplates.length).toBeGreaterThanOrEqual(4);
    expect(guardTemplate.query).toBe('CREATE (n:Exploit) RETURN n');
    expect(guardTemplate.label.toLowerCase()).toContain('guard demo');
  });

  it('populates the editor from a starter template', () => {
    render(<CypherConsole />);

    fireEvent.click(screen.getByRole('button', { name: naturesTemplate.label }));

    expect(editor().value).toBe(naturesTemplate.query);
  });

  it('documents the read-only hint and Ctrl/Cmd + Enter shortcut via aria-describedby', () => {
    render(<CypherConsole />);

    const describedBy = editor().getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    const hintText = (describedBy ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');
    expect(hintText).toContain('Read-only queries only');
    expect(hintText).toContain('Ctrl/Cmd + Enter');
  });

  it('runs the exact editor text through session.runCypher', async () => {
    mocks.runCypher.mockResolvedValue([]);

    render(<CypherConsole />);
    fireEvent.click(screen.getByRole('button', { name: naturesTemplate.label }));
    fireEvent.click(runButton());

    await waitFor(() => {
      expect(mocks.runCypher).toHaveBeenCalledWith(naturesTemplate.query);
    });
  });

  it('renders headers and rows from an array of records', async () => {
    mocks.runCypher.mockResolvedValue([
      { slug: 'adamant', name: 'Adamant' },
      { slug: 'jolly', name: 'Jolly' },
    ]);

    render(<CypherConsole />);
    await typeAndRun('MATCH (n:Nature) RETURN n');

    expect(await screen.findByRole('columnheader', { name: 'slug' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'name' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'adamant' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'Jolly' })).toBeTruthy();
    expect(screen.getByRole('table')).toBeTruthy();
    expect(screen.getAllByRole('row')).toHaveLength(3);
    expect(screen.getByText('2 rows')).toBeTruthy();
  });

  it('renders a primitives array in a single value column', async () => {
    mocks.runCypher.mockResolvedValue([1, 2, 3]);

    render(<CypherConsole />);
    await typeAndRun('UNWIND [1, 2, 3] AS n RETURN n');

    expect(await screen.findByRole('columnheader', { name: 'value' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: '1' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: '2' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: '3' })).toBeTruthy();
  });

  it('renders "0 rows" and no table for an empty result', async () => {
    mocks.runCypher.mockResolvedValue([]);

    render(<CypherConsole />);
    await typeAndRun('MATCH (n:Nature) WHERE n.slug = "missing" RETURN n');

    expect(await screen.findByText('0 rows')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('shows the read-only guard message inline and renders no table', async () => {
    const guardMessage =
      'Read-only Cypher guard rejected Cypher keyword "CREATE" outside the read-only allowlist.';
    mocks.runCypher.mockRejectedValue(new ReadOnlyCypherError(guardMessage, 'CREATE'));

    render(<CypherConsole />);
    fireEvent.click(screen.getByRole('button', { name: guardTemplate.label }));
    fireEvent.click(runButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(guardMessage);
    expect(alert.getAttribute('aria-live')).toBe('assertive');
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('shows a non-guard failure with the sanitized underlying detail and a retry hint', async () => {
    mocks.runCypher.mockRejectedValue(new Error('worker exploded\u0007'));

    render(<CypherConsole />);
    await typeAndRun('MATCH (n:Nature) RETURN n');

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Cypher execution failed/);
    // The underlying message surfaces for operator diagnostics…
    expect(alert.textContent).toContain('worker exploded');
    // …sanitized: C0/C1 control characters are stripped before rendering.
    expect(alert.textContent).not.toContain('\u0007');
    expect(alert.textContent).toMatch(/retry/i);
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('caps a very long non-guard error detail', async () => {
    mocks.runCypher.mockRejectedValue(new Error('x'.repeat(5000)));

    render(<CypherConsole />);
    await typeAndRun('MATCH (n:Nature) RETURN n');

    const alert = await screen.findByRole('alert');
    expect((alert.textContent ?? '').length).toBeLessThan(1000);
  });

  it('runs on Ctrl+Enter and Cmd+Enter while the editor is focused', async () => {
    mocks.runCypher.mockResolvedValue([]);

    render(<CypherConsole />);
    fireEvent.change(editor(), { target: { value: 'MATCH (n:Nature) RETURN n' } });

    fireEvent.keyDown(editor(), { key: 'Enter', ctrlKey: true });
    await waitFor(() => {
      expect(mocks.runCypher).toHaveBeenCalledWith('MATCH (n:Nature) RETURN n');
    });

    mocks.runCypher.mockClear();
    fireEvent.keyDown(editor(), { key: 'Enter', metaKey: true });
    await waitFor(() => {
      expect(mocks.runCypher).toHaveBeenCalledWith('MATCH (n:Nature) RETURN n');
    });
  });

  it('aborts only the Cypher request when STOP is pressed, never an unrelated solve', () => {
    render(<CypherConsole />);

    fireEvent.click(screen.getByRole('button', { name: '[ STOP ]' }));

    expect(mocks.abortCypher).toHaveBeenCalledTimes(1);
    expect(mocks.abort).not.toHaveBeenCalled();
  });

  it('disables RUN while the editor is empty and while the session is solving', () => {
    render(<CypherConsole />);
    expect(runButton().disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: naturesTemplate.label }));
    expect(runButton().disabled).toBe(false);
  });

  it('keeps RUN disabled while session.status is solving', () => {
    mocks.state.status = 'solving';

    render(<CypherConsole />);
    fireEvent.click(screen.getByRole('button', { name: naturesTemplate.label }));

    expect(runButton().disabled).toBe(true);
  });

  it('marks the result region as a polite live region', () => {
    const { container } = render(<CypherConsole />);

    const liveRegion = container.querySelector('[aria-live="polite"]');
    expect(liveRegion).not.toBeNull();
  });
});
