import { parsePagination } from '../middleware/validate.js';
import { Alert } from '../models/Alert.js';
import { Device } from '../models/Device.js';

const HOUR_MS = 3600 * 1000;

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
    if (req.query.type) {
      filter.type = String(req.query.type).trim();
    }
    if (req.query.category) {
      const cat = String(req.query.category).toLowerCase();
      if (cat === 'physical_fault' || cat === 'fault') {
        filter.$or = [{ alert_category: 'physical_fault' }, { type: 'active_fault' }];
      } else if (cat === 'forecast') {
        filter.$or = [
          { alert_category: 'forecast' },
          { alert_category: { $exists: false }, type: 'failure_risk_24h' },
        ];
      }
    }
    if (req.query.acknowledged === 'true' || req.query.acknowledged === 'false') {
      filter.acknowledged = req.query.acknowledged === 'true';
    }

    let windowMeta = null;
    const rangeParam = String(req.query.range || '').toLowerCase();
    const hoursParam = req.query.hours ? Number(req.query.hours) : rangeParam === '24h' ? 24 : null;

    if (hoursParam && Number.isFinite(hoursParam) && hoursParam > 0) {
      const mode = String(req.query.mode || 'auto').toLowerCase();
      const now = new Date();
      let windowEnd = now;
      let windowMode = 'live';

      if (mode !== 'wall') {
        const [latestAlert, latestDevice] = await Promise.all([
          Alert.findOne({}, { timestamp: 1, _id: 0 }).sort({ timestamp: -1 }).lean(),
          Device.findOne({}, { last_seen: 1, _id: 0 }).sort({ last_seen: -1 }).lean(),
        ]);
        const latestTs = Math.max(
          latestAlert?.timestamp ? new Date(latestAlert.timestamp).getTime() : 0,
          latestDevice?.last_seen ? new Date(latestDevice.last_seen).getTime() : 0
        );
        if (latestTs > 0 && now.getTime() - latestTs > hoursParam * HOUR_MS) {
          windowEnd = new Date(latestTs);
          windowMode = 'historical_anchor';
        }
      }

      const windowStart = new Date(windowEnd.getTime() - hoursParam * HOUR_MS);
      filter.timestamp = { $gte: windowStart, $lte: windowEnd };
      windowMeta = {
        hours: hoursParam,
        window_mode: windowMode,
        window_start: windowStart.toISOString(),
        window_end: windowEnd.toISOString(),
      };
    } else if (req.query.from || req.query.to) {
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
      ...(windowMeta ? { window: windowMeta } : {}),
      alerts,
    });
  } catch (err) {
    return next(err);
  }
}
