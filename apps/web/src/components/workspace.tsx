'use client';

/**
 * The panels of the lecture workspace.
 *
 * They all share one idea: a source reference is a control, not decoration.
 * Selecting one in the outline, the notes, a tutor answer or a quiz explanation
 * moves the viewer to exactly that page or timestamp.
 */
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  useAnnotate, useAskTutor, useAttempts, useAudio, useConfig, usePeerExplanations,
  useSuggestions, useTranslate,
} from '@/lib/hooks';
import { formatDateTime, formatTimestamp, relativeTime, stageLabel } from '@/lib/format';
import type {
  AgentStep, Clarification, Notes, Outline, OutlineSection, ProcessingJob, SourceRef,
  StructuredTable, TutorMessage, VisualAnalysis,
} from '@/lib/types';
import {
  Badge, Button, Callout, Card, EmptyState, Input, LoadingPanel, Modal, Select,
  SimulatedBadge, Spinner, Textarea, cx, useToast,
} from './ui';
import { Markdown } from './viewers';

export interface RefNavigator { (ref: SourceRef): void }

/** The little button that jumps the viewer to a page or timestamp. */
export function SourceRefButton({
  refValue, onNavigate, label,
}: { refValue: SourceRef; onNavigate?: RefNavigator; label?: string }) {
  const text = label ?? (refValue.type === 'page'
    ? `Page ${refValue.page}`
    : formatTimestamp(refValue.timeSec ?? 0));

  return (
    <button
      type="button"
      onClick={() => onNavigate?.(refValue)}
      disabled={!onNavigate}
      className={cx(
        'inline-flex items-center gap-1 rounded-full border border-[var(--line-strong)] bg-[var(--surface-2)]',
        'px-2 py-0.5 text-[11px] font-medium text-[var(--ink-2)] transition-colors',
        onNavigate ? 'hover:border-[var(--primary)] hover:text-[var(--primary)]' : 'opacity-70',
      )}
      title={onNavigate ? 'Jump to this place in the source' : 'Source reference'}
    >
      <svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M6 3h7v7M13 3 3 13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {text}
    </button>
  );
}

/* ------------------------------------------------------------- outline */

