/**
 * B05 D2 · llama-server HTTP client invariants (domain-eval-and-cli §1 inv. 2,
 * §3.1, §4).
 *
 * These tests pin the stateless inference contract: `temperature = 0`,
 * `cache_prompt = false`, `enable_thinking = false`, byte-identical prompts,
 * GBNF strictly on Task A, and fail-closed transport errors.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildCompletionRequestBody,
  buildTaskAPrompt,
  buildTaskBPrompt,
  LlamaServerClient,
  LlamaServerError,
  renderChatPrompt,
  STATELESS_INFERENCE_PARAMS,
  type TaskACompletionRequest,
  type TaskBCompletionRequest,
} from './llama-client.ts';

const taskA: TaskACompletionRequest = {
  systemPrompt: 'SYS-A',
  userQuery: 'Which Pokemon bridges Monster and Field?',
  grammar: 'root ::= "intent: egg_bridge"',
  maxTokens: 96,
  stop: ['<|im_end|>'],
  assistantPrefix: '<think>\n\n</think>\n\n',
  topP: 1,
  repeatPenalty: 1,
};

const taskB: TaskBCompletionRequest = {
  systemPrompt: 'SYS-B',
  userQuery: 'Which Pokemon bridges Monster and Field?',
  payloadBlock: '<SOLVER_RESULT nonce="abcdef">\nSTATUS: ok\n</SOLVER_RESULT>',
  maxTokens: 160,
  stop: ['<|im_end|>'],
  assistantPrefix: '</think>\n\n',
  repeatPenalty: 1.05,
};

interface CapturedRequest {
  url: string;
  body: Record<string, unknown>;
}

function fakeFetch(
  captured: CapturedRequest[],
  response: () => Response
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    captured.push({
      url: String(input),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    });
    return response();
  }) as typeof fetch;
}

function okResponse(content = 'intent: abstain\nreason: off_topic'): Response {
  return new Response(
    JSON.stringify({
      content,
      tokens_prompt: 12,
      tokens_predicted: 5,
      stopped_eos: true,
      stopped_word: false,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

describe('B05 D2 · llama-client request invariants', () => {
  it('always forces the stateless inference parameters', () => {
    expect(STATELESS_INFERENCE_PARAMS).toEqual({
      temperature: 0,
      cache_prompt: false,
      enable_thinking: false,
    });
    const body = buildCompletionRequestBody({ prompt: 'p', maxTokens: 8, stop: [] });
    expect(body.temperature).toBe(0);
    expect(body.cache_prompt).toBe(false);
    expect(body.enable_thinking).toBe(false);
  });

  it('attaches the raw GBNF grammar only when the caller provides one', () => {
    const withGrammar = buildCompletionRequestBody({
      prompt: 'p',
      maxTokens: 8,
      stop: [],
      grammar: 'root ::= "x"',
    });
    expect(withGrammar.grammar).toBe('root ::= "x"');
    const withoutGrammar = buildCompletionRequestBody({ prompt: 'p', maxTokens: 8, stop: [] });
    expect('grammar' in withoutGrammar).toBe(false);
  });

  it('is deterministic: identical inputs produce byte-identical bodies', () => {
    const a = JSON.stringify(buildCompletionRequestBody({ prompt: 'p', maxTokens: 8, stop: ['s'] }));
    const b = JSON.stringify(buildCompletionRequestBody({ prompt: 'p', maxTokens: 8, stop: ['s'] }));
    expect(a).toBe(b);
  });

  it('builds byte-identical Task A and Task B prompts in the canonical template', () => {
    expect(buildTaskAPrompt(taskA)).toBe(
      `<|im_start|>system\nSYS-A<|im_end|>\n<|im_start|>user\nWhich Pokemon bridges Monster and Field?<|im_end|>\n<|im_start|>assistant\n${taskA.assistantPrefix}`
    );
    expect(buildTaskBPrompt(taskB)).toBe(
      `<|im_start|>system\nSYS-B<|im_end|>\n<|im_start|>user\nUser query: Which Pokemon bridges Monster and Field?\n\n<SOLVER_RESULT nonce="abcdef">\nSTATUS: ok\n</SOLVER_RESULT><|im_end|>\n<|im_start|>assistant\n${taskB.assistantPrefix}`
    );
  });

  it('renders the frozen gate2 probes byte-for-byte', () => {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
    const probes = JSON.parse(
      readFileSync(join(repoRoot, 'contracts', 'gate2-probes.json'), 'utf8')
    ) as {
      probes: Array<{
        probe_id: string;
        messages: Array<{ role: string; content: string }>;
        expected_rendered_prompt: string;
      }>;
    };
    const prompts = JSON.parse(
      readFileSync(join(repoRoot, 'contracts', 'prompts.json'), 'utf8')
    ) as { chat_template: { assistant_prefix: string } };
    expect(probes.probes).toHaveLength(3);
    for (const probe of probes.probes) {
      const system = probe.messages.find((m) => m.role === 'system')?.content ?? '';
      const user = probe.messages.find((m) => m.role === 'user')?.content ?? '';
      expect(
        renderChatPrompt(system, user, prompts.chat_template.assistant_prefix),
        probe.probe_id
      ).toBe(probe.expected_rendered_prompt);
    }
  });

  it('sends GBNF on Task A and never on Task B', async () => {
    const captured: CapturedRequest[] = [];
    const client = new LlamaServerClient({
      baseUrl: 'http://127.0.0.1:8080/',
      fetchImpl: fakeFetch(captured, () => okResponse()),
    });

    const a = await client.completeTaskA(taskA);
    expect(a.content).toBe('intent: abstain\nreason: off_topic');
    expect(a.tokensPredicted).toBe(5);
    expect(a.stoppedEos).toBe(true);
    expect(captured[0]?.url).toBe('http://127.0.0.1:8080/completion');
    expect(captured[0]?.body.grammar).toBe(taskA.grammar);
    expect(captured[0]?.body.cache_prompt).toBe(false);

    await client.completeTaskB(taskB);
    expect('grammar' in (captured[1]?.body ?? {})).toBe(false);
    expect(captured[1]?.body.repeat_penalty).toBe(1.05);
  });

  it('rejects a Task B request that carries a grammar field', async () => {
    const client = new LlamaServerClient({
      baseUrl: 'http://127.0.0.1:8080',
      fetchImpl: fakeFetch([], () => okResponse()),
    });
    const polluted = { ...taskB, grammar: 'root ::= "x"' } as TaskBCompletionRequest;
    await expect(client.completeTaskB(polluted)).rejects.toThrow(/never carry a GBNF grammar/);
  });

  it('maps HTTP, transport and malformed-body failures to LlamaServerError', async () => {
    const httpError = new LlamaServerClient({
      baseUrl: 'http://127.0.0.1:8080',
      fetchImpl: fakeFetch([], () => new Response('boom', { status: 500 })),
    });
    await expect(httpError.completeTaskA(taskA)).rejects.toBeInstanceOf(LlamaServerError);

    const transportError = new LlamaServerClient({
      baseUrl: 'http://127.0.0.1:8080',
      fetchImpl: (async () => {
        throw new Error('ECONNREFUSED');
      }) as typeof fetch,
    });
    await expect(transportError.completeTaskA(taskA)).rejects.toThrow(/ECONNREFUSED/);

    const malformed = new LlamaServerClient({
      baseUrl: 'http://127.0.0.1:8080',
      fetchImpl: fakeFetch([], () => new Response('{}', { status: 200 })),
    });
    await expect(malformed.completeTaskA(taskA)).rejects.toThrow(/missing a string "content"/);
  });

  it('requires a base URL', () => {
    expect(() => new LlamaServerClient({ baseUrl: '' })).toThrow(LlamaServerError);
  });
});
