/**
 * Records the demo shown in the README, from the running app.
 *
 *   npm run seed
 *   npm run build && npm start      # or npm run dev
 *   npm run demo:record
 *
 * It drives a real browser through the five-minute tour in
 * docs/DEMO-WALKTHROUGH.md, compressed to about a minute, and writes:
 *
 *   docs/demo/edfirst-demo.gif        the walkthrough, for the README
 *   docs/demo/edfirst-demo.mp4        the same walkthrough at full resolution
 *   docs/demo/screenshots/*.png       one still per screen, without overlays
 *
 * Nothing in the recording is mocked: every answer, note and chart is whatever
 * the seeded stack returns on the day it is recorded. The only additions are a
 * drawn cursor (headless browsers have none) and a caption naming each step.
 *
 * Needs Playwright (`npm install -D playwright && npx playwright install
 * chromium`, as for test:e2e) and ffmpeg on the PATH.
 */
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = process.env.EDFIRST_WEB_URL || 'http://localhost:3000';
const API = process.env.EDFIRST_API_URL || 'http://localhost:4000';
const PASSWORD = process.env.EDFIRST_DEMO_PASSWORD || 'LearnSmarter2026';
const OUT = path.join(root, 'docs', 'demo');
const SHOTS = path.join(OUT, 'screenshots');
const VIEWPORT = { width: 1440, height: 900 };

let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  console.error('\nPlaywright is not installed.\n\n  npm install -D playwright && npx playwright install chromium\n');
  process.exit(1);
}

try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  console.error('\nffmpeg is not on the PATH; it is needed to encode the recording.\n');
  process.exit(1);
}

async function reachable(url) {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(4000) })).ok;
  } catch { return false; }
}
if (!(await reachable(`${API}/health`)) || !(await reachable(WEB))) {
  console.error(`\nThe stack is not running at ${WEB} and ${API}.\n\n  npm run seed && npm run build && npm start\n`);
  process.exit(1);
}

/* ------------------------------------------------- discover the seed's ids */

async function apiToken(email) {
  const res = await fetch(`${API}/v1/auth/signin`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`sign-in failed for ${email}: ${res.status}`);
  return (await res.json()).session.token;
}
const token = await apiToken('student@edfirst.demo');
const authed = (p) => fetch(`${API}${p}`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json());

const { courses } = await authed('/v1/courses');
const course = courses?.[0];
if (!course) throw new Error('No courses in the seed. Run `npm run seed` first.');
const { lectures = [] } = await authed(`/v1/courses/${course.courseId}`);
const textLecture = lectures.find((l) => l.sourceType === 'text');
const pdfLecture = lectures.find((l) => l.sourceType === 'pdf');
const videoLecture = lectures.find((l) => l.sourceType === 'video');
if (!textLecture || !pdfLecture || !videoLecture) throw new Error('The seeded course is missing a lecture; re-run `npm run seed`.');

// The quiz scene answers correctly. The key never reaches the browser before
// submission, so it comes from where a student legitimately sees it: the
// graded result of the seeded student's own earlier attempt on this lecture.
const answerKey = new Map();
const { attempts = [] } = await authed('/v1/quiz/attempts');
for (const { attemptId, lectureId } of attempts) {
  if (lectureId !== textLecture.lectureId) continue;
  const { attempt } = await authed(`/v1/quiz/attempts/${attemptId}`);
  for (const r of attempt?.responses ?? []) if (r.correct && r.optionId) answerKey.set(r.questionId, r.optionId);
}

/* ------------------------------------------- cursor and caption overlays */

