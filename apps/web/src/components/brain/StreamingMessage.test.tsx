// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { StreamingMessage } from './StreamingMessage';

describe('B09a · StreamingMessage', () => {
  it('renders raw HTML as inert text (no injected elements)', () => {
    const { container, getByTestId } = render(
      <StreamingMessage text={'<img src=x onerror="alert(1)"> **bold**'} streaming={false} />
    );

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(getByTestId('markdown-ast').textContent).toContain('<img src=x onerror="alert(1)">');
    expect(container.querySelector('strong')?.textContent).toBe('bold');
  });

  it('marks streaming state and renders the caret only while streaming', () => {
    const { getByTestId, rerender } = render(<StreamingMessage text="partial" streaming />);
    expect(getByTestId('brain-streaming').getAttribute('data-streaming')).toBe('true');
    expect(getByTestId('brain-streaming').getAttribute('aria-busy')).toBe('true');

    rerender(<StreamingMessage text="partial" streaming={false} />);
    expect(getByTestId('brain-streaming').getAttribute('data-streaming')).toBe('false');
    expect(getByTestId('brain-streaming').textContent).not.toContain('▌');
  });
});
