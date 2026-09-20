/**
 * Structured logging.
 *
 * Every line carries a request id, and a job id where one applies, so a failed
 * lecture can be traced end to end. Logs are minimised by construction: this
 * module takes identifiers and outcomes, never user content, quiz answers,
 * tutor messages or anything relating to a proctoring recording.
 */
import { config } from './config.js';

type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** Field names that must never be written to a log line. */
const FORBIDDEN = new Set([
  'password', 'token', 'secret', 'signature', 'privateKey', 'answer', 'answers',
  'correctOptionId', 'rubric', 'content', 'message', 'transcript', 'body', 'text',
  'recordingKeys', 'frameKeys', 'email',
]);

export interface LogContext {
  requestId?: string;
  jobId?: string;
  userId?: string;
  route?: string;
  [key: string]: unknown;
}

function scrub(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return `array(${value.length})`;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN.has(key)) { out[key] = '[redacted]'; continue; }
    out[key] = scrub(v, depth + 1);
  }
  return out;
}

function emit(level: Level, msg: string, ctx: LogContext = {}): void {
  if (ORDER[level] < (ORDER[config.logLevel as Level] ?? ORDER.info)) return;
  const line = { ts: new Date().toISOString(), level, msg, ...(scrub(ctx) as object) };
  const text = JSON.stringify(line);
  if (level === 'error') console.error(text);
  else if (level === 'warn') console.warn(text);
  else console.log(text);
}

export const logger = {
  debug: (msg: string, ctx?: LogContext) => emit('debug', msg, ctx),
  info: (msg: string, ctx?: LogContext) => emit('info', msg, ctx),
  warn: (msg: string, ctx?: LogContext) => emit('warn', msg, ctx),
  error: (msg: string, ctx?: LogContext) => emit('error', msg, ctx),
  child: (base: LogContext) => ({
    debug: (msg: string, ctx?: LogContext) => emit('debug', msg, { ...base, ...ctx }),
    info: (msg: string, ctx?: LogContext) => emit('info', msg, { ...base, ...ctx }),
    warn: (msg: string, ctx?: LogContext) => emit('warn', msg, { ...base, ...ctx }),
    error: (msg: string, ctx?: LogContext) => emit('error', msg, { ...base, ...ctx }),
  }),
};

export type Logger = typeof logger;
