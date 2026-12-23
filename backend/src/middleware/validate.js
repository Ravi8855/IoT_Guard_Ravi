import { AppError } from './errorHandler.js';

const VALID_STATUSES = new Set(['normal', 'degraded', 'fail']);
const DEVICE_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

export function parsePagination(query, { defaultLimit = 50, maxLimit = 500 } = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const rawLimit = Number.parseInt(query.limit, 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(rawLimit, maxLimit)
    : defaultLimit;
  return { page, limit, skip: (page - 1) * limit };
}

export function assertValidDeviceId(deviceId) {
  if (!deviceId || !DEVICE_ID_REGEX.test(String(deviceId).trim())) {
    throw new AppError(400, `Invalid device_id: "${deviceId}"`);
  }
  return String(deviceId).trim();
}

export function validateIngestPayload(req, _res, next) {
  const { readings } = req.body || {};
  if (!Array.isArray(readings) || readings.length === 0) {
    return next(new AppError(400, 'Request body must include a non-empty "readings" array.'));
  }
  if (readings.length > 50000) {
    return next(new AppError(400, 'Maximum 50,000 readings allowed per ingest request.'));
  }

  const normalized = [];
  for (let i = 0; i < readings.length; i += 1) {
    const r = readings[i];
    if (!r || typeof r !== 'object') {
      return next(new AppError(400, `Reading at index ${i} must be an object.`));
    }
    const deviceId = r.device_id ? String(r.device_id).trim() : '';
    if (!DEVICE_ID_REGEX.test(deviceId)) {
      return next(new AppError(400, `Invalid device_id at index ${i}.`));
    }
    const ts = new Date(r.timestamp);
    if (Number.isNaN(ts.getTime())) {
      return next(new AppError(400, `Invalid timestamp at index ${i}.`));
    }
    const status = r.status ? String(r.status).toLowerCase() : 'normal';
    if (!VALID_STATUSES.has(status)) {
      return next(new AppError(400, `Invalid status "${status}" at index ${i}.`));
    }

    const numOrNull = (val, field) => {
      if (val === null || val === undefined || val === '') return null;
      const n = Number(val);
      if (!Number.isFinite(n) || n <= 0) {
        throw new AppError(400, `Invalid ${field} value "${val}" at index ${i} (must be positive or null).`);
      }
      return n;
    };

    try {
      normalized.push({
        timestamp: ts,
        metadata: { device_id: deviceId },
        vibration: numOrNull(r.vibration, 'vibration'),
        temperature: numOrNull(r.temperature, 'temperature'),
        pressure: numOrNull(r.pressure, 'pressure'),
        status,
      });
    } catch (err) {
      return next(err);
    }
  }

  req.normalizedReadings = normalized;
  return next();
}
