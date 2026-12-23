import { Alert } from '../models/Alert.js';
import { Device } from '../models/Device.js';
import { Prediction } from '../models/Prediction.js';
import { SensorReading } from '../models/SensorReading.js';
import {
  cacheGet,
  cacheKeys,
  cacheSet,
  cacheTTLs,
  invalidateDashboardCache,
} from './cache.service.js';

export async function getDashboardStats({ bypassCache = false } = {}) {
  const key = cacheKeys.dashboardStats();
  if (!bypassCache) {
    const cached = await cacheGet(key);
    if (cached) {
      return { ...cached, cache_hit: true };
    }
  }

  const [
    totalDevices,
    statusBreakdown,
    riskBreakdown,
    totalReadings,
    totalPredictions,
    activeHighAlerts,
    totalAlerts,
    avgRiskAgg,
  ] = await Promise.all([
    Device.countDocuments(),
    Device.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Device.aggregate([{ $group: { _id: '$latest_prediction.risk_level', count: { $sum: 1 } } }]),
    SensorReading.estimatedDocumentCount(),
    Prediction.countDocuments(),
    Alert.countDocuments({ severity: 'high', acknowledged: false }),
    Alert.countDocuments(),
    Device.aggregate([
      { $match: { 'latest_prediction.failure_probability': { $ne: null } } },
      { $group: { _id: null, avgProb: { $avg: '$latest_prediction.failure_probability' } } },
    ]),
  ]);

  const toMap = (arr, keys) => {
    const out = {};
    for (const k of keys) out[k] = 0;
    for (const item of arr) {
      if (item._id != null) out[item._id] = item.count;
    }
    return out;
  };

  const stats = {
    devices: {
      total: totalDevices,
      by_status: toMap(statusBreakdown, ['normal', 'degraded', 'fail']),
      by_risk_level: toMap(riskBreakdown, ['low', 'medium', 'high']),
    },
    readings: {
      total: totalReadings,
    },
    predictions: {
      total: totalPredictions,
      average_failure_probability:
        avgRiskAgg.length > 0 ? Number(avgRiskAgg[0].avgProb.toFixed(4)) : null,
    },
    alerts: {
      total: totalAlerts,
      active_high: activeHighAlerts,
    },
    timestamp: new Date().toISOString(),
  };

  await cacheSet(key, stats, cacheTTLs.dashboard);
  return { ...stats, cache_hit: false };
}

export { invalidateDashboardCache };
