import { parsePagination } from '../middleware/validate.js';
import { Alert } from '../models/Alert.js';

export async function listAlerts(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 });
    const filter = {};
    if (req.query.severity) {
      filter.severity = String(req.query.severity).toLowerCase();
    }
    if (req.query.device_id) {
      filter.device_id = String(req.query.device_id).trim();
    }
    if (req.query.acknowledged === 'true' || req.query.acknowledged === 'false') {
      filter.acknowledged = req.query.acknowledged === 'true';
    }
    if (req.query.from || req.query.to) {
      filter.timestamp = {};
      if (req.query.from) filter.timestamp.$gte = new Date(req.query.from);
      if (req.query.to) filter.timestamp.$lte = new Date(req.query.to);
    }

    const [total, alerts] = await Promise.all([
      Alert.countDocuments(filter),
      Alert.find(filter).sort({ timestamp: -1 }).skip(skip).limit(limit).lean(),
    ]);

    return res.status(200).json({
      total,
      page,
      limit,
      total_pages: Math.ceil(total / limit) || 1,
      alerts,
    });
  } catch (err) {
    return next(err);
  }
}
