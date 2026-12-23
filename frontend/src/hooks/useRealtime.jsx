import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { getRealtimeSocket } from '../services/socket.js';

const RealtimeContext = createContext({
  connected: false,
  lastSocketEventAt: null,
  lastUpdated: null,
  latestDataTimestamp: null,
  setLatestDataTimestamp: () => {},
  reconnectCount: 0,
  socket: null,
});

export function RealtimeProvider({ children }) {
  const [connected, setConnected] = useState(false);
  const [lastSocketEventAt, setLastSocketEventAt] = useState(null);
  const [latestDataTimestamp, setLatestDataTimestampState] = useState(null);
  const [reconnectCount, setReconnectCount] = useState(0);
  const hadConnectedOnce = useRef(false);
  const socketRef = useRef(null);

  const updateLatestDataTimestamp = (ts) => {
    if (!ts) return;
    const ms = new Date(ts).getTime();
    if (Number.isNaN(ms)) return;
    setLatestDataTimestampState((prev) => {
      if (!prev) return new Date(ms).toISOString();
      return ms > new Date(prev).getTime() ? new Date(ms).toISOString() : prev;
    });
  };

  useEffect(() => {
    const socket = getRealtimeSocket();
    socketRef.current = socket;

    const markSocketEvent = (payload) => {
      setLastSocketEventAt(new Date().toISOString());
      if (payload?.timestamp) {
        updateLatestDataTimestamp(payload.timestamp);
      } else if (payload?.readings?.latest_timestamp) {
        updateLatestDataTimestamp(payload.readings.latest_timestamp);
      }
    };

    const onConnect = () => {
      setConnected(true);
      socket.emit('fleet:subscribe');
      if (hadConnectedOnce.current) {
        setReconnectCount((c) => c + 1);
      } else {
        hadConnectedOnce.current = true;
      }
    };

    const onDisconnect = () => setConnected(false);

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('sensor:update', markSocketEvent);
    socket.on('prediction:update', markSocketEvent);
    socket.on('alert:new', markSocketEvent);
    socket.on('dashboard:update', markSocketEvent);
    socket.on('device:status', markSocketEvent);

    if (socket.connected) {
      onConnect();
    }

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('sensor:update', markSocketEvent);
      socket.off('prediction:update', markSocketEvent);
      socket.off('alert:new', markSocketEvent);
      socket.off('dashboard:update', markSocketEvent);
      socket.off('device:status', markSocketEvent);
    };
  }, []);

  return (
    <RealtimeContext.Provider
      value={{
        connected,
        lastSocketEventAt,
        lastUpdated: lastSocketEventAt,
        latestDataTimestamp,
        setLatestDataTimestamp: updateLatestDataTimestamp,
        reconnectCount,
        socket: socketRef.current,
      }}
    >
      {children}
    </RealtimeContext.Provider>
  );
}

export function useRealtime() {
  return useContext(RealtimeContext);
}
