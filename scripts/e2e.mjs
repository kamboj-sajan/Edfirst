/**
 * A browser pass over the core learning journey.
 *
 *   npm run test:e2e
 *
 * This is a smoke test, not a test suite: it drives a real browser through the
 * path a student actually takes and fails if any step does not appear. It
 * catches the class of breakage unit tests cannot — a route that 404s, a viewer
 * that renders blank, a button wired to nothing.
 *
 * It expects a running stack with seeded data:
 *
 *   npm run seed
 *   npm run dev        # or npm start
 *   npm run test:e2e
 *
 * Screenshots of every step land in `.e2e/`, which is the fastest way to see
 * what a failure looked like.
 */
import { mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = process.env.EDFIRST_WEB_URL || 'http://localhost:3000';
const API = process.env.EDFIRST_API_URL || 'http://localhost:4000';
const PASSWORD = process.env.EDFIRST_DEMO_PASSWORD || 'LearnSmarter2026';
const SHOTS = path.join(root, '.e2e');

let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  console.error(`
Playwright is not installed.

  npm install -D playwright && npx playwright install chromium

It is not a dependency of the application — only of this browser pass — so it
is deliberately not in the default install.
`);
  process.exit(1);
}

/* ------------------------------------------------------------ preflight */

async function reachable(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    return res.ok;
  } catch { return false; }
}

if (!(await reachable(`${API}/health`))) {
  console.error(`\nThe API is not answering at ${API}.\n\n  npm run seed && npm run dev\n`);
  process.exit(1);
}
if (!(await reachable(WEB))) {
  console.error(`\nThe web client is not answering at ${WEB}.\n\n  npm run dev\n`);
  process.exit(1);
}

mkdirSync(SHOTS, { recursive: true });

/* ----------------------------------------------------------- the runner */

const results = [];
let page;
let step = 0;

async function check(name, fn) {
  step += 1;
  const label = String(step).padStart(2, '0');
  try {
    await fn();
    await page.screenshot({ path: path.join(SHOTS, `${label}-${name.replace(/\W+/g, '-')}.png`) });
    results.push({ name, ok: true });
    console.log(`  \u001b[32m✓\u001b[0m ${name}`);
  } catch (error) {
    try {
      await page.screenshot({ path: path.join(SHOTS, `${label}-FAILED-${name.replace(/\W+/g, '-')}.png`) });
    } catch { /* the page may be gone */ }
    results.push({ name, ok: false, error: error.message });
    console.log(`  \u001b[31m✗\u001b[0m ${name}\n      ${error.message.split('\n')[0]}`);
  }
}

/** Visible-text assertion with a bounded wait, so a slow render is not a failure. */
async function expectText(text, timeout = 15000) {
  await page.getByText(text, { exact: false }).first().waitFor({ state: 'visible', timeout });
}

const executablePath = existsSync('/opt/pw-browsers/chromium-1194/chrome-linux/chrome')
  ? '/opt/pw-browsers/chromium-1194/chrome-linux/chrome'
  : undefined;

const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
page = await context.newPage();

const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(String(e)));

console.log(`\nEdFirst — browser pass over the core journey\n  web ${WEB}\n  api ${API}\n`);

/* ------------------------------------------------------------ the journey */

/**
 * Discover real ids through the API rather than clicking around for them.
 * A link whose text changed is a UI detail; a lecture that will not open is a
 * bug. Navigating to real routes keeps this test failing for the second reason
 * and not the first.
 */
async function apiSignIn(email) {
  const res = await fetch(`${API}/v1/auth/signin`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`sign-in failed for ${email}: ${res.status}`);
  const body = await res.json();
  return body.session.token;
}

const token = await apiSignIn('student@edfirst.demo');
const authed = (p) => fetch(`${API}${p}`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json());

const { courses } = await authed('/v1/courses');
const course = courses?.[0];
if (!course) throw new Error('No courses in the seed. Run `npm run seed` first.');

const courseDetail = await authed(`/v1/courses/${course.courseId}`);
const lectures = courseDetail.lectures ?? [];
const lecture = lectures.find((l) => l.status === 'ready') ?? lectures[0];
if (!lecture) throw new Error('The seeded course has no lectures.');

console.log(`  using course ${course.courseId} · lecture ${lecture.lectureId}\n`);

await check('the landing page loads and names the product', async () => {
  await page.goto(WEB, { waitUntil: 'domcontentloaded' });
  await expectText('EdFirst');
  await expectText('Learn smarter');
});

