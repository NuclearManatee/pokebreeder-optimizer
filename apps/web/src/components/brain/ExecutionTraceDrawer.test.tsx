// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { QueryExecutionTrace } from '@pokebreeder/core';

import { ExecutionTraceDrawer } from './ExecutionTraceDrawer';

const trace: QueryExecutionTrace = {
  origin: 'brain',
  dslText: 'intent: breeding_plan\ntarget: Squirtle',
  cypherQuery: 'MATCH (p:Pokemon) RETURN p',
  activeOverrides: ['allowMirrorHerb'],
  maxHopsAdjustment: { requested: 3, effective: 2, direction: 'capped-by-settings' },
  timingsMs: { llmTaskA: 120, compile: 2, db: 4, solve: 1, llmTaskB: 210 },
};

describe('B09a · ExecutionTraceDrawer', () => {
  it('renders DSL, Cypher, turn overrides and timings read-only', () => {
    const { getByTestId, getAllByTestId, getByText } = render(<ExecutionTraceDrawer trace={trace} />);

    expect(getByTestId('trace-dsl').textContent).toContain('intent: breeding_plan');
    expect(getByTestId('trace-cypher').textContent).toBe('MATCH (p:Pokemon) RETURN p');
    expect(getAllByTestId('turn-override')[0]?.textContent).toContain('allowMirrorHerb');
    expect(getByText(/MAXHOPS 3 -> 2/)).toBeTruthy();
    expect(getByText('LLM Task B')).toBeTruthy();
  });

  it('renders nothing without a trace', () => {
    const { queryByTestId } = render(<ExecutionTraceDrawer trace={null} />);
    expect(queryByTestId('execution-trace-drawer')).toBeNull();
  });
});
