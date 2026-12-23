import { useNavigate } from 'react-router-dom';
import { formatPercent } from '../utils/formatters.js';

export function DeviceHeatmap({ devices = [] }) {
  const navigate = useNavigate();

  const tileStyle = (status, risk, prob) => {
    if (status === 'fail') {
      return 'bg-rose-800 text-white hover:bg-rose-900 ring-2 ring-rose-300 shadow-sm';
    }
    if (risk === 'high') {
      const strong = (prob ?? 0) >= 0.92;
      return strong
        ? 'bg-red-600 text-white hover:bg-red-700 shadow-sm'
        : 'bg-red-500 text-white hover:bg-red-600 shadow-sm';
    }
    if (risk === 'medium') {
      return 'bg-amber-400/85 text-amber-950 hover:bg-amber-400';
    }
    if (risk === 'low') {
      return 'bg-emerald-100 text-emerald-900 hover:bg-emerald-200 border border-emerald-200';
    }
    return 'bg-slate-100 text-slate-600 hover:bg-slate-200 border border-slate-200';
  };

  return (
    <div>
      <div className="grid grid-cols-5 gap-2 sm:grid-cols-10">
        {devices.map((device) => {
          const isFault = device.status === 'fail';
          const risk = device.latest_prediction?.risk_level || null;
          const prob = device.latest_prediction?.failure_probability;
          const num = device.device_id.replace('MCH_', '');
          const title = isFault
            ? `${device.device_id}  •  ACTIVE FAULT (new-failure forecast suppressed)`
            : `${device.device_id}  •  Status: ${device.status}  •  24h Risk: ${risk || 'N/A'} (${formatPercent(prob)})`;
          return (
            <button
              key={device.device_id}
              type="button"
              onClick={() => navigate(`/devices/${device.device_id}`)}
              title={title}
              aria-label={title}
              className={`rounded-md px-1.5 py-2.5 text-center transition-all hover:scale-[1.03] cursor-pointer ${tileStyle(device.status, risk, prob)}`}
            >
              <div className="font-mono text-[10px] font-medium opacity-85 leading-none">
                M{num}
              </div>
              <div className="mt-1 font-mono-num text-[10px] font-bold leading-none">
                {isFault ? 'FAULT' : prob !== null && prob !== undefined ? `${Math.round(prob * 100)}%` : '—'}
              </div>
            </button>
          );
        })}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-[11px] text-slate-500">
        <div className="flex flex-wrap items-center gap-4">
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-[3px] bg-emerald-200 border border-emerald-300" /> Low (&lt;39%)
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-[3px] bg-amber-400" /> Medium (39–77%)
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-[3px] bg-red-600" /> High (&ge;78%)
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-[3px] bg-rose-800 ring-1 ring-rose-300" /> Active fault
          </span>
        </div>
        <span>Click any cell to inspect machine telemetry</span>
      </div>
    </div>
  );
}
