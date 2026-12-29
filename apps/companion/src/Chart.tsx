// Five-minute chart of damage dealt (solid) and taken (dashed), in 10-second buckets.
// Hover or arrow keys move a crosshair; "Show as table" gives the same numbers as text.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { t } from './strings.ts';
import { compact, type Point } from './tracker.ts';

const H = 110, PAD_L = 40, PAD_R = 8, PAD_T = 8, PAD_B = 18;

export function Chart({ points }: { points: Point[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);

  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const max = Math.max(1000, ...points.map(p => Math.max(p.dealt, p.taken)));
  const nice = niceMax(max);
  const x = (i: number) => PAD_L + (i / Math.max(1, points.length - 1)) * (w - PAD_L - PAD_R);
  const y = (v: number) => PAD_T + (1 - v / nice) * (H - PAD_T - PAD_B);
  const path = (k: 'dealt' | 'taken') => points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join('');
  const sum = (k: 'dealt' | 'taken') => points.reduce((n, p) => n + p[k], 0);

  const onMove = (clientX: number) => {
    const r = box.current!.getBoundingClientRect();
    const i = Math.round(((clientX - r.left - PAD_L) / (w - PAD_L - PAD_R)) * (points.length - 1));
    setHover(Math.min(points.length - 1, Math.max(0, i)));
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft') { setHover(h => Math.max(0, (h ?? points.length - 1) - 1)); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { setHover(h => Math.min(points.length - 1, (h ?? points.length - 2) + 1)); e.preventDefault(); }
    else if (e.key === 'Escape') setHover(null);
  };
  const hp = hover !== null ? points[hover] : null;

  return (
    <section className="chart" aria-labelledby="chart-title">
      <header>
        <span className="title" id="chart-title">{t.stats.chartTitle}</span>
        <span className="legend"><svg width="18" height="6" aria-hidden="true"><line x1="0" y1="3" x2="18" y2="3" stroke="var(--dealt)" strokeWidth="2" /></svg>{t.stats.dealt}</span>
        <span className="legend"><svg width="18" height="6" aria-hidden="true"><line x1="0" y1="3" x2="18" y2="3" stroke="var(--taken)" strokeWidth="2" strokeDasharray="4 3" /></svg>{t.stats.taken}</span>
        <button className="link" onClick={() => setTable(v => !v)} aria-expanded={table}>{table ? t.stats.chartHide : t.stats.chartTable}</button>
      </header>
      <div ref={box} className="plot" tabIndex={0} role="img" aria-label={t.stats.chartLabel(sum('dealt'), sum('taken'))}
        onMouseMove={e => onMove(e.clientX)} onMouseLeave={() => setHover(null)} onKeyDown={onKey} onBlur={() => setHover(null)}>
        <svg viewBox={`0 0 ${w} ${H}`} width={w} height={H} aria-hidden="true">
          {[0, 0.5, 1].map(f => (
            <g key={f}>
              <line x1={PAD_L} x2={w - PAD_R} y1={y(nice * f)} y2={y(nice * f)} stroke="var(--line)" strokeWidth="1" />
              <text x={PAD_L - 6} y={y(nice * f) + 4} textAnchor="end" fontSize="10" fill="var(--muted)" fontFamily="var(--mono)">{compact(nice * f)}</text>
            </g>
          ))}
          {[0, Math.floor((points.length - 1) / 2), points.length - 1].map(i => (
            <text key={i} x={x(i)} y={H - 4} textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'} fontSize="10" fill="var(--muted)" fontFamily="var(--mono)">{t.stats.ago(points[i]?.secondsAgo ?? 0)}</text>
          ))}
          <path d={path('taken')} fill="none" stroke="var(--taken)" strokeWidth="2" strokeDasharray="5 4" strokeLinejoin="round" strokeLinecap="round" />
          <path d={path('dealt')} fill="none" stroke="var(--dealt)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          {hp && hover !== null && (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={PAD_T} y2={H - PAD_B} stroke="var(--muted)" strokeWidth="1" />
              <circle cx={x(hover)} cy={y(hp.taken)} r="4" fill="var(--taken)" stroke="var(--raised)" strokeWidth="2" />
              <circle cx={x(hover)} cy={y(hp.dealt)} r="4" fill="var(--dealt)" stroke="var(--raised)" strokeWidth="2" />
            </g>
          )}
        </svg>
        {hp && hover !== null && (
          <div className="tip" style={{ left: Math.min(x(hover) + 18, w - 130), top: 30 }} aria-live="polite">
            <div className="muted">{t.stats.ago(hp.secondsAgo)}</div>
            <div><span className="swatch" style={{ background: 'var(--dealt)' }} /> {t.stats.dealt} <span className="num">{hp.dealt.toLocaleString('en-US')}</span></div>
            <div><span className="swatch" style={{ background: 'var(--taken)' }} /> {t.stats.taken} <span className="num">{hp.taken.toLocaleString('en-US')}</span></div>
          </div>
        )}
      </div>
      {table && (
        <div className="tablewrap">
          <table>
            <thead><tr><th scope="col">{t.stats.time}</th><th scope="col">{t.stats.dealt}</th><th scope="col">{t.stats.taken}</th></tr></thead>
            <tbody>{[...points].reverse().map(p => <tr key={p.secondsAgo}><td>{t.stats.ago(p.secondsAgo)}</td><td>{p.dealt.toLocaleString('en-US')}</td><td>{p.taken.toLocaleString('en-US')}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function niceMax(v: number): number {
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
