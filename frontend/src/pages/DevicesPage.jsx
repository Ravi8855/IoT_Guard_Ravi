import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, LayoutGrid, List, Search } from 'lucide-react';
import { EmptyState, ErrorBanner, SkeletonBlock } from '../components/Skeleton.jsx';
import { MachineStatusBadge, RiskBadge } from '../components/StatusBadges.jsx';
import { useDevices } from '../hooks/useDevices.js';
import { SENSOR_COLORS, formatNumber, formatPercent, formatSensorValue, formatTimestamp, getDataFreshness, getRiskStyle } from '../utils/formatters.js';

const PAGE_SIZE = 12;
const RISK_TABS = [
  { id: 'all', label: 'All' },
  { id: 'high', label: 'High' },
  { id: 'medium', label: 'Medium' },
  { id: 'low', label: 'Low' },
];

export function DevicesPage() {
  const { devices, loading, error, refresh } = useDevices();
  const [search, setSearch] = useState('');
  const [riskFilter, setRiskFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [viewMode, setViewMode] = useState('grid');
  const [page, setPage] = useState(1);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return devices.filter((d) => {
      if (q && !d.device_id.toLowerCase().includes(q) && !(d.name || '').toLowerCase().includes(q)) {
        return false;
      }
      if (riskFilter !== 'all' && (d.latest_prediction?.risk_level || 'unknown') !== riskFilter) {
        return false;
      }
      if (statusFilter !== 'all' && d.status !== statusFilter) {
        return false;
      }
      return true;
    });
  }, [devices, search, riskFilter, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const visible = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  return (
    <div className="space-y-5">
      {error && <ErrorBanner message={error} onRetry={() => refresh()} />}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs shadow-sm">
            {RISK_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setRiskFilter(tab.id);
                  setPage(1);
                }}
                className={`rounded-md px-3 py-1 font-medium transition-colors cursor-pointer ${
                  riskFilter === tab.id
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by machine status"
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-sm focus:border-indigo-500 focus:outline-none"
          >
            <option value="all">Status: All</option>
            <option value="normal">Status: Normal</option>
            <option value="degraded">Status: Degraded</option>
            <option value="fail">Status: Fault</option>
          </select>
        </div>

        <div className="flex items-center gap-2.5">
          <div className="relative flex-1 sm:w-56">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Find machine..."
              aria-label="Search devices"
              className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-2.5 text-xs text-slate-900 placeholder-slate-400 shadow-sm focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 shadow-sm">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              aria-label="Grid view"
              className={`rounded-md p-1.5 cursor-pointer ${
                viewMode === 'grid' ? 'bg-indigo-50 text-indigo-600' : 'text-slate-400 hover:text-slate-700'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              aria-label="List view"
              className={`rounded-md p-1.5 cursor-pointer ${
                viewMode === 'list' ? 'bg-indigo-50 text-indigo-600' : 'text-slate-400 hover:text-slate-700'
              }`}
            >
              <List className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {loading && devices.length === 0 ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <SkeletonBlock key={i} className="h-44" />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <EmptyState
          title="No matching machines"
          description="Clear search or change your risk/status filter."
          action={
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setRiskFilter('all');
                setStatusFilter('all');
                setPage(1);
              }}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Reset filters
            </button>
          }
        />
      ) : viewMode === 'grid' ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {visible.map((device) => {
            const pred = device.latest_prediction;
            const reading = device.latest_reading;
            const isFault = device.status === 'fail';
            const rStyle = getRiskStyle(pred?.risk_level);
            const lastTs = reading?.timestamp || device.last_seen;
            const freshness = getDataFreshness(lastTs);
            return (
              <Link
                key={device.device_id}
                to={`/devices/${device.device_id}`}
                className="group panel flex flex-col p-4 transition-all hover:border-indigo-300 hover:shadow-md"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-sm font-bold text-slate-900 group-hover:text-indigo-600">
                    {device.device_id}
                  </span>
                  <RiskBadge level={pred?.risk_level} compact suppressed={isFault} />
                </div>

                <div className="mt-2.5 flex items-center justify-between">
                  <MachineStatusBadge status={device.status} />
                  <span className={`font-mono-num text-lg font-bold ${isFault ? 'text-rose-700 text-xs' : 'text-slate-900'}`}>
                    {isFault ? 'Suppressed' : formatPercent(pred?.failure_probability)}
                  </span>
                </div>

                <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className={`h-full rounded-full ${isFault ? 'bg-rose-600' : rStyle.bar}`}
                    style={{ width: isFault ? '100%' : `${Math.min((pred?.failure_probability ?? 0) * 100, 100)}%` }}
                  />
                </div>

                <div className="mt-4 grid grid-cols-3 divide-x divide-slate-100 rounded-lg bg-slate-50 py-2.5 text-center border border-slate-100">
                  <div>
                    <div className="text-[10px] font-semibold uppercase" style={{ color: SENSOR_COLORS.vibration }}>
                      Vib
                    </div>
                    <div className={`mt-0.5 font-mono-num text-xs font-semibold ${reading?.vibration == null ? 'text-slate-400 text-[10px]' : 'text-slate-800'}`}>
                      {reading?.vibration == null ? 'N/A' : formatNumber(reading.vibration, 2)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-semibold uppercase" style={{ color: SENSOR_COLORS.temperature }}>
                      Temp
                    </div>
                    <div className={`mt-0.5 font-mono-num text-xs font-semibold ${reading?.temperature == null ? 'text-slate-400 text-[10px]' : 'text-slate-800'}`}>
                      {reading?.temperature == null ? 'N/A' : `${formatNumber(reading.temperature, 1)}°`}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-semibold uppercase" style={{ color: SENSOR_COLORS.pressure }}>
                      PSI
                    </div>
                    <div className={`mt-0.5 font-mono-num text-xs font-semibold ${reading?.pressure == null ? 'text-slate-400 text-[10px]' : 'text-slate-800'}`}>
                      {reading?.pressure == null ? 'N/A' : formatNumber(reading.pressure, 1)}
                    </div>
                  </div>
                </div>

                <div className="mt-2.5 flex items-center justify-between text-[10px] text-slate-400">
                  <span className="truncate font-mono-num">{formatTimestamp(lastTs, { short: true })}</span>
                  {freshness.isStale && (
                    <span className="rounded bg-amber-50 px-1.5 py-0.5 font-medium text-amber-700 border border-amber-200">
                      {freshness.shortLabel}
                    </span>
                  )}
                </div>
              </Link>
            );
          })}
        </div>
      ) : (
        <div className="panel overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="px-4 py-2.5">Machine</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Risk</th>
                  <th className="px-4 py-2.5 text-right">24h Prob</th>
                  <th className="px-4 py-2.5 text-right" style={{ color: SENSOR_COLORS.vibration }}>Vibration</th>
                  <th className="px-4 py-2.5 text-right" style={{ color: SENSOR_COLORS.temperature }}>Temp</th>
                  <th className="px-4 py-2.5 text-right" style={{ color: SENSOR_COLORS.pressure }}>Pressure (PSI)</th>
                  <th className="px-4 py-2.5 text-right">Last reading</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visible.map((d) => {
                  const isFault = d.status === 'fail';
                  return (
                  <tr key={d.device_id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <Link
                        to={`/devices/${d.device_id}`}
                        className="font-mono font-semibold text-indigo-600 hover:text-indigo-800 hover:underline"
                      >
                        {d.device_id}
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      <MachineStatusBadge status={d.status} />
                    </td>
                    <td className="px-4 py-3">
                      <RiskBadge level={d.latest_prediction?.risk_level} compact suppressed={isFault} />
                    </td>
                    <td className="px-4 py-3 text-right font-mono-num font-semibold text-slate-900">
                      {isFault ? 'Suppressed' : formatPercent(d.latest_prediction?.failure_probability)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono-num font-medium text-slate-700">
                      {formatSensorValue(d.latest_reading?.vibration, 'mm/s', 2)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono-num font-medium text-slate-700">
                      {formatSensorValue(d.latest_reading?.temperature, '°C', 1)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono-num font-medium text-slate-700">
                      {formatSensorValue(d.latest_reading?.pressure, 'PSI', 1)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono-num text-slate-500 whitespace-nowrap">
                      {formatTimestamp(d.latest_reading?.timestamp || d.last_seen, { short: true })}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-slate-500">
          <span>
            Showing <strong className="font-mono-num text-slate-800">{visible.length}</strong> of{' '}
            <strong className="font-mono-num text-slate-800">{filtered.length}</strong> · Page{' '}
            <strong className="font-mono-num text-slate-800">{safePage}</strong>/{totalPages}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-slate-700 shadow-sm disabled:opacity-40 hover:bg-slate-50 cursor-pointer disabled:cursor-not-allowed"
            >
              <ChevronLeft className="h-3.5 w-3.5" /> Prev
            </button>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-slate-700 shadow-sm disabled:opacity-40 hover:bg-slate-50 cursor-pointer disabled:cursor-not-allowed"
            >
              Next <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
