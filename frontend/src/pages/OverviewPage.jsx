import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Cpu,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { DeviceHeatmap } from '../components/DeviceHeatmap.jsx';
import { MetricStrip } from '../components/KpiCard.jsx';
import { ChartTooltip, EmptyState, ErrorBanner, SkeletonBlock } from '../components/Skeleton.jsx';
import { AlertCategoryBadge, RiskBadge } from '../components/StatusBadges.jsx';
import { useDashboard } from '../hooks/useDashboard.js';
import { useDevices } from '../hooks/useDevices.js';
import { useRealtime } from '../hooks/useRealtime.jsx';
import { extractErrorMessage, fetchAlerts, fetchSensorHistory } from '../services/api.js';
import { RISK_COLORS, SENSOR_COLORS, formatPercent, formatTimestamp } from '../utils/formatters.js';

const SENSOR_META = [
  { key: 'vibration', label: 'Vibration', unit: 'mm/s', color: SENSOR_COLORS.vibration, axis: 'left' },
  { key: 'temperature', label: 'Temperature', unit: '°C', color: SENSOR_COLORS.temperature, axis: 'right' },
  { key: 'pressure', label: 'Pressure', unit: 'PSI', color: SENSOR_COLORS.pressure, axis: 'right' },
];

export function OverviewPage() {
  const { stats, loading: statsLoading, error: statsError, refresh: refreshStats } = useDashboard();
  const { devices, loading: devsLoading, error: devsError, refresh: refreshDevices } = useDevices();
  const { socket, reconnectCount } = useRealtime();

  const [alerts, setAlerts] = useState([]);
  const [alertsLoading, setAlertsLoading] = useState(true);
  const [trendDeviceId, setTrendDeviceId] = useState(null);
  const [trendData, setTrendData] = useState([]);
  const [trendLoading, setTrendLoading] = useState(false);
  const [visibleSensors, setVisibleSensors] = useState({
    vibration: true,
    temperature: true,
    pressure: true,
  });

  const toggleSensor = (key) => {
    setVisibleSensors((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      // Keep at least one series visible
      if (!next.vibration && !next.temperature && !next.pressure) return prev;
      return next;
    });
  };

  const loadAlerts = useCallback(async () => {
    setAlertsLoading(true);
    try {
      const res = await fetchAlerts({ page: 1, limit: 6 });
      setAlerts(res.alerts || []);
    } catch {
      // Surfacing via main banners
    } finally {
      setAlertsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAlerts();
  }, [loadAlerts, reconnectCount]);

  useEffect(() => {
    if (!socket) return undefined;
    const onAlertNew = (alert) => {
      setAlerts((prev) => {
        if (prev.some((a) => String(a._id) === String(alert._id))) return prev;
        return [alert, ...prev].slice(0, 6);
      });
    };
    socket.on('alert:new', onAlertNew);
    return () => socket.off('alert:new', onAlertNew);
  }, [socket]);

  useEffect(() => {
    if (trendDeviceId || devices.length === 0) return;
    const sorted = [...devices].sort(
      (a, b) => (b.latest_prediction?.failure_probability ?? -1) - (a.latest_prediction?.failure_probability ?? -1)
    );
    setTrendDeviceId(sorted[0].device_id);
  }, [devices, trendDeviceId]);

  useEffect(() => {
    if (!trendDeviceId) return undefined;
    let active = true;
    setTrendLoading(true);
    fetchSensorHistory(trendDeviceId, { page: 1, limit: 48 })
      .then((res) => {
        if (!active) return;
        const chronological = [...(res.readings || [])].reverse().map((r) => ({
          ...r,
          label: formatTimestamp(r.timestamp, { short: true }),
        }));
        setTrendData(chronological);
      })
      .catch(() => {
        if (active) setTrendData([]);
      })
      .finally(() => {
        if (active) setTrendLoading(false);
      });
    return () => {
      active = false;
    };
  }, [trendDeviceId, reconnectCount]);

  useEffect(() => {
    if (!socket || !trendDeviceId) return undefined;
    const onSensorUpdate = (p) => {
      if (p.device_id !== trendDeviceId) return;
      setTrendData((prev) => {
        if (prev.some((r) => r.timestamp === p.timestamp)) return prev;
        return [...prev, { ...p, label: formatTimestamp(p.timestamp, { short: true }) }].slice(-48);
      });
    };
    socket.on('sensor:update', onSensorUpdate);
    return () => socket.off('sensor:update', onSensorUpdate);
  }, [socket, trendDeviceId]);

  const totalDevs = stats?.devices?.total || 0;
  const lowCount = stats?.devices?.by_risk_level?.low || 0;
  const medCount = stats?.devices?.by_risk_level?.medium || 0;
  const highCount = stats?.devices?.by_risk_level?.high || 0;

  const riskPieData = useMemo(
    () =>
      [
        { name: 'Low risk', value: lowCount, color: RISK_COLORS.low },
        { name: 'Medium risk', value: medCount, color: RISK_COLORS.medium },
        { name: 'High risk', value: highCount, color: RISK_COLORS.high },
      ].filter((d) => d.value > 0),
    [lowCount, medCount, highCount]
  );

  const shareOf = (n) => (totalDevs > 0 ? `${Math.round((n / totalDevs) * 100)}%` : '0%');

  const anyError = statsError || devsError;
  const retryAll = () => {
    refreshStats();
    refreshDevices();
    loadAlerts();
  };

  return (
    <div className="space-y-6">
      {anyError && <ErrorBanner message={extractErrorMessage({ message: anyError })} onRetry={retryAll} />}

      {/* Attractive white KPI cards with colored top accents */}
      {statsLoading && !stats ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <SkeletonBlock key={i} className="h-[120px]" />
          ))}
        </div>
      ) : (
        <MetricStrip
          items={[
            {
              label: 'Total machines',
              value: totalDevs,
              icon: Cpu,
              accent: 'indigo',
              sub: `${(stats?.readings?.total ?? 0).toLocaleString()} telemetry readings`,
            },
            {
              label: 'Healthy (low risk)',
              value: lowCount,
              badge: shareOf(lowCount),
              icon: CheckCircle2,
              accent: 'emerald',
              sub: `Physical status normal: ${stats?.devices?.by_status?.normal ?? 0}`,
            },
            {
              label: 'Warning (medium)',
              value: medCount,
              badge: shareOf(medCount),
              icon: AlertTriangle,
              accent: 'amber',
              sub: `Physical status degraded: ${stats?.devices?.by_status?.degraded ?? 0}`,
            },
            {
              label: 'Critical (high risk)',
              value: highCount,
              badge: shareOf(highCount),
              icon: AlertOctagon,
              accent: 'red',
              sub: `${stats?.alerts?.forecast_high ?? stats?.alerts?.active_high ?? 0} forecast alerts · ${stats?.devices?.by_status?.fail ?? 0} physical faults`,
            },
          ]}
        />
      )}

      {/* Donut + Multi-Sensor Trend */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <section className="panel p-5 lg:col-span-4 flex flex-col">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Risk distribution</h2>
            <p className="mt-0.5 text-xs text-slate-500">24-hour LSTM failure forecast</p>
          </div>

          {statsLoading && !stats ? (
            <SkeletonBlock className="mt-4 h-56" />
          ) : riskPieData.length === 0 ? (
            <div className="mt-4">
              <EmptyState title="No forecasts yet" description="Run batch predictions to view risk distribution." />
            </div>
          ) : (
            <div className="mt-2 flex flex-1 flex-col justify-between">
              <div className="relative h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={riskPieData}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={62}
                      outerRadius={86}
                      paddingAngle={3}
                      stroke="#ffffff"
                      strokeWidth={3}
                    >
                      {riskPieData.map((entry) => (
                        <Cell key={entry.name} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip content={<ChartTooltip valueFormatter={(v) => `${v} machines`} />} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                  <span className="font-mono-num text-2xl font-bold text-slate-900">
                    {formatPercent(stats?.predictions?.average_failure_probability, 0)}
                  </span>
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Avg risk
                  </span>
                </div>
              </div>

              <div className="mt-2 divide-y divide-slate-100 text-xs">
                {[
                  { key: 'low', label: 'Low risk', count: lowCount, color: RISK_COLORS.low },
                  { key: 'medium', label: 'Medium risk', count: medCount, color: RISK_COLORS.medium },
                  { key: 'high', label: 'High risk', count: highCount, color: RISK_COLORS.high },
                ].map((row) => (
                  <div key={row.key} className="flex items-center justify-between py-2">
                    <span className="flex items-center gap-2 font-medium text-slate-600">
                      <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: row.color }} />
                      {row.label}
                    </span>
                    <span className="font-mono-num font-semibold text-slate-900">
                      {row.count} <span className="font-normal text-slate-400">({shareOf(row.count)})</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        <section className="panel p-5 lg:col-span-8 flex flex-col">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Sensor telemetry</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Latest 48 readings — click pills to toggle Vibration, Temperature, or Pressure
              </p>
            </div>
            <select
              value={trendDeviceId || ''}
              onChange={(e) => setTrendDeviceId(e.target.value)}
              aria-label="Select machine for telemetry chart"
              className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs font-medium text-slate-800 focus:border-indigo-500 focus:outline-none"
            >
              {devices.map((d) => (
                <option key={d.device_id} value={d.device_id}>
                  {d.device_id} · {formatPercent(d.latest_prediction?.failure_probability, 0)}
                </option>
              ))}
            </select>
          </div>

          {/* Distinct color-coded sensor toggle pills */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {SENSOR_META.map((s) => {
              const active = visibleSensors[s.key];
              return (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => toggleSensor(s.key)}
                  aria-pressed={active}
                  className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium transition-all cursor-pointer ${
                    active
                      ? 'bg-white text-slate-800 shadow-sm'
                      : 'border-slate-200 bg-slate-100 text-slate-400 opacity-65'
                  }`}
                  style={active ? { borderColor: s.color } : undefined}
                >
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: active ? s.color : '#94a3b8' }}
                  />
                  <span>{s.label}</span>
                  <span className="font-mono text-[10px] text-slate-400">{s.unit}</span>
                </button>
              );
            })}
          </div>

          {trendLoading ? (
            <SkeletonBlock className="mt-4 h-64" />
          ) : trendData.length === 0 ? (
            <div className="mt-4">
              <EmptyState title="No readings available" description="No sensor history found for this device." />
            </div>
          ) : (
            <div className="mt-4 h-[268px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={trendData} margin={{ top: 8, right: 8, left: -14, bottom: 0 }}>
                  <defs>
                    <linearGradient id="vibGradLight" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={SENSOR_COLORS.vibration} stopOpacity={0.18} />
                      <stop offset="100%" stopColor={SENSOR_COLORS.vibration} stopOpacity={0.01} />
                    </linearGradient>
                    <linearGradient id="tempGradLight" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={SENSOR_COLORS.temperature} stopOpacity={0.14} />
                      <stop offset="100%" stopColor={SENSOR_COLORS.temperature} stopOpacity={0.01} />
                    </linearGradient>
                    <linearGradient id="presGradLight" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={SENSOR_COLORS.pressure} stopOpacity={0.14} />
                      <stop offset="100%" stopColor={SENSOR_COLORS.pressure} stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={{ fill: '#64748b', fontSize: 10, fontFamily: 'JetBrains Mono, monospace' }}
                    axisLine={{ stroke: '#cbd5e1' }}
                    tickLine={false}
                    minTickGap={34}
                  />
                  <YAxis
                    yAxisId="left"
                    tick={{ fill: SENSOR_COLORS.vibration, fontSize: 10, fontFamily: 'JetBrains Mono, monospace' }}
                    axisLine={false}
                    tickLine={false}
                    label={{ value: 'mm/s', angle: -90, position: 'insideLeft', offset: 18, fill: SENSOR_COLORS.vibration, fontSize: 9 }}
                  />
                  <YAxis
                    yAxisId="right"
                    orientation="right"
                    tick={{ fill: '#475569', fontSize: 10, fontFamily: 'JetBrains Mono, monospace' }}
                    axisLine={false}
                    tickLine={false}
                    label={{ value: '°C / PSI', angle: 90, position: 'insideRight', offset: 10, fill: '#64748b', fontSize: 9 }}
                  />
                  <Tooltip content={<ChartTooltip />} />
                  {visibleSensors.vibration && (
                    <Area
                      yAxisId="left"
                      type="monotone"
                      dataKey="vibration"
                      name="Vibration (mm/s)"
                      stroke={SENSOR_COLORS.vibration}
                      fill="url(#vibGradLight)"
                      strokeWidth={2.2}
                      dot={false}
                      connectNulls
                    />
                  )}
                  {visibleSensors.temperature && (
                    <Area
                      yAxisId="right"
                      type="monotone"
                      dataKey="temperature"
                      name="Temperature (°C)"
                      stroke={SENSOR_COLORS.temperature}
                      fill="url(#tempGradLight)"
                      strokeWidth={2.2}
                      dot={false}
                      connectNulls
                    />
                  )}
                  {visibleSensors.pressure && (
                    <Area
                      yAxisId="right"
                      type="monotone"
                      dataKey="pressure"
                      name="Pressure (PSI)"
                      stroke={SENSOR_COLORS.pressure}
                      fill="url(#presGradLight)"
                      strokeWidth={2.2}
                      dot={false}
                      connectNulls
                    />
                  )}
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>
      </div>

      {/* Fleet Risk Heatmap */}
      <section className="panel p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Fleet risk map</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              All {devices.length} machines colored by predicted 24-hour failure risk
            </p>
          </div>
          <Link
            to="/devices"
            className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
          >
            All machines <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        {devsLoading && devices.length === 0 ? (
          <SkeletonBlock className="h-44" />
        ) : devices.length === 0 ? (
          <EmptyState title="No machines found" description="Seed MongoDB to populate the fleet." />
        ) : (
          <DeviceHeatmap devices={devices} />
        )}
      </section>

      {/* Recent alerts */}
      <section className="panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Recent alerts</h2>
            <p className="mt-0.5 text-xs text-slate-500">Latest threshold breaches across the fleet</p>
          </div>
          <Link
            to="/alerts"
            className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
          >
            View log <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        {alertsLoading ? (
          <div className="p-5">
            <SkeletonBlock className="h-36" />
          </div>
        ) : alerts.length === 0 ? (
          <div className="p-5">
            <EmptyState title="No active alerts" description="All machines are below the alert threshold." />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="px-5 py-2.5">Machine</th>
                  <th className="px-5 py-2.5">Type</th>
                  <th className="px-5 py-2.5">Severity</th>
                  <th className="px-5 py-2.5">Probability</th>
                  <th className="px-5 py-2.5">Detail</th>
                  <th className="px-5 py-2.5 text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {alerts.map((alert) => (
                  <tr key={alert._id} className="transition-colors hover:bg-slate-50">
                    <td className="px-5 py-3">
                      <Link
                        to={`/devices/${alert.device_id}`}
                        className="font-mono font-semibold text-indigo-600 hover:text-indigo-800 hover:underline"
                      >
                        {alert.device_id}
                      </Link>
                    </td>
                    <td className="px-5 py-3">
                      <AlertCategoryBadge alert={alert} />
                    </td>
                    <td className="px-5 py-3">
                      <RiskBadge level={alert.severity} compact />
                    </td>
                    <td className="px-5 py-3 font-mono-num font-semibold text-slate-900">
                      {alert.failure_probability != null ? formatPercent(alert.failure_probability) : '—'}
                    </td>
                    <td className="px-5 py-3 text-slate-600 max-w-md truncate">{alert.message}</td>
                    <td className="px-5 py-3 text-right font-mono-num text-slate-500 whitespace-nowrap">
                      {formatTimestamp(alert.timestamp, { short: true })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
