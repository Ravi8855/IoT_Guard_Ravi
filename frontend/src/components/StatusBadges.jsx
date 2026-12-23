import { getAlertCategory, getRiskStyle, getStatusStyle } from '../utils/formatters.js';

export function RiskBadge({ level, compact = false, suppressed = false }) {
  if (suppressed) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-[11px] font-medium text-rose-700 whitespace-nowrap">
        <span className="h-1.5 w-1.5 rounded-full shrink-0 bg-rose-500" aria-hidden="true" />
        <span>{compact ? 'Faulted' : 'Forecast suppressed'}</span>
      </span>
    );
  }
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

export function AlertCategoryBadge({ alert }) {
  const category = getAlertCategory(alert);
  if (category === 'physical_fault') {
    return (
      <span className="inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-rose-700 whitespace-nowrap">
        Physical fault
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-indigo-700 whitespace-nowrap">
      Forecast alert
    </span>
  );
}
