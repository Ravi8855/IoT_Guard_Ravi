import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
} from '@tanstack/react-table';
import { ArrowUpDown, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { EmptyState, ErrorBanner, SkeletonBlock } from '../components/Skeleton.jsx';
import { AlertCategoryBadge, RiskBadge } from '../components/StatusBadges.jsx';
import { useRealtime } from '../hooks/useRealtime.jsx';
import { extractErrorMessage, fetchAlerts } from '../services/api.js';
import { formatPercent, formatTimestamp, getAlertCategory } from '../utils/formatters.js';

const SEVERITY_TABS = [
  { id: 'all', label: 'All' },
  { id: 'high', label: 'High' },
  { id: 'medium', label: 'Medium' },
  { id: 'low', label: 'Low' },
];

const CATEGORY_TABS = [
  { id: 'all', label: 'All types' },
  { id: 'forecast', label: 'Forecast' },
  { id: 'physical_fault', label: 'Physical fault' },
];

export function AlertsPage() {
  const [alerts, setAlerts] = useState([]);
  const [windowInfo, setWindowInfo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [globalFilter, setGlobalFilter] = useState('');
  const [severityFilter, setSeverityFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [rangeFilter, setRangeFilter] = useState('all');
  const [sorting, setSorting] = useState([{ id: 'timestamp', desc: true }]);
  const { socket, reconnectCount } = useRealtime();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = { page: 1, limit: 200 };
      if (rangeFilter === '24h') params.range = '24h';
      const res = await fetchAlerts(params);
      setAlerts(res.alerts || []);
      setWindowInfo(res.window || null);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [rangeFilter]);

  useEffect(() => {
    load();
  }, [load, reconnectCount]);

  useEffect(() => {
    if (!socket) return undefined;
    const onAlertNew = (alert) => {
      setAlerts((prev) => {
        if (prev.some((a) => String(a._id) === String(alert._id))) return prev;
        return [alert, ...prev];
      });
    };
    socket.on('alert:new', onAlertNew);
    return () => socket.off('alert:new', onAlertNew);
  }, [socket]);

  const filteredData = useMemo(
    () =>
      alerts.filter((a) => {
        if (severityFilter !== 'all' && a.severity !== severityFilter) return false;
        if (categoryFilter !== 'all' && getAlertCategory(a) !== categoryFilter) return false;
        return true;
      }),
    [alerts, severityFilter, categoryFilter]
  );

  const columns = useMemo(
    () => [
      {
        accessorKey: 'device_id',
        header: 'Machine',
        cell: ({ getValue }) => (
          <Link
            to={`/devices/${getValue()}`}
            className="font-mono font-semibold text-indigo-600 hover:text-indigo-800 hover:underline"
          >
            {getValue()}
          </Link>
        ),
      },
      {
        id: 'category',
        accessorFn: (row) => getAlertCategory(row),
        header: 'Type',
        cell: ({ row }) => <AlertCategoryBadge alert={row.original} />,
      },
      {
        accessorKey: 'severity',
        header: 'Severity',
        cell: ({ getValue }) => <RiskBadge level={getValue()} compact />,
      },
      {
        accessorKey: 'failure_probability',
        header: 'Failure risk',
        cell: ({ getValue }) => (
          <span className="font-mono-num font-semibold text-slate-900">
            {getValue() != null ? formatPercent(getValue()) : '—'}
          </span>
        ),
      },
      {
        accessorKey: 'threshold',
        header: 'Threshold',
        cell: ({ getValue }) => (
          <span className="font-mono-num text-slate-500">
            {getValue() != null ? formatPercent(getValue(), 0) : '—'}
          </span>
        ),
      },
      {
        accessorKey: 'message',
        header: 'Detail',
        cell: ({ getValue }) => <span className="text-slate-600">{getValue()}</span>,
      },
      {
        accessorKey: 'timestamp',
        header: 'Time',
        cell: ({ getValue }) => (
          <span className="whitespace-nowrap font-mono-num text-slate-500">
            {formatTimestamp(getValue(), { short: true })}
          </span>
        ),
      },
    ],
    []
  );

  const table = useReactTable({
    data: filteredData,
    columns,
    state: { sorting, globalFilter },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageSize: 12 } },
  });

  return (
    <div className="space-y-5">
      {error && <ErrorBanner message={error} onRetry={load} />}

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex w-fit rounded-lg border border-slate-200 bg-white p-0.5 text-xs shadow-sm">
            {SEVERITY_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSeverityFilter(tab.id)}
                className={`rounded-md px-3 py-1 font-medium transition-colors cursor-pointer ${
                  severityFilter === tab.id
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="inline-flex w-fit rounded-lg border border-slate-200 bg-white p-0.5 text-xs shadow-sm">
            {CATEGORY_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCategoryFilter(tab.id)}
                className={`rounded-md px-3 py-1 font-medium transition-colors cursor-pointer ${
                  categoryFilter === tab.id
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <select
            value={rangeFilter}
            onChange={(e) => setRangeFilter(e.target.value)}
            aria-label="Filter alerts by time range"
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-sm focus:border-indigo-500 focus:outline-none"
          >
            <option value="all">Range: All time</option>
            <option value="24h">Range: Last 24h</option>
          </select>
        </div>

        <div className="flex items-center gap-3">
          <div className="relative flex-1 sm:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={globalFilter}
              onChange={(e) => setGlobalFilter(e.target.value)}
              placeholder="Filter alerts..."
              aria-label="Search alerts"
              className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-2.5 text-xs text-slate-900 placeholder-slate-400 shadow-sm focus:border-indigo-500 focus:outline-none"
            />
          </div>
          <span className="font-mono-num text-xs font-medium text-slate-500 whitespace-nowrap">
            {table.getFilteredRowModel().rows.length} rows
          </span>
        </div>
      </div>

      {windowInfo && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-600">
          Showing last 24h window{' '}
          <span className="font-mono-num font-medium text-slate-800">
            {formatTimestamp(windowInfo.window_start, { short: true })} – {formatTimestamp(windowInfo.window_end, { short: true })} UTC
          </span>
          {windowInfo.window_mode === 'historical_anchor' && (
            <span className="ml-2 text-amber-700">(anchored to latest historical telemetry)</span>
          )}
        </div>
      )}

      <div className="panel overflow-hidden">
        {loading ? (
          <div className="p-5">
            <SkeletonBlock className="h-64" />
          </div>
        ) : table.getRowModel().rows.length === 0 ? (
          <div className="p-5">
            <EmptyState title="No matching alerts" description="Adjust your search, category, time range, or severity filter." />
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-100 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  {table.getHeaderGroups().map((headerGroup) => (
                    <tr key={headerGroup.id}>
                      {headerGroup.headers.map((header) => (
                        <th key={header.id} className="px-4 py-3">
                          <button
                            type="button"
                            onClick={header.column.getToggleSortingHandler()}
                            className="inline-flex items-center gap-1 hover:text-slate-800 cursor-pointer"
                          >
                            {flexRender(header.column.columnDef.header, header.getContext())}
                            <ArrowUpDown className="h-3 w-3 opacity-50" aria-hidden="true" />
                          </button>
                        </th>
                      ))}
                    </tr>
                  ))}
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {table.getRowModel().rows.map((row) => (
                    <tr key={row.id} className="transition-colors hover:bg-slate-50">
                      {row.getVisibleCells().map((cell) => (
                        <td key={cell.id} className="px-4 py-3 align-middle">
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-xs text-slate-500">
              <span>
                Page <strong className="font-mono-num text-slate-800">{table.getState().pagination.pageIndex + 1}</strong>/{table.getPageCount()}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => table.previousPage()}
                  disabled={!table.getCanPreviousPage()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-slate-700 shadow-sm disabled:opacity-40 hover:bg-slate-50 cursor-pointer disabled:cursor-not-allowed"
                >
                  <ChevronLeft className="h-3.5 w-3.5" /> Prev
                </button>
                <button
                  type="button"
                  onClick={() => table.nextPage()}
                  disabled={!table.getCanNextPage()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-slate-700 shadow-sm disabled:opacity-40 hover:bg-slate-50 cursor-pointer disabled:cursor-not-allowed"
                >
                  Next <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
