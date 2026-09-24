/**
 * Runs the already-built API and web client in production mode.
 *
 *   npm run build && npm start
 *
 * Unlike `npm run dev` this does not build — it checks that the build exists
 * and says what to run if it does not, rather than silently serving a stale
 * one. A stale build that looks current is a long afternoon.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnv } from './env.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const required = [
  ['apps/api/dist/server.js', 'npm run build:api'],
  ['apps/web/.next', 'npm run build:web'],
  ['packages/core/dist', 'npm run build:core'],
];

const missing = required.filter(([p]) => !existsSync(path.join(root, p)));
if (missing.length > 0) {
  console.error('Not built yet:\n');
  for (const [p, cmd] of missing) console.error(`  ${p}  →  ${cmd}`);
  console.error('\nOr just: npm run build\n');
  process.exit(1);
}

const COLOURS = { api: '\u001b[36m', web: '\u001b[35m', reset: '\u001b[0m' };

function prefix(name, stream, target) {
  let carry = '';
  stream.on('data', (chunk) => {
    const lines = (carry + chunk.toString()).split('\n');
    carry = lines.pop() ?? '';
    const c = process.stdout.isTTY ? COLOURS[name] : '';
    const r = process.stdout.isTTY ? COLOURS.reset : '';
    for (const line of lines) target.write(`${c}${name}${r} │ ${line}\n`);
  });
}

function run(args, name) {
  const child = spawn(npm, args, { cwd: root, env: childEnv(root), stdio: ['ignore', 'pipe', 'pipe'] });
  prefix(name, child.stdout, process.stdout);
  prefix(name, child.stderr, process.stderr);
  return child;
}

const children = [
  run(['run', 'start', '-w', '@edfirst/api'], 'api'),
  run(['run', 'start', '-w', '@edfirst/web'], 'web'),
];

console.log('\n  API  http://localhost:4000');
console.log('  Web  http://localhost:3000\n');

let stopping = false;
const stopAll = (code = 0) => {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => process.exit(code), 300);
};

for (const child of children) {
  child.on('exit', (code) => {
    if (!stopping) {
      console.error(`\nA process exited (${code}). Stopping the other.\n`);
      stopAll(code ?? 1);
    }
  });
}

process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));
