import Link from 'next/link';
import { Wordmark } from '@/components/shell';

export const metadata = {
  title: 'EdFirst — Learn smarter. Stay accountable.',
};

const steps = [
  {
    step: '01',
    title: 'Upload a lecture',
    body: 'A PDF or a recording. EdFirst pulls out the text with page numbers, the tables as rows and columns, and the figures — then builds an outline of the material before writing a word of notes.',
  },
  {
    step: '02',
    title: 'Study what came out of it',
    body: 'Notes that follow the lecture’s own structure, with every section linked to the page or timestamp it came from. A quiz whose answers were computed from the source, not guessed at.',
  },
  {
    step: '03',
    title: 'Commit to a goal',
    body: 'Optionally stake tokens on finishing by a date. The contract holds the stake; EdFirst checks the evidence it recorded and settles. Nothing about staking is required to learn here.',
  },
];

const features = [
  {
    title: 'A tutor that only knows your material',
    body: 'Ask about a chart and the answer comes from the values in that chart, with a citation that jumps to the page. Ask about something the lecture never covered and it says so rather than inventing an answer.',
    accent: 'Grounded in your lectures',
  },
  {
    title: 'Quizzes with checkable answers',
    body: 'Questions built from the tables and figures in the source, so the right answer is computable. Malformed, ambiguous and duplicate questions are rejected before anything is published.',
    accent: 'Graded on the server',
  },
  {
    title: 'Accountability you opt into',
    body: 'Learning commitments are escrowed by a contract on an EDU Chain test network. Completion means demonstrated coverage plus a qualifying quiz score — opening a page never counts.',
    accent: 'Evidence, not honour system',
  },
  {
    title: 'Peers explain what they just learned',
    body: 'After doing well on a topic, a student can record a short explanation. Instructors review it before anyone else sees it, and it surfaces next to the questions it helps with.',
    accent: 'Reviewed before it is shown',
  },
];

const forInstructors = [
  'A heatmap of where students actually rewind, built from recorded playback rather than assumptions.',
  'Questions ranked by real fail rate, with the wrong option students pick most often.',
  'Recurring tutor questions grouped into one insight — counted by distinct students, not message volume.',
  'Optional webcam proctoring for staked attempts, reviewed by a human and never used to change a score.',
];

