/** Small formatting helpers shared across screens. */

export function formatTimestamp(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function formatDate(iso?: string): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });
}

/** "in 3 days" / "2 hours ago", for deadlines and last-computed stamps. */
export function relativeTime(iso?: string): string {
  if (!iso) return '—';
  const target = new Date(iso).getTime();
  const diffMs = target - Date.now();
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 365 * 86_400_000], ['month', 30 * 86_400_000], ['day', 86_400_000],
    ['hour', 3_600_000], ['minute', 60_000],
  ];
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  for (const [unit, ms] of units) {
    if (Math.abs(diffMs) >= ms) return formatter.format(Math.round(diffMs / ms), unit);
  }
  return formatter.format(Math.round(diffMs / 1000), 'second');
}

export function formatBytes(bytes?: number): string {
  if (!bytes) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

/** Token amounts are integers in the base unit; show them readably. */
export function formatTokenAmount(amount: string, decimals: number, symbol?: string): string {
  try {
    const value = BigInt(amount);
    const base = 10n ** BigInt(decimals);
    const whole = value / base;
    const fraction = value % base;
    const fractionText = fraction === 0n
      ? ''
      : `.${fraction.toString().padStart(decimals, '0').replace(/0+$/, '').slice(0, 4)}`;
    return `${whole}${fractionText}${symbol ? ` ${symbol}` : ''}`;
  } catch {
    return `${amount}${symbol ? ` ${symbol}` : ''}`;
  }
}

export function parseTokenAmount(input: string, decimals: number): string {
  const [whole = '0', fraction = ''] = input.trim().split('.');
  const padded = (fraction + '0'.repeat(decimals)).slice(0, decimals);
  return (BigInt(whole || '0') * 10n ** BigInt(decimals) + BigInt(padded || '0')).toString();
}

export const shortAddress = (address?: string): string =>
  address ? `${address.slice(0, 6)}…${address.slice(-4)}` : '—';

export const shortHash = (hash?: string): string =>
  hash ? `${hash.slice(0, 10)}…${hash.slice(-6)}` : '—';

export const pct = (value?: number): string =>
  value === undefined || Number.isNaN(value) ? '—' : `${Math.round(value * 10) / 10}%`;

/** Human label for a processing stage. */
export const stageLabel = (stage: string): string => ({
  uploaded: 'Uploaded',
  queued: 'Queued',
  extracting: 'Extracting text',
  analyzing_visuals: 'Analysing figures',
  generating_outline: 'Generating outline',
  generating_notes: 'Generating notes',
  generating_quiz: 'Generating quiz',
  indexing: 'Indexing for the tutor',
  ready: 'Ready',
  partially_ready: 'Partly ready',
  failed: 'Failed',
}[stage] ?? stage);

export const statusTone = (status: string): 'accent' | 'warn' | 'danger' | 'neutral' => {
  if (status === 'ready') return 'accent';
  if (status === 'partially_ready') return 'warn';
  if (status === 'failed') return 'danger';
  return 'neutral';
};
