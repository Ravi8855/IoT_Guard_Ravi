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

const STALE_THRESHOLD_HOURS = 24;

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
    forecastHighAlerts,
    physicalFaultAlerts,
    totalAlerts,
    avgRiskAgg,
    latestDeviceDoc,
  ] = await Promise.all([
    Device.countDocuments(),
    Device.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Device.aggregate([
      // Exclude currently failing devices from active forecast-risk bucket counts if desired,
      // while preserving total visibility via by_risk_level_all.
      { $group: { _id: '$latest_prediction.risk_level', count: { $sum: 1 } } },
    ]),
    SensorReading.estimatedDocumentCount(),
    Prediction.countDocuments(),
    Alert.countDocuments({ severity: 'high', acknowledged: false }),
    Alert.countDocuments({
      severity: 'high',
      acknowledged: false,
      $or: [
        { alert_category: 'forecast' },
        { alert_category: { $exists: false }, type: 'failure_risk_24h' },
      ],
    }),
    Alert.countDocuments({
      acknowledged: false,
      $or: [{ alert_category: 'physical_fault' }, { type: 'active_fault' }],
    }),
    Alert.countDocuments(),
    Device.aggregate([
      {
        $match: {
          status: { $ne: 'fail' },
          'latest_prediction.failure_probability': { $ne: null },
        },
      },
      { $group: { _id: null, avgProb: { $avg: '$latest_prediction.failure_probability' } } },
    ]),
    Device.findOne({ last_seen: { $ne: null } }, { last_seen: 1, _id: 0 })
      .sort({ last_seen: -1 })
      .lean(),
  ]);

  const toMap = (arr, keys) => {
    const out = {};
    for (const k of keys) out[k] = 0;
    for (const item of arr) {
      if (item._id != null) out[item._id] = item.count;
    }
    return out;
  };

  const latestReadingTs = latestDeviceDoc?.last_seen
    ? new Date(latestDeviceDoc.last_seen)
    : null;
  const ageHours = latestReadingTs
    ? Math.max(0, (Date.now() - latestReadingTs.getTime()) / (3600 * 1000))
    : null;
  const isStale = ageHours !== null ? ageHours > STALE_THRESHOLD_HOURS : true;

  const stats = {
    devices: {
      total: totalDevices,
      by_status: toMap(statusBreakdown, ['normal', 'degraded', 'fail']),
      by_risk_level: toMap(riskBreakdown, ['low', 'medium', 'high']),
      active_faults: statusBreakdown.find((s) => s._id === 'fail')?.count || 0,
    },
    readings: {
      total: totalReadings,
      latest_timestamp: latestReadingTs ? latestReadingTs.toISOString() : null,
      data_age_hours: ageHours !== null ? Number(ageHours.toFixed(1)) : null,
      is_stale: isStale,
      data_mode: isStale ? 'historical_demo' : 'live',
    },
    predictions: {
      total: totalPredictions,
      average_failure_probability:
        avgRiskAgg.length > 0 ? Number(avgRiskAgg[0].avgProb.toFixed(4)) : null,
    },
    alerts: {
      total: totalAlerts,
      active_high: activeHighAlerts,
      forecast_high: forecastHighAlerts,
      physical_faults: physicalFaultAlerts,
    },
    timestamp: new Date().toISOString(),
  };

  await cacheSet(key, stats, cacheTTLs.dashboard);
  return { ...stats, cache_hit: false };
}

export { invalidateDashboardCache };