export default function LandingPage() {
  return (
    <div className="min-h-dvh bg-[var(--page)]">
      <header className="sticky top-0 z-20 border-b border-[var(--line)] bg-[var(--page)]/85 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-3.5 sm:px-8">
          <Wordmark dark />
          <nav className="flex items-center gap-2" aria-label="Account">
            <Link
              href="/signin"
              className="rounded-[var(--radius-control)] px-3 py-2 text-[13px] font-medium text-[var(--ink-2)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
            >
              Sign in
            </Link>
            <Link
              href="/signup"
              className="rounded-[var(--radius-control)] bg-[var(--primary)] px-4 py-2 text-[13px] font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)]"
            >
              Start learning
            </Link>
          </nav>
        </div>
      </header>

      <main id="main">
        {/* ------------------------------------------------------- hero */}
        <section className="mx-auto max-w-6xl px-5 pb-16 pt-14 sm:px-8 sm:pt-20">
          <div className="max-w-3xl">
            <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-[var(--line-strong)] bg-[var(--surface)] px-3 py-1 text-[12px] text-[var(--ink-2)]">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" aria-hidden="true" />
              Learn smarter. Stay accountable.
            </p>
            <h1 className="text-[34px] font-semibold leading-[1.12] tracking-tight text-[var(--ink)] sm:text-[46px]">
              Turn a lecture into notes, a quiz and a tutor that
              <span className="text-[var(--primary)]"> cites its source</span>.
            </h1>
            <p className="mt-5 max-w-2xl text-[15px] leading-relaxed text-[var(--ink-2)]">
              EdFirst reads your lecture videos and PDFs — including the tables and charts — and builds a study
              workspace around them. Every generated claim points back at the page or timestamp it came from, so you
              can check it. When you want more than good intentions, stake a small commitment on the goal.
            </p>

            <div className="mt-8 flex flex-wrap gap-3">
              <Link
                href="/signup"
                className="rounded-[var(--radius-control)] bg-[var(--primary)] px-5 py-3 text-[14px] font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)]"
              >
                Start learning
              </Link>
              <Link
                href="/signin?demo=1"
                className="rounded-[var(--radius-control)] border border-[var(--line-strong)] bg-[var(--surface)] px-5 py-3 text-[14px] font-medium text-[var(--ink)] hover:bg-[var(--surface-2)]"
              >
                Explore the demo
              </Link>
            </div>
            <p className="mt-3 text-[12px] text-[var(--ink-3)]">
              The demo signs you into a seeded account with a sample course already processed. No setup, no cloud
              account, nothing to configure.
            </p>
          </div>
        </section>

        {/* ------------------------------------------------- walkthrough */}
        <section className="border-y border-[var(--line)] bg-[var(--surface)]" aria-labelledby="how">
          <div className="mx-auto max-w-6xl px-5 py-14 sm:px-8">
            <h2 id="how" className="text-[22px] font-semibold tracking-tight text-[var(--ink)]">
              How a lecture becomes a study session
            </h2>
            <ol className="mt-8 grid gap-6 md:grid-cols-3">
              {steps.map((item) => (
                <li key={item.step} className="relative rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--page)] p-5">
                  <span className="text-[12px] font-semibold tabular-nums text-[var(--primary)]">{item.step}</span>
                  <h3 className="mt-2 text-[15px] font-semibold text-[var(--ink)]">{item.title}</h3>
                  <p className="mt-2 text-[13px] leading-relaxed text-[var(--ink-2)]">{item.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ----------------------------------------------------- features */}
        <section className="mx-auto max-w-6xl px-5 py-16 sm:px-8" aria-labelledby="features">
          <h2 id="features" className="text-[22px] font-semibold tracking-tight text-[var(--ink)]">
            What you get
          </h2>
          <div className="mt-8 grid gap-4 sm:grid-cols-2">
            {features.map((feature) => (
              <article key={feature.title} className="card p-5">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--accent)]">
                  {feature.accent}
                </p>
                <h3 className="mt-2 text-[16px] font-semibold text-[var(--ink)]">{feature.title}</h3>
                <p className="mt-2 text-[13px] leading-relaxed text-[var(--ink-2)]">{feature.body}</p>
              </article>
            ))}
          </div>
        </section>

        {/* -------------------------------------------------- instructors */}
        <section className="border-t border-[var(--line)] bg-[var(--surface)]" aria-labelledby="instructors">
          <div className="mx-auto grid max-w-6xl gap-10 px-5 py-16 sm:px-8 md:grid-cols-2">
            <div>
              <h2 id="instructors" className="text-[22px] font-semibold tracking-tight text-[var(--ink)]">
                For whoever teaches the course
              </h2>
              <p className="mt-3 text-[14px] leading-relaxed text-[var(--ink-2)]">
                Two different signals about where a lecture is failing: what students <em>ask</em>, and what they
                actually <em>do</em>. EdFirst shows both, computed from recorded activity — never from placeholder
                numbers.
              </p>
            </div>
            <ul className="space-y-3">
              {forInstructors.map((item) => (
                <li key={item} className="flex gap-3 text-[13px] leading-relaxed text-[var(--ink-2)]">
                  <svg width="18" height="18" viewBox="0 0 20 20" fill="none" className="mt-0.5 shrink-0 text-[var(--accent)]" aria-hidden="true">
                    <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.4" />
                    <path d="m6.5 10.2 2.4 2.3 4.6-4.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  {item}
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* --------------------------------------------------- honesty */}
        <section className="mx-auto max-w-6xl px-5 py-16 sm:px-8">
          <div className="rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-2)] p-6 sm:p-8">
            <h2 className="text-[18px] font-semibold text-[var(--ink)]">Two modes, always labelled</h2>
            <div className="mt-4 grid gap-6 md:grid-cols-2">
              <div>
                <h3 className="text-[14px] font-semibold text-[var(--ink)]">Demo mode</h3>
                <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--ink-2)]">
                  Runs with no cloud account. Notes, quizzes and tutor answers are produced by a local, deterministic
                  generator working from the real lecture text, and blockchain transactions are simulated. Everything
                  it produces is marked as simulated in the interface.
                </p>
              </div>
              <div>
                <h3 className="text-[14px] font-semibold text-[var(--ink)]">Connected mode</h3>
                <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--ink-2)]">
                  Uses the services you configure — transcription, document extraction, a language model, vector
                  search, translation and speech — and a staking contract you deploy yourself. When an integration
                  fails, EdFirst says so instead of reporting success.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[var(--line)] px-5 py-8 sm:px-8">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 text-[12px] text-[var(--ink-3)]">
          <Wordmark dark />
          <p>Learn smarter. Stay accountable.</p>
        </div>
      </footer>
    </div>
  );
}
