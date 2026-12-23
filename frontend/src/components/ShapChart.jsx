import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { SENSOR_COLORS } from '../utils/formatters.js';
import { ChartTooltip } from './Skeleton.jsx';

export function ShapChart({ explanation }) {
  if (!explanation || !Array.isArray(explanation.contributions)) return null;

  const data = explanation.contributions.map((c) => ({
    sensor: c.sensor.charAt(0).toUpperCase() + c.sensor.slice(1),
    key: c.sensor,
    value: Number(c.signed_contribution),
    importance: Number(c.relative_importance),
    direction: c.direction,
  }));

  const maxAbs = Math.max(...data.map((d) => Math.abs(d.value)), 0.05);
  const mainSensor = explanation.main_risk_increasing_sensor;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-3 text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <span>Method</span>
            <span
              className={`rounded border px-1.5 py-0.5 font-mono text-[11px] font-medium ${
                explanation.explanation_method === 'gradient_explainer'
                  ? 'border-amber-200 bg-amber-50 text-amber-800'
                  : 'border-indigo-200 bg-indigo-50 text-indigo-700'
              }`}
            >
              {explanation.explainer}
            </span>
          </span>
          <span>
            Baseline{' '}
            <span className="font-mono-num font-medium text-slate-900">
              {Number(explanation.base_value).toFixed(4)}
            </span>
          </span>
          {explanation.reconstruction_residual !== undefined && explanation.reconstruction_residual !== null && (
            <span
              className="text-slate-500"
              title="Additivity check: predicted probability minus (baseline + sum of SHAP values)"
            >
              Additivity residual{' '}
              <span className="font-mono-num font-medium text-slate-800">
                {explanation.reconstruction_residual >= 0 ? '+' : ''}
                {Number(explanation.reconstruction_residual).toFixed(4)}
              </span>
            </span>
          )}
        </div>
        {mainSensor ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 text-[11px] font-medium text-red-700">
            <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
            Primary risk driver: <strong className="capitalize">{mainSensor}</strong>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700">
            No risk-increasing sensors
          </span>
        )}
      </div>

      <div className="h-48 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} layout="vertical" margin={{ top: 4, right: 24, left: 8, bottom: 4 }}>
            <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" horizontal={false} />
            <XAxis
              type="number"
              domain={[-maxAbs * 1.25, maxAbs * 1.25]}
              tick={{ fill: '#64748b', fontSize: 10, fontFamily: 'JetBrains Mono, monospace' }}
              axisLine={{ stroke: '#cbd5e1' }}
              tickLine={false}
              tickFormatter={(v) => v.toFixed(2)}
            />
            <YAxis
              type="category"
              dataKey="sensor"
              width={92}
              tick={{ fill: '#0f172a', fontSize: 12, fontWeight: 600 }}
              axisLine={false}
              tickLine={false}
            />
            <ReferenceLine x={0} stroke="#475569" strokeWidth={1.2} />
            <Tooltip
              cursor={{ fill: 'rgba(15,23,42,0.04)' }}
              content={
                <ChartTooltip
                  valueFormatter={(v, _n, entry) =>
                    `${v >= 0 ? '+' : ''}${Number(v).toFixed(4)} (${entry.payload.importance.toFixed(1)}%)`
                  }
                />
              }
            />
            <Bar dataKey="value" name="SHAP" radius={[0, 4, 4, 0]} barSize={24}>
              {data.map((entry) => (
                <Cell
                  key={entry.key}
                  fill={entry.value > 0 ? '#dc2626' : '#0284c7'}
                  fillOpacity={entry.key === mainSensor ? 1 : 0.78}
                />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        {data.map((c) => {
          const isMain = c.key === mainSensor;
          return (
            <div
              key={c.key}
              className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                isMain ? 'border-red-300 bg-red-50' : 'border-slate-200 bg-slate-50'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-semibold text-slate-800">
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: SENSOR_COLORS[c.key] }}
                  />
                  {c.sensor}
                </span>
                <span className="font-mono-num text-[11px] font-medium text-slate-500">
                  {c.importance.toFixed(1)}%
                </span>
              </div>
              <div
                className={`mt-1 font-mono-num text-sm font-bold ${
                  c.value > 0 ? 'text-red-600' : 'text-sky-700'
                }`}
              >
                {c.value >= 0 ? '+' : ''}
                {c.value.toFixed(4)}
              </div>
              <div className="mt-0.5 text-[10px] text-slate-500">
                {c.direction === 'increases_risk'
                  ? 'Raises failure risk'
                  : c.direction === 'decreases_risk'
                  ? 'Lowers failure risk'
                  : 'Neutral'}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
