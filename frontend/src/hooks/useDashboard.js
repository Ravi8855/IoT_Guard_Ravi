import { useCallback, useEffect, useState } from 'react';
import { extractErrorMessage, fetchDashboardStats } from '../services/api.js';
import { useRealtime } from './useRealtime.jsx';

export function useDashboard() {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const { socket, reconnectCount } = useRealtime();

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const data = await fetchDashboardStats();
      setStats(data);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, reconnectCount]);

  useEffect(() => {
    if (!socket) return undefined;
    const onDashboardUpdate = (payload) => {
      if (payload?.devices) {
        setStats(payload);
      }
    };
    socket.on('dashboard:update', onDashboardUpdate);
    return () => {
      socket.off('dashboard:update', onDashboardUpdate);
    };
  }, [socket]);

  return { stats, loading, error, refresh: load };
}
