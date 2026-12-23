import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { getRealtimeSocket } from '../services/socket.js';

const RealtimeContext = createContext({
  connected: false,
  lastUpdated: null,
  reconnectCount: 0,
  socket: null,
});

export function RealtimeProvider({ children }) {
  const [connected, setConnected] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [reconnectCount, setReconnectCount] = useState(0);
  const hadConnectedOnce = useRef(false);
  const socketRef = useRef(null);

  useEffect(() => {
    const socket = getRealtimeSocket();
    socketRef.current = socket;

    const markUpdated = () => setLastUpdated(new Date().toISOString());

    const onConnect = () => {
      setConnected(true);
      socket.emit('fleet:subscribe');
      if (hadConnectedOnce.current) {
        // Trigger downstream data refresh after reconnection
        setReconnectCount((c) => c + 1);
      } else {
        hadConnectedOnce.current = true;
      }
      markUpdated();
    };

    const onDisconnect = () => setConnected(false);

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('sensor:update', markUpdated);
    socket.on('prediction:update', markUpdated);
    socket.on('alert:new', markUpdated);
    socket.on('dashboard:update', markUpdated);
    socket.on('device:status', markUpdated);

    if (socket.connected) {
      onConnect();
    }

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('sensor:update', markUpdated);
      socket.off('prediction:update', markUpdated);
      socket.off('alert:new', markUpdated);
      socket.off('dashboard:update', markUpdated);
      socket.off('device:status', markUpdated);
    };
  }, []);

  return (
    <RealtimeContext.Provider
      value={{
        connected,
        lastUpdated,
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