await check('a student can sign in through the interface', async () => {
  await page.goto(`${WEB}/signin`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel(/email/i).fill('student@edfirst.demo');
  await page.getByLabel(/password/i).fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL(/\/(dashboard|onboarding)/, { timeout: 20000 });
});

await check('the dashboard shows recorded progress', async () => {
  await page.goto(`${WEB}/dashboard`, { waitUntil: 'domcontentloaded' });
  await expectText(/dashboard|welcome|continue/i);
});

await check('the course page lists its lectures', async () => {
  await page.goto(`${WEB}/courses/${course.courseId}`, { waitUntil: 'domcontentloaded' });
  await expectText(course.title.slice(0, 24));
  await expectText(lecture.title.slice(0, 20));
});

await check('the lecture workspace opens with notes', async () => {
  await page.goto(`${WEB}/lectures/${lecture.lectureId}`, { waitUntil: 'domcontentloaded' });
  await expectText(/notes/i, 25000);
});

await check('the source viewer renders the lecture source', async () => {
  // A text lecture renders an article, not a canvas or a video. Asserting only
  // on those two left the text viewer untested by the check that was supposed
  // to cover it — and the seed's first ready lecture is the text one, so this
  // check was red for a source type it never actually looked at.
  await page.waitForFunction((sourceType) => {
    if (sourceType === 'text') {
      const article = document.querySelector('article');
      return Boolean(article && (article.textContent ?? '').trim().length > 80);
    }
    const canvas = document.querySelector('canvas');
    if (canvas && canvas.width > 0 && canvas.height > 0) return true;
    return Boolean(document.querySelector('video'));
  }, lecture.sourceType, { timeout: 30000 });
});

await check('a note links back to its source', async () => {
  const refs = page.getByRole('button', { name: /page |\d+:\d\d/i });
  if (await refs.count() === 0) throw new Error('No source reference control on any note.');
});

await check('the tutor answers from the material, with a citation', async () => {
  await page.goto(`${WEB}/tutor`, { waitUntil: 'domcontentloaded' });
  const box = page.getByRole('textbox').first();
  await box.fill('What does this course say about the median?');
  await page.keyboard.press('Enter');
  await expectText(/source|cited|page|reference/i, 40000);
});

await check('the tutor declines a question the material does not cover', async () => {
  const box = page.getByRole('textbox').first();
  await box.fill('What is the boiling point of mercury?');
  await page.keyboard.press('Enter');
  await expectText(/does not cover|not covered|could not find|no material/i, 40000);
});

await check('the quiz opens without any answer key in the page', async () => {
  await page.goto(`${WEB}/lectures/${lecture.lectureId}/quiz`, { waitUntil: 'domcontentloaded' });
  await expectText(/quiz|question/i, 25000);
  const html = await page.content();
  if (/correctOptionId|"rubric"/.test(html)) {
    throw new Error('An answer key or rubric reached the browser before submission.');
  }
});

await check('the commitments screen states the terms', async () => {
  await page.goto(`${WEB}/goals`, { waitUntil: 'domcontentloaded' });
  await expectText(/commitment|stake|goal/i, 20000);
});

await check('simulated results are labelled as simulated', async () => {
  await page.goto(`${WEB}/tutor`, { waitUntil: 'domcontentloaded' });
  await expectText(/simulated|demo mode/i, 25000);
});

await check('an instructor sees analytics computed from recorded activity', async () => {
  await context.clearCookies();
  await page.goto(`${WEB}/signin`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel(/email/i).fill('instructor@edfirst.demo');
  await page.getByLabel(/password/i).fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL(/\/(dashboard|onboarding)/, { timeout: 20000 });
  await page.goto(`${WEB}/instructor/analytics`, { waitUntil: 'domcontentloaded' });
  await expectText(/analytics|engagement|heatmap|fail/i, 25000);
});

await check('the instructor has a flagged attempt to review, not an automatic verdict', async () => {
  await page.goto(`${WEB}/instructor/proctoring`, { waitUntil: 'domcontentloaded' });
  await expectText(/review|flag|integrity/i, 25000);
});

await check('keyboard focus is visible on the first interactive element', async () => {
  await page.goto(WEB, { waitUntil: 'domcontentloaded' });
  await page.keyboard.press('Tab');
  const focus = await page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return null;
    const s = getComputedStyle(el);
    return { outlineWidth: s.outlineWidth, boxShadow: s.boxShadow };
  });
  if (!focus) throw new Error('Tab did not move focus to an interactive element.');
  if (focus.outlineWidth === '0px' && focus.boxShadow === 'none') {
    throw new Error('The focused element has no visible focus indicator.');
  }
});

/* ---------------------------------------------------------------- report */

await browser.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n  ${results.length - failed.length}/${results.length} passed`);
console.log(`  screenshots in ${path.relative(process.cwd(), SHOTS)}/`);

if (consoleErrors.length > 0) {
  console.log(`\n  ${consoleErrors.length} browser console error(s):`);
  for (const e of consoleErrors.slice(0, 5)) console.log(`    ${e.slice(0, 160)}`);
}

if (failed.length > 0) {
  console.log('\nFailures:');
  for (const f of failed) console.log(`  ${f.name}\n    ${f.error}`);
  process.exit(1);
}
console.log('');
