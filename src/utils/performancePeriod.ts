/** Performance windows on the admin pharmacy record. */
export type PerformancePeriod = '1m' | '3m' | 'all';

const londonDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' });

/**
 * The first day a period covers, as a London calendar date (YYYY-MM-DD); null for All.
 * The months are counted back on the London date itself, so the answer does not
 * depend on the timezone of the machine running it.
 */
export function performancePeriodStart(period: PerformancePeriod, now = new Date()): string | null {
  if (period === 'all') return null;
  const parts = londonDate.formatToParts(now);
  const part = (type: 'year' | 'month' | 'day') => Number(parts.find(item => item.type === type)?.value);
  const months = period === '1m' ? 1 : 3;
  // Date.UTC rolls an impossible day over the way setMonth does (31 Mar - 1M = 3 Mar).
  return new Date(Date.UTC(part('year'), part('month') - 1 - months, part('day'))).toISOString().slice(0, 10);
}