export function OutlinePanel({
  outline, onNavigate, editable, onSave,
}: {
  outline?: Outline; onNavigate?: RefNavigator; editable?: boolean;
  onSave?: (sections: OutlineSection[]) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<OutlineSection[]>([]);

  useEffect(() => { setDraft(outline?.sections ?? []); }, [outline]);

  if (!outline) {
    return (
      <EmptyState
        title="No outline yet"
        description="The outline is generated before the notes, so it appears as soon as that stage finishes."
      />
    );
  }

  const refFor = (section: OutlineSection): SourceRef | undefined =>
    section.page !== undefined
      ? { lectureId: outline.lectureId, type: 'page', page: section.page }
      : section.timeStartSec !== undefined
        ? { lectureId: outline.lectureId, type: 'timestamp', timeSec: section.timeStartSec }
        : undefined;

  const move = (index: number, direction: -1 | 1) => {
    setDraft((current) => {
      const next = [...current];
      const target = index + direction;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-[13px] font-semibold text-[var(--ink)]">Outline</h3>
          <p className="text-[11px] text-[var(--ink-3)]">
            Version {outline.version} · generated from the material’s own structure
            {outline.status === 'edited' ? ' · edited' : ''}
          </p>
        </div>
        {editable && onSave ? (
          editing ? (
            <div className="flex gap-1">
              <Button size="sm" variant="ghost" onClick={() => { setDraft(outline.sections); setEditing(false); }}>
                Cancel
              </Button>
              <Button size="sm" variant="primary" onClick={() => { onSave(draft); setEditing(false); }}>
                Save
              </Button>
            </div>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Edit</Button>
          )
        ) : null}
      </div>

      <ol className="space-y-1">
        {(editing ? draft : outline.sections).map((section, index) => {
          const ref = refFor(section);
          return (
            <li key={section.sectionId}>
              <div className="flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-[var(--surface-2)]">
                <span className="mt-0.5 w-5 shrink-0 text-right text-[11px] tabular-nums text-[var(--ink-3)]">
                  {index + 1}
                </span>
                <div className="min-w-0 flex-1">
                  {editing ? (
                    <Input
                      value={section.title}
                      aria-label={`Section ${index + 1} title`}
                      onChange={(event) => setDraft((current) =>
                        current.map((s, i) => (i === index ? { ...s, title: event.target.value } : s)))}
                      className="py-1 text-[13px]"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => ref && onNavigate?.(ref)}
                      disabled={!ref || !onNavigate}
                      className="text-left text-[13px] text-[var(--ink-2)] hover:text-[var(--primary)] disabled:hover:text-[var(--ink-2)]"
                    >
                      {section.title}
                    </button>
                  )}
                  {section.children?.length ? (
                    <ul className="mt-1 space-y-0.5 pl-3">
                      {section.children.map((child) => (
                        <li key={child.sectionId} className="text-[12px] text-[var(--ink-3)]">{child.title}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>

                {editing ? (
                  <div className="flex shrink-0 flex-col">
                    <button type="button" onClick={() => move(index, -1)} aria-label="Move up" className="px-1 text-[var(--ink-3)] hover:text-[var(--ink)]">↑</button>
                    <button type="button" onClick={() => move(index, 1)} aria-label="Move down" className="px-1 text-[var(--ink-3)] hover:text-[var(--ink)]">↓</button>
                  </div>
                ) : ref ? (
                  <SourceRefButton refValue={ref} onNavigate={onNavigate} />
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/* --------------------------------------------------------------- notes */

export function NotesPanel({
  notes, lectureId, onNavigate, clarifications,
}: {
  notes?: Notes; lectureId: string; onNavigate?: RefNavigator;
  clarifications?: Clarification[];
}) {
  const { data: config } = useConfig();
  const annotate = useAnnotate(lectureId);
  const translate = useTranslate();
  const audio = useAudio();
  const toast = useToast();

  const [query, setQuery] = useState('');
  const [language, setLanguage] = useState<string>('');
  const [translated, setTranslated] = useState<Notes | undefined>();
  const [audioState, setAudioState] = useState<{ url: string; marks: { sectionId: string; startSec: number }[]; simulated: boolean; provider: string } | null>(null);
  const [annotating, setAnnotating] = useState<string | null>(null);
  const [annotationText, setAnnotationText] = useState('');
  const audioRef = useRef<HTMLAudioElement>(null);

  const shown = translated ?? notes;

  const sections = useMemo(() => {
    if (!shown) return [];
    const needle = query.trim().toLowerCase();
    if (!needle) return shown.sections;
    return shown.sections.filter((section) =>
      `${section.heading} ${section.body} ${section.keyConcepts.join(' ')}`.toLowerCase().includes(needle));
  }, [shown, query]);

  if (!notes) {
    return (
      <EmptyState
        title="No notes yet"
        description="Notes are generated after the outline. If processing failed at that stage, the status panel offers a retry."
      />
    );
  }

  const byLocation = new Map<string, Clarification[]>();
  for (const clarification of clarifications ?? []) {
    const key = clarification.locationRef?.page !== undefined
      ? `page:${clarification.locationRef.page}`
      : `time:${Math.floor((clarification.locationRef?.timeSec ?? 0) / 30)}`;
    byLocation.set(key, [...(byLocation.get(key) ?? []), clarification]);
  }

  return (
    <div className="space-y-4">
      {/* ------------------------------------------------------- toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-40 flex-1">
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search these notes"
            aria-label="Search notes"
            className="py-2 text-[13px]"
          />
        </div>

        {(config?.languages.length ?? 0) > 1 ? (
          <Select
            aria-label="Notes language"
            className="w-auto py-2 text-[13px]"
            value={language || notes.language}
            onChange={async (event) => {
              const target = event.target.value;
              setLanguage(target);
              if (target === notes.language) { setTranslated(undefined); return; }
              const result = await translate.mutateAsync({ kind: 'notes', lectureId, targetLanguage: target });
              setTranslated(result.payload as Notes);
              if (result.origin.mode === 'demo') {
                toast('Demo translation applies the glossary only. Connected mode translates the full text.', 'neutral');
              }
            }}
          >
            {config!.languages.map((l) => <option key={l.code} value={l.code}>{l.nativeLabel}</option>)}
          </Select>
        ) : null}

        <Button
          size="sm"
          variant="secondary"
          loading={audio.isPending}
          onClick={async () => {
            const result = await audio.mutateAsync({ lectureId, language: language || notes.language });
            setAudioState({
              url: result.audio.url, marks: result.audio.marks,
              simulated: result.simulated, provider: result.provider,
            });
          }}
        >
          Listen
        </Button>
      </div>

      {translate.isPending ? <Spinner label="Translating" /> : null}

      {audioState ? (
        <Card className="space-y-2 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12px] font-medium text-[var(--ink)]">Narrated notes</p>
            <div className="flex items-center gap-2">
              {audioState.simulated ? (
                <SimulatedBadge
                  what={audioState.provider.includes('espeak') ? 'Local speech' : 'Placeholder audio'}
                  title={
                    audioState.provider.includes('espeak')
                      ? 'Spoken locally by espeak-ng in demo mode.'
                      : 'Demo mode produced a correctly-timed silent track. No narration voice is configured.'
                  }
                />
              ) : null}
              <button type="button" onClick={() => setAudioState(null)} className="text-[11px] text-[var(--ink-3)] hover:text-[var(--ink)]">
                Close
              </button>
            </div>
          </div>
          <audio ref={audioRef} src={audioState.url} controls className="w-full" />
          {audioState.marks.length ? (
            <div className="flex flex-wrap gap-1.5">
              {audioState.marks.map((mark) => {
                const section = shown?.sections.find((s) => s.sectionId === mark.sectionId);
                return (
                  <button
                    key={mark.sectionId}
                    type="button"
                    onClick={() => { if (audioRef.current) audioRef.current.currentTime = mark.startSec; }}
                    className="rounded-full border border-[var(--line)] px-2 py-0.5 text-[11px] text-[var(--ink-2)] hover:border-[var(--primary)] hover:text-[var(--primary)]"
                  >
                    {section?.heading?.slice(0, 26) ?? mark.sectionId}
                  </button>
                );
              })}
            </div>
          ) : null}
          {audioState.provider === 'demo-silent-placeholder' ? (
            <p className="text-[11px] text-[var(--ink-3)]">
              This track is silent and correctly timed, so the player and section jumps work. It is not narration.
            </p>
          ) : null}
        </Card>
      ) : null}

      {/* ------------------------------------------------------- overview */}
      <section className="space-y-3">
        <div>
          <h2 className="text-[16px] font-semibold text-[var(--ink)]">Overview</h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--ink-2)]">{shown!.overview}</p>
        </div>

        {shown!.objectives.length ? (
          <div>
            <h3 className="text-[13px] font-semibold text-[var(--ink)]">Learning objectives</h3>
            <ul className="mt-1.5 space-y-1">
              {shown!.objectives.map((objective, index) => (
                <li key={index} className="flex gap-2 text-[13px] text-[var(--ink-2)]">
                  <span className="text-[var(--accent)]" aria-hidden="true">•</span>
                  {objective}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      {/* ------------------------------------------------------- sections */}
      {query && sections.length === 0 ? (
        <EmptyState title="No section matches that" description="Try a different word." />
      ) : null}

      {sections.map((section) => {
        const locationKey = section.refs[0]?.page !== undefined
          ? `page:${section.refs[0]!.page}`
          : `time:${Math.floor((section.refs[0]?.timeSec ?? 0) / 30)}`;
        const pinned = byLocation.get(locationKey) ?? [];

        return (
          <section key={section.sectionId} className="border-t border-[var(--line)] pt-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h3 className="text-[15px] font-semibold text-[var(--ink)]">{section.heading}</h3>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {section.refs.map((ref, index) => (
                  <SourceRefButton key={index} refValue={ref} onNavigate={onNavigate} />
                ))}
                <button
                  type="button"
                  onClick={() => annotate.mutate({ sectionId: section.sectionId, kind: 'bookmark' },
                    { onSuccess: () => toast('Bookmarked.', 'accent') })}
                  aria-label={`Bookmark ${section.heading}`}
                  className="rounded-md p-1 text-[var(--ink-3)] hover:bg-[var(--surface-2)] hover:text-[var(--primary)]"
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="M4 2.5h8v11l-4-3-4 3v-11Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={() => { setAnnotating(section.sectionId); setAnnotationText(''); }}
                  aria-label={`Add a note to ${section.heading}`}
                  className="rounded-md p-1 text-[var(--ink-3)] hover:bg-[var(--surface-2)] hover:text-[var(--primary)]"
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="M11 2.5 13.5 5 6 12.5l-3.2.7.7-3.2L11 2.5Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
                  </svg>
                </button>
              </div>
            </div>

            <Markdown className="mt-2 text-[13px]">{section.body}</Markdown>

            {pinned.map((clarification) => (
              <Callout key={clarification.clarificationId} tone="primary" title="Instructor clarification">
                {clarification.body}
              </Callout>
            ))}

            {section.definitions.length ? (
              <dl className="mt-3 space-y-1.5 rounded-[var(--radius-control)] bg-[var(--surface-2)] px-3.5 py-3">
                {section.definitions.map((definition, index) => (
                  <div key={index} className="text-[12.5px]">
                    <dt className="inline font-semibold text-[var(--ink)]">{definition.term}: </dt>
                    <dd className="inline text-[var(--ink-2)]">{definition.definition}</dd>
                  </div>
                ))}
              </dl>
            ) : null}

            {section.formulas.length ? (
              <ul className="mt-3 space-y-1">
                {section.formulas.map((formula, index) => (
                  <li key={index} className="rounded-md bg-[var(--surface-inset)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--ink)]">
                    {formula.label ? <span className="text-[var(--ink-3)]">{formula.label} = </span> : null}
                    {formula.expression}
                  </li>
                ))}
              </ul>
            ) : null}

            {section.workedExamples.map((example, index) => (
              <div key={index} className="mt-3 rounded-[var(--radius-control)] border-l-2 border-[var(--accent)] bg-[var(--accent-soft)] px-3.5 py-2.5">
                <p className="text-[12px] font-semibold text-[var(--ink)]">Worked example</p>
                <p className="mt-1 text-[12.5px] text-[var(--ink-2)]">{example.prompt}</p>
                <p className="mt-1 text-[12.5px] text-[var(--ink-2)]">{example.solution}</p>
              </div>
            ))}

            {section.tables.map((table) => <TableBlock key={table.tableId} table={table} onNavigate={onNavigate} lectureId={lectureId} />)}
            {section.charts.map((chart) => <VisualBlock key={chart.visualId} visual={chart} onNavigate={onNavigate} lectureId={lectureId} />)}

            {section.keyConcepts.length ? (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {section.keyConcepts.map((concept) => <Badge key={concept} tone="neutral">{concept}</Badge>)}
              </div>
            ) : null}
          </section>
        );
      })}

      {shown!.takeaways.length ? (
        <section className="border-t border-[var(--line)] pt-4">
          <h3 className="text-[15px] font-semibold text-[var(--ink)]">Key takeaways</h3>
          <ul className="mt-2 space-y-1.5">
            {shown!.takeaways.map((takeaway, index) => (
              <li key={index} className="flex gap-2 text-[13px] text-[var(--ink-2)]">
                <span className="text-[var(--accent)]" aria-hidden="true">✓</span>
                {takeaway}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {shown!.revisionSummary ? (
        <section className="border-t border-[var(--line)] pt-4">
          <h3 className="text-[15px] font-semibold text-[var(--ink)]">Revision summary</h3>
          <Markdown className="mt-2 text-[13px]">{shown!.revisionSummary}</Markdown>
        </section>
      ) : null}

      <p className="border-t border-[var(--line)] pt-3 text-[11px] text-[var(--ink-3)]">
        Notes version {notes.version}
        {notes.origin.mode === 'demo' ? ' · generated locally in demo mode' : ` · generated with ${notes.origin.provider}`}
        {notes.status === 'published' ? ' · published by an instructor' : ''}
      </p>

      <Modal
        open={!!annotating}
        onClose={() => setAnnotating(null)}
        title="Add a note"
        description="Only you can see this."
        footer={
          <>
            <Button variant="ghost" onClick={() => setAnnotating(null)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                if (!annotating) return;
                annotate.mutate(
                  { sectionId: annotating, kind: 'note', body: annotationText },
                  { onSuccess: () => { toast('Note saved.', 'accent'); setAnnotating(null); } },
                );
              }}
            >
              Save note
            </Button>
          </>
        }
      >
        <Textarea
          value={annotationText}
          onChange={(event) => setAnnotationText(event.target.value)}
          rows={5}
          placeholder="What do you want to remember about this section?"
          aria-label="Your note"
        />
      </Modal>
    </div>
  );
}

function TableBlock({
  table, onNavigate, lectureId,
}: { table: StructuredTable; onNavigate?: RefNavigator; lectureId: string }) {
  const ref: SourceRef | undefined = table.page !== undefined
    ? { lectureId, type: 'page', page: table.page }
    : table.timeSec !== undefined
      ? { lectureId, type: 'timestamp', timeSec: table.timeSec }
      : undefined;

  return (
    <figure className="mt-3 overflow-hidden rounded-[var(--radius-control)] border border-[var(--line)]">
      <figcaption className="flex items-center justify-between gap-2 bg-[var(--surface-2)] px-3 py-1.5">
        <span className="text-[12px] font-medium text-[var(--ink)]">{table.caption ?? 'Table'}</span>
        {ref ? <SourceRefButton refValue={ref} onNavigate={onNavigate} /> : null}
      </figcaption>
      <div className="overflow-x-auto">
        <table className="w-full text-[12.5px]">
          <thead>
            <tr>
              {table.headers.map((header, index) => (
                <th key={index} className="border-b border-[var(--line)] px-3 py-2 text-left font-semibold text-[var(--ink)]">
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, cellIndex) => (
                  <td key={cellIndex} className="border-b border-[var(--line)] px-3 py-2 tabular-nums text-[var(--ink-2)]">
                    {cell.text}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

function VisualBlock({
  visual, onNavigate, lectureId,
}: { visual: VisualAnalysis; onNavigate?: RefNavigator; lectureId: string }) {
  const ref: SourceRef | undefined = visual.page !== undefined
    ? { lectureId, type: 'page', page: visual.page }
    : visual.timeSec !== undefined
      ? { lectureId, type: 'timestamp', timeSec: visual.timeSec }
      : undefined;

  return (
    <figure className="mt-3 rounded-[var(--radius-control)] border border-[var(--line)] p-3">
      <figcaption className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] font-medium text-[var(--ink)]">{visual.title ?? 'Figure'}</span>
        <div className="flex items-center gap-1.5">
          {visual.uncertain ? (
            <Badge tone="warn" title="Some values in this figure could not be read reliably, so they are not quoted.">
              Partly unread
            </Badge>
          ) : null}
          {ref ? <SourceRefButton refValue={ref} onNavigate={onNavigate} /> : null}
        </div>
      </figcaption>

      <p className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--ink-2)]">{visual.description}</p>

      {visual.axes?.x || visual.axes?.y ? (
        <p className="mt-1 text-[11px] text-[var(--ink-3)]">
          {visual.axes?.x ? `x: ${visual.axes.x}` : ''}
          {visual.axes?.x && visual.axes?.y ? ' · ' : ''}
          {visual.axes?.y ? `y: ${visual.axes.y}` : ''}
          {visual.units ? ` · units: ${visual.units}` : ''}
        </p>
      ) : null}

      {visual.values?.length ? (
        <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
          {visual.values.map((value, index) => (
            <div key={index} className="flex justify-between gap-2 text-[12px]">
              <dt className="truncate text-[var(--ink-3)]">{value.label}</dt>
              <dd className={cx('tabular-nums', value.uncertain ? 'text-[var(--warn)]' : 'text-[var(--ink)]')}>
                {value.uncertain ? 'not readable' : value.value ?? value.text}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      {visual.trends?.length ? (
        <ul className="mt-2 space-y-0.5">
          {visual.trends.map((trend, index) => (
            <li key={index} className="text-[12px] text-[var(--ink-2)]">— {trend}</li>
          ))}
        </ul>
      ) : null}
    </figure>
  );
}

/* --------------------------------------------------------------- tutor */

const TOOL_LABEL: Record<AgentStep['tool'], string> = {
  search_chunks: 'Searched',
  fetch_page: 'Read page',
  fetch_transcript: 'Read transcript',
};

const SKIP_LABEL: Record<NonNullable<AgentStep['skipped']>, string> = {
  duplicate: 'skipped — same search already run',
  'budget-exhausted': 'skipped — no searches left',
  'invalid-arguments': 'skipped — malformed request',
};

/** Describes one step in the words of what it looked for. */
function stepSummary(step: AgentStep): string {
  if (step.tool === 'search_chunks') return `“${String(step.args.query ?? '')}”`;
  if (step.tool === 'fetch_page') return `page ${String(step.args.page ?? '?')}`;
  return `${String(step.args.startSec ?? 0)}–${String(step.args.endSec ?? 0)}s`;
}

/**
 * How the tutor found its answer.
 *
 * Collapsed by default: the answer is the point, and the search is what you
 * open when you want to know why the answer says what it does — or why it says
 * the material does not cover something.
 */
function SearchTrace({ steps }: { steps: AgentStep[] }) {
  const ran = steps.filter((s) => !s.skipped);
  const found = new Set(ran.flatMap((s) => s.chunkIds)).size;

  return (
    <details className="mt-2.5 border-t border-[var(--line)] pt-2">
      <summary className="cursor-pointer text-[11px] font-medium text-[var(--ink-3)] hover:text-[var(--ink-2)]">
        How this was searched · {ran.length} {ran.length === 1 ? 'step' : 'steps'}, {found} passage
        {found === 1 ? '' : 's'}
      </summary>
      <ol className="mt-1.5 space-y-1">
        {steps.map((step) => (
          <li key={step.step} className="flex gap-2 text-[11px] text-[var(--ink-3)]">
            <span className="tabular-nums text-[var(--ink-4)]">{step.step}.</span>
            <span className={cx('flex-1', step.skipped ? 'opacity-60' : '')}>
              <span className="font-medium text-[var(--ink-2)]">{TOOL_LABEL[step.tool]}</span>{' '}
              {stepSummary(step)}
              {step.skipped
                ? ` — ${SKIP_LABEL[step.skipped]}`
                : ` — ${step.returned} passage${step.returned === 1 ? '' : 's'}`}
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}

export function TutorPanel({
  courseId, lectureId, onNavigate, compact,
}: { courseId: string; lectureId?: string; onNavigate?: RefNavigator; compact?: boolean }) {
  const ask = useAskTutor();
  const { data: suggestions } = useSuggestions(lectureId);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [messages, setMessages] = useState<TutorMessage[]>([]);
  const [input, setInput] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages.length, ask.isPending]);

  const send = (text: string) => {
    if (!text.trim() || ask.isPending) return;
    const optimistic: TutorMessage = {
      messageId: `local-${Date.now()}`, conversationId: conversationId ?? 'local',
      role: 'user', content: text, language: 'en', createdAt: new Date().toISOString(),
    };
    setMessages((current) => [...current, optimistic]);
    setInput('');

    ask.mutate(
      { courseId, lectureId, conversationId, message: text },
      {
        onSuccess: (result) => {
          setConversationId(result.conversationId);
          setMessages((current) => [...current, result.answer]);
        },
        onError: (error) => {
          setMessages((current) => [...current, {
            messageId: `err-${Date.now()}`, conversationId: conversationId ?? 'local',
            role: 'assistant', content: `That question could not be answered: ${(error as Error).message}`,
            language: 'en', createdAt: new Date().toISOString(),
          }]);
        },
      },
    );
  };

  return (
    <div className={cx('flex flex-col', compact ? 'h-[420px]' : 'h-full min-h-[420px]')}>
      <div className="scroll-panel flex-1 space-y-3 px-1">
        {messages.length === 0 ? (
          <div className="py-6">
            <p className="text-[13px] text-[var(--ink-2)]">
              Ask about this material. Answers come only from the lectures you can access, and every claim carries a
              reference you can follow.
            </p>
            {suggestions?.length ? (
              <ul className="mt-3 space-y-1.5">
                {suggestions.map((suggestion) => (
                  <li key={suggestion}>
                    <button
                      type="button"
                      onClick={() => send(suggestion)}
                      className="w-full rounded-[var(--radius-control)] border border-[var(--line)] px-3 py-2 text-left text-[12.5px] text-[var(--ink-2)] transition-colors hover:border-[var(--primary)]/40 hover:bg-[var(--surface-2)]"
                    >
                      {suggestion}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {messages.map((message) => (
          <div
            key={message.messageId}
            className={cx('animate-rise', message.role === 'user' ? 'flex justify-end' : '')}
          >
            {message.role === 'user' ? (
              <p className="max-w-[85%] rounded-[var(--radius-card)] bg-[var(--primary)] px-3.5 py-2 text-[13px] text-[var(--primary-ink)]">
                {message.content}
              </p>
            ) : (
              <div className="rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-2)] px-3.5 py-3">
                {message.insufficientEvidence ? (
                  <div className="mb-2"><Badge tone="warn">Not covered by your material</Badge></div>
                ) : null}
                <Markdown className="text-[13px]">{message.content}</Markdown>

                {message.citations?.length ? (
                  <div className="mt-2.5 border-t border-[var(--line)] pt-2">
                    <p className="mb-1.5 text-[11px] font-medium text-[var(--ink-3)]">Sources</p>
                    <div className="flex flex-wrap gap-1.5">
                      {message.citations.map((citation) => (
                        <SourceRefButton
                          key={citation.chunkId}
                          refValue={{
                            lectureId: citation.lectureId,
                            type: citation.page !== undefined ? 'page' : 'timestamp',
                            page: citation.page,
                            timeSec: citation.timeStartSec,
                          }}
                          onNavigate={onNavigate}
                          label={
                            citation.page !== undefined
                              ? `${citation.sourceType} · page ${citation.page}`
                              : `${citation.sourceType} · ${formatTimestamp(citation.timeStartSec ?? 0)}`
                          }
                        />
                      ))}
                    </div>
                  </div>
                ) : null}

                {message.steps?.length ? <SearchTrace steps={message.steps} /> : null}

                {message.origin?.mode === 'demo' ? (
                  <div className="mt-2">
                    <SimulatedBadge
                      what="Demo answer"
                      title="Composed locally from your lecture text by the demo generator. No language model was called."
                    />
                  </div>
                ) : null}
              </div>
            )}
          </div>
        ))}

        {ask.isPending ? (
          <div className="flex items-center gap-2 px-1 py-2 text-[12px] text-[var(--ink-3)]">
            <Spinner size={14} /> Looking through your material…
          </div>
        ) : null}

        <div ref={endRef} />
      </div>

      <form
        onSubmit={(event) => { event.preventDefault(); send(input); }}
        className="mt-3 flex gap-2 border-t border-[var(--line)] pt-3"
      >
        <Input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="Ask about this lecture…"
          aria-label="Ask the tutor"
          className="flex-1"
        />
        <Button type="submit" variant="primary" disabled={!input.trim() || ask.isPending}>Ask</Button>
      </form>
    </div>
  );
}

/* -------------------------------------------------------- quiz summary */

export function QuizPanel({ lectureId, quizId, questionCount }: {
  lectureId: string; quizId?: string; questionCount?: number;
}) {
  const { data: attempts } = useAttempts(lectureId);
  const submitted = (attempts ?? []).filter((a) => a.submittedAt);

  if (!quizId) {
    return (
      <EmptyState
        title="No quiz yet"
        description="A quiz is generated once the notes exist. Every question is validated before publishing, so a lecture that produced none will say so."
      />
    );
  }

  return (
    <div className="space-y-4">
      <Card className="p-5">
        <h3 className="text-[15px] font-semibold text-[var(--ink)]">Check what you have learned</h3>
        <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--ink-3)]">
          {questionCount} question{questionCount === 1 ? '' : 's'}, graded on the server. Practice attempts are
          unlimited and never count toward a staked commitment.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link href={`/lectures/${lectureId}/quiz?mode=practice`}>
            <Button variant="primary">Start practice quiz</Button>
          </Link>
          <Link href={`/lectures/${lectureId}/quiz?mode=qualifying`}>
            <Button variant="secondary">Qualifying attempt</Button>
          </Link>
        </div>
      </Card>

      {submitted.length ? (
        <Card>
          <div className="px-5 pt-4 pb-2">
            <h3 className="text-[13px] font-semibold text-[var(--ink)]">Your attempts</h3>
          </div>
          <ul className="divide-y divide-[var(--line)]">
            {submitted.map((attempt) => {
              const pct = attempt.maxScore ? Math.round(((attempt.score ?? 0) / attempt.maxScore) * 1000) / 10 : 0;
              return (
                <li key={attempt.attemptId}>
                  <Link href={`/attempts/${attempt.attemptId}`} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-[var(--surface-2)]">
                    <div className="min-w-0">
                      <p className="text-[13px] font-medium text-[var(--ink)]">{pct}%</p>
                      <p className="text-[11px] text-[var(--ink-3)]">
                        {attempt.mode === 'qualifying' ? 'Qualifying' : 'Practice'} · {relativeTime(attempt.submittedAt)}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-1.5">
                      {attempt.flagged ? <Badge tone="warn">Flagged for review</Badge> : null}
                      {attempt.responses.some((r) => r.needsReview) ? <Badge tone="neutral">Awaiting marking</Badge> : null}
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}

/* --------------------------------------------------------- discussion */

export function DiscussionPanel({ lectureId, clarifications }: {
  lectureId: string; clarifications?: Clarification[];
}) {
  const { data: explanations, isLoading } = usePeerExplanations(lectureId);

  if (isLoading) return <LoadingPanel label="Loading explanations" />;

  return (
    <div className="space-y-4">
      {clarifications?.length ? (
        <section className="space-y-2">
          <h3 className="text-[13px] font-semibold text-[var(--ink)]">Pinned clarifications</h3>
          {clarifications.map((clarification) => (
            <Callout key={clarification.clarificationId} tone="primary">
              <p>{clarification.body}</p>
              <p className="mt-1 text-[11px] text-[var(--ink-3)]">
                Published by an instructor {relativeTime(clarification.publishedAt)}
              </p>
            </Callout>
          ))}
        </section>
      ) : null}

      <section className="space-y-2">
        <h3 className="text-[13px] font-semibold text-[var(--ink)]">Peer explanations</h3>
        {!explanations?.length ? (
          <EmptyState
            title="No explanations yet"
            description="After a strong quiz result you will be invited to record a short explanation. Instructors review each one before it appears here."
          />
        ) : (
          <ul className="space-y-3">
            {explanations.map((explanation) => (
              <Card as="li" key={explanation.explanationId} className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-[13px] font-medium text-[var(--ink)]">{explanation.topic}</p>
                    <p className="text-[11px] text-[var(--ink-3)]">
                      {explanation.author ?? 'A learner'}
                      {explanation.durationSec ? ` · ${formatTimestamp(explanation.durationSec)}` : ''}
                    </p>
                  </div>
                  {explanation.status === 'approved'
                    ? <Badge tone="accent">Approved</Badge>
                    : explanation.status === 'pending'
                      ? <Badge tone="warn">Awaiting review</Badge>
                      : <Badge tone="danger">Not approved</Badge>}
                </div>
                {explanation.transcript ? (
                  <p className="mt-2 text-[12.5px] leading-relaxed text-[var(--ink-2)]">{explanation.transcript}</p>
                ) : null}
                {explanation.status === 'approved' ? (
                  <p className="mt-2 text-[11px] text-[var(--ink-3)]">
                    {explanation.helpfulVotes} learner{explanation.helpfulVotes === 1 ? '' : 's'} found this helpful
                  </p>
                ) : null}
              </Card>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/* --------------------------------------------------------- processing */

export function ProcessingPanel({
  job, onRetry, retrying, canRetry,
}: { job?: ProcessingJob; onRetry?: (stage: string) => void; retrying?: boolean; canRetry?: boolean }) {
  if (!job) return null;

  const failed = job.stages.find((s) => s.status === 'failed');

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[15px] font-semibold text-[var(--ink)]">Processing</h3>
        <Badge tone={job.overallStatus === 'ready' ? 'accent' : job.overallStatus === 'failed' ? 'danger' : job.overallStatus === 'partially_ready' ? 'warn' : 'neutral'}>
          {stageLabel(job.overallStatus)}
        </Badge>
      </div>

      <ol className="mt-4 space-y-1.5">
        {job.stages.map((stage) => (
          <li key={stage.stage} className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className={cx(
                'flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold',
                stage.status === 'succeeded' ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : stage.status === 'failed' ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                    : stage.status === 'running' ? 'bg-[var(--primary-soft)] text-[var(--primary)]'
                      : 'bg-[var(--surface-3)] text-[var(--ink-3)]',
              )}
            >
              {stage.status === 'succeeded' ? '✓' : stage.status === 'failed' ? '!' : stage.status === 'running' ? '•' : ''}
            </span>
            <span className="flex-1 text-[12.5px] text-[var(--ink-2)]">{stageLabel(stage.stage)}</span>
            {stage.status === 'running' ? <Spinner size={13} /> : null}
            {stage.attempts > 1 ? (
              <span className="text-[11px] text-[var(--ink-3)]">{stage.attempts} attempts</span>
            ) : null}
            {stage.status === 'failed' && canRetry && onRetry && stage.retryable !== false ? (
              <Button size="sm" variant="ghost" loading={retrying} onClick={() => onRetry(stage.stage)}>Retry</Button>
            ) : null}
          </li>
        ))}
      </ol>

      {failed ? (
        <Callout tone={job.overallStatus === 'partially_ready' ? 'warn' : 'danger'} title={`${stageLabel(failed.stage)} did not finish`}>
          <p>{failed.error}</p>
          {failed.retryable === false ? (
            <p className="mt-1 text-[var(--ink-3)]">
              Retrying will not help on its own — this needs a change of input or configuration.
            </p>
          ) : null}
          {job.overallStatus === 'partially_ready' ? (
            <p className="mt-1 text-[var(--ink-3)]">
              Everything that did finish is available. Retrying one stage does not redo the earlier ones.
            </p>
          ) : null}
        </Callout>
      ) : null}

      <p className="mt-3 text-[11px] text-[var(--ink-3)]">Last updated {formatDateTime(job.updatedAt)}</p>
    </Card>
  );
}
