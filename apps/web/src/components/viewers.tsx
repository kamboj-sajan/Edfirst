'use client';

/**
 * Source viewers.
 *
 * Both expose an imperative "go to here" handle, because that is what makes a
 * citation useful: selecting a reference in the notes, the tutor or a quiz
 * explanation moves the source to exactly that page or timestamp.
 */
import {
  forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef,
  useState,
} from 'react';
import { api } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import { Button, Callout, Spinner, cx } from './ui';
import { EngagementHeatmap, type HeatmapCell } from './charts';

export interface SourceHandle {
  goToPage: (page: number) => void;
  goToTime: (seconds: number) => void;
}

/* ----------------------------------------------------------- PDF view */

/**
 * Renders a PDF with pdf.js.
 *
 * If the worker or the library cannot load, it falls back to the browser's own
 * viewer rather than showing nothing — page navigation still works through the
 * `#page=` fragment.
 */
export const PdfViewer = forwardRef<SourceHandle, {
  url: string;
  pageCount?: number;
  onPageView?: (page: number) => void;
  highlightPage?: number;
}>(function PdfViewer({ url, pageCount, onPageView, highlightPage }, ref) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const docRef = useRef<{ numPages: number; getPage: (n: number) => Promise<unknown> } | null>(null);
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null);

  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(pageCount ?? 0);
  const [zoom, setZoom] = useState(1);
  const [state, setState] = useState<'loading' | 'ready' | 'fallback'>('loading');
  const [renderError, setRenderError] = useState<string | undefined>();

  useImperativeHandle(ref, () => ({
    goToPage: (target: number) => setPage(Math.max(1, Math.min(pages || target, target))),
    goToTime: () => { /* not applicable to a document */ },
  }), [pages]);

  // Load the document once.
  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        // The legacy build is transpiled and polyfilled for browsers that do
        // not yet have the newest JavaScript built-ins the default build calls.
        const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
        const task = pdfjs.getDocument({ url, withCredentials: false });
        const doc = await task.promise;
        if (cancelled) return;
        docRef.current = doc as unknown as { numPages: number; getPage: (n: number) => Promise<unknown> };
        setPages(doc.numPages);
        setState('ready');
      } catch {
        // pdf.js could not start; the browser viewer still can.
        if (!cancelled) setState('fallback');
      }
    })();

    return () => { cancelled = true; };
  }, [url]);

  // Render the current page.
  useEffect(() => {
    if (state !== 'ready' || !docRef.current) return;
    let cancelled = false;

    (async () => {
      try {
        const pdfPage = await docRef.current!.getPage(page) as {
          getViewport: (o: { scale: number }) => { width: number; height: number };
          render: (o: Record<string, unknown>) => { promise: Promise<void>; cancel: () => void };
        };
        if (cancelled) return;

        const canvas = canvasRef.current;
        if (!canvas) return;

        // Render at device resolution and scale back down with CSS, so the page
        // is sharp on a high-density display.
        const available = containerRef.current?.clientWidth ?? 800;
        const base = pdfPage.getViewport({ scale: 1 });
        const cssScale = ((available - 24) / base.width) * zoom;
        const outputScale = window.devicePixelRatio || 1;
        const viewport = pdfPage.getViewport({ scale: cssScale * outputScale });

        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${Math.floor(viewport.width / outputScale)}px`;
        canvas.style.height = `${Math.floor(viewport.height / outputScale)}px`;

        renderTaskRef.current?.cancel();
        // pdf.js sizes and clears the canvas itself when given `canvas`.
        const task = pdfPage.render({ canvas, viewport });
        renderTaskRef.current = task;
        await task.promise;
        if (!cancelled) setRenderError(undefined);
      } catch (error) {
        // Cancelling is normal when pages change quickly; anything else is a
        // real failure and the reader should be told rather than shown a blank.
        const name = (error as { name?: string }).name;
        if (name === 'RenderingCancelledException' || cancelled) return;
        setRenderError((error as Error).message || 'This page could not be drawn.');
      }
    })();

    return () => { cancelled = true; };
  }, [page, zoom, state]);

  // Report the page as viewed, once it has been on screen long enough to read.
  useEffect(() => {
    if (!onPageView) return;
    const timer = setTimeout(() => onPageView(page), 4000);
    return () => clearTimeout(timer);
  }, [page, onPageView]);

  const total = pages || pageCount || 1;

  if (state === 'fallback') {
    return (
      <div className="flex h-full flex-col">
        <Callout tone="neutral">
          Showing this document in your browser’s built-in viewer.
        </Callout>
        <iframe
          title="Lecture document"
          src={`${url}#page=${page}`}
          className="mt-3 h-full w-full flex-1 rounded-[var(--radius-card)] border border-[var(--line)]"
        />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] pb-2">
        <Button size="sm" variant="ghost" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1}>
          ← Previous
        </Button>
        <label className="flex items-center gap-1.5 text-[12px] text-[var(--ink-3)]">
          Page
          <input
            type="number"
            min={1}
            max={total}
            value={page}
            onChange={(event) => {
              const next = Number(event.target.value);
              if (Number.isFinite(next)) setPage(Math.max(1, Math.min(total, next)));
            }}
            className="w-14 rounded-md border border-[var(--line-strong)] bg-[var(--surface)] px-1.5 py-1 text-center text-[12px] tabular-nums"
            aria-label="Page number"
          />
          <span className="tabular-nums">of {total}</span>
        </label>
        <Button size="sm" variant="ghost" onClick={() => setPage((p) => Math.min(total, p + 1))} disabled={page >= total}>
          Next →
        </Button>

        <div className="ml-auto flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => setZoom((z) => Math.max(0.5, z - 0.2))} aria-label="Zoom out">−</Button>
          <span className="w-12 text-center text-[11px] tabular-nums text-[var(--ink-3)]">{Math.round(zoom * 100)}%</span>
          <Button size="sm" variant="ghost" onClick={() => setZoom((z) => Math.min(2.5, z + 0.2))} aria-label="Zoom in">+</Button>
        </div>
      </div>

      <div ref={containerRef} className="scroll-panel flex-1 bg-[var(--surface-inset)] p-3">
        {state === 'loading' ? (
          <div className="flex h-40 items-center justify-center"><Spinner label="Opening document" /></div>
        ) : null}
        {renderError ? (
          <Callout tone="warn" title="This page could not be drawn">
            <p>{renderError}</p>
            <Button size="sm" variant="secondary" className="mt-2" onClick={() => setState('fallback')}>
              Open in the browser viewer
            </Button>
          </Callout>
        ) : null}
        <div className={cx('mx-auto w-fit', highlightPage === page && 'ring-2 ring-[var(--primary)] ring-offset-2 ring-offset-[var(--surface-inset)]')}>
          <canvas ref={canvasRef} className="rounded-md bg-white shadow-[var(--shadow-card)]" />
        </div>
      </div>
    </div>
  );
});

