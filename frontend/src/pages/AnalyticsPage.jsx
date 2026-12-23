import { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ChartTooltip, EmptyState, ErrorBanner, SkeletonBlock } from '../components/Skeleton.jsx';
import { useDashboard } from '../hooks/useDashboard.js';
import { useDevices } from '../hooks/useDevices.js';
import { RISK_COLORS, SENSOR_COLORS, formatPercent } from '../utils/formatters.js';

export function AnalyticsPage() {
  const { stats, loading: statsLoading, error: statsError, refresh: refreshStats } = useDashboard();
  const { devices, loading: devsLoading, error: devsError, refresh: refreshDevices } = useDevices();

  const comparisonData = useMemo(() => {
    const r = stats?.devices?.by_risk_level || {};
    const s = stats?.devices?.by_status || {};
    return [
      { category: 'Low / Normal', risk: r.low || 0, status: s.normal || 0 },
      { category: 'Medium / Degraded', risk: r.medium || 0, status: s.degraded || 0 },
      { category: 'High / Fault', risk: r.high || 0, status: s.fail || 0 },
    ];
  }, [stats]);

  const topRiskDevices = useMemo(
    () =>
      [...devices]
        .filter((d) => d.latest_prediction?.failure_probability != null)
        .sort((a, b) => b.latest_prediction.failure_probability - a.latest_prediction.failure_probability)
        .slice(0, 12)
        .map((d) => ({
          device_id: d.device_id.replace('MCH_', 'M'),
          full_id: d.device_id,
          probPct: Number((d.latest_prediction.failure_probability * 100).toFixed(1)),
          risk: d.latest_prediction.risk_level,
        })),
    [devices]
  );

  const sensorMeansByRisk = useMemo(() => {
    const buckets = {
      low: { vib: [], temp: [], pres: [] },
      medium: { vib: [], temp: [], pres: [] },
      high: { vib: [], temp: [], pres: [] },
    };
    for (const d of devices) {
      const lvl = d.latest_prediction?.risk_level;
      if (!lvl || !buckets[lvl]) continue;
      const r = d.latest_reading;
      if (r?.vibration != null) buckets[lvl].vib.push(Number(r.vibration));
      if (r?.temperature != null) buckets[lvl].temp.push(Number(r.temperature));
      if (r?.pressure != null) buckets[lvl].pres.push(Number(r.pressure));
    }
    const avg = (arr) => (arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2)) : 0);
    return ['low', 'medium', 'high'].map((lvl) => ({
      risk: lvl.charAt(0).toUpperCase() + lvl.slice(1),
      vibration: avg(buckets[lvl].vib),
      temperature: avg(buckets[lvl].temp),
      pressure: avg(buckets[lvl].pres),
    }));
  }, [devices]);

  const scatterData = useMemo(
    () =>
      devices
        .filter((d) => d.latest_reading?.vibration != null && d.latest_reading?.pressure != null)
        .map((d) => ({
          device_id: d.device_id,
          vibration: Number(d.latest_reading.vibration),
          pressure: Number(d.latest_reading.pressure),
          risk: d.latest_prediction?.risk_level || 'unknown',
          prob: d.latest_prediction?.failure_probability,
        })),
    [devices]
  );

  const error = statsError || devsError;
  const loading = (statsLoading && !stats) || (devsLoading && devices.length === 0);

  return (
    <div className="space-y-5">
      {error && (
        <ErrorBanner
          message={error}
          onRetry={() => {
            refreshStats();
            refreshDevices();
          }}
        />
      )}

      {loading ? (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <SkeletonBlock className="h-80" />
          <SkeletonBlock className="h-80" />
          <SkeletonBlock className="h-80" />
          <SkeletonBlock className="h-80" />
        </div>
      ) : devices.length === 0 ? (
        <EmptyState title="No analytics available" description="Ingest telemetry and run predictions first." />
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <section className="panel p-5">
            <h2 className="text-sm font-semibold text-slate-900">Highest failure risk (Top 12)</h2>
            <p className="mt-0.5 text-xs text-slate-500">24h probability relative to 78% alert threshold</p>
            <div className="mt-4 h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={topRiskDevices} margin={{ top: 8, right: 12, left: -14, bottom: 4 }}>
                  <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="device_id"
                    tick={{ fill: '#64748b', fontSize: 10, fontFamily: 'JetBrains Mono, monospace' }}
                    axisLine={{ stroke: '#cbd5e1' }}
                    tickLine={false}
                  />
                  <YAxis
                    domain={[0, 100]}
                    tick={{ fill: '#64748b', fontSize: 10, fontFamily: 'JetBrains Mono, monospace' }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(v) => `${v}%`}
                  />
                  <ReferenceLine y={78} stroke="#dc2626" strokeDasharray="4 4" strokeWidth={1.3} />
                  <Tooltip
                    cursor={{ fill: 'rgba(15,23,42,0.04)' }}
                    content={<ChartTooltip valueFormatter={(v) => `${v}%`} />}
                  />
                  <Bar dataKey="probPct" name="Failure risk" radius={[4, 4, 0, 0]} barSize={26}>
                    {topRiskDevices.map((d) => (
                      <Cell key={d.full_id} fill={RISK_COLORS[d.risk] || RISK_COLORS.unknown} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="panel p-5">
            <h2 className="text-sm font-semibold text-slate-900">Predicted risk vs machine status</h2>
            <p className="mt-0.5 text-xs text-slate-500">Forecast risk tiers compared against physical sensor state</p>
            <div className="mt-4 h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={comparisonData} margin={{ top: 8, right: 12, left: -14, bottom: 4 }}>
                  <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="category"
                    tick={{ fill: '#475569', fontSize: 11, fontWeight: 500 }}
                    axisLine={{ stroke: '#cbd5e1' }}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fill: '#64748b', fontSize: 10, fontFamily: 'JetBrains Mono, monospace' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: 'rgba(15,23,42,0.04)' }}
                    content={<ChartTooltip valueFormatter={(v) => `${v} machines`} />}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Bar dataKey="risk" name="Predicted risk" fill="#4f46e5" radius={[4, 4, 0, 0]} barSize={30} />
                  <Bar dataKey="status" name="Physical status" fill="#94a3b8" radius={[4, 4, 0, 0]} barSize={30} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="panel p-5">
            <h2 className="text-sm font-semibold text-slate-900">Mean sensor values by risk tier</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Blue = Vibration (mm/s), Orange = Temperature (°C), Teal = Pressure (bar)
            </p>
            <div className="mt-4 h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={sensorMeansByRisk} margin={{ top: 8, right: 12, left: -14, bottom: 4 }}>
                  <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="risk"
                    tick={{ fill: '#475569', fontSize: 11, fontWeight: 500 }}
                    axisLine={{ stroke: '#cbd5e1' }}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fill: '#64748b', fontSize: 10, fontFamily: 'JetBrains Mono, monospace' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip cursor={{ fill: 'rgba(15,23,42,0.04)' }} content={<ChartTooltip />} />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Bar dataKey="vibration" name="Vibration (mm/s)" fill={SENSOR_COLORS.vibration} radius={[4, 4, 0, 0]} />
                  <Bar dataKey="temperature" name="Temperature (°C)" fill={SENSOR_COLORS.temperature} radius={[4, 4, 0, 0]} />
                  <Bar dataKey="pressure" name="Pressure (bar)" fill={SENSOR_COLORS.pressure} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="panel p-5">
            <h2 className="text-sm font-semibold text-slate-900">Vibration vs pressure</h2>
            <p className="mt-0.5 text-xs text-slate-500">All 50 machines colored by latest risk tier</p>
            <div className="mt-4 h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ScatterChart margin={{ top: 8, right: 16, left: -10, bottom: 4 }}>
                  <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" />
                  <XAxis
                    type="number"
                    dataKey="vibration"
                    name="Vibration"
                    unit=" mm/s"
                    tick={{ fill: '#64748b', fontSize: 10, fontFamily: 'JetBrains Mono, monospace' }}
                    axisLine={{ stroke: '#cbd5e1' }}
                    tickLine={false}
                  />
                  <YAxis
                    type="number"
                    dataKey="pressure"
                    name="Pressure"
                    unit=" bar"
                    tick={{ fill: '#64748b', fontSize: 10, fontFamily: 'JetBrains Mono, monospace' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    cursor={{ strokeDasharray: '3 3', stroke: '#94a3b8' }}
                    content={({ active, payload }) => {
                      if (!active || !payload?.length) return null;
                      const p = payload[0].payload;
                      return (
                        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg">
                          <div className="font-mono font-bold text-slate-900">
                            {p.device_id} · {formatPercent(p.prob)}
                          </div>
                          <div className="mt-1 space-y-0.5 font-mono-num text-[11px] text-slate-600">
                            <div style={{ color: SENSOR_COLORS.vibration }}>Vibration: {p.vibration} mm/s</div>
                            <div style={{ color: SENSOR_COLORS.pressure }}>Pressure: {p.pressure} bar</div>
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Scatter data={scatterData}>
                    {scatterData.map((entry) => (
                      <Cell key={entry.device_id} fill={RISK_COLORS[entry.risk] || RISK_COLORS.unknown} />
                    ))}
                  </Scatter>
                </ScatterChart>
              </ResponsiveContainer>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
