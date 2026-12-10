/**
 * Minimal Markdown -> AST parser for Brain prose (domain-ui-decoupling §3.2).
 *
 * Security contract: the AST contains only the node kinds below. Raw HTML is
 * never parsed into nodes - it stays plain text - and link hrefs are restricted
 * to http(s), so a renderer that maps this AST to React elements can never
 * inject markup (every node renders as a React element or text node).
 */

export type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'em'; children: InlineNode[] }
  | { type: 'code'; text: string }
  | { type: 'link'; href: string; children: InlineNode[] };

export type BlockNode =
  | { type: 'paragraph'; children: InlineNode[] }
  | { type: 'heading'; level: 1 | 2 | 3; children: InlineNode[] }
  | { type: 'list'; ordered: boolean; items: InlineNode[][] }
  | { type: 'code'; text: string };

/** Only absolute http(s) links survive; javascript:, data:, mailto: and relative hrefs are dropped. */
export function sanitizeHref(href: string): string | null {
  const trimmed = href.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

export function parseInline(text: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let buffer = '';
  let i = 0;

  const pushText = (): void => {
    if (buffer.length > 0) {
      nodes.push({ type: 'text', text: buffer });
      buffer = '';
    }
  };

  while (i < text.length) {
    const rest = text.slice(i);

    const code = /^`([^`]+)`/.exec(rest);
    if (code) {
      pushText();
      nodes.push({ type: 'code', text: code[1]! });
      i += code[0].length;
      continue;
    }

    const strong = /^\*\*([^*]+)\*\*/.exec(rest);
    if (strong) {
      pushText();
      nodes.push({ type: 'strong', children: parseInline(strong[1]!) });
      i += strong[0].length;
      continue;
    }

    const em = /^\*([^*]+)\*/.exec(rest);
    if (em) {
      pushText();
      nodes.push({ type: 'em', children: parseInline(em[1]!) });
      i += em[0].length;
      continue;
    }

    const linkStart = /^\[([^\]]+)\]\(/.exec(rest);
    if (linkStart) {
      const open = linkStart[0].length;
      let depth = 1;
      let j = open;
      while (j < rest.length && depth > 0) {
        const ch = rest[j];
        if (ch === '(') depth += 1;
        else if (ch === ')') depth -= 1;
        if (depth === 0) break;
        j += 1;
      }
      if (depth === 0) {
        pushText();
        const href = sanitizeHref(rest.slice(open, j));
        const children = parseInline(linkStart[1]!);
        if (href) nodes.push({ type: 'link', href, children });
        else nodes.push(...children);
        i += j + 1;
        continue;
      }
    }

    buffer += text[i];
    i += 1;
  }

  pushText();
  return nodes;
}

export function parseMarkdownAst(source: string): BlockNode[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: BlockNode[] = [];
  let paragraph: string[] = [];
  let codeFence: string[] | null = null;

  const flushParagraph = (): void => {
    if (paragraph.length === 0) return;
    blocks.push({ type: 'paragraph', children: parseInline(paragraph.join(' ')) });
    paragraph = [];
  };

  for (const line of lines) {
    if (codeFence) {
      if (line.trim().startsWith('```')) {
        blocks.push({ type: 'code', text: codeFence.join('\n') });
        codeFence = null;
      } else {
        codeFence.push(line);
      }
      continue;
    }

    if (line.trim().startsWith('```')) {
      flushParagraph();
      codeFence = [];
      continue;
    }

    if (line.trim() === '') {
      flushParagraph();
      continue;
    }

    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      blocks.push({
        type: 'heading',
        level: heading[1]!.length as 1 | 2 | 3,
        children: parseInline(heading[2]!),
      });
      continue;
    }

    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || ordered) {
      flushParagraph();
      const isOrdered = Boolean(ordered);
      const item = parseInline((bullet ?? ordered)![1]!);
      const last = blocks[blocks.length - 1];
      if (last && last.type === 'list' && last.ordered === isOrdered) {
        last.items.push(item);
      } else {
        blocks.push({ type: 'list', ordered: isOrdered, items: [item] });
      }
      continue;
    }

    paragraph.push(line.trim());
  }

  // An unterminated fence still renders as a code block rather than leaking markers.
  if (codeFence) blocks.push({ type: 'code', text: codeFence.join('\n') });
  flushParagraph();
  return blocks;
}