/* --------------------------------------------------------- video view */

interface PendingEvent {
  type: 'play' | 'pause' | 'seek_backward' | 'seek_forward' | 'rate_change' | 'ended';
  positionSec: number;
  fromSec?: number;
  rate?: number;
  at: string;
}

/**
 * Video player with timestamp navigation and engagement reporting.
 *
 * Playback events are buffered and posted in batches rather than one request
 * per event, and watched time is accumulated from distinct seconds so that
 * seeking back and forth cannot inflate progress.
 */
export const VideoPlayer = forwardRef<SourceHandle, {
  url: string;
  lectureId: string;
  durationHint?: number;
  heatmap?: { cells: HeatmapCell[]; durationSec: number; computedAt?: string } | null;
  showHeatmap?: boolean;
  onWatched?: (deltaSec: number) => void;
  batchSize?: number;
  flushMs?: number;
}>(function VideoPlayer(
  { url, lectureId, durationHint, heatmap, showHeatmap, onWatched, batchSize = 25, flushMs = 10000 },
  ref,
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const queue = useRef<PendingEvent[]>([]);
  const watchedSeconds = useRef<Set<number>>(new Set());
  const reportedSeconds = useRef(0);
  const lastPosition = useRef(0);

  const [duration, setDuration] = useState(durationHint ?? 0);
  const [current, setCurrent] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);

  useImperativeHandle(ref, () => ({
    goToPage: () => { /* not applicable to a video */ },
    goToTime: (seconds: number) => {
      const video = videoRef.current;
      if (!video) return;
      video.currentTime = Math.max(0, seconds);
      void video.play().catch(() => { /* autoplay may be blocked; the seek still happened */ });
    },
  }), []);

  const flush = useCallback(async () => {
    if (!queue.current.length) return;
    const events = queue.current.splice(0, queue.current.length);
    try {
      await api.post('/v1/progress/engagement', { lectureId, events });
    } catch {
      // Analytics must never interrupt study. The batch is dropped.
    }
  }, [lectureId]);

  const record = useCallback((event: PendingEvent) => {
    queue.current.push(event);
    if (queue.current.length >= batchSize) void flush();
  }, [batchSize, flush]);

  useEffect(() => {
    const timer = setInterval(() => { void flush(); }, flushMs);
    const onHide = () => { void flush(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onHide);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onHide);
      void flush();
    };
  }, [flush, flushMs]);

  // Report newly watched whole seconds, not elapsed wall-clock time.
  useEffect(() => {
    if (!onWatched) return;
    const timer = setInterval(() => {
      const distinct = watchedSeconds.current.size;
      if (distinct > reportedSeconds.current) {
        const delta = distinct - reportedSeconds.current;
        reportedSeconds.current = distinct;
        onWatched(delta);
      }
    }, 15000);
    return () => clearInterval(timer);
  }, [onWatched]);

  const now = () => new Date().toISOString();

  const onTimeUpdate = () => {
    const video = videoRef.current;
    if (!video) return;
    setCurrent(video.currentTime);
    if (!video.paused) watchedSeconds.current.add(Math.floor(video.currentTime));
    lastPosition.current = video.currentTime;
  };

  const onSeeked = () => {
    const video = videoRef.current;
    if (!video) return;
    const from = lastPosition.current;
    const to = video.currentTime;
    if (Math.abs(to - from) < 1.5) return;
    record({
      type: to < from ? 'seek_backward' : 'seek_forward',
      positionSec: Math.round(to),
      fromSec: Math.round(from),
      at: now(),
    });
  };

  const cells = heatmap?.cells ?? [];

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="relative overflow-hidden rounded-[var(--radius-card)] bg-black">
        <video
          ref={videoRef}
          src={url}
          controls
          preload="metadata"
          className="aspect-video w-full"
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || durationHint || 0)}
          onPlay={() => { setPlaying(true); record({ type: 'play', positionSec: Math.round(current), at: now() }); }}
          onPause={() => { setPlaying(false); record({ type: 'pause', positionSec: Math.round(current), at: now() }); }}
          onEnded={() => record({ type: 'ended', positionSec: Math.round(duration), at: now() })}
          onSeeked={onSeeked}
          onTimeUpdate={onTimeUpdate}
          onRateChange={(e) => {
            setRate(e.currentTarget.playbackRate);
            record({ type: 'rate_change', positionSec: Math.round(current), rate: e.currentTarget.playbackRate, at: now() });
          }}
        >
          <track kind="captions" />
        </video>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-[12px] text-[var(--ink-3)]">
        <span className="tabular-nums">{formatTimestamp(current)} / {formatTimestamp(duration)}</span>
        <label className="flex items-center gap-1.5">
          Speed
          <select
            value={rate}
            onChange={(event) => {
              const video = videoRef.current;
              if (video) video.playbackRate = Number(event.target.value);
            }}
            className="rounded-md border border-[var(--line-strong)] bg-[var(--surface)] px-1.5 py-1 text-[12px]"
            aria-label="Playback speed"
          >
            {[0.75, 1, 1.25, 1.5, 2].map((value) => (
              <option key={value} value={value}>{value}×</option>
            ))}
          </select>
        </label>
        <span aria-live="polite" className="sr-only">{playing ? 'Playing' : 'Paused'}</span>
      </div>

      {showHeatmap && cells.length ? (
        <div className="card px-4 py-3">
          <EngagementHeatmap
            cells={cells}
            durationSec={heatmap?.durationSec ?? duration}
            computedAt={heatmap?.computedAt}
            subtitle="Visible to instructors. Selecting a segment jumps the video there."
            onSeek={(seconds) => {
              const video = videoRef.current;
              if (video) video.currentTime = seconds;
            }}
          />
        </div>
      ) : null}
    </div>
  );
});

