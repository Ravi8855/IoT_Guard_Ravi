import { getRiskStyle, getStatusStyle } from '../utils/formatters.js';

export function RiskBadge({ level, compact = false }) {
  const style = getRiskStyle(level);
  const label = compact
    ? level
      ? level.charAt(0).toUpperCase() + level.slice(1)
      : '—'
    : style.label;

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${style.bg} ${style.border} ${style.text}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${style.dot}`} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function MachineStatusBadge({ status }) {
  const style = getStatusStyle(status);
  return (
    <span
      className={`inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider whitespace-nowrap border ${style.bg} ${style.border} ${style.text}`}
    >
      {style.label}
    </span>
  );
}
