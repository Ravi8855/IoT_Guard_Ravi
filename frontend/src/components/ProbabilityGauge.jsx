import { AlertOctagon } from 'lucide-react';
import { RISK_COLORS, formatPercent } from '../utils/formatters.js';

export function ProbabilityGauge({
  probability,
  riskLevel,
  threshold = 0.78,
  uncertainty,
  suppressed = false,
  suppressionReason = null,
}) {
  if (suppressed) {
    return (
      <div className="flex flex-col items-center justify-center rounded-lg border border-rose-200 bg-rose-50/70 px-4 py-7 text-center">
        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-rose-100 text-rose-600">
          <AlertOctagon className="h-6 w-6" aria-hidden="true" />
        </div>
        <p className="mt-3 text-sm font-semibold text-rose-800">Active physical fault</p>
        <p className="mt-1.5 text-xs leading-relaxed text-rose-700/90">
          {suppressionReason ||
            'This machine is already in FAULT state. New-failure 24h forecasting is suppressed because the LSTM model predicts onset of new failure from non-failing states.'}
        </p>
      </div>
    );
  }

  const clamped = Math.max(0, Math.min(1, Number(probability ?? 0)));
  const color = RISK_COLORS[riskLevel] || RISK_COLORS.unknown;

  const radius = 78;
  const cx = 100;
  const cy = 96;
  const circumference = Math.PI * radius;
  const dashOffset = circumference * (1 - clamped);

  const thrAngle = Math.PI * (1 - Math.max(0, Math.min(1, threshold)));
  const tx1 = cx + (radius - 9) * Math.cos(thrAngle);
  const ty1 = cy - (radius - 9) * Math.sin(thrAngle);
  const tx2 = cx + (radius + 9) * Math.cos(thrAngle);
  const ty2 = cy - (radius + 9) * Math.sin(thrAngle);

  const lower = uncertainty?.lower_95 ?? null;
  const upper = uncertainty?.upper_95 ?? null;
  const passes = uncertainty?.n_samples ?? 30;
  const sdPct = uncertainty?.std != null ? (Number(uncertainty.std) * 100).toFixed(1) : null;

  return (
    <div className="flex flex-col items-center">
      <svg
        viewBox="0 0 200 116"
        className="w-full max-w-[250px]"
        role="img"
        aria-label={`24-hour failure probability ${formatPercent(clamped)}`}
      >
        <path
          d={`M ${cx - radius} ${cy} A ${radius} ${radius} 0 0 1 ${cx + radius} ${cy}`}
          fill="none"
          stroke="#e2e8f0"
          strokeWidth="12"
          strokeLinecap="round"
        />
        <path
          d={`M ${cx - radius} ${cy} A ${radius} ${radius} 0 0 1 ${cx + radius} ${cy}`}
          fill="none"
          stroke={color}
          strokeWidth="12"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
        />
        <line
          x1={tx1}
          y1={ty1}
          x2={tx2}
          y2={ty2}
          stroke="#0f172a"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
        <text
          x={cx}
          y={cy - 18}
          textAnchor="middle"
          style={{ fontFamily: 'JetBrains Mono, monospace' }}
          className="fill-slate-900 text-[26px] font-bold"
        >
          {probability !== null && probability !== undefined ? formatPercent(clamped, 1) : '—'}
        </text>
        <text
          x={cx}
          y={cy + 2}
          textAnchor="middle"
          className="fill-slate-500 text-[9px] font-semibold uppercase tracking-widest"
        >
          24h Failure Risk
        </text>
        <text
          x={cx - radius}
          y={cy + 15}
          textAnchor="middle"
          style={{ fontFamily: 'JetBrains Mono, monospace' }}
          className="fill-slate-400 text-[9px]"
        >
          0%
        </text>
        <text
          x={cx + radius}
          y={cy + 15}
          textAnchor="middle"
          style={{ fontFamily: 'JetBrains Mono, monospace' }}
          className="fill-slate-400 text-[9px]"
        >
          100%
        </text>
      </svg>

      <div className="mt-3 w-full space-y-2.5 text-xs">
        <div className="flex items-center justify-between text-slate-500">
          <span>Alert threshold</span>
          <span className="font-mono-num font-semibold text-slate-900">{formatPercent(threshold, 0)}</span>
        </div>

        {lower !== null && upper !== null && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-600">
              <span>Estimated uncertainty range</span>
              <span className="font-mono-num font-semibold text-indigo-700">
                {formatPercent(lower, 1)} – {formatPercent(upper, 1)}
              </span>
            </div>
            <div className="relative mt-2 h-2 w-full rounded-full bg-slate-200">
              <div
                className="absolute top-0 h-2 rounded-full bg-indigo-400/60"
                style={{
                  left: `${lower * 100}%`,
                  width: `${Math.max((upper - lower) * 100, 1.5)}%`,
                }}
              />
              <div
                className="absolute -top-0.5 h-3 w-[3px] rounded bg-slate-900"
                style={{ left: `calc(${clamped * 100}% - 1.5px)` }}
              />
            </div>
            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[10px] text-slate-500">
              <span>{sdPct !== null ? `Spread (SD): ±${sdPct}%` : 'Spread: —'}</span>
              <span>{passes} stochastic passes (2.5th–97.5th pct)</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
