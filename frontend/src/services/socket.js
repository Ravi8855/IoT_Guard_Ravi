import { io } from 'socket.io-client';

export const SOCKET_BASE_URL = (import.meta.env.VITE_SOCKET_URL || 'http://localhost:5000').replace(/\/+$/, '');

let socketInstance = null;

/**
 * Return singleton Socket.IO client connected to the /realtime namespace.
 * Prevents duplicate connections across React StrictMode mounts and route transitions.
 */
export function getRealtimeSocket() {
  if (!socketInstance) {
    socketInstance = io(`${SOCKET_BASE_URL}/realtime`, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      autoConnect: true,
    });
  }
  return socketInstance;
}
