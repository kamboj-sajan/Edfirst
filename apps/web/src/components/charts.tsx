'use client';

/**
 * Charts.
 *
 * Hand-built SVG rather than a charting library, so every mark obeys the same
 * rules: thin marks, rounded data ends anchored to the baseline, a recessive
 * grid, text in ink tokens rather than series colours, a hover layer on every
 * plot, and a table view behind each one so the numbers are reachable without
 * relying on sight or colour.
 *
 * Series colours come from the validated `--series-*` tokens; magnitude uses
 * the single-hue `--seq-*` ramp. Charts here are single-series by design, so
 * colour never carries identity on its own.
 */
import { useId, useMemo, useState, type ReactNode } from 'react';
import { cx } from './ui';

/* --------------------------------------------------------------- shell */

function ChartFrame({
  title, subtitle, note, children, table, action,
}: {
  title: string; subtitle?: ReactNode; note?: ReactNode; children: ReactNode;
  table?: { headers: string[]; rows: (string | number)[][] }; action?: ReactNode;
}) {
  const [showTable, setShowTable] = useState(false);
  const tableId = useId();

  return (
    <figure className="m-0">
      <div className="mb-3 flex items-start justify-between gap-3">
        <figcaption className="min-w-0">
          <h3 className="text-[13px] font-semibold text-[var(--ink)]">{title}</h3>
          {subtitle ? <p className="mt-0.5 text-[12px] text-[var(--ink-3)]">{subtitle}</p> : null}
        </figcaption>
        <div className="flex shrink-0 items-center gap-2">
          {action}
          {table ? (
            <button
              type="button"
              onClick={() => setShowTable((v) => !v)}
              aria-expanded={showTable}
              aria-controls={tableId}
              className="rounded-md px-2 py-1 text-[11px] font-medium text-[var(--ink-3)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
            >
              {showTable ? 'Hide values' : 'View values'}
            </button>
          ) : null}
        </div>
      </div>

      {children}

      {note ? <p className="mt-2 text-[11px] leading-relaxed text-[var(--ink-3)]">{note}</p> : null}

      {table ? (
        <div id={tableId} hidden={!showTable} className="mt-3 overflow-x-auto">
          <table className="w-full text-[12px]">
            <thead>
              <tr>
                {table.headers.map((header) => (
                  <th key={header} className="border-b border-[var(--line)] px-2 py-1.5 text-left font-medium text-[var(--ink-2)]">
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j} className="border-b border-[var(--line)] px-2 py-1.5 tabular-nums text-[var(--ink-2)]">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </figure>
  );
}

function Tooltip({ x, y, width, children }: { x: number; y: number; width: number; children: ReactNode }) {
  // Keep the bubble inside the plot rather than letting it clip at the edge.
  const flip = x > width * 0.6;
  return (
    <div
      className="pointer-events-none absolute z-10 whitespace-nowrap rounded-md border border-[var(--line-strong)] bg-[var(--surface)] px-2.5 py-1.5 text-[11px] shadow-[var(--shadow-raised)]"
      style={{ left: flip ? undefined : x + 10, right: flip ? width - x + 10 : undefined, top: y }}
    >
      {children}
    </div>
  );
}

/* ---------------------------------------------------------- stat tile */

export function StatTile({
  label, value, unit, sublabel, tone = 'ink', icon, trend,
}: {
  label: string; value: string | number; unit?: string; sublabel?: ReactNode;
  tone?: 'ink' | 'accent' | 'primary' | 'warn'; icon?: ReactNode;
  trend?: { direction: 'up' | 'down' | 'flat'; label: string };
}) {
  const color = {
    ink: 'var(--ink)', accent: 'var(--accent)', primary: 'var(--primary)', warn: 'var(--warn)',
  }[tone];

  return (
    <div className="card px-4 py-3.5">
      <div className="flex items-center gap-2 text-[12px] font-medium text-[var(--ink-3)]">
        {icon ? <span aria-hidden="true">{icon}</span> : null}
        {label}
      </div>
      <div className="mt-1.5 flex items-baseline gap-1.5">
        <span className="text-2xl font-semibold tabular-nums leading-none" style={{ color }}>{value}</span>
        {unit ? <span className="text-[13px] text-[var(--ink-3)]">{unit}</span> : null}
        {trend ? (
          <span className="ml-auto text-[11px] text-[var(--ink-3)]">
            <span aria-hidden="true">{trend.direction === 'up' ? '↑' : trend.direction === 'down' ? '↓' : '→'}</span>{' '}
            {trend.label}
          </span>
        ) : null}
      </div>
      {sublabel ? <div className="mt-1 text-[11px] leading-relaxed text-[var(--ink-3)]">{sublabel}</div> : null}
    </div>
  );
}

/* --------------------------------------------------------- bar chart */

export interface BarDatum { label: string; value: number; caption?: string }

export function BarChart({
  data, title, subtitle, note, valueSuffix = '', height = 170, emphasiseMax,
}: {
  data: BarDatum[]; title: string; subtitle?: ReactNode; note?: ReactNode;
  valueSuffix?: string; height?: number; emphasiseMax?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.value));
  const plotHeight = height - 26;

  if (!data.length) {
    return (
      <ChartFrame title={title} subtitle={subtitle}>
        <p className="py-8 text-center text-[12px] text-[var(--ink-3)]">Nothing recorded yet.</p>
      </ChartFrame>
    );
  }

  return (
    <ChartFrame
      title={title}
      subtitle={subtitle}
      note={note}
      table={{ headers: ['Item', 'Value'], rows: data.map((d) => [d.label, `${d.value}${valueSuffix}`]) }}
    >
      <div className="relative" style={{ height }}>
        {/* Bars keep a sane width when there are only a few of them: one bar
            stretched across the whole plot reads as a block, not a bar. */}
        <div
          className="flex h-full items-end gap-[3px]"
          style={{ maxWidth: data.length < 8 ? `${data.length * 56}px` : undefined }}
          role="img"
          aria-label={`${title}. ${data.length} values.`}
        >
          {data.map((datum, index) => {
            const barHeight = Math.max(2, (datum.value / max) * plotHeight);
            const isMax = emphasiseMax && datum.value === max;
            return (
              <div
                key={`${datum.label}-${index}`}
                className="group relative flex min-w-0 flex-1 flex-col items-center justify-end"
                onMouseEnter={() => setHover(index)}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(index)}
                onBlur={() => setHover(null)}
                tabIndex={0}
                aria-label={`${datum.label}: ${datum.value}${valueSuffix}`}
              >
                <div
                  className="w-full rounded-t-[4px] transition-opacity"
                  style={{
                    height: barHeight,
                    background: isMax ? 'var(--series-1)' : 'var(--series-1)',
                    opacity: hover === null || hover === index ? 1 : 0.45,
                  }}
                />
                <span className="mt-1.5 w-full truncate text-center text-[10px] text-[var(--ink-3)]">
                  {datum.label}
                </span>
              </div>
            );
          })}
        </div>

        {hover !== null && data[hover] ? (
          <Tooltip x={((hover + 0.5) / data.length) * 100} y={4} width={100}>
            <span className="font-medium text-[var(--ink)]">{data[hover]!.label}</span>
            <span className="ml-2 tabular-nums text-[var(--ink-2)]">{data[hover]!.value}{valueSuffix}</span>
            {data[hover]!.caption ? (
              <span className="block text-[var(--ink-3)]">{data[hover]!.caption}</span>
            ) : null}
          </Tooltip>
        ) : null}
      </div>
    </ChartFrame>
  );
}

/* ----------------------------------------------- horizontal ranked bar */

export function RankedBars({
  data, title, subtitle, note, valueSuffix = '%', max = 100, tone = 'series-1',
}: {
  data: { label: string; value: number; caption?: ReactNode; href?: string }[];
  title: string; subtitle?: ReactNode; note?: ReactNode;
  valueSuffix?: string; max?: number; tone?: 'series-1' | 'series-3';
}) {
  if (!data.length) {
    return (
      <ChartFrame title={title} subtitle={subtitle}>
        <p className="py-8 text-center text-[12px] text-[var(--ink-3)]">Nothing recorded yet.</p>
      </ChartFrame>
    );
  }

  return (
    <ChartFrame
      title={title}
      subtitle={subtitle}
      note={note}
      table={{ headers: ['Item', 'Value'], rows: data.map((d) => [d.label, `${d.value}${valueSuffix}`]) }}
    >
      <ul className="space-y-2.5">
        {data.map((datum, index) => (
          <li key={`${datum.label}-${index}`} className="space-y-1">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--ink-2)]" title={datum.label}>
                {datum.label}
              </span>
              {/* A direct label on every row: identity is never colour alone. */}
              <span className="shrink-0 text-[12px] font-semibold tabular-nums text-[var(--ink)]">
                {datum.value}{valueSuffix}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]">
              <div
                className="h-full rounded-full transition-[width] duration-500"
                style={{
                  width: `${Math.min(100, (datum.value / max) * 100)}%`,
                  background: `var(--${tone})`,
                }}
              />
            </div>
            {datum.caption ? <p className="text-[11px] text-[var(--ink-3)]">{datum.caption}</p> : null}
          </li>
        ))}
      </ul>
    </ChartFrame>
  );
}

