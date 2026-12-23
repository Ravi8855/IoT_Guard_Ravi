import { assertValidDeviceId, parsePagination } from '../middleware/validate.js';
import {
  invalidateDashboardCache,
  invalidateDevicesCache,
} from '../services/cache.service.js';
import { getDashboardStats } from '../services/dashboard.service.js';
import { enqueueBatchPrediction } from '../services/prediction.service.js';
import { getSensorHistory, ingestSensorReadings } from '../services/sensor.service.js';
import {
  emitDeviceStatus,
  emitSensorUpdate,
  scheduleDashboardUpdate,
} from '../sockets/realtime.js';

export async function ingestSensors(req, res, next) {
  try {
    const result = await ingestSensorReadings(req.normalizedReadings);
    const triggerPrediction = req.query.predict !== 'false';

    if (result.inserted > 0) {
      // Invalidate affected caches only when new readings were persisted
      await Promise.all([
        invalidateDevicesCache(result.devices_affected),
        invalidateDashboardCache(),
      ]);

      // Emit latest reading & status per affected device after successful DB commit
      const latestByDevice = new Map();
      for (const doc of req.normalizedReadings) {
        const id = doc.metadata.device_id;
        const prev = latestByDevice.get(id);
        if (!prev || doc.timestamp > prev.timestamp) {
          latestByDevice.set(id, doc);
        }
      }
      for (const [deviceId, latest] of latestByDevice.entries()) {
        emitSensorUpdate({
          device_id: deviceId,
          timestamp: latest.timestamp,
          vibration: latest.vibration,
          temperature: latest.temperature,
          pressure: latest.pressure,
          status: latest.status,
        });
        emitDeviceStatus({
          device_id: deviceId,
          status: latest.status,
          last_seen: latest.timestamp,
        });
      }
      scheduleDashboardUpdate(() => getDashboardStats({ bypassCache: true }));
    }

    // Queue coalesced asynchronous batch prediction (avoids calling FastAPI per reading)
    if (triggerPrediction && result.devices_affected.length > 0 && result.inserted > 0) {
      enqueueBatchPrediction(result.devices_affected);
    }

    return res.status(201).json({
      message: 'Sensor readings ingested successfully.',
      received: result.received,
      inserted: result.inserted,
      skipped_duplicates: result.skipped_duplicates,
      devices_updated: result.devices_affected.length,
      prediction_queued: triggerPrediction && result.inserted > 0,
    });
  } catch (err) {
    return next(err);
  }
}

export async function fetchSensorHistory(req, res, next) {
  try {
    const deviceId = assertValidDeviceId(req.params.deviceId);
    const pagination = parsePagination(req.query, { defaultLimit: 100, maxLimit: 2000 });
    const history = await getSensorHistory(deviceId, {
      from: req.query.from,
      to: req.query.to,
      ...pagination,
    });
    return res.status(200).json(history);
  } catch (err) {
    return next(err);
  }
}
