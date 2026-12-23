import { getRedisClient } from '../config/redis.js';
import { env } from '../config/env.js';

export const cacheKeys = {
  device: (deviceId) => `iotguard:device:${deviceId}`,
  devicesListPattern: () => 'iotguard:devices:list:*',
  devicesList: (queryKey) => `iotguard:devices:list:${queryKey}`,
  dashboardStats: () => 'iotguard:dashboard:stats',
  prediction: (deviceId, horizon, windowKey) =>
    `iotguard:pred:${deviceId}:${horizon}:${windowKey}`,
  predictionPattern: (deviceId) => `iotguard:pred:${deviceId}:*`,
  shap: (deviceId, horizon, windowKey, method = 'expected_ig') =>
    `iotguard:shap:${deviceId}:${horizon}:${windowKey}:${method}`,
  shapPattern: (deviceId) => `iotguard:shap:${deviceId}:*`,
};

export const cacheTTLs = {
  devices: env.CACHE_TTL_DEVICES,
  dashboard: env.CACHE_TTL_DASHBOARD,
  prediction: env.CACHE_TTL_PREDICTION,
  shap: env.CACHE_TTL_SHAP,
};

export async function cacheGet(key) {
  const redis = getRedisClient();
  if (!redis) return null;
  try {
    const raw = await redis.get(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function cacheSet(key, value, ttlSeconds) {
  const redis = getRedisClient();
  if (!redis) return false;
  try {
    await redis.set(key, JSON.stringify(value), { EX: ttlSeconds });
    return true;
  } catch {
    return false;
  }
}

export async function cacheDel(keys) {
  const redis = getRedisClient();
  if (!redis) return 0;
  const list = Array.isArray(keys) ? keys.filter(Boolean) : [keys].filter(Boolean);
  if (list.length === 0) return 0;
  try {
    return await redis.del(list);
  } catch {
    return 0;
  }
}

export async function cacheDelByPattern(pattern) {
  const redis = getRedisClient();
  if (!redis) return 0;
  let deleted = 0;
  try {
    for await (const key of redis.scanIterator({ MATCH: pattern, COUNT: 100 })) {
      await redis.del(key);
      deleted += 1;
    }
  } catch {
    return deleted;
  }
  return deleted;
}

export async function invalidateDevicesCache(deviceIds = []) {
  const unique = [...new Set(deviceIds)];
  if (unique.length > 0) {
    await cacheDel(unique.map((id) => cacheKeys.device(id)));
  }
  await cacheDelByPattern(cacheKeys.devicesListPattern());
}

export async function invalidateDashboardCache() {
  await cacheDel(cacheKeys.dashboardStats());
}

export async function invalidateDevicePredictionsCache(deviceId) {
  await Promise.all([
    cacheDelByPattern(cacheKeys.predictionPattern(deviceId)),
    cacheDelByPattern(cacheKeys.shapPattern(deviceId)),
  ]);
}
