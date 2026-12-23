export function formatNumber(val, decimals = 2) {
  if (val === null || val === undefined || val === '' || Number.isNaN(Number(val))) return '—';
  return Number(val).toFixed(decimals);
}

/**
 * Cleanly display sensor readings, showing "Unavailable" when null/missing.
 */
export function formatSensorValue(val, unit = '', decimals = 2) {
  if (val === null || val === undefined || val === '' || Number.isNaN(Number(val))) {
    return 'Unavailable';
  }
  const formatted = Number(val).toFixed(decimals);
  return unit ? `${formatted} ${unit}` : formatted;
}

export function formatPercent(prob, decimals = 1) {
  if (prob === null || prob === undefined || Number.isNaN(Number(prob))) return '—';
  return `${(Number(prob) * 100).toFixed(decimals)}%`;
}

export function formatTimestamp(ts, { short = false } = {}) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  if (short) {
    return d.toLocaleString('en-US', {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'UTC',
    });
  }
  return (
    d.toLocaleString('en-US', {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZone: 'UTC',
    }) + ' UTC'
  );
}

export function formatTimeOnly(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-US', { hour12: false });
}

/**
 * Evaluate telemetry freshness independently from WebSocket connection state.
 */
export function getDataFreshness(ts, staleThresholdHours = 24) {
  if (!ts) {
    return {
      isStale: true,
      isHistorical: true,
      ageHours: null,
      label: 'No telemetry',
      shortLabel: 'No data',
      tone: 'muted',
    };
  }
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) {
    return {
      isStale: true,
      isHistorical: true,
      ageHours: null,
      label: 'Invalid timestamp',
      shortLabel: 'Unknown',
      tone: 'muted',
    };
  }
  const ageHours = Math.max(0, (Date.now() - d.getTime()) / (3600 * 1000));
  if (ageHours <= 1) {
    return {
      isStale: false,
      isHistorical: false,
      ageHours,
      label: 'Fresh (<1h old)',
      shortLabel: 'Fresh',
      tone: 'fresh',
    };
  }
  if (ageHours <= staleThresholdHours) {
    return {
      isStale: false,
      isHistorical: false,
      ageHours,
      label: `Aging (${Math.round(ageHours)}h old)`,
      shortLabel: `${Math.round(ageHours)}h old`,
      tone: 'aging',
    };
  }
  const days = Math.floor(ageHours / 24);
  return {
    isStale: true,
    isHistorical: days >= 7,
    ageHours,
    label: days >= 1 ? `Stale (${days}d old)` : `Stale (${Math.round(ageHours)}h old)`,
    shortLabel: days >= 1 ? `${days}d old` : `${Math.round(ageHours)}h old`,
    tone: 'stale',
  };
}

// Consistent units across entire IoTGuard pipeline (assignment requires PSI for pressure)
export const SENSOR_UNITS = {
  vibration: 'mm/s',
  temperature: '°C',
  pressure: 'PSI',
};

// Distinct, high-contrast sensor palette (used consistently across ALL charts & cards)
export const SENSOR_COLORS = {
  vibration: '#2563eb',   // Vivid Royal Blue
  temperature: '#ea580c', // Warm Signal Orange
  pressure: '#0d9488',    // Deep Emerald Teal
};

export const RISK_COLORS = {
  low: '#059669',     // Emerald 600
  medium: '#d97706',  // Amber 600
  high: '#dc2626',    // Red 600
  unknown: '#94a3b8', // Slate 400
};

export const RISK_STYLES = {
  low: {
    text: 'text-emerald-700',
    bg: 'bg-emerald-50',
    border: 'border-emerald-200',
    dot: 'bg-emerald-500',
    bar: 'bg-emerald-500',
    label: 'Low risk',
  },
  medium: {
    text: 'text-amber-700',
    bg: 'bg-amber-50',
    border: 'border-amber-200',
    dot: 'bg-amber-500',
    bar: 'bg-amber-500',
    label: 'Medium risk',
  },
  high: {
    text: 'text-red-700',
    bg: 'bg-red-50',
    border: 'border-red-200',
    dot: 'bg-red-500',
    bar: 'bg-red-500',
    label: 'High risk',
  },
  unknown: {
    text: 'text-slate-600',
    bg: 'bg-slate-100',
    border: 'border-slate-200',
    dot: 'bg-slate-400',
    bar: 'bg-slate-400',
    label: 'No forecast',
  },
};

export const STATUS_STYLES = {
  normal: {
    text: 'text-slate-700',
    bg: 'bg-slate-100',
    border: 'border-slate-200',
    label: 'Normal',
  },
  degraded: {
    text: 'text-amber-700',
    bg: 'bg-amber-50',
    border: 'border-amber-200',
    label: 'Degraded',
  },
  fail: {
    text: 'text-rose-700',
    bg: 'bg-rose-50',
    border: 'border-rose-300',
    label: 'Active Fault',
  },
};

export function getRiskStyle(level) {
  return RISK_STYLES[level] || RISK_STYLES.unknown;
}

export function getStatusStyle(status) {
  return STATUS_STYLES[status] || STATUS_STYLES.normal;
}

export function getAlertCategory(alert) {
  if (alert?.alert_category === 'physical_fault' || alert?.type === 'active_fault') {
    return 'physical_fault';
  }
  return 'forecast';
}
