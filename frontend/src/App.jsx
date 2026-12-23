import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout.jsx';
import { RealtimeProvider } from './hooks/useRealtime.jsx';
import { AlertsPage } from './pages/AlertsPage.jsx';
import { AnalyticsPage } from './pages/AnalyticsPage.jsx';
import { DeviceDetailPage } from './pages/DeviceDetailPage.jsx';
import { DevicesPage } from './pages/DevicesPage.jsx';
import { OverviewPage } from './pages/OverviewPage.jsx';

export default function App() {
  return (
    <RealtimeProvider>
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
    </RealtimeProvider>
  );
}
