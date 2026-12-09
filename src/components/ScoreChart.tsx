import { useState, type PointerEvent } from 'react';

export interface ScorePoint {
  /** YYYY-MM-DD, or 'now' for the live score */
  day: string;
  score: number;
}

const W = 640;
const H = 200;
const PAD = { top: 14, right: 14, bottom: 30, left: 56 };

const fmtDay = (d: string) =>
  d === 'now' ? 'Now' : new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Single-series score line: 2px accent line, recessive grid, crosshair + tooltip, data table for a11y. */
export function ScoreChart({ points }: { points: ScorePoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  if (points.length < 2) return null;

  const scores = points.map((p) => p.score);
  // y range always includes 1000 (the start score) and is at least 40 points tall
  let lo = Math.min(1000, ...scores);
  let hi = Math.max(1000, ...scores);
  if (hi - lo < 40) {
    const mid = (hi + lo) / 2;
    lo = mid - 20;
    hi = mid + 20;
  }
  // nice steps that all divide 1000, so the start score is always a gridline
  const step = [10, 20, 25, 50, 100, 200, 250, 500].find((n) => (hi - lo) / n <= 5) ?? 1000;
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let t = lo; t <= hi; t += step) ticks.push(t);

  const iw = W - PAD.left - PAD.right;
  const ih = H - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (i / (points.length - 1)) * iw;
  const y = (s: number) => PAD.top + (1 - (s - lo) / (hi - lo)) * ih;
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.score).toFixed(1)}`).join('');

  const onMove = (e: PointerEvent<SVGRectElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * iw;
    setHover(Math.max(0, Math.min(points.length - 1, Math.round((px / iw) * (points.length - 1)))));
  };

  const h = hover === null ? null : points[hover];
  const labelIdx = [0, points.length - 1];

  return (
    <figure className="score-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Score over time, from ${points[0].score} to ${points[points.length - 1].score}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line className={`score-chart__grid${t === 1000 ? ' score-chart__grid--base' : ''}`} x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} />
            <text className="score-chart__axis" x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end">
              {t}
            </text>
          </g>
        ))}
        {labelIdx.map((i) => (
          <text key={i} className="score-chart__axis" x={x(i)} y={H - 6} textAnchor={i === 0 ? 'start' : 'end'}>
            {fmtDay(points[i].day)}
          </text>
        ))}
        <path className="score-chart__line" d={path} />
        <circle className="score-chart__dot" cx={x(points.length - 1)} cy={y(points[points.length - 1].score)} r={4} />
        {h && (
          <g>
            <line className="score-chart__cross" x1={x(hover!)} x2={x(hover!)} y1={PAD.top} y2={PAD.top + ih} />
            <circle className="score-chart__dot" cx={x(hover!)} cy={y(h.score)} r={4} />
          </g>
        )}
        <rect
          x={PAD.left}
          y={PAD.top}
          width={iw}
          height={ih}
          fill="transparent"
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
        />
      </svg>
      {h && (
        <div className="score-chart__tip" style={{ left: `${(x(hover!) / W) * 100}%` }} aria-hidden>
          <strong>{h.score}</strong>
          <span>{fmtDay(h.day)}</span>
        </div>
      )}
      <details className="score-chart__table">
        <summary>Show data</summary>
        <table>
          <thead>
            <tr>
              <th>Day</th>
              <th>Score</th>
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.day}>
                <td>{fmtDay(p.day)}</td>
                <td>{p.score}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
