import { useCallback, useEffect, useState } from 'react';
import { extractErrorMessage, fetchDevices } from '../services/api.js';
import { useRealtime } from './useRealtime.jsx';

export function useDevices() {
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const { socket, reconnectCount, setLatestDataTimestamp } = useRealtime();

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await fetchDevices({ page: 1, limit: 100 });
      const list = res.devices || [];
      setDevices(list);
      let newest = 0;
      for (const d of list) {
        const ms = d.latest_reading?.timestamp ? new Date(d.latest_reading.timestamp).getTime() : 0;
        if (ms > newest) newest = ms;
      }
      if (newest > 0) setLatestDataTimestamp(new Date(newest).toISOString());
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

    const onSensorUpdate = (payload) => {
      const tsMs = new Date(payload.timestamp).getTime();
      setDevices((prev) =>
        prev.map((d) => {
          if (d.device_id !== payload.device_id) return d;
          const prevMs = d.latest_reading?.timestamp ? new Date(d.latest_reading.timestamp).getTime() : 0;
          if (tsMs < prevMs) return d; // reject stale reading
          return {
            ...d,
            status: payload.status ?? d.status,
            last_seen: payload.timestamp,
            latest_reading: {
              timestamp: payload.timestamp,
              vibration: payload.vibration,
              temperature: payload.temperature,
              pressure: payload.pressure,
            },
          };
        })
      );
    };

    const onPredictionUpdate = (payload) => {
      const endMs = new Date(payload.window_end).getTime();
      setDevices((prev) =>
        prev.map((d) => {
          if (d.device_id !== payload.device_id) return d;
          const prevMs = d.latest_prediction?.timestamp ? new Date(d.latest_prediction.timestamp).getTime() : 0;
          if (endMs < prevMs) return d; // reject stale prediction
          return {
            ...d,
            latest_prediction: {
              failure_probability: payload.failure_probability,
              risk_level: payload.risk_level,
              alert: payload.alert,
              threshold: payload.threshold,
              timestamp: payload.window_end,
            },
          };
        })
      );
    };

    const onDeviceStatus = (payload) => {
      setDevices((prev) =>
        prev.map((d) => {
          if (d.device_id !== payload.device_id) return d;
          return {
            ...d,
            status: payload.status ?? d.status,
            last_seen: payload.last_seen ?? d.last_seen,
            latest_prediction: payload.risk_level
              ? { ...(d.latest_prediction || {}), risk_level: payload.risk_level }
              : d.latest_prediction,
          };
        })
      );
    };

    socket.on('sensor:update', onSensorUpdate);
    socket.on('prediction:update', onPredictionUpdate);
    socket.on('device:status', onDeviceStatus);

    return () => {
      socket.off('sensor:update', onSensorUpdate);
      socket.off('prediction:update', onPredictionUpdate);
      socket.off('device:status', onDeviceStatus);
    };
  }, [socket]);

  return { devices, loading, error, refresh: load };
}
