import http from 'http';
import { Server } from 'socket.io';
import app from './app.js';
import { connectDB, disconnectDB } from './config/db.js';
import { env } from './config/env.js';
import { connectRedis, disconnectRedis } from './config/redis.js';
import { initRealtime } from './sockets/realtime.js';

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: env.CLIENT_URL,
    credentials: true,
  },
});

initRealtime(io);

async function start() {
  await connectDB();
  // Non-blocking / graceful: backend continues running even if Redis is down
  await connectRedis();

  server.listen(env.PORT, () => {
    console.log(`IoTGuard backend listening on http://localhost:${env.PORT}`);
    console.log(`Socket.IO realtime namespace: ws://localhost:${env.PORT}/realtime`);
    console.log(`ML Service target: ${env.ML_SERVICE_URL}`);
  });
}

async function shutdown() {
  console.log('Shutting down IoTGuard backend...');
  server.close();
  await Promise.allSettled([disconnectRedis(), disconnectDB()]);
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

start().catch((err) => {
  console.error('Failed to start IoTGuard backend:', err);
  process.exit(1);
});
