import { AppError } from '../middleware/errorHandler.js';
import { assertValidDeviceId, parsePagination } from '../middleware/validate.js';
import { Device } from '../models/Device.js';
import { cacheGet, cacheKeys, cacheSet, cacheTTLs } from '../services/cache.service.js';

export async function listDevices(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 });
    const status = req.query.status ? String(req.query.status).toLowerCase() : '';
    const riskLevel = req.query.risk_level ? String(req.query.risk_level).toLowerCase() : '';
    const queryKey = `p=${page}:l=${limit}:s=${status}:r=${riskLevel}`;
    const key = cacheKeys.devicesList(queryKey);

    const cached = await cacheGet(key);
    if (cached) {
      return res.status(200).json({ ...cached, cache_hit: true });
    }

    const filter = {};
    if (status) filter.status = status;
    if (riskLevel) filter['latest_prediction.risk_level'] = riskLevel;

    const [total, devices] = await Promise.all([
      Device.countDocuments(filter),
      Device.find(filter).sort({ device_id: 1 }).skip(skip).limit(limit).lean(),
    ]);

    const payload = {
      total,
      page,
      limit,
      total_pages: Math.ceil(total / limit) || 1,
      devices,
    };
    await cacheSet(key, payload, cacheTTLs.devices);
    return res.status(200).json({ ...payload, cache_hit: false });
  } catch (err) {
    return next(err);
  }
}

export async function getDeviceById(req, res, next) {
  try {
    const deviceId = assertValidDeviceId(req.params.deviceId);
    const key = cacheKeys.device(deviceId);

    const cached = await cacheGet(key);
    if (cached) {
      return res.status(200).json({ ...cached, cache_hit: true });
    }

    const device = await Device.findOne({ device_id: deviceId }).lean();
    if (!device) {
      throw new AppError(404, `Device "${deviceId}" not found.`);
    }

    await cacheSet(key, device, cacheTTLs.devices);
    return res.status(200).json({ ...device, cache_hit: false });
  } catch (err) {
    return next(err);
  }
}
