import { isDBConnected } from '../config/db.js';
import { getRedisStatus, isRedisConnected } from '../config/redis.js';
import { checkMlHealth } from '../services/ml.service.js';

export async function getHealth(_req, res) {
  const dbOk = isDBConnected();
  const redisOk = isRedisConnected();
  const ml = await checkMlHealth();
  // Backend remains healthy even if Redis cache is unavailable (graceful fallback)
  const overallOk = dbOk;

  return res.status(overallOk ? 200 : 503).json({
    status: overallOk ? 'ok' : 'degraded',
    service: 'iotguard-backend',
    mongodb: dbOk ? 'connected' : 'disconnected',
    redis: getRedisStatus(),
    redis_connected: redisOk,
    ml_service: ml.status === 'ok' ? 'ok' : 'unreachable',
    ml_model_loaded: Boolean(ml.model_loaded),
    ml_threshold: ml.threshold ?? null,
    timestamp: new Date().toISOString(),
  });
}
