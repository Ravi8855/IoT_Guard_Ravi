import { Device } from '../models/Device.js';
import { SensorReading } from '../models/SensorReading.js';

const HOUR_MS = 3600 * 1000;

function floorToUtcHour(date) {
  const d = new Date(date);
  d.setUTCMinutes(0, 0, 0);
  return d;
}

/**
 * Bulk-insert sensor readings with duplicate filtering per device and upsert Device docs.
 */
export async function ingestSensorReadings(normalizedDocs) {
  const byDevice = new Map();
  for (const doc of normalizedDocs) {
    const devId = doc.metadata.device_id;
    if (!byDevice.has(devId)) byDevice.set(devId, []);
    byDevice.get(devId).push(doc);
  }

  const docsToInsert = [];
  let skippedDuplicates = 0;
  const deviceBulkOps = [];

  for (const [deviceId, docs] of byDevice.entries()) {
    docs.sort((a, b) => a.timestamp - b.timestamp);
    const minTs = docs[0].timestamp;
    const maxTs = docs[docs.length - 1].timestamp;

    // Fetch existing timestamps in range to avoid duplicates in time-series collection
    const existing = await SensorReading.find(
      {
        'metadata.device_id': deviceId,
        timestamp: { $gte: minTs, $lte: maxTs },
      },
      { timestamp: 1, _id: 0 }
    ).lean();

    const existingSet = new Set(existing.map((e) => e.timestamp.getTime()));
    const batchSeen = new Set();

    for (const doc of docs) {
      const key = doc.timestamp.getTime();
      if (existingSet.has(key) || batchSeen.has(key)) {
        skippedDuplicates += 1;
      } else {
        batchSeen.add(key);
        docsToInsert.push(doc);
      }
    }

    const latest = docs[docs.length - 1];
    deviceBulkOps.push({
      updateOne: {
        filter: { device_id: deviceId },
        update: {
          $setOnInsert: {
            device_id: deviceId,
            name: `Machine ${deviceId}`,
          },
          $set: {
            status: latest.status,
            last_seen: latest.timestamp,
            latest_reading: {
              timestamp: latest.timestamp,
              vibration: latest.vibration,
              temperature: latest.temperature,
              pressure: latest.pressure,
            },
          },
        },
        upsert: true,
      },
    });
  }

  let insertedCount = 0;
  if (docsToInsert.length > 0) {
    // Bulk insert in chunks to keep memory & wire sizes predictable
    const CHUNK = 5000;
    for (let i = 0; i < docsToInsert.length; i += CHUNK) {
      const chunk = docsToInsert.slice(i, i + CHUNK);
      const inserted = await SensorReading.insertMany(chunk, { ordered: false });
      insertedCount += inserted.length;
    }
  }

  if (deviceBulkOps.length > 0) {
    const bulkRes = await Device.bulkWrite(deviceBulkOps, { ordered: false });
    if (bulkRes.mongoose?.validationErrors?.length) {
      throw new Error(`Device bulkWrite failed: ${bulkRes.mongoose.validationErrors[0].message}`);
    }
  }

  return {
    received: normalizedDocs.length,
    inserted: insertedCount,
    skipped_duplicates: skippedDuplicates,
    devices_affected: Array.from(byDevice.keys()),
  };
}

/**
 * Aggregate raw sensor readings into 24 consecutive hourly averages matching ML preprocessing.
 * Returns null if fewer than 24 hours of history exist or too few hourly bins are populated.
 */
export async function buildHourlyWindow24h(deviceId, anchorTime = null) {
  let endTime = anchorTime ? new Date(anchorTime) : null;
  if (!endTime || Number.isNaN(endTime.getTime())) {
    const latest = await SensorReading.findOne(
      { 'metadata.device_id': deviceId },
      { timestamp: 1, _id: 0 }
    )
      .sort({ timestamp: -1 })
      .lean();
    if (!latest) {
      return { sufficient: false, reason: `No sensor readings found for device ${deviceId}.` };
    }
    endTime = latest.timestamp;
  }

  const windowEndHour = floorToUtcHour(endTime);
  const windowStartHour = new Date(windowEndHour.getTime() - 23 * HOUR_MS);
  const windowEndExclusive = new Date(windowEndHour.getTime() + HOUR_MS);

  const earliest = await SensorReading.findOne(
    { 'metadata.device_id': deviceId },
    { timestamp: 1, _id: 0 }
  )
    .sort({ timestamp: 1 })
    .lean();

  if (!earliest || earliest.timestamp > new Date(windowStartHour.getTime() + HOUR_MS)) {
    return {
      sufficient: false,
      reason: `Insufficient historical data for ${deviceId}: at least 24 hours of telemetry required.`,
    };
  }

  const buckets = await SensorReading.aggregate([
    {
      $match: {
        'metadata.device_id': deviceId,
        timestamp: { $gte: windowStartHour, $lt: windowEndExclusive },
      },
    },
    {
      $group: {
        _id: {
          $dateTrunc: {
            date: '$timestamp',
            unit: 'hour',
            timezone: 'UTC',
          },
        },
        vibration: { $avg: '$vibration' },
        temperature: { $avg: '$temperature' },
        pressure: { $avg: '$pressure' },
        count: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
  ]);

  if (buckets.length < 18) {
    return {
      sufficient: false,
      reason: `Insufficient hourly coverage for ${deviceId}: found ${buckets.length}/24 populated hours.`,
    };
  }

  const bucketMap = new Map(buckets.map((b) => [b._id.getTime(), b]));
  const readings = [];
  for (let h = 0; h < 24; h += 1) {
    const slot = new Date(windowStartHour.getTime() + h * HOUR_MS);
    const b = bucketMap.get(slot.getTime());
    readings.push({
      timestamp: slot.toISOString(),
      vibration: b && b.vibration != null ? Number(b.vibration.toFixed(6)) : null,
      temperature: b && b.temperature != null ? Number(b.temperature.toFixed(6)) : null,
      pressure: b && b.pressure != null ? Number(b.pressure.toFixed(6)) : null,
    });
  }

  return {
    sufficient: true,
    device_id: deviceId,
    window_start: windowStartHour,
    window_end: windowEndHour,
    populated_hours: buckets.length,
    readings,
  };
}

/**
 * Retrieve paginated sensor history for a device with optional date filtering.
 */
export async function getSensorHistory(deviceId, { from, to, page, limit, skip }) {
  const filter = { 'metadata.device_id': deviceId };
  if (from || to) {
    filter.timestamp = {};
    if (from) filter.timestamp.$gte = new Date(from);
    if (to) filter.timestamp.$lte = new Date(to);
  }

  const [total, items] = await Promise.all([
    SensorReading.countDocuments(filter),
    SensorReading.find(filter)
      .sort({ timestamp: -1 })
      .skip(skip)
      .limit(limit)
      .select({ _id: 0, timestamp: 1, vibration: 1, temperature: 1, pressure: 1, status: 1 })
      .lean(),
  ]);

  return {
    device_id: deviceId,
    total,
    page,
    limit,
    total_pages: Math.ceil(total / limit) || 1,
    readings: items,
  };
}
