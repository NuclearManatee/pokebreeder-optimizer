import { describe, expect, it } from 'vitest';

import { parseInline, parseMarkdownAst, sanitizeHref } from './markdown-ast';

describe('B09a · Markdown AST sanitizer', () => {
  it('keeps raw HTML as plain text nodes (never parsed as markup)', () => {
    const [block] = parseMarkdownAst('<script>alert(1)</script> and <img src=x onerror=alert(2)>');
    expect(block?.type).toBe('paragraph');
    if (block?.type === 'paragraph') {
      expect(block.children).toEqual([
        { type: 'text', text: '<script>alert(1)</script> and <img src=x onerror=alert(2)>' },
      ]);
    }
  });

  it('drops unsafe link targets but keeps their text', () => {
    expect(sanitizeHref('javascript:alert(1)')).toBeNull();
    expect(sanitizeHref('data:text/html,<b>x</b>')).toBeNull();
    expect(sanitizeHref('/relative')).toBeNull();
    expect(sanitizeHref('https://pokebreeder.example/path')).toBe('https://pokebreeder.example/path');

    const nodes = parseInline('[click me](javascript:alert(1))');
    expect(nodes).toEqual([{ type: 'text', text: 'click me' }]);
  });

  it('parses headings, bold, em, inline code and safe links', () => {
    const blocks = parseMarkdownAst('# Title\n\n**bold** and *em* and `code` and [ok](https://x.test)');
    expect(blocks[0]).toMatchObject({ type: 'heading', level: 1 });
    const paragraph = blocks[1];
    expect(paragraph?.type).toBe('paragraph');
    if (paragraph?.type === 'paragraph') {
      expect(paragraph.children.map((node) => node.type)).toEqual(['strong', 'text', 'em', 'text', 'code', 'text', 'link']);
    }
  });

  it('parses ordered and unordered lists and code fences', () => {
    const blocks = parseMarkdownAst('- one\n- two\n\n1. first\n2. second\n\n```\nraw <b>\n```');
    expect(blocks[0]).toMatchObject({ type: 'list', ordered: false });
    expect(blocks[1]).toMatchObject({ type: 'list', ordered: true });
    expect(blocks[2]).toEqual({ type: 'code', text: 'raw <b>' });
  });
});
