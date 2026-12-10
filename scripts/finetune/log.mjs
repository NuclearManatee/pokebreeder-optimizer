/**
 * Structured operator logs: timestamp, level, step, run_id.
 * Secret values are redacted in both text and --json modes.
 */

const SECRET_ASSIGN_RE =
  /(RUNPOD_API_KEY|R2_SECRET_ACCESS_KEY|R2_ACCESS_KEY_ID|HF_TOKEN|OLLAMA_API_KEY|Authorization)\s*[:=]\s*['"]?[^\s'",}]+/gi;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._\-+/=]+/gi;

export function collectSecrets(env = {}) {
  const keys = ['RUNPOD_API_KEY', 'R2_SECRET_ACCESS_KEY', 'R2_ACCESS_KEY_ID', 'HF_TOKEN', 'OLLAMA_API_KEY'];
  return keys.map((key) => env[key]).filter((value) => typeof value === 'string' && value.length >= 4);
}

export function redact(value, secrets = []) {
  let text = value == null ? '' : String(value);
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join('[REDACTED]');
  }
  text = text.replace(BEARER_RE, 'Bearer [REDACTED]');
  text = text.replace(SECRET_ASSIGN_RE, (match) => {
    const sep = match.includes(':=') ? ':=' : match.includes(':') ? ':' : '=';
    const key = match.split(/[:=]/)[0];
    return `${key}${sep}[REDACTED]`;
  });
  return text;
}

function parseRedacted(json, secrets) {
  const safe = redact(json, secrets);
  try {
    return JSON.parse(safe);
  } catch {
    return safe;
  }
}

function redactFields(fields, secrets) {
  const out = {};
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (key === 'run_id' || key === 'runId') continue;
    if (value == null) continue;
    if (typeof value === 'string') out[key] = redact(value, secrets);
    else if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
    else out[key] = parseRedacted(JSON.stringify(value), secrets);
  }
  return out;
}

export function formatLog(entry, json) {
  const runId = entry.runId ?? '-';
  if (json) {
    return JSON.stringify({
      ts: entry.ts,
      level: entry.level,
      step: entry.step,
      run_id: runId === '-' ? null : runId,
      msg: entry.msg,
      ...entry.fields,
    });
  }
  const extra = Object.entries(entry.fields ?? {})
    .map(([key, value]) => `${key}=${typeof value === 'object' && value !== null ? JSON.stringify(value) : value}`)
    .join(' ');
  const suffix = extra ? ` ${extra}` : '';
  return `${entry.ts} ${entry.level.toUpperCase()} ${entry.step} run_id=${runId} ${entry.msg}${suffix}`;
}

export function createLogger({ json = false, runId = null, secrets = [], write = null, clock = () => new Date() } = {}) {
  const emit = (level, step, msg, fields = {}) => {
    const entry = {
      ts: clock().toISOString(),
      level,
      step,
      runId: fields.run_id ?? runId,
      msg: redact(msg, secrets),
      fields: redactFields(fields, secrets),
    };
    const line = formatLog(entry, json);
    if (write) write(level === 'error' ? 'stderr' : 'stdout', line);
    else if (level === 'error') console.error(line);
    else console.log(line);
    return entry;
  };
  return {
    info: (step, msg, fields) => emit('info', step, msg, fields),
    warn: (step, msg, fields) => emit('warn', step, msg, fields),
    error: (step, msg, fields) => emit('error', step, msg, fields),
    child(nextRunId) {
      return createLogger({ json, runId: nextRunId, secrets, write, clock });
    },
  };
}
