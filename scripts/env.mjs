/**
 * Reads the repository-root `.env` for the launcher scripts.
 *
 * The API processes load it themselves with Node's `--env-file-if-exists`, but
 * the web client cannot: Next.js reads `.env` from its own directory
 * (`apps/web`), not from the repository root, so a root-level
 * `NEXT_PUBLIC_API_URL` would be silently ignored. The launchers merge this
 * into the child environment instead, which keeps one `.env` authoritative for
 * both processes.
 *
 * A real environment variable always wins over the file, matching the
 * behaviour of `--env-file-if-exists` and of every deployment platform, where
 * the dashboard's value must beat a checked-in default.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Minimal `.env` parsing: `KEY=value`, `export KEY=value`, # comments. */
function readEnvFile(root) {
  let raw;
  try {
    raw = readFileSync(path.join(root, '.env'), 'utf8');
  } catch {
    return {}; // No .env: demo mode needs none.
  }

  const out = {};
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!match) continue;

    let value = match[2].trim();
    // Strip one layer of matching quotes; leave the contents alone.
    if ((value.startsWith('"') && value.endsWith('"') && value.length > 1)
      || (value.startsWith("'") && value.endsWith("'") && value.length > 1)) {
      value = value.slice(1, -1);
    }
    out[match[1]] = value;
  }
  return out;
}

/** The file's values, with anything already in the real environment winning. */
export function childEnv(root) {
  return { ...readEnvFile(root), ...process.env };
}
