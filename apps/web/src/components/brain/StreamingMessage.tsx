import type { ReactNode } from 'react';

import { parseMarkdownAst, type BlockNode, type InlineNode } from './markdown-ast';
import { useRafText } from './use-raf-stream';

function InlineNodeView({ node }: { node: InlineNode }): ReactNode {
  switch (node.type) {
    case 'text':
      return <>{node.text}</>;
    case 'strong':
      return (
        <strong>
          {node.children.map((child, index) => (
            <InlineNodeView key={index} node={child} />
          ))}
        </strong>
      );
    case 'em':
      return (
        <em>
          {node.children.map((child, index) => (
            <InlineNodeView key={index} node={child} />
          ))}
        </em>
      );
    case 'code':
      return <code className="rounded-sm bg-chassis-bg px-1 font-mono text-[0.95em]">{node.text}</code>;
    case 'link':
      return (
        <a href={node.href} target="_blank" rel="noopener noreferrer nofollow" className="underline">
          {node.children.map((child, index) => (
            <InlineNodeView key={index} node={child} />
          ))}
        </a>
      );
  }
}

function InlineNodes({ nodes }: { nodes: InlineNode[] }): ReactNode {
  return nodes.map((node, index) => <InlineNodeView key={index} node={node} />);
}

function BlockNodeView({ block }: { block: BlockNode }): ReactNode {
  switch (block.type) {
    case 'paragraph':
      return (
        <p className="whitespace-pre-wrap break-words">
          <InlineNodes nodes={block.children} />
        </p>
      );
    case 'heading': {
      const Tag = (`h${block.level + 2}` as 'h3' | 'h4' | 'h5');
      return (
        <Tag className="font-display font-bold">
          <InlineNodes nodes={block.children} />
        </Tag>
      );
    }
    case 'list': {
      const Tag = block.ordered ? 'ol' : 'ul';
      return (
        <Tag className={block.ordered ? 'list-decimal pl-5' : 'list-disc pl-5'}>
          {block.items.map((item, index) => (
            <li key={index}>
              <InlineNodes nodes={item} />
            </li>
          ))}
        </Tag>
      );
    }
    case 'code':
      return (
        <pre className="overflow-x-auto rounded-sm bg-chassis-bg p-2 font-mono text-[11px]">
          <code>{block.text}</code>
        </pre>
      );
  }
}

/**
 * Renders a Markdown string through the restricted AST: every node becomes a
 * React element or text node, so raw HTML in model output can never execute.
 */
export function MarkdownAst({ source }: { source: string }): ReactNode {
  const blocks = parseMarkdownAst(source);
  return (
    <div className="space-y-1.5" data-testid="markdown-ast">
      {blocks.map((block, index) => (
        <BlockNodeView key={index} block={block} />
      ))}
    </div>
  );
}

export interface StreamingMessageProps {
  text: string;
  streaming: boolean;
}

/** rAF-throttled Brain prose. Tokens are coalesced to one render per frame. */
export function StreamingMessage({ text, streaming }: StreamingMessageProps): ReactNode {
  const throttled = useRafText(text);
  const source = streaming ? throttled : text;
  return (
    <div
      data-testid="brain-streaming"
      data-streaming={streaming ? 'true' : 'false'}
      aria-live="polite"
      aria-busy={streaming}
      className="font-mono text-sm text-crt-text"
    >
      {source.length > 0 ? <MarkdownAst source={source} /> : null}
      {streaming ? <span aria-hidden="true" className="ml-0.5 inline-block animate-pulse">▌</span> : null}
    </div>
  );
}
