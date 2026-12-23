import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  AlertTriangle,
  BarChart2,
  Bell,
  ChevronRight,
  Cpu,
  LayoutGrid,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  X,
} from 'lucide-react';
import { useRealtime } from '../hooks/useRealtime.jsx';
import { fetchHealth } from '../services/api.js';
import { formatTimestamp, getDataFreshness } from '../utils/formatters.js';

const NAV_ITEMS = [
  { to: '/', label: 'Overview', icon: LayoutGrid, end: true },
  { to: '/devices', label: 'Machines', icon: Cpu },
  { to: '/alerts', label: 'Alerts', icon: Bell },
  { to: '/analytics', label: 'Analytics', icon: BarChart2 },
];

const PAGE_META = {
  '/': { title: 'Overview', subtitle: 'Fleet health & 24h predictive risk' },
  '/devices': { title: 'Machines', subtitle: '50 monitored industrial assets' },
  '/alerts': { title: 'Alerts', subtitle: 'Threshold breaches & incident log' },
  '/analytics': { title: 'Analytics', subtitle: 'Fleet comparisons & sensor correlations' },
};

function BrandMark() {
  return (
    <svg viewBox="0 0 24 24" className="h-7 w-7 shrink-0" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#4f46e5" />
      <path
        d="M5 13h3l1.9-5 2.7 8 1.9-5 1.3 2H19"
        stroke="#ffffff"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Layout() {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [sysHealth, setSysHealth] = useState(null);
  const { connected, latestDataTimestamp } = useRealtime();
  const location = useLocation();
  const freshness = getDataFreshness(latestDataTimestamp);

  useEffect(() => {
    let active = true;
    const load = () =>
      fetchHealth()
        .then((data) => active && setSysHealth(data))
        .catch(() => active && setSysHealth(null));
    load();
    const timer = setInterval(load, 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  const isDeviceDetail = location.pathname.startsWith('/devices/');
  const deviceId = isDeviceDetail ? location.pathname.split('/')[2] : null;
  const meta = isDeviceDetail
    ? { title: deviceId, subtitle: 'Asset telemetry & failure explainability' }
    : PAGE_META[location.pathname] || { title: 'IoTGuard', subtitle: '' };

  const renderLinks = (isMobile = false) => (
    <nav className="mt-5 flex-1 px-2.5" aria-label="Primary navigation">
      {(!collapsed || isMobile) && (
        <div className="mb-2 px-2.5 text-[10px] font-semibold uppercase tracking-widest text-slate-400">
          Monitoring
        </div>
      )}
      <div className="space-y-1">
        {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            onClick={() => isMobile && setMobileOpen(false)}
            title={collapsed && !isMobile ? label : undefined}
            className={({ isActive }) =>
              `relative flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors ${
                isActive
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`
            }
          >
            {({ isActive }) => (
              <>
                {isActive && (
                  <span
                    className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-full bg-indigo-600"
                    aria-hidden="true"
                  />
                )}
                <Icon
                  className={`h-4 w-4 shrink-0 ${isActive ? 'text-indigo-600' : 'text-slate-400'}`}
                  aria-hidden="true"
                />
                {(!collapsed || isMobile) && <span>{label}</span>}
              </>
            )}
          </NavLink>
        ))}
      </div>
    </nav>
  );

  const renderSystemStatus = () => (
    <div className="m-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <div className="mb-2 text-[10px] font-semibold uppercase tracking-widest text-slate-400">
        System Services
      </div>
      <div className="space-y-1.5 text-[11px]">
        {[
          { label: 'MongoDB', ok: sysHealth?.mongodb === 'connected' },
          { label: 'Redis cache', ok: sysHealth?.redis === 'connected' },
          { label: 'ML service', ok: sysHealth?.ml_service === 'ok' },
        ].map((svc) => (
          <div key={svc.label} className="flex items-center justify-between">
            <span className="text-slate-600">{svc.label}</span>
            <span className="flex items-center gap-1.5 font-mono text-[10px] font-medium text-slate-700">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  sysHealth === null
                    ? 'bg-slate-300'
                    : svc.ok
                    ? 'bg-emerald-500'
                    : 'bg-amber-500'
                }`}
              />
              {sysHealth === null ? '—' : svc.ok ? 'online' : 'down'}
            </span>
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#f4f6f9] text-slate-900 flex">
      {/* Desktop sidebar */}
      <aside
        className={`hidden md:flex flex-col shrink-0 border-r border-slate-200 bg-white transition-[width] duration-200 ${
          collapsed ? 'w-[64px]' : 'w-[232px]'
        }`}
      >
        <div className="flex h-[58px] items-center justify-between border-b border-slate-200 px-3.5">
          <div className="flex items-center gap-2.5 overflow-hidden">
            <BrandMark />
            {!collapsed && (
              <div className="truncate">
                <div className="text-sm font-bold tracking-tight text-slate-900">IoTGuard</div>
                <div className="text-[10px] font-medium text-slate-400">Predictive Maintenance</div>
              </div>
            )}
          </div>
          {!collapsed && (
            <button
              type="button"
              onClick={() => setCollapsed(true)}
              aria-label="Collapse sidebar"
              className="rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            >
              <PanelLeftClose className="h-4 w-4" />
            </button>
          )}
        </div>

        {collapsed && (
          <div className="flex justify-center pt-2">
            <button
              type="button"
              onClick={() => setCollapsed(false)}
              aria-label="Expand sidebar"
              className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          </div>
        )}

        {renderLinks(false)}
        {!collapsed && renderSystemStatus()}
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 flex w-64 flex-col border-r border-slate-200 bg-white shadow-xl">
            <div className="flex h-[58px] items-center justify-between border-b border-slate-200 px-4">
              <div className="flex items-center gap-2.5">
                <BrandMark />
                <span className="text-sm font-bold text-slate-900">IoTGuard</span>
              </div>
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                aria-label="Close navigation menu"
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {renderLinks(true)}
            {renderSystemStatus()}
          </aside>
        </div>
      )}

      {/* Main content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-[58px] items-center justify-between gap-4 border-b border-slate-200 bg-white/95 px-4 backdrop-blur sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 md:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
              <span className="hidden text-slate-400 sm:inline">IoTGuard</span>
              <ChevronRight className="hidden h-3.5 w-3.5 text-slate-300 sm:inline" aria-hidden="true" />
              {isDeviceDetail && (
                <>
                  <NavLink to="/devices" className="hidden text-slate-500 hover:text-indigo-600 sm:inline">
                    Machines
                  </NavLink>
                  <ChevronRight className="hidden h-3.5 w-3.5 text-slate-300 sm:inline" aria-hidden="true" />
                </>
              )}
              <h1 className={`truncate font-semibold text-slate-900 ${isDeviceDetail ? 'font-mono' : ''}`}>
                {meta.title}
              </h1>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:gap-3 text-xs">
            {/* Data freshness badge — kept strictly separate from WebSocket link status */}
            <div
              className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium lg:inline-flex ${
                freshness.tone === 'fresh'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : freshness.tone === 'aging'
                  ? 'border-amber-200 bg-amber-50 text-amber-700'
                  : 'border-slate-200 bg-slate-100 text-slate-600'
              }`}
              title={`Latest sensor reading: ${formatTimestamp(latestDataTimestamp)}`}
            >
              <span>Data: {freshness.shortLabel}</span>
            </div>

            {/* Socket connection status */}
            <div
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
                connected
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-amber-200 bg-amber-50 text-amber-700'
              }`}
              role="status"
              aria-live="polite"
              title="WebSocket connection status (independent from sensor data freshness)"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  connected ? 'bg-emerald-500 live-dot' : 'bg-amber-500'
                }`}
                aria-hidden="true"
              />
              <span>{connected ? 'Socket Connected' : 'Reconnecting'}</span>
            </div>
          </div>
        </header>

        {/* Historical / stale telemetry notice banner */}
        {latestDataTimestamp && freshness.isStale && (
          <div className="border-b border-amber-200 bg-amber-50/90 px-4 py-2 text-xs text-amber-900 sm:px-6">
            <div className="mx-auto flex max-w-[1380px] flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden="true" />
                <span>
                  <strong className="font-semibold">
                    {freshness.isHistorical ? 'Historical simulation dataset' : 'Stale sensor data'}
                  </strong>
                  {' · '}
                  Latest sensor reading is from{' '}
                  <span className="font-mono-num font-semibold">{formatTimestamp(latestDataTimestamp)}</span>
                  {' '}({freshness.label}). WebSocket connection is independent of telemetry freshness.
                </span>
              </div>
              <span className="rounded-full border border-amber-300 bg-white px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-700">
                {freshness.isHistorical ? 'Demo Data' : 'Stale'}
              </span>
            </div>
          </div>
        )}

        <main className="flex-1 px-4 py-5 sm:px-6 sm:py-6">
          <div className="mx-auto max-w-[1380px]">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
