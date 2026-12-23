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
    const rawMethod = String(req.query.explain_method || req.query.method || 'expected_ig').toLowerCase();
    const explainMethod = rawMethod === 'gradient_explainer' ? 'gradient_explainer' : 'expected_ig';
    const force = req.query.force === 'true';
    const anchorTime = req.query.at || null;

    const result = await predictForDevice(deviceId, {
      horizon,
      includeExplanation,
      explainMethod,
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

    if (result.forecast_suppressed) {
      return res.status(200).json({
        cached: false,
        cache_source: result.cache_source,
        forecast_suppressed: true,
        suppression_reason: result.suppression_reason,
        device_status: result.device_status,
        message: result.message,
        prediction: null,
      });
    }

    return res.status(200).json({
      cached: result.cached,
      cache_source: result.cache_source,
      ...(result.stale ? { stale: true } : {}),
      ...(result.ml_unavailable ? { ml_unavailable: true } : {}),
      ...(result.warning ? { warning: result.warning } : {}),
      prediction: result.prediction,
    });
  } catch (err) {
    return next(err);
  }
}
