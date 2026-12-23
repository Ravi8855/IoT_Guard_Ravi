import { AppError } from '../middleware/errorHandler.js';
import { assertValidDeviceId } from '../middleware/validate.js';
import { predictForDevice } from '../services/prediction.service.js';

export async function getPrediction(req, res, next) {
  try {
    const deviceId = assertValidDeviceId(req.params.deviceId);
    const horizon = String(req.query.horizon || '24h').toLowerCase();
    if (horizon !== '24h') {
      throw new AppError(400, `Unsupported horizon "${horizon}". Only "24h" is supported.`);
    }

    const includeExplanation =
      req.query.explain === 'true' || req.query.include_explanation === 'true';
    const force = req.query.force === 'true';
    const anchorTime = req.query.at || null;

    const result = await predictForDevice(deviceId, {
      horizon,
      includeExplanation,
      anchorTime,
      force,
    });

    if (result.insufficient) {
      return res.status(422).json({
        error: 'Insufficient Data',
        message: result.reason,
        device_id: deviceId,
      });
    }

    return res.status(200).json({
      cached: result.cached,
      cache_source: result.cache_source,
      prediction: result.prediction,
    });
  } catch (err) {
    return next(err);
  }
}
