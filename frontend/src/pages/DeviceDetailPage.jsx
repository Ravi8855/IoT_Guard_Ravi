import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Loader2, Sparkles } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ProbabilityGauge } from '../components/ProbabilityGauge.jsx';
import { ShapChart } from '../components/ShapChart.jsx';
import { ChartTooltip, EmptyState, ErrorBanner, SkeletonBlock } from '../components/Skeleton.jsx';
import { MachineStatusBadge, RiskBadge } from '../components/StatusBadges.jsx';
import { useRealtime } from '../hooks/useRealtime.jsx';
import {
  extractErrorMessage,
  fetchDevice,
  fetchPrediction,
  fetchSensorHistory,
} from '../services/api.js';
import { SENSOR_COLORS, formatNumber, formatTimestamp, getDataFreshness } from '../utils/formatters.js';

export function DeviceDetailPage() {
  const { deviceId } = useParams();
  const { socket, reconnectCount, setLatestDataTimestamp } = useRealtime();

  const [device, setDevice] = useState(null);
  const [history, setHistory] = useState([]);
  const [prediction, setPrediction] = useState(null);
  const [forecastSuppressed, setForecastSuppressed] = useState(false);
  const [suppressionMessage, setSuppressionMessage] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [explaining, setExplaining] = useState(false);
  const [explainMethod, setExplainMethod] = useState('expected_ig');
  const [explainError, setExplainError] = useState(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [devRes, histRes, predRes] = await Promise.all([
        fetchDevice(deviceId),
        fetchSensorHistory(deviceId, { page: 1, limit: 120 }),
        fetchPrediction(deviceId, { explain: false }).catch(() => null),
      ]);
      setDevice(devRes);
      if (devRes?.latest_reading?.timestamp || devRes?.last_seen) {
        setLatestDataTimestamp(devRes.latest_reading?.timestamp || devRes.last_seen);
      }
      const chronological = [...(histRes.readings || [])].reverse().map((r) => ({
        ...r,
        label: formatTimestamp(r.timestamp, { short: true }),
      }));
      setHistory(chronological);
      if (predRes?.forecast_suppressed || devRes?.status === 'fail') {
        setForecastSuppressed(true);
        setSuppressionMessage(predRes?.message || null);
        setPrediction(null);
      } else {
        setForecastSuppressed(false);
        setSuppressionMessage(null);
        if (predRes?.prediction) setPrediction(predRes.prediction);
      }
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [deviceId, setLatestDataTimestamp]);

  useEffect(() => {
    loadData();
  }, [loadData, reconnectCount]);

  useEffect(() => {
    if (!socket || !deviceId) return undefined;
    socket.emit('device:subscribe', { device_id: deviceId });

    const onSensorUpdate = (payload) => {
      if (payload.device_id !== deviceId) return;
      setDevice((prev) => {
        if (!prev) return prev;
        const prevMs = prev.latest_reading?.timestamp ? new Date(prev.latest_reading.timestamp).getTime() : 0;
        if (new Date(payload.timestamp).getTime() < prevMs) return prev;
        return {
          ...prev,
          status: payload.status ?? prev.status,
          last_seen: payload.timestamp,
          latest_reading: {
            timestamp: payload.timestamp,
            vibration: payload.vibration,
            temperature: payload.temperature,
            pressure: payload.pressure,
          },
        };
      });
      setHistory((prev) => {
        if (prev.some((r) => r.timestamp === payload.timestamp)) return prev;
        return [...prev, { ...payload, label: formatTimestamp(payload.timestamp, { short: true }) }].slice(-120);
      });
    };

    const onPredictionUpdate = (payload) => {
      if (payload.device_id !== deviceId) return;
      setPrediction((prev) => {
        const prevMs = prev?.window_end ? new Date(prev.window_end).getTime() : 0;
        if (new Date(payload.window_end).getTime() < prevMs) return prev;
        return { ...(prev || {}), ...payload };
      });
    };

    socket.on('sensor:update', onSensorUpdate);
    socket.on('prediction:update', onPredictionUpdate);

    return () => {
      socket.emit('device:unsubscribe', { device_id: deviceId });
      socket.off('sensor:update', onSensorUpdate);
      socket.off('prediction:update', onPredictionUpdate);
    };
  }, [socket, deviceId]);

  const handleExplain = async (methodOverride = null) => {
    const chosenMethod = typeof methodOverride === 'string' ? methodOverride : explainMethod;
    setExplaining(true);
    setExplainError(null);
    try {
      const res = await fetchPrediction(deviceId, { explain: true, explainMethod: chosenMethod });
      if (res?.prediction) setPrediction(res.prediction);
    } catch (err) {
      setExplainError(extractErrorMessage(err));
    } finally {
      setExplaining(false);
    }
  };

  if (loading && !device) {
    return (
      <div className="space-y-5">
        <SkeletonBlock className="h-16" />
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <SkeletonBlock className="h-80 lg:col-span-4" />
          <SkeletonBlock className="h-80 lg:col-span-8" />
        </div>
        <SkeletonBlock className="h-64" />
      </div>
    );
  }

  if (error && !device) {
    return (
      <div className="space-y-4">
        <Link to="/devices" className="inline-flex items-center gap-1.5 text-xs text-indigo-600 hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" /> Back to machines
        </Link>
        <ErrorBanner message={error} onRetry={loadData} />
      </div>
    );
  }

  const latest = device?.latest_reading;
  const isFault = device?.status === 'fail' || forecastSuppressed;
  const riskLevel = isFault ? null : (prediction?.risk_level || device?.latest_prediction?.risk_level);
  const prob = isFault ? null : (prediction?.failure_probability ?? device?.latest_prediction?.failure_probability);
  const threshold = prediction?.threshold ?? device?.latest_prediction?.threshold ?? 0.78;
  const lastTs = latest?.timestamp || device?.last_seen;
  const freshness = getDataFreshness(lastTs);

  const charts = [
    { key: 'vibration', title: 'Vibration', unit: 'mm/s RMS', color: SENSOR_COLORS.vibration },
    { key: 'temperature', title: 'Temperature', unit: '°C', color: SENSOR_COLORS.temperature },
    { key: 'pressure', title: 'Pressure', unit: 'PSI', color: SENSOR_COLORS.pressure },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <Link to="/devices" className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 hover:text-indigo-800">
            <ArrowLeft className="h-3.5 w-3.5" /> Back to machines
          </Link>
          <div className="mt-2 flex flex-wrap items-center gap-2.5">
            <h2 className="font-mono text-2xl font-bold tracking-tight text-slate-900">
              {device?.device_id}
            </h2>
            <MachineStatusBadge status={device?.status} />
            <RiskBadge level={riskLevel} suppressed={isFault} />
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {isFault
              ? 'Machine reports an active physical fault. New-failure forecast is suppressed until asset returns to non-failing state.'
              : 'Physical status reflects current sensor state; risk badge reflects 24-hour LSTM failure forecast.'}
          </p>
        </div>

        <div className="text-right text-xs">
          <div className="text-slate-400">Last sensor reading</div>
          <div className="font-mono-num font-medium text-slate-700">
            {formatTimestamp(lastTs)}
          </div>
          {freshness.isStale && (
            <div className="mt-0.5 text-[10px] font-medium text-amber-700">{freshness.label}</div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <section className="panel p-5 lg:col-span-4 flex flex-col justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              {isFault ? 'Machine fault status' : 'Failure probability'}
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              {isFault
                ? 'Active physical fault detected'
                : 'Next 24 hours with estimated MC Dropout uncertainty range'}
            </p>
            <div className="mt-4">
              <ProbabilityGauge
                probability={prob}
                riskLevel={riskLevel}
                threshold={threshold}
                uncertainty={prediction?.uncertainty}
                suppressed={isFault}
                suppressionReason={suppressionMessage}
              />
            </div>
          </div>

          <div className="mt-5 grid grid-cols-3 divide-x divide-slate-200 rounded-lg border border-slate-100 bg-slate-50 py-3 text-center">
            <div>
              <div className="text-[10px] font-semibold uppercase" style={{ color: SENSOR_COLORS.vibration }}>
                Vib
              </div>
              <div className={`mt-0.5 font-mono-num text-sm font-bold ${latest?.vibration == null ? 'text-slate-400 text-xs' : 'text-slate-900'}`}>
                {latest?.vibration == null ? 'N/A' : formatNumber(latest.vibration, 2)}
              </div>
              <div className="text-[10px] text-slate-500">mm/s</div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase" style={{ color: SENSOR_COLORS.temperature }}>
                Temp
              </div>
              <div className={`mt-0.5 font-mono-num text-sm font-bold ${latest?.temperature == null ? 'text-slate-400 text-xs' : 'text-slate-900'}`}>
                {latest?.temperature == null ? 'N/A' : formatNumber(latest.temperature, 1)}
              </div>
              <div className="text-[10px] text-slate-500">°C</div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase" style={{ color: SENSOR_COLORS.pressure }}>
                Pres
              </div>
              <div className={`mt-0.5 font-mono-num text-sm font-bold ${latest?.pressure == null ? 'text-slate-400 text-xs' : 'text-slate-900'}`}>
                {latest?.pressure == null ? 'N/A' : formatNumber(latest.pressure, 1)}
              </div>
              <div className="text-[10px] text-slate-500">PSI</div>
            </div>
          </div>
        </section>

        <section className="panel p-5 lg:col-span-8">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Feature attribution (SHAP)</h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Aggregated sensor contributions over the 24-hour input sequence (on demand)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={explainMethod}
                onChange={(e) => setExplainMethod(e.target.value)}
                disabled={explaining || isFault}
                aria-label="Attribution explanation method"
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-medium text-slate-700 focus:border-indigo-500 focus:outline-none disabled:opacity-55"
              >
                <option value="expected_ig">ExpectedGradients-IG (deterministic)</option>
                <option value="gradient_explainer">SHAP GradientExplainer (MC)</option>
              </select>
              <button
                type="button"
                onClick={() => handleExplain()}
                disabled={explaining || isFault}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm transition-colors hover:bg-indigo-700 disabled:opacity-55 cursor-pointer disabled:cursor-not-allowed"
              >
                {explaining ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> Computing…
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5" />
                    {prediction?.explanation ? 'Recompute' : 'Explain with SHAP'}
                  </>
                )}
              </button>
            </div>
          </div>

          {explainError && (
            <div className="mb-4">
              <ErrorBanner message={explainError} onRetry={handleExplain} />
            </div>
          )}

          {isFault ? (
            <EmptyState
              title="Forecast explanation paused"
              description="SHAP explains new-failure forecasts. Because this machine is already in active FAULT, investigate the live sensor trends below directly."
            />
          ) : prediction?.explanation ? (
            <ShapChart explanation={prediction.explanation} />
          ) : (
            <EmptyState
              title="Explanation on demand"
              description="Click “Explain with SHAP” to compute signed sensor contributions and highlight the main risk-increasing driver."
            />
          )}
        </section>
      </div>

      {/* Individual sensor history charts with DISTINCT color per sensor */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {charts.map(({ key, title, unit, color }) => (
          <section key={key} className="panel overflow-hidden">
            <div className="h-[3px]" style={{ backgroundColor: color }} />
            <div className="p-4">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color }} />
                  {title}
                </h3>
                <span className="font-mono text-[11px] font-medium text-slate-500">{unit}</span>
              </div>
              {history.length === 0 ? (
                <div className="mt-4 text-xs text-slate-500">No historical readings available.</div>
              ) : (
                <div className="mt-3 h-52 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={history} margin={{ top: 6, right: 6, left: -16, bottom: 0 }}>
                      <defs>
                        <linearGradient id={`grad-${key}`} x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={color} stopOpacity={0.18} />
                          <stop offset="100%" stopColor={color} stopOpacity={0.01} />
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
                        tick={{ fill: '#64748b', fontSize: 10, fontFamily: 'JetBrains Mono, monospace' }}
                        axisLine={false}
                        tickLine={false}
                        domain={['auto', 'auto']}
                      />
                      <Tooltip content={<ChartTooltip />} />
                      <Area
                        type="monotone"
                        dataKey={key}
                        name={`${title} (${unit})`}
                        stroke={color}
                        fill={`url(#grad-${key})`}
                        strokeWidth={2}
                        dot={false}
                        connectNulls
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
