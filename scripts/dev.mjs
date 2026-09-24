/**
 * Runs the API and the web client together.
 *
 *   npm run dev
 *
 * The API needs compiling first — it is TypeScript run by Node, not by a
 * bundler — so this builds the packages it depends on, then starts both
 * processes and keeps their output interleaved with a prefix.
 *
 * Ctrl-C stops both. A crash in either stops the other, because a half-running
 * stack is more confusing than a stopped one.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnv } from './env.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const COLOURS = { api: '\u001b[36m', web: '\u001b[35m', reset: '\u001b[0m' };
const colour = (name) => (process.stdout.isTTY ? COLOURS[name] ?? '' : '');
const reset = () => (process.stdout.isTTY ? COLOURS.reset : '');

function prefix(name, stream, target) {
  let carry = '';
  stream.on('data', (chunk) => {
    const lines = (carry + chunk.toString()).split('\n');
    carry = lines.pop() ?? '';
    for (const line of lines) target.write(`${colour(name)}${name}${reset()} │ ${line}\n`);
  });
}

function run(args, { name, cwd = root } = {}) {
  const child = spawn(npm, args, { cwd, env: childEnv(root), stdio: name ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
  if (name) {
    prefix(name, child.stdout, process.stdout);
    prefix(name, child.stderr, process.stderr);
  }
  return child;
}

const build = () => new Promise((resolve, reject) => {
  console.log('Building core and API…');
  const child = run(['run', 'build:core']);
  child.on('exit', (code) => {
    if (code !== 0) return reject(new Error(`build:core exited ${code}`));
    const api = run(['run', 'build:api']);
    api.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`build:api exited ${c}`))));
  });
});

await build();

if (!existsSync(path.join(root, '.edfirst-data'))) {
  console.log('\nNo local data yet. Run `npm run seed` in another terminal for the sample course.\n');
}

const children = [
  run(['run', 'dev', '-w', '@edfirst/api'], { name: 'api' }),
  run(['run', 'dev', '-w', '@edfirst/web'], { name: 'web' }),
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