/* ---------------------------------------------------------- text view */

export function TextLectureViewer({ url }: { url: string }) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(url)
      .then((response) => (response.ok ? response.text() : Promise.reject(new Error('unavailable'))))
      .then((value) => { if (!cancelled) setText(value); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [url]);

  if (failed) return <Callout tone="warn">The source text could not be loaded.</Callout>;
  if (text === null) return <div className="flex justify-center py-10"><Spinner label="Loading lesson" /></div>;

  return (
    <div className="scroll-panel h-full rounded-[var(--radius-card)] bg-[var(--surface-inset)] p-5">
      <article className="prose-notes mx-auto max-w-2xl whitespace-pre-wrap text-[14px] text-[var(--ink-2)]">
        {text}
      </article>
    </div>
  );
}

/** Renders the markdown-ish subset the generated notes and tutor answers use. */
export function Markdown({ children, className }: { children: string; className?: string }) {
  const html = useMemo(() => renderMarkdown(children), [children]);
  return <div className={cx('prose-notes', className)} dangerouslySetInnerHTML={{ __html: html }} />;
}

const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * A deliberately small markdown renderer.
 *
 * It covers exactly what the generated content uses — headings, bold, italics,
 * inline code, lists, tables and blockquotes — and escapes everything first, so
 * lecture content can never inject markup into the page.
 */