// Installed in every document. React owns <body>, so the overlays hang off
// <html> and are re-attached if hydration removes them.
function overlays() {
  const store = window.sessionStorage;
  const ensure = () => {
    if (!document.documentElement) return;
    let cursor = document.getElementById('__demo_cursor');
    if (!cursor) {
      cursor = document.createElement('div');
      cursor.id = '__demo_cursor';
      cursor.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24"><path d="M5 3l14 8.2-6.1 1.5-3.4 6.3z" fill="#111827" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
      Object.assign(cursor.style, {
        position: 'fixed', left: '0', top: '0', zIndex: '2147483647', pointerEvents: 'none',
        transform: `translate(${store.getItem('__cx') ?? -50}px, ${store.getItem('__cy') ?? -50}px)`,
        filter: 'drop-shadow(0 1px 2px rgba(0,0,0,.35))',
      });
      document.documentElement.appendChild(cursor);
    }
    let caption = document.getElementById('__demo_caption');
    if (!caption) {
      caption = document.createElement('div');
      caption.id = '__demo_caption';
      Object.assign(caption.style, {
        position: 'fixed', left: '50%', bottom: '28px', transform: 'translateX(-50%)', zIndex: '2147483646',
        pointerEvents: 'none', maxWidth: '980px', padding: '12px 22px', borderRadius: '999px',
        background: 'rgba(17,24,39,.92)', color: '#fff', font: '500 18px/1.35 Inter, system-ui, sans-serif',
        letterSpacing: '-0.005em', boxShadow: '0 8px 30px rgba(0,0,0,.25)', textAlign: 'center',
      });
      document.documentElement.appendChild(caption);
    }
    const text = store.getItem('__caption') ?? '';
    if (caption.textContent !== text) caption.textContent = text;
    caption.style.display = text && !window.__demoHidden ? 'block' : 'none';
    cursor.style.display = window.__demoHidden ? 'none' : 'block';
  };
  document.addEventListener('mousemove', (e) => {
    store.setItem('__cx', String(e.clientX));
    store.setItem('__cy', String(e.clientY));
    const cursor = document.getElementById('__demo_cursor');
    if (cursor) cursor.style.transform = `translate(${e.clientX - 4}px, ${e.clientY - 2}px)`;
  }, true);
  document.addEventListener('mousedown', (e) => {
    const ring = document.createElement('div');
    Object.assign(ring.style, {
      position: 'fixed', left: `${e.clientX - 18}px`, top: `${e.clientY - 18}px`, width: '36px', height: '36px',
      borderRadius: '50%', background: 'rgba(79,70,229,.35)', zIndex: '2147483645', pointerEvents: 'none',
      transition: 'transform .35s ease-out, opacity .35s ease-out',
    });
    document.documentElement.appendChild(ring);
    requestAnimationFrame(() => { ring.style.transform = 'scale(1.6)'; ring.style.opacity = '0'; });
    setTimeout(() => ring.remove(), 400);
  }, true);
  window.__demoEnsure = ensure;
  setInterval(ensure, 150);
}

/* -------------------------------------------------------------- recorder */

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
await context.addInitScript(overlays);
const page = await context.newPage();

const framesDir = mkdtempSync(path.join(os.tmpdir(), 'edfirst-demo-'));
const frames = [];
const blackout = []; // [start, end] windows (epoch seconds) when overlays were hidden for a still
let writing = Promise.resolve();

const cdp = await context.newCDPSession(page);
cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
  const file = path.join(framesDir, `f${String(frames.length).padStart(5, '0')}.jpg`);
  frames.push({ file, ts: metadata.timestamp });
  writing = writing.then(() => writeFileSync(file, Buffer.from(data, 'base64')));
  cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});

const pause = (ms) => page.waitForTimeout(ms);

async function caption(text) {
  await page.evaluate((t) => { sessionStorage.setItem('__caption', t); window.__demoEnsure?.(); }, text);
}

