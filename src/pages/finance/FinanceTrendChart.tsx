import { useEffect, useMemo, useRef, useState } from 'react';
import type { PharmacyPrescriptionFinanceReport } from '../../shared/contracts';
import { columnPath, niceScale } from '../admin/FeeChart';
import { financeTrendBuckets } from '../../utils/financeTrend';

type FinanceRow = PharmacyPrescriptionFinanceReport['rows'][number];

/**
 * Revenue and gross profit over the reporting period: a pair of columns per day, week
 * or month on one £ axis. Same marks, legend, tooltip and table view as the admin
 * fee chart, so both sides read alike. Gross profit only counts orders whose wholesale
 * cost is known; the tooltip says how many are still awaiting a cost.
 */
export function FinanceTrendChart({ rows, range, today, periodLabel, formatPence }: {
  rows: readonly FinanceRow[];
  range: { from?: string | null; to?: string | null };
  today: string;
  periodLabel: string;
  formatPence: (pence: number) => string;
}) {
  const plotRef = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState(960);
  useEffect(() => {
    const el = plotRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => { if (entry) setMeasured(Math.max(280, Math.round(entry.contentRect.width))); });
    observer.observe(el);
    return () => observer.disconnect();
  });
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const { unit, buckets } = useMemo(() => financeTrendBuckets(rows, range, today), [rows, range, today]);
  const anything = buckets.some(bucket => bucket.orders || bucket.revenuePence || bucket.grossProfitPence);

  // Axis in whole pounds. A day can go below zero: a refund issued with no sales that
  // day, or an order sold under cost.
  const maxPounds = Math.max(0, ...buckets.map(bucket => Math.max(bucket.revenuePence, bucket.grossProfitPence) / 100));
  const minPounds = Math.min(0, ...buckets.map(bucket => Math.min(bucket.revenuePence, bucket.grossProfitPence) / 100));
  const scale = niceScale(maxPounds);
  const step = scale.ticks[1]!;
  const bottom = minPounds < 0 ? -Math.ceil(-minPounds / step) * step : 0;
  const ticks = [...Array.from({ length: Math.round(-bottom / step) }, (_, index) => bottom + index * step), ...scale.ticks];
  const compact = (pounds: number) => {
    const sign = pounds < 0 ? '−' : '';
    const size = Math.abs(pounds);
    return size >= 1000 ? `${sign}£${(size / 1000).toLocaleString('en-GB', { maximumFractionDigits: 1 })}k` : `${sign}£${size}`;
  };

  const width = measured;
  const height = 232;
  const pad = { top: 12, right: 8, bottom: 28, left: 50 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const slot = plotW / Math.max(buckets.length, 1);
  const gap = 2;
  const pairW = Math.min(34, slot * 0.72);
  const barW = Math.max(1, (pairW - gap) / 2);
  const y = (pounds: number) => pad.top + plotH - ((pounds - bottom) / (scale.top - bottom)) * plotH;
  const zero = y(0);
  const labelEvery = Math.max(1, Math.ceil(buckets.length / Math.max(3, Math.floor(plotW / 58))));
  const hovered = hover == null ? null : buckets[hover] ?? null;
  const by = unit === 'day' ? 'By Day' : unit === 'week' ? 'By Week' : 'By Month';

  return (
    <section className="fee-chart finance-trend" aria-labelledby="finance-trend-title">
      <header className="fee-chart__head">
        <div>
          <h3 id="finance-trend-title">Revenue and Gross Profit</h3>
          <small>{by} · {periodLabel}</small>
        </div>
        <ul className="fee-chart__legend" aria-label="Legend">
          <li><i className="fee-chart__swatch is-first" aria-hidden="true" />Revenue</li>
          <li><i className="fee-chart__swatch is-annual" aria-hidden="true" />Gross Profit</li>
        </ul>
        <button type="button" className="btn btn-sm" aria-pressed={asTable} onClick={() => setAsTable(value => !value)}>{asTable ? 'Show Chart' : 'Show Table'}</button>
      </header>

      {!anything ? (
        <p className="finance-trend__empty">No paid orders in this period yet. Revenue and gross profit are charted here once patients pay.</p>
      ) : asTable ? (
        <div className="fee-chart__table">
          <table>
            <thead><tr><th scope="col">{unit === 'day' ? 'Day' : unit === 'week' ? 'Week' : 'Month'}</th><th scope="col">Orders</th><th scope="col">Revenue</th><th scope="col">Gross Profit</th></tr></thead>
            <tbody>
              {buckets.filter(bucket => bucket.orders || bucket.revenuePence || bucket.grossProfitPence).map(bucket => (
                <tr key={bucket.key}>
                  <th scope="row">{bucket.long}</th>
                  <td>{bucket.orders}</td>
                  <td>{formatPence(bucket.revenuePence)}</td>
                  <td>{formatPence(bucket.grossProfitPence)}{bucket.uncosted ? ` (${bucket.uncosted} awaiting cost)` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="fee-chart__plot" ref={plotRef} onMouseLeave={() => setHover(null)}>
          <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Revenue and gross profit ${by.toLowerCase()}, ${periodLabel}. Use Show table for each ${unit}.`} width={width} height={height}>
            {ticks.map(tick => (
              <g key={tick}>
                <line className={`fee-chart__grid${tick === 0 ? ' is-zero' : ''}`} x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} />
                <text className="fee-chart__tick" x={pad.left - 8} y={y(tick)} dy="0.32em" textAnchor="end">{compact(tick)}</text>
              </g>
            ))}
            {buckets.map((bucket, index) => {
              const cx = pad.left + slot * index + slot / 2;
              const revenueX = cx - pairW / 2;
              const profitX = revenueX + barW + gap;
              const revenueTop = y(bucket.revenuePence / 100);
              const profitY = y(bucket.grossProfitPence / 100);
              return (
                <g key={bucket.key} className={hover === index ? 'is-hover' : undefined}>
                  {bucket.revenuePence > 0 ? <path className="fee-chart__bar is-first" d={columnPath(revenueX, revenueTop, barW, zero - revenueTop, true)} /> : null}
                  {bucket.revenuePence < 0 ? <path className="fee-chart__bar is-first" d={belowZeroPath(revenueX, zero, barW, revenueTop - zero)} /> : null}
                  {bucket.grossProfitPence > 0 ? <path className="fee-chart__bar is-annual" d={columnPath(profitX, profitY, barW, zero - profitY, true)} /> : null}
                  {bucket.grossProfitPence < 0 ? <path className="fee-chart__bar is-annual" d={belowZeroPath(profitX, zero, barW, profitY - zero)} /> : null}
                  {index % labelEvery === 0 ? <text className="fee-chart__tick" x={cx} y={height - 8} textAnchor="middle">{bucket.label}</text> : null}
                  {/* Hit target: the whole slot, taller than the marks. */}
                  <rect
                    className="fee-chart__hit"
                    x={pad.left + slot * index}
                    y={pad.top}
                    width={slot}
                    height={plotH}
                    onMouseEnter={() => setHover(index)}
                    onFocus={() => setHover(index)}
                    onBlur={() => setHover(null)}
                    tabIndex={bucket.orders || bucket.revenuePence ? 0 : -1}
                    aria-label={`${bucket.long}: revenue ${formatPence(bucket.revenuePence)}, gross profit ${formatPence(bucket.grossProfitPence)}, ${bucket.orders} order${bucket.orders === 1 ? '' : 's'}`}
                  />
                </g>
              );
            })}
          </svg>
          {hovered ? (
            <div className="fee-chart__tip" style={{ left: `${Math.min(Math.max(pad.left + slot * (hover! + 0.5), 110), width - 110)}px` }} role="status">
              <strong>{hovered.long}</strong>
              <span><i className="fee-chart__swatch is-first" aria-hidden="true" />Revenue <b>{formatPence(hovered.revenuePence)}</b></span>
              <span><i className="fee-chart__swatch is-annual" aria-hidden="true" />Gross Profit <b>{formatPence(hovered.grossProfitPence)}</b></span>
              <span className="fee-chart__tip-total">Paid Orders <b>{hovered.orders}</b></span>
              {hovered.uncosted ? <span>Awaiting Cost <b>{hovered.uncosted}</b></span> : null}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

/** A column hanging below the zero line, rounded at its far end. */
function belowZeroPath(x: number, zero: number, w: number, h: number) {
  if (h <= 0) return '';
  const r = Math.min(4, w / 2, h);
  const end = zero + h;
  return `M${x},${zero}V${end - r}Q${x},${end} ${x + r},${end}H${x + w - r}Q${x + w},${end} ${x + w},${end - r}V${zero}Z`;
}
