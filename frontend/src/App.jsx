import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout.jsx';
import { SkeletonBlock } from './components/Skeleton.jsx';
import { RealtimeProvider } from './hooks/useRealtime.jsx';

// Route-based code splitting for leaner initial bundle
const OverviewPage = lazy(() =>
  import('./pages/OverviewPage.jsx').then((m) => ({ default: m.OverviewPage }))
);
const DevicesPage = lazy(() =>
  import('./pages/DevicesPage.jsx').then((m) => ({ default: m.DevicesPage }))
);
const DeviceDetailPage = lazy(() =>
  import('./pages/DeviceDetailPage.jsx').then((m) => ({ default: m.DeviceDetailPage }))
);
const AlertsPage = lazy(() =>
  import('./pages/AlertsPage.jsx').then((m) => ({ default: m.AlertsPage }))
);
const AnalyticsPage = lazy(() =>
  import('./pages/AnalyticsPage.jsx').then((m) => ({ default: m.AnalyticsPage }))
);

function RouteFallback() {
  return (
    <div className="space-y-5" role="status" aria-label="Loading page">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <SkeletonBlock key={i} className="h-[116px]" />
        ))}
      </div>
      <SkeletonBlock className="h-72" />
    </div>
  );
}

export default function App() {
  return (
    <RealtimeProvider>
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<OverviewPage />} />
            <Route path="devices" element={<DevicesPage />} />
            <Route path="devices/:deviceId" element={<DeviceDetailPage />} />
            <Route path="alerts" element={<AlertsPage />} />
            <Route path="analytics" element={<AnalyticsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </Suspense>
    </RealtimeProvider>
  );
}
