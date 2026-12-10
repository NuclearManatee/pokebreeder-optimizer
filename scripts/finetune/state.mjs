/**
 * Run state keyed by run_id.
 * A live pod blocks a second launch. Teardown is a no-op the second time.
 * Download offsets only move forward so a resume cannot rewind a .part file.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { CliError } from './errors.mjs';

export const RUN_ID_RE = /^train-[0-9]{8}T[0-9]{6}Z-[a-z0-9-]+$/;

export function createRunId(dataset, now = new Date()) {
  if (dataset !== 'pilot' && dataset !== 'full') {
    throw new CliError('USER', `Invalid dataset "${dataset}". Expected pilot or full.`, { step: 'preflight' });
  }
  const iso = now.toISOString();
  const stamp = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
  return `train-${stamp}-${dataset}`;
}

export function emptyState(runId, dataset) {
  if (!RUN_ID_RE.test(runId)) {
    throw new CliError('STATE', `run_id "${runId}" does not match ${RUN_ID_RE}.`, { step: 'state' });
  }
  return {
    version: 1,
    run_id: runId,
    report_run_id: null,
    dataset,
    phase: 'idle',
    cloud: 'SECURE',
    community_attempted: false,
    pod: null,
    steps: {
      preflight: 'pending',
      launch: 'pending',
      setup: 'pending',
      run: 'pending',
      fetch: 'pending',
      publish: 'pending',
      teardown: 'pending',
    },
    downloads: {},
    run_restarts: 0,
    restart_marker: null,
    checkpoints: {
      run_log_bytes: 0,
      report_present: false,
      merged_present: false,
      pid: null,
      pid_alive: false,
    },
    verified_at: null,
    published_at: null,
    updated_at: null,
    last_error: null,
  };
}

export function hasLivePod(state) {
  return Boolean(state?.pod?.id) && state.pod.terminated !== true && state.phase !== 'torn_down';
}

export function findBlockingRun(runs, exceptRunId) {
  return (runs ?? []).find((state) => state.run_id !== exceptRunId && hasLivePod(state)) ?? null;
}

function clone(state) {
  return structuredClone(state);
}

function touch(state, now) {
  state.updated_at = now;
  return state;
}

export function applyEvent(state, event, now = new Date().toISOString()) {
  if (!state) throw new CliError('STATE', 'No run state to update.', { step: event?.step ?? 'state' });
  const next = clone(state);
  switch (event.type) {
    case 'PREFLIGHT_OK':
      if (hasLivePod(next) && next.phase !== 'preflight') {
        next.steps.preflight = 'done';
        return touch(next, now);
      }
      if (next.phase === 'idle' || next.phase === 'preflight' || next.phase === 'failed' || next.phase === 'torn_down') {
        if (next.phase !== 'torn_down') next.phase = 'preflight';
        next.steps.preflight = 'done';
      } else {
        next.steps.preflight = 'done';
      }
      return touch(next, now);
    case 'LAUNCH_START':
      if (hasLivePod(next)) {
        throw new CliError(
          'POD_ACTIVE',
          `Pod ${next.pod.id} is already active for run_id=${next.run_id}. Refusing to launch a second pod.`,
          { step: 'launch' },
        );
      }
      next.phase = 'launching';
      next.cloud = 'SECURE';
      next.community_attempted = false;
      next.steps.launch = 'running';
      next.pod = null;
      return touch(next, now);
    case 'POD_CREATED':
      if (!event.pod?.id) throw new CliError('STATE', 'POD_CREATED requires a pod id.', { step: 'launch' });
      next.pod = {
        id: event.pod.id,
        ip: event.pod.ip ?? null,
        port: event.pod.port ?? null,
        costPerHr: event.pod.costPerHr ?? null,
        terminated: false,
        started_at: next.pod?.started_at ?? event.pod.started_at ?? now,
      };
      next.phase = 'launching';
      next.steps.launch = 'running';
      return touch(next, now);
    case 'SSH_REFRESH':
      if (!next.pod?.id) throw new CliError('STATE', 'SSH_REFRESH requires an existing pod.', { step: 'resume' });
      next.pod = {
        ...next.pod,
        ip: event.pod?.ip ?? next.pod.ip,
        port: event.pod?.port ?? next.pod.port,
        terminated: false,
      };
      return touch(next, now);
    case 'LAUNCH_READY':
      if (!event.pod?.id) throw new CliError('STATE', 'LAUNCH_READY requires a pod id.', { step: 'launch' });
      next.pod = {
        id: event.pod.id,
        ip: event.pod.ip,
        port: event.pod.port,
        costPerHr: event.pod.costPerHr ?? next.pod?.costPerHr ?? null,
        terminated: false,
        started_at: next.pod?.started_at ?? event.pod.started_at ?? now,
      };
      next.phase = 'active';
      next.steps.launch = 'done';
      return touch(next, now);
    case 'SETUP_DONE':
      next.steps.setup = 'done';
      if (next.phase === 'active' || next.phase === 'launching') next.phase = 'active';
      return touch(next, now);
    case 'TRAIN_START':
      next.phase = 'training';
      next.steps.run = 'running';
      next.checkpoints = { ...next.checkpoints, pid: event.pid ?? next.checkpoints.pid, pid_alive: true };
      return touch(next, now);
    case 'TRAIN_RESTART': {
      if (!hasLivePod(next)) {
        throw new CliError('STATE', 'TRAIN_RESTART requires a live pod.', { step: 'resume' });
      }
      if (next.checkpoints?.pid_alive) {
        throw new CliError(
          'USER',
          `Training is still running on pod ${next.pod.id}. Wait for it, or teardown before restarting.`,
          { step: 'resume' },
        );
      }
      if (next.checkpoints?.report_present) {
        throw new CliError(
          'STATE',
          'training-report.json already exists on the pod. Fetch it instead of restarting training.',
          { step: 'resume' },
        );
      }
      next.run_restarts = (next.run_restarts ?? 0) + 1;
      next.restart_marker = next.checkpoints?.run_log_bytes ?? 0;
      next.phase = 'training';
      next.steps.run = 'running';
      next.checkpoints = { ...next.checkpoints, pid: null, pid_alive: false };
      next.last_error = null;
      return touch(next, now);
    }
    case 'CHECKPOINT':
      next.checkpoints = { ...next.checkpoints, ...event.checkpoints };
      if (event.checkpoints?.report_present && next.phase === 'training') next.phase = 'exported';
      return touch(next, now);
    case 'EXPORT_DONE':
      next.phase = 'exported';
      next.steps.run = 'done';
      next.checkpoints = { ...next.checkpoints, report_present: true, pid_alive: false };
      return touch(next, now);
    case 'FETCH_PROGRESS': {
      const prev = next.downloads[event.file]?.offset ?? 0;
      const offset = Math.max(prev, event.offset ?? 0);
      next.downloads[event.file] = {
        file: event.file,
        offset,
        total: event.total ?? next.downloads[event.file]?.total ?? null,
        part: event.part ?? next.downloads[event.file]?.part ?? null,
        verified: false,
        sha256: null,
      };
      next.steps.fetch = 'running';
      return touch(next, now);
    }
    case 'FETCH_VERIFIED':
      if (!event.verifiedAt) throw new CliError('NOT_VERIFIED', 'FETCH_VERIFIED requires verifiedAt.', { step: 'fetch' });
      next.phase = 'fetched';
      next.steps.fetch = 'done';
      next.verified_at = event.verifiedAt;
      next.report_run_id = event.reportRunId ?? next.report_run_id;
      for (const check of event.checks ?? []) {
        next.downloads[check.filename] = {
          ...(next.downloads[check.filename] ?? { file: check.filename }),
          file: check.filename,
          offset: check.actualSize,
          total: check.actualSize,
          verified: true,
          sha256: check.actualSha256,
        };
      }
      return touch(next, now);
    case 'PUBLISH_DONE':
      if (next.phase !== 'fetched' && next.phase !== 'published') {
        throw new CliError(
          'NOT_VERIFIED',
          `Refusing to publish run_id=${next.run_id} from phase=${next.phase}. Download and SHA-256 verify into artifacts/models first (fetch).`,
          { step: 'publish' },
        );
      }
      if (!next.verified_at) {
        throw new CliError('NOT_VERIFIED', 'Refusing to publish before local SHA-256 verification.', { step: 'publish' });
      }
      next.phase = 'published';
      next.steps.publish = 'done';
      next.published_at = event.publishedAt ?? now;
      return touch(next, now);
    case 'TEARDOWN_DONE':
      next.phase = 'torn_down';
      next.steps.teardown = 'done';
      if (next.pod) next.pod = { ...next.pod, terminated: true };
      return touch(next, now);
    case 'FAIL':
      next.phase = 'failed';
      next.last_error = { step: event.step ?? 'cli', message: event.message ?? 'failed' };
      if (event.step && next.steps[event.step]) next.steps[event.step] = 'failed';
      return touch(next, now);
    default:
      throw new CliError('INTERNAL', `Unknown state event "${event?.type}".`, { step: 'state' });
  }
}

export function decideLaunch(state) {
  if (hasLivePod(state)) return { action: 'reattach', podId: state.pod.id };
  return { action: 'deploy' };
}

export function decideTeardown(state) {
  if (!state?.pod?.id || state.pod.terminated || state.phase === 'torn_down') return { action: 'noop' };
  const unverified = state.phase !== 'fetched' && state.phase !== 'published';
  return { action: 'terminate', podId: state.pod.id, unverified };
}

export function decidePublish(state) {
  if (!state) return { action: 'refuse', reason: 'no_state' };
  if (state.phase === 'published' && state.verified_at) return { action: 'skip' };
  if (state.phase !== 'fetched' || !state.verified_at) return { action: 'refuse', reason: 'not_verified' };
  const required = Object.values(state.downloads ?? {}).filter(
    (item) => item.file?.endsWith('.gguf') || item.file === 'training-report.json',
  );
  if (required.length === 0 || required.some((item) => item.verified !== true || !item.sha256)) {
    return { action: 'refuse', reason: 'not_verified' };
  }
  return { action: 'upload' };
}

export function decideResume(state, probe = {}) {
  if (!state) return { action: 'missing' };
  if (!hasLivePod(state)) {
    if (state.phase === 'fetched' || state.phase === 'published' || state.phase === 'torn_down') {
      return { action: 'local_only', phase: state.phase };
    }
    return { action: 'need_pod' };
  }
  if (probe.pid_alive) return { action: 'watch', logOffset: probe.run_log_bytes ?? state.checkpoints?.run_log_bytes ?? 0 };
  if (probe.report_present || state.phase === 'exported') return { action: 'fetch' };
  if (state.steps?.setup !== 'done') return { action: 'setup' };
  const logBytes = probe.run_log_bytes ?? state.checkpoints?.run_log_bytes ?? 0;
  if (logBytes === 0 && state.steps?.run !== 'done') return { action: 'start' };
  return { action: 'dead_job', logOffset: logBytes };
}

function atomicWrite(path, text) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  rmSync(path, { force: true });
  renameSync(tmp, path);
}

export function createFileStore(dir) {
  mkdirSync(dir, { recursive: true });
  const activePath = join(dir, 'active.json');

  function runPath(runId) {
    if (!RUN_ID_RE.test(runId)) {
      throw new CliError('STATE', `Refusing to use run_id "${runId}" as a state filename.`, { step: 'state' });
    }
    return join(dir, `${runId}.json`);
  }

  function readJson(path) {
    try {
      return JSON.parse(readFileSync(path, 'utf8'));
    } catch (err) {
      throw new CliError('STATE', `Corrupt state file ${path}: ${err.message}`, { step: 'state' });
    }
  }

  return {
    load(runId) {
      const path = runPath(runId);
      if (!existsSync(path)) return null;
      return readJson(path);
    },
    loadActive() {
      if (!existsSync(activePath)) return null;
      const pointer = readJson(activePath);
      if (!pointer?.run_id) return null;
      return this.load(pointer.run_id);
    },
    save(state) {
      if (!state?.run_id) throw new CliError('STATE', 'Cannot save a run without run_id.', { step: 'state' });
      atomicWrite(runPath(state.run_id), `${JSON.stringify(state, null, 2)}\n`);
      if (hasLivePod(state) || (state.phase !== 'torn_down' && state.phase !== 'idle')) {
        atomicWrite(activePath, `${JSON.stringify({ run_id: state.run_id }, null, 2)}\n`);
      } else if (state.phase === 'torn_down' && existsSync(activePath)) {
        const pointer = readJson(activePath);
        if (pointer.run_id === state.run_id) rmSync(activePath, { force: true });
      }
      return state;
    },
    list() {
      return readdirSync(dir)
        .filter((name) => name.endsWith('.json') && name !== 'active.json' && !name.includes('.tmp'))
        .map((name) => readJson(join(dir, name)));
    },
  };
}

export function memoryStore(initial = []) {
  const runs = new Map(initial.map((state) => [state.run_id, structuredClone(state)]));
  let active = initial.find((state) => hasLivePod(state))?.run_id ?? null;
  return {
    load(runId) {
      return runs.has(runId) ? structuredClone(runs.get(runId)) : null;
    },
    loadActive() {
      return active ? this.load(active) : null;
    },
    save(state) {
      runs.set(state.run_id, structuredClone(state));
      if (hasLivePod(state)) active = state.run_id;
      else if (state.phase === 'torn_down' && active === state.run_id) active = null;
      else if (!active) active = state.run_id;
      return structuredClone(state);
    },
    list() {
      return [...runs.values()].map((state) => structuredClone(state));
    },
  };
}
