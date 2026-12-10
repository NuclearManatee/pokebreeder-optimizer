/**
 * B05 D2 · Managed local `llama-server` child process.
 *
 * Used by the eval CLI (and mirrored by `apps/cli`) when `--llama-url` is
 * omitted: boot one server per GGUF candidate, wait for `/health`, run the
 * stateless client against it, then shut it down (domain-eval-and-cli §2.5/§3.1
 * "loads each GGUF candidate once"). No shell interpolation: argv is passed
 * directly to `spawn`.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';

export interface LlamaServerProcessOptions {
  modelPath: string;
  /** Defaults to `$LLAMA_SERVER_BIN` or `llama-server` on PATH. */
  binary?: string;
  port?: number;
  ctxSize?: number;
  kvCacheType?: 'q8_0' | 'f16';
  healthTimeoutMs?: number;
  extraArgs?: readonly string[];
}

export interface ManagedLlamaServer {
  baseUrl: string;
  port: number;
  child: ChildProcess;
  stop(): Promise<void>;
}

/** Deterministic argv for one stateless server instance. */
export function buildLlamaServerArgs(
  options: Pick<LlamaServerProcessOptions, 'modelPath' | 'port' | 'ctxSize' | 'kvCacheType'> & {
    port: number;
  }
): string[] {
  const kv = options.kvCacheType ?? 'q8_0';
  return [
    '-m',
    options.modelPath,
    '--host',
    '127.0.0.1',
    '--port',
    String(options.port),
    '--ctx-size',
    String(options.ctxSize ?? 2048),
    '--parallel',
    '1',
    '--cache-type-k',
    kv,
    '--cache-type-v',
    kv,
  ];
}

/** Asks the OS for an ephemeral free TCP port on loopback. */
export async function findFreePort(): Promise<number> {
  return new Promise<number>((resolvePort, rejectPort) => {
    const server = createServer();
    server.unref();
    server.on('error', rejectPort);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => {
        if (port <= 0) rejectPort(new Error('Could not allocate a free port'));
        else resolvePort(port);
      });
    });
  });
}

export interface WaitForHealthOptions {
  timeoutMs?: number;
  intervalMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

/** Polls `GET /health` until it returns 200 or the deadline expires. */
export async function waitForHealth(
  baseUrl: string,
  options: WaitForHealthOptions = {}
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const intervalMs = options.intervalMs ?? 500;
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? defaultSleep;
  const deadline = Date.now() + timeoutMs;
  let lastError = 'no response';
  while (Date.now() < deadline) {
    try {
      const response = await fetchImpl(`${baseUrl}/health`, {
        signal: AbortSignal.timeout(Math.max(1_000, intervalMs * 4)),
      });
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await sleep(intervalMs);
  }
  throw new Error(`llama-server did not become healthy at ${baseUrl} within ${timeoutMs}ms (${lastError})`);
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const pid = child.pid;
  if (pid === undefined) return;
  await new Promise<void>((resolveStop) => {
    const done = (): void => {
      child.removeListener('exit', done);
      resolveStop();
    };
    child.once('exit', done);
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill('SIGTERM');
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 5_000).unref();
    }
    setTimeout(done, 10_000).unref();
  });
}

/**
 * Spawns `llama-server` for one GGUF, waits for health, and returns a handle
 * whose `stop()` always terminates the process tree.
 */
export async function startLlamaServer(
  options: LlamaServerProcessOptions
): Promise<ManagedLlamaServer> {
  const port = options.port ?? (await findFreePort());
  const binary = options.binary ?? process.env.LLAMA_SERVER_BIN ?? 'llama-server';
  const args = buildLlamaServerArgs({ ...options, port });
  if (options.extraArgs) args.push(...options.extraArgs);

  const child = spawn(binary, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
  const logTail: string[] = [];
  child.stderr?.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString('utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      logTail.push(line);
      if (logTail.length > 40) logTail.shift();
    }
  });
  let spawnError: Error | null = null;
  child.once('error', (err) => {
    spawnError = err;
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseUrl, { timeoutMs: options.healthTimeoutMs });
    if (spawnError) throw spawnError;
  } catch (err) {
    await stopChild(child);
    const detail = logTail.slice(-5).join(' | ');
    throw new Error(
      `${err instanceof Error ? err.message : String(err)}${detail ? ` :: ${detail}` : ''}`
    );
  }

  return {
    baseUrl,
    port,
    child,
    stop: () => stopChild(child),
  };
}
