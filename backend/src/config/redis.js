import { createClient } from 'redis';
import { env } from './env.js';

let client = null;
let lastErrorLoggedAt = 0;

/**
 * Initialize and connect Redis gracefully.
 * Never throws or blocks backend startup when Redis is unavailable.
 */
export async function connectRedis() {
  if (client?.isOpen) return client;

  client = createClient({
    url: env.REDIS_URL,
    socket: {
      connectTimeout: 2000,
      reconnectStrategy: (retries) => {
        // Gentle capped exponential backoff so outage logs stay quiet
        if (retries > 20) return false;
        return Math.min(retries * 250, 5000);
      },
    },
  });

  client.on('error', (err) => {
    const now = Date.now();
    if (now - lastErrorLoggedAt > 10000) {
      lastErrorLoggedAt = now;
      console.warn(`Redis unavailable (${err.message}); falling back to MongoDB.`);
    }
  });

  client.on('ready', () => {
    console.log(`Redis connected: ${env.REDIS_URL}`);
  });

  // Connect without blocking Express startup if Redis is unreachable
  const connectPromise = client.connect().catch((err) => {
    console.warn(`Redis initial connection failed (${err.message}); continuing without cache.`);
  });

  await Promise.race([
    connectPromise,
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ]);

  return client;
}

export function getRedisClient() {
  return client?.isReady ? client : null;
}

export function isRedisConnected() {
  return Boolean(client?.isReady);
}

export function getRedisStatus() {
  if (!client) return 'not_configured';
  if (client.isReady) return 'connected';
  if (client.isOpen) return 'reconnecting';
  return 'disconnected';
}

export async function disconnectRedis() {
  if (client?.isOpen) {
    try {
      await client.quit();
    } catch {
      client.disconnect();
    }
  }
  client = null;
}