async function moveTo(locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Nothing to point at: ${locator}`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 24 });
  await pause(250);
}

async function click(locator) {
  await moveTo(locator);
  await page.mouse.down();
  await page.mouse.up();
  await pause(300);
}

async function typeInto(locator, text) {
  await click(locator);
  await page.keyboard.type(text, { delay: 32 });
  await pause(300);
}

/** A still for the README, without the cursor or caption in it. */
async function still(name) {
  const start = Date.now() / 1000;
  await page.evaluate(() => { window.__demoHidden = true; window.__demoEnsure?.(); });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  await page.evaluate(() => { window.__demoHidden = false; window.__demoEnsure?.(); });
  await pause(120);
  blackout.push([start - 0.05, Date.now() / 1000 + 0.05]);
  console.log(`  still  ${name}.png`);
}

async function signIn(email, { prefilled = false } = {}) {
  if (!prefilled) {
    await typeInto(page.getByLabel(/email/i), email);
    await typeInto(page.getByLabel(/password/i), PASSWORD);
  }
  await click(page.getByRole('button', { name: /^sign in$/i }));
  await page.waitForURL(/\/(dashboard|onboarding)/, { timeout: 20000 });
  await page.waitForLoadState('networkidle');
}

mkdirSync(SHOTS, { recursive: true });
await page.goto(WEB, { waitUntil: 'networkidle' });
await page.mouse.move(VIEWPORT.width * 0.62, VIEWPORT.height * 0.55);
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height });
console.log(`\nRecording the EdFirst demo from ${WEB}\n`);

/* -------------------------------------------------------------- the tour */

// 1. Landing, then into the seeded student account.
await caption('EdFirst turns lectures into notes, quizzes and a tutor that cites its source');
await pause(1800);
await still('01-landing');
await click(page.getByRole('link', { name: /explore the demo/i }));
await page.waitForURL(/\/signin/);
await page.waitForFunction(() => document.querySelector('input[type="email"]')?.value === 'student@edfirst.demo', null, { timeout: 10000 });
await caption('“Explore the demo” signs in to a seeded student account');
await pause(900);
await signIn('student@edfirst.demo', { prefilled: true });

await caption('The student dashboard: points, streak, quiz average and commitments');
await pause(2200);
await still('02-dashboard');

// 2. Course, then the PDF lecture's workspace.
await click(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Courses' }));
await page.getByText(course.title).first().waitFor();
await caption('A sample course, processed by the real pipeline — nothing pre-baked');
await click(page.getByRole('link', { name: course.title }).first());
await page.getByText(pdfLecture.title).first().waitFor();
await pause(900);
await click(page.getByRole('link', { name: pdfLecture.title }).first());
await page.getByRole('heading', { level: 1, name: pdfLecture.title }).waitFor({ timeout: 20000 });
await page.locator('canvas').first().waitFor({ timeout: 20000 });
await caption('Notes follow the lecture’s own structure, and every section links to its page');
await pause(1800);

const pageChip = page.getByRole('button', { name: /page 2/i }).first();
await moveTo(pageChip);
await pause(500);
await click(pageChip);
await caption('Click a page chip and the PDF jumps there, so every claim can be checked');
await pause(2200);
await still('03-lecture-notes');

// 3. The tutor: grounded answer, then an honest refusal.
await click(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Tutor' }));
const ask = page.getByRole('textbox', { name: /ask the tutor/i });
await ask.waitFor();
await caption('The tutor answers only from the course material, and shows its sources');
await typeInto(ask, 'What does this course say about the median?');
await page.keyboard.press('Enter');
await page.getByText('Sources', { exact: true }).last().waitFor({ timeout: 40000 });
await pause(2600);
await still('04-tutor');

await caption('Ask something the material does not cover, and it says so instead of guessing');
await typeInto(ask, 'What is the boiling point of mercury?');
await page.keyboard.press('Enter');
const notCovered = page.getByText('Not covered by your material').last();
await notCovered.waitFor({ timeout: 40000 });
await notCovered.scrollIntoViewIfNeeded();
await pause(2600);

// 4. A quiz, with no answer key in the browser.
async function answerShownQuestion() {
  const options = page.locator('fieldset label');
  await options.first().waitFor({ timeout: 20000 });
  const questionId = await page.locator('fieldset input[type="radio"]').first().getAttribute('name');
  const optionId = answerKey.get(questionId);
  await click(optionId ? options.filter({ has: page.locator(`input[value="${optionId}"]`) }) : options.first());
}

await caption('Quizzes are graded on the server: no answer key ever reaches the browser');
await page.goto(`${WEB}/lectures/${textLecture.lectureId}/quiz`, { waitUntil: 'networkidle' });
await click(page.getByRole('button', { name: /^start$/i }));
await page.locator('fieldset label').first().waitFor({ timeout: 20000 });
await pause(700);
await answerShownQuestion();
await pause(500);
await still('05-quiz');
await click(page.getByRole('button', { name: /next/i }));
await pause(600);
await answerShownQuestion();
await pause(900);

// 5. Commitments.
await click(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Commitments' }));
await page.getByText(/how settlement works/i).waitFor();
await caption('Optional commitments, escrowed by a contract and settled from recorded evidence');
await pause(2600);
await still('06-commitments');

// 6. The instructor's side.
await click(page.getByRole('button', { name: /^sign out$/i }).filter({ visible: true }).first());
await page.waitForURL((url) => !/dashboard|goals/.test(url.pathname), { timeout: 15000 });
await caption('Now the instructor: Dr Priya Raman');
await page.goto(`${WEB}/signin`, { waitUntil: 'networkidle' });
await signIn('instructor@edfirst.demo');

await caption('Instructor analytics: where students rewind, and which questions they miss');
await page.goto(`${WEB}/instructor/analytics?courseId=${course.courseId}`, { waitUntil: 'networkidle' });
const lectureSelect = page.locator('select').nth(1);
await lectureSelect.waitFor();
await moveTo(lectureSelect);
await lectureSelect.selectOption(videoLecture.lectureId);
await page.waitForLoadState('networkidle');
await pause(1000);
await page.mouse.wheel(0, 380);
await pause(2400);
await still('07-analytics');

await click(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /integrity review/i }));
await page.getByText(/awaiting review/i).first().waitFor({ timeout: 20000 });
await caption('Proctoring flags go to a person for review, and never change a score');
await pause(2800);
await still('08-integrity-review');

await caption('EdFirst · Learn smarter. Stay accountable.');
await pause(1800);

/* ---------------------------------------------------------------- encode */

await cdp.send('Page.stopScreencast');
await writing;
await browser.close();

const kept = frames.filter((f) => !blackout.some(([a, b]) => f.ts >= a && f.ts <= b));
if (kept.length < 10) throw new Error(`Only ${kept.length} frames were captured.`);
const lines = [];
kept.forEach((f, i) => {
  const next = kept[i + 1];
  const duration = next ? Math.max(next.ts - f.ts, 0.001) : 1.0;
  lines.push(`file '${f.file}'`, `duration ${duration.toFixed(4)}`);
});
lines.push(`file '${kept[kept.length - 1].file}'`);
const list = path.join(framesDir, 'frames.txt');
writeFileSync(list, `${lines.join('\n')}\n`);

const mp4 = path.join(OUT, 'edfirst-demo.mp4');
const gif = path.join(OUT, 'edfirst-demo.gif');
const ff = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });

ff(['-f', 'concat', '-safe', '0', '-i', list,
  '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '20', '-preset', 'slow', '-movflags', '+faststart', mp4]);
ff(['-i', mp4,
  '-vf', 'fps=10,scale=1080:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle',
  gif]);

rmSync(framesDir, { recursive: true, force: true });

const mb = (p) => `${(statSync(p).size / 1024 / 1024).toFixed(1)} MB`;
const seconds = kept[kept.length - 1].ts - kept[0].ts + 1;
console.log(`\n  ${kept.length} frames, ${seconds.toFixed(0)} s`);
console.log(`  ${path.relative(root, mp4)}  ${mb(mp4)}`);
console.log(`  ${path.relative(root, gif)}  ${mb(gif)}`);
console.log(`  ${path.relative(root, SHOTS)}/\n`);