function renderMarkdown(source: string): string {
  const lines = escapeHtml(source).split('\n');
  const out: string[] = [];
  let listType: 'ul' | 'ol' | null = null;
  let inTable = false;

  const closeList = () => { if (listType) { out.push(`</${listType}>`); listType = null; } };
  const closeTable = () => { if (inTable) { out.push('</tbody></table>'); inTable = false; } };

  const inline = (text: string): string => text
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) { closeList(); closeTable(); continue; }

    const tableRow = trimmed.startsWith('|') && trimmed.endsWith('|');
    if (tableRow) {
      const cells = trimmed.slice(1, -1).split('|').map((c) => c.trim());
      const divider = cells.every((c) => /^:?-{2,}:?$/.test(c));
      if (divider) continue;
      if (!inTable) {
        closeList();
        out.push('<table><thead><tr>', ...cells.map((c) => `<th>${inline(c)}</th>`), '</tr></thead><tbody>');
        inTable = true;
        continue;
      }
      out.push('<tr>', ...cells.map((c) => `<td>${inline(c)}</td>`), '</tr>');
      continue;
    }
    closeTable();

    const heading = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      closeList();
      const level = Math.min(4, heading[1]!.length + 1);
      out.push(`<h${level}>${inline(heading[2]!)}</h${level}>`);
      continue;
    }

    const bullet = trimmed.match(/^[-*•]\s+(.*)$/);
    const numbered = trimmed.match(/^\d+[.)]\s+(.*)$/);
    if (bullet || numbered) {
      const wanted = bullet ? 'ul' : 'ol';
      if (listType !== wanted) { closeList(); out.push(`<${wanted}>`); listType = wanted; }
      out.push(`<li>${inline((bullet?.[1] ?? numbered?.[1])!)}</li>`);
      continue;
    }
    closeList();

    if (trimmed.startsWith('&gt;')) {
      out.push(`<blockquote>${inline(trimmed.replace(/^&gt;\s?/, ''))}</blockquote>`);
      continue;
    }

    out.push(`<p>${inline(trimmed)}</p>`);
  }

  closeList();
  closeTable();
  return out.join('');
}