/* -------------------------------------------------------- line chart */

export function LineChart({
  data, title, subtitle, note, valueSuffix = '', height = 170, yMax,
}: {
  data: { label: string; value: number }[];
  title: string; subtitle?: ReactNode; note?: ReactNode;
  valueSuffix?: string; height?: number; yMax?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const width = 560;
  const pad = { left: 6, right: 6, top: 10, bottom: 22 };

  const max = yMax ?? Math.max(1, ...data.map((d) => d.value));
  const points = useMemo(
    () => data.map((datum, index) => ({
      ...datum,
      x: pad.left + (index / Math.max(1, data.length - 1)) * (width - pad.left - pad.right),
      y: pad.top + (1 - datum.value / max) * (height - pad.top - pad.bottom),
    })),
    [data, max, height, pad.left, pad.right, pad.top, pad.bottom],
  );

  if (data.length < 2) {
    return (
      <ChartFrame title={title} subtitle={subtitle}>
        <p className="py-8 text-center text-[12px] text-[var(--ink-3)]">
          {data.length === 1 ? 'One data point so far — a trend needs at least two.' : 'Nothing recorded yet.'}
        </p>
      </ChartFrame>
    );
  }

  const path = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  return (
    <ChartFrame
      title={title}
      subtitle={subtitle}
      note={note}
      table={{ headers: ['Point', 'Value'], rows: data.map((d) => [d.label, `${d.value}${valueSuffix}`]) }}
    >
      <div className="relative">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full"
          style={{ height }}
          role="img"
          aria-label={`${title}. ${data.length} points, from ${data[0]!.value} to ${data[data.length - 1]!.value}.`}
          onMouseLeave={() => setHover(null)}
        >
          {[0, 0.5, 1].map((fraction) => {
            const y = pad.top + fraction * (height - pad.top - pad.bottom);
            return (
              <line
                key={fraction}
                x1={pad.left} x2={width - pad.right} y1={y} y2={y}
                stroke="var(--grid)" strokeWidth="1"
              />
            );
          })}

          <path d={path} fill="none" stroke="var(--series-1)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />

          {points.map((point, index) => (
            <g key={index}>
              {/* A generous invisible target, so hovering does not require precision. */}
              <rect
                x={point.x - (width / data.length) / 2}
                y={0}
                width={width / data.length}
                height={height - pad.bottom}
                fill="transparent"
                onMouseEnter={() => setHover(index)}
              />
              {hover === index ? (
                <>
                  <line
                    x1={point.x} x2={point.x} y1={pad.top} y2={height - pad.bottom}
                    stroke="var(--axis)" strokeWidth="1" strokeDasharray="3 3"
                  />
                  <circle cx={point.x} cy={point.y} r="5" fill="var(--series-1)" stroke="var(--chart-surface)" strokeWidth="2" />
                </>
              ) : null}
            </g>
          ))}

          <text x={pad.left} y={height - 6} fontSize="10" fill="var(--ink-3)">{data[0]!.label}</text>
          <text x={width - pad.right} y={height - 6} fontSize="10" fill="var(--ink-3)" textAnchor="end">
            {data[data.length - 1]!.label}
          </text>
        </svg>

        {hover !== null && points[hover] ? (
          <Tooltip x={(points[hover]!.x / width) * 100} y={points[hover]!.y} width={100}>
            <span className="font-medium text-[var(--ink)]">{points[hover]!.label}</span>
            <span className="ml-2 tabular-nums text-[var(--ink-2)]">{points[hover]!.value}{valueSuffix}</span>
          </Tooltip>
        ) : null}
      </div>
    </ChartFrame>
  );
}

/* --------------------------------------------------- engagement heatmap */

export interface HeatmapCell {
  startSec: number; endSec: number; intensity: number;
  rewinds: number; pauses: number; plays: number; distinctStudents: number;
}

const rampStep = (intensity: number): string => {
  // Six steps of one hue, light to dark. Magnitude, so never a rainbow.
  if (intensity <= 0) return 'var(--seq-0)';
  if (intensity < 0.2) return 'var(--seq-1)';
  if (intensity < 0.4) return 'var(--seq-2)';
  if (intensity < 0.6) return 'var(--seq-3)';
  if (intensity < 0.8) return 'var(--seq-4)';
  if (intensity < 0.95) return 'var(--seq-5)';
  return 'var(--seq-6)';
};

const clock = (seconds: number): string => {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
};

/**
 * The engagement heatmap.
 *
 * Reads as a strip along the video's own timeline, so an instructor sees
 * *where* in the lecture attention concentrates. Presented as "revisited
 * most", never as a judgement about individual students.
 */
export function EngagementHeatmap({
  cells, durationSec, title = 'Where students revisit this video',
  subtitle, onSeek, computedAt, compact,
}: {
  cells: HeatmapCell[]; durationSec: number; title?: string; subtitle?: ReactNode;
  onSeek?: (seconds: number) => void; computedAt?: string; compact?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const total = cells.reduce((sum, c) => sum + c.rewinds + c.pauses, 0);

  if (!cells.length || durationSec <= 0) {
    return (
      <ChartFrame title={title} subtitle={subtitle}>
        <p className="py-6 text-center text-[12px] text-[var(--ink-3)]">
          No engagement has been recorded for this lecture yet.
        </p>
      </ChartFrame>
    );
  }

  const strip = (
    <div className="relative">
      <div
        className="flex h-9 w-full gap-px overflow-hidden rounded-md"
        role="img"
        aria-label={`Engagement across ${clock(durationSec)} of video, in ${cells.length} segments. ${total} pauses and rewinds recorded.`}
      >
        {cells.map((cell, index) => {
          const Element = onSeek ? 'button' : 'div';
          return (
            <Element
              key={index}
              {...(onSeek
                ? { type: 'button' as const, onClick: () => onSeek(cell.startSec), 'aria-label': `Jump to ${clock(cell.startSec)}` }
                : {})}
              className={cx('h-full min-w-0 flex-1 transition-opacity', onSeek && 'cursor-pointer hover:opacity-80')}
              style={{
                background: rampStep(cell.intensity),
                opacity: hover === null || hover === index ? 1 : 0.55,
              }}
              onMouseEnter={() => setHover(index)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(index)}
              onBlur={() => setHover(null)}
            />
          );
        })}
      </div>

      <div className="mt-1 flex justify-between text-[10px] tabular-nums text-[var(--ink-3)]">
        <span>0:00</span>
        <span>{clock(durationSec)}</span>
      </div>

      {hover !== null && cells[hover] ? (
        <Tooltip x={((hover + 0.5) / cells.length) * 100} y={-6} width={100}>
          <span className="font-medium text-[var(--ink)]">
            {clock(cells[hover]!.startSec)}–{clock(cells[hover]!.endSec)}
          </span>
          <span className="mt-0.5 block text-[var(--ink-2)]">
            {cells[hover]!.rewinds} rewind{cells[hover]!.rewinds === 1 ? '' : 's'} ·{' '}
            {cells[hover]!.pauses} pause{cells[hover]!.pauses === 1 ? '' : 's'}
          </span>
          <span className="block text-[var(--ink-3)]">
            {cells[hover]!.distinctStudents} student{cells[hover]!.distinctStudents === 1 ? '' : 's'}
          </span>
        </Tooltip>
      ) : null}
    </div>
  );

  if (compact) return strip;

  return (
    <ChartFrame
      title={title}
      subtitle={subtitle}
      note={
        <>
          Darker segments are replayed and paused more often. Computed from recorded playback events
          {computedAt ? `, last updated ${new Date(computedAt).toLocaleString()}` : ''}.
        </>
      }
      table={{
        headers: ['Segment', 'Rewinds', 'Pauses', 'Students'],
        rows: cells.map((c) => [`${clock(c.startSec)}–${clock(c.endSec)}`, c.rewinds, c.pauses, c.distinctStudents]),
      }}
      action={<HeatmapLegend />}
    >
      {strip}
    </ChartFrame>
  );
}

function HeatmapLegend() {
  return (
    <div className="flex items-center gap-1.5 text-[10px] text-[var(--ink-3)]">
      <span>Less</span>
      <div className="flex gap-px" aria-hidden="true">
        {['var(--seq-1)', 'var(--seq-2)', 'var(--seq-3)', 'var(--seq-4)', 'var(--seq-5)', 'var(--seq-6)'].map((step) => (
          <span key={step} className="h-2.5 w-3 rounded-[2px]" style={{ background: step }} />
        ))}
      </div>
      <span>More revisited</span>
    </div>
  );
}

/* ---------------------------------------------------------- donut meter */

export function ScoreMeter({
  value, label, sublabel, size = 92,
}: { value: number; label: string; sublabel?: ReactNode; size?: number }) {
  const clamped = Math.max(0, Math.min(100, value));
  const radius = (size - 10) / 2;
  const circumference = 2 * Math.PI * radius;
  const tone = clamped >= 70 ? 'var(--accent)' : clamped >= 50 ? 'var(--series-3)' : 'var(--danger)';

  return (
    <div className="flex items-center gap-3">
      <svg width={size} height={size} role="img" aria-label={`${label}: ${Math.round(clamped)} percent`}>
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="var(--surface-3)" strokeWidth="7" />
        <circle
          cx={size / 2} cy={size / 2} r={radius} fill="none"
          stroke={tone} strokeWidth="7" strokeLinecap="round"
          strokeDasharray={`${(clamped / 100) * circumference} ${circumference}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          style={{ transition: 'stroke-dasharray 700ms cubic-bezier(0.22, 1, 0.36, 1)' }}
        />
        <text
          x="50%" y="50%" textAnchor="middle" dominantBaseline="central"
          fontSize={size * 0.24} fontWeight="600" fill="var(--ink)"
        >
          {Math.round(clamped)}%
        </text>
      </svg>
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-[var(--ink)]">{label}</p>
        {sublabel ? <div className="mt-0.5 text-[12px] text-[var(--ink-3)]">{sublabel}</div> : null}
      </div>
    </div>
  );
}

/* --------------------------------------------------------- streak dots */

export function StreakStrip({ current, longest, timezone }: { current: number; longest: number; timezone?: string }) {
  const days = Math.max(7, Math.min(14, longest || 7));
  return (
    <div>
      <div className="flex items-center gap-1" role="img" aria-label={`Current streak ${current} days, longest ${longest} days.`}>
        {Array.from({ length: days }, (_, i) => {
          const filled = i >= days - current;
          return (
            <span
              key={i}
              className="h-2.5 flex-1 rounded-full"
              style={{ background: filled ? 'var(--accent)' : 'var(--surface-3)' }}
            />
          );
        })}
      </div>
      <p className="mt-1.5 text-[11px] text-[var(--ink-3)]">
        Longest {longest} day{longest === 1 ? '' : 's'}
        {timezone ? ` · days counted in ${timezone}` : ''}
      </p>
    </div>
  );
}
