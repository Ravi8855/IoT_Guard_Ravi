import { useCallback, useEffect, useState } from 'react';
import { extractErrorMessage, fetchDashboardStats } from '../services/api.js';
import { useRealtime } from './useRealtime.jsx';

export function useDashboard() {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const { socket, reconnectCount, setLatestDataTimestamp } = useRealtime();

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const data = await fetchDashboardStats();
      setStats(data);
      if (data?.readings?.latest_timestamp) {
        setLatestDataTimestamp(data.readings.latest_timestamp);
      }
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      if (!silent) setLoading(false);
    }
  }, [setLatestDataTimestamp]);

  useEffect(() => {
    load();
  }, [load, reconnectCount]);

  useEffect(() => {
    if (!socket) return undefined;
    const onDashboardUpdate = (payload) => {
      if (payload?.devices) {
        setStats(payload);
        if (payload?.readings?.latest_timestamp) {
          setLatestDataTimestamp(payload.readings.latest_timestamp);
        }
      }
    };
    socket.on('dashboard:update', onDashboardUpdate);
    return () => {
      socket.off('dashboard:update', onDashboardUpdate);
    };
  }, [socket, setLatestDataTimestamp]);

  return { stats, loading, error, refresh: load };
}
