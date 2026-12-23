import { env } from '../config/env.js';
import { Alert } from '../models/Alert.js';
import { Device } from '../models/Device.js';
import { Prediction } from '../models/Prediction.js';
import {
  emitDeviceStatus,
  emitNewAlert,
  emitPredictionUpdate,
  scheduleDashboardUpdate,
} from '../sockets/realtime.js';
import {
  cacheGet,
  cacheKeys,
  cacheSet,
  cacheTTLs,
  invalidateDashboardCache,
  invalidateDevicesCache,
} from './cache.service.js';
import { getDashboardStats } from './dashboard.service.js';
import { explainSingle, predictBatch, predictSingle } from './ml.service.js';
import { buildHourlyWindow24h } from './sensor.service.js';

// Coalesced asynchronous prediction queue so high-rate ingestion batches ML calls
const pendingDeviceQueue = new Set();
let batchTimer = null;
let flushInProgress = false;

// In-flight single-device request deduplication to prevent duplicate concurrent ML calls
const inFlightPredictions = new Map();

/**
 * Persist a Prediction (idempotently), update Device.latest_prediction,
 * create a deduplicated high-severity forecast Alert if device is not already in FAULT,
 * invalidate affected caches, and emit real-time Socket.IO events after DB writes succeed.
 */
async function savePredictionAndAlert(mlPred, windowMeta, explanation = null) {
  const windowEnd = windowMeta.window_end;
  const windowKey = windowEnd.toISOString();

  const updateFields = {
    failure_probability: mlPred.failure_probability,
    risk_level: mlPred.risk_level,
    alert: mlPred.alert,
    threshold: mlPred.threshold,
    uncertainty: mlPred.uncertainty,
    missing_values_imputed: mlPred.missing_values_imputed ?? 0,
    inference_latency_ms: mlPred.inference_latency_ms ?? null,
    window_start: windowMeta.window_start,
  };
  if (explanation !== null) {
    updateFields.explanation = explanation;
  }

  const prediction = await Prediction.findOneAndUpdate(
    {
      device_id: mlPred.device_id,
      window_end: windowEnd,
      horizon: '24h',
    },
    {
      $set: updateFields,
      $setOnInsert: {
        device_id: mlPred.device_id,
        window_end: windowEnd,
        horizon: '24h',
      },
    },
    {
      upsert: true,
      returnDocument: 'after',
      setDefaultsOnInsert: true,
    }
  );

  // Update Device latest_prediction snapshot if newer or equal
  const updatedDevice = await Device.findOneAndUpdate(
    {
      device_id: mlPred.device_id,
      $or: [
        { 'latest_prediction.timestamp': null },
        { 'latest_prediction.timestamp': { $lte: windowEnd } },
      ],
    },
    {
      $set: {
        latest_prediction: {
          failure_probability: mlPred.failure_probability,
          risk_level: mlPred.risk_level,
          alert: mlPred.alert,
          threshold: mlPred.threshold,
          timestamp: windowEnd,
        },
      },
    },
    { returnDocument: 'after' }
  ).lean();

  let createdAlert = null;
  let isNewAlert = false;
  // Never emit new-failure forecast alerts for machines already in active physical fault
  if (mlPred.alert === true && updatedDevice?.status !== 'fail') {
    const pct = (mlPred.failure_probability * 100).toFixed(1);
    const thrPct = (mlPred.threshold * 100).toFixed(1);

    const existingAlert = await Alert.findOne({
      device_id: mlPred.device_id,
      timestamp: windowEnd,
      type: 'failure_risk_24h',
    }).lean();

    if (!existingAlert) {
      try {
        const doc = await Alert.create({
          device_id: mlPred.device_id,
          timestamp: windowEnd,
          type: 'failure_risk_24h',
          alert_category: 'forecast',
          severity: 'high',
          failure_probability: mlPred.failure_probability,
          threshold: mlPred.threshold,
          message: `High 24h failure risk (${pct}% >= threshold ${thrPct}%) detected for ${mlPred.device_id}.`,
          acknowledged: false,
          prediction_id: prediction._id,
        });
        createdAlert = doc.toObject();
        isNewAlert = true;
      } catch (err) {
        if (err.code !== 11000) throw err;
      }
    } else {
      createdAlert = existingAlert;
    }
  }

  const predObj = prediction.toObject();

  // Populate / refresh Redis caches (1-hour TTL keyed by device + horizon + window + explain method)
  const predKey = cacheKeys.prediction(mlPred.device_id, '24h', windowKey);
  await cacheSet(predKey, predObj, cacheTTLs.prediction);
  if (explanation !== null) {
    const shapKey = cacheKeys.shap(
      mlPred.device_id,
      '24h',
      windowKey,
      explanation.explanation_method || 'expected_ig'
    );
    await cacheSet(shapKey, explanation, cacheTTLs.shap);
  }
  await Promise.all([
    invalidateDevicesCache([mlPred.device_id]),
    invalidateDashboardCache(),
  ]);

  // Emit real-time updates AFTER successful DB commits
  emitPredictionUpdate(predObj);
  if (updatedDevice) {
    emitDeviceStatus({
      device_id: updatedDevice.device_id,
      status: updatedDevice.status,
      risk_level: updatedDevice.latest_prediction?.risk_level ?? null,
      last_seen: updatedDevice.last_seen,
    });
  }
  if (isNewAlert && createdAlert) {
    emitNewAlert(createdAlert);
  }
  scheduleDashboardUpdate(() => getDashboardStats({ bypassCache: true }));

  return { prediction: predObj, alert: createdAlert, isNewAlert };
}

async function _resolvePrediction(
  deviceId,
  { horizon = '24h', includeExplanation = false, explainMethod = 'expected_ig', anchorTime = null, force = false } = {}
) {
  // Check physical machine status: suppress unsupported new-failure forecast when already in FAULT
  const device = await Device.findOne({ device_id: deviceId }, { status: 1, last_seen: 1, _id: 0 }).lean();
  if (device?.status === 'fail') {
    return {
      insufficient: false,
      forecast_suppressed: true,
      suppression_reason: 'active_fault',
      device_status: 'fail',
      cached: false,
      cache_source: 'suppressed_active_fault',
      message:
        'Machine is currently in active FAULT. New-failure 24h forecast is suppressed because the LSTM model predicts onset of new failure from non-failing states.',
      prediction: null,
    };
  }

  const windowMeta = await buildHourlyWindow24h(deviceId, anchorTime);
  if (!windowMeta.sufficient) {
    return { insufficient: true, reason: windowMeta.reason };
  }

  const safeMethod = explainMethod === 'gradient_explainer' ? 'gradient_explainer' : 'expected_ig';
  const windowKey = windowMeta.window_end.toISOString();
  const predKey = cacheKeys.prediction(deviceId, horizon, windowKey);
  const shapKey = cacheKeys.shap(deviceId, horizon, windowKey, safeMethod);

  // 1. Check Redis cache first (unless force=true)
  if (!force) {
    const cachedPred = await cacheGet(predKey);
    if (cachedPred) {
      if (!includeExplanation) {
        return { insufficient: false, cached: true, cache_source: 'redis', prediction: cachedPred };
      }
      const cachedShap = await cacheGet(shapKey);
      if (cachedShap) {
        return {
          insufficient: false,
          cached: true,
          cache_source: 'redis',
          prediction: { ...cachedPred, explanation: cachedShap },
        };
      }
    }
  }

  // 2. Check MongoDB stored prediction to prevent duplicate ML calls & duplicate alerts
  const existing = await Prediction.findOne({
    device_id: deviceId,
    window_end: windowMeta.window_end,
    horizon,
  }).lean();

  const existingMethodMatches =
    existing?.explanation &&
    (existing.explanation.explanation_method || 'expected_ig') === safeMethod;

  if (existing && !force && (!includeExplanation || existingMethodMatches)) {
    await cacheSet(predKey, existing, cacheTTLs.prediction);
    if (existing.explanation) {
      await cacheSet(
        cacheKeys.shap(
          deviceId,
          horizon,
          windowKey,
          existing.explanation.explanation_method || 'expected_ig'
        ),
        existing.explanation,
        cacheTTLs.shap
      );
    }
    return {
      insufficient: false,
      cached: true,
      cache_source: 'mongodb',
      prediction: existing,
    };
  }

  // 3. Call FastAPI ML service (gracefully degrade to stale stored prediction if ML is unreachable)
  let mlRes;
  let explanation = null;
  try {
    if (includeExplanation) {
      mlRes = await explainSingle(deviceId, windowMeta.readings, safeMethod);
      explanation = {
        explainer: mlRes.explainer,
        explanation_method: mlRes.explanation_method || safeMethod,
        base_value: mlRes.base_value,
        contributions: mlRes.contributions,
        main_risk_increasing_sensor: mlRes.main_risk_increasing_sensor,
        hourly_shap: mlRes.hourly_shap,
        ...(mlRes.reconstruction_residual !== undefined
          ? { reconstruction_residual: mlRes.reconstruction_residual }
          : {}),
        ...(mlRes.reconstructed_probability !== undefined
          ? { reconstructed_probability: mlRes.reconstructed_probability }
          : {}),
        ...(mlRes.nsamples !== undefined ? { nsamples: mlRes.nsamples } : {}),
      };
    } else {
      mlRes = await predictSingle(deviceId, windowMeta.readings);
    }
  } catch (err) {
    if (!force && (err.statusCode === 503 || err.statusCode === 502)) {
      const latestStored =
        existing ||
        (await Prediction.findOne({ device_id: deviceId, horizon })
          .sort({ window_end: -1 })
          .lean());
      if (latestStored) {
        return {
          insufficient: false,
          cached: true,
          stale: true,
          ml_unavailable: true,
          cache_source: 'mongodb_fallback',
          warning: `ML service unavailable (${err.message}); returning most recent stored forecast.`,
          prediction: latestStored,
        };
      }
    }
    throw err;
  }

  const { prediction, alert, isNewAlert } = await savePredictionAndAlert(mlRes, windowMeta, explanation);
  return {
    insufficient: false,
    cached: false,
    cache_source: 'ml_service',
    prediction,
    alert_created: Boolean(isNewAlert && alert),
  };
}

/**
 * Predict 24h failure risk for a single device with in-flight request deduplication.
 */
export async function predictForDevice(deviceId, options = {}) {
  const {
    horizon = '24h',
    includeExplanation = false,
    explainMethod = 'expected_ig',
    anchorTime = null,
    force = false,
  } = options;
  const dedupeKey = `${deviceId}:${horizon}:${includeExplanation}:${explainMethod}:${anchorTime || 'latest'}:${force}`;

  if (inFlightPredictions.has(dedupeKey)) {
    return inFlightPredictions.get(dedupeKey);
  }

  const promise = _resolvePrediction(deviceId, options).finally(() => {
    inFlightPredictions.delete(dedupeKey);
  });
  inFlightPredictions.set(dedupeKey, promise);
  return promise;
}

/**
 * Run batch predictions for multiple devices using FastAPI /predict/batch,
 * skipping devices without 24h history, currently in FAULT, or already predicted for their latest hour.
 */
export async function runBatchPredictions(deviceIds, { chunkSize = 50, force = false } = {}) {
  const readyWindows = [];
  let skippedInsufficient = 0;
  let skippedDuplicate = 0;
  let skippedActiveFault = 0;

  const deviceDocs = await Device.find(
    { device_id: { $in: deviceIds } },
    { device_id: 1, status: 1, _id: 0 }
  ).lean();
  const statusMap = new Map(deviceDocs.map((d) => [d.device_id, d.status]));

  for (const deviceId of deviceIds) {
    if (statusMap.get(deviceId) === 'fail') {
      skippedActiveFault += 1;
      continue;
    }

    const windowMeta = await buildHourlyWindow24h(deviceId);
    if (!windowMeta.sufficient) {
      skippedInsufficient += 1;
      continue;
    }

    if (!force) {
      const exists = await Prediction.exists({
        device_id: deviceId,
        window_end: windowMeta.window_end,
        horizon: '24h',
      });
      if (exists) {
        skippedDuplicate += 1;
        continue;
      }
    }

    readyWindows.push(windowMeta);
  }

  let predictedCount = 0;
  let alertsTriggered = 0;

  for (let i = 0; i < readyWindows.length; i += chunkSize) {
    const slice = readyWindows.slice(i, i + chunkSize);
    const payload = slice.map((w) => ({
      device_id: w.device_id,
      readings: w.readings,
    }));

    const batchRes = await predictBatch(payload);
    for (let j = 0; j < batchRes.predictions.length; j += 1) {
      const mlPred = batchRes.predictions[j];
      const windowMeta = slice[j];
      const { isNewAlert } = await savePredictionAndAlert(mlPred, windowMeta, null);
      predictedCount += 1;
      if (isNewAlert) alertsTriggered += 1;
    }
  }

  return {
    requested: deviceIds.length,
    predicted: predictedCount,
    alerts_triggered: alertsTriggered,
    skipped_insufficient: skippedInsufficient,
    skipped_duplicate: skippedDuplicate,
    skipped_active_fault: skippedActiveFault,
  };
}

/**
 * Queue devices for debounced, coalesced asynchronous batch prediction.
 */
export function enqueueBatchPrediction(deviceIds) {
  for (const id of deviceIds) {
    if (id) pendingDeviceQueue.add(id);
  }
  if (batchTimer) return;

  batchTimer = setTimeout(async () => {
    batchTimer = null;
    if (flushInProgress || pendingDeviceQueue.size === 0) return;

    const batch = Array.from(pendingDeviceQueue);
    pendingDeviceQueue.clear();
    flushInProgress = true;
    try {
      const summary = await runBatchPredictions(batch);
      if (summary.predicted > 0 || summary.alerts_triggered > 0 || summary.skipped_active_fault > 0) {
        console.log('Coalesced async batch prediction complete:', summary);
      }
    } catch (err) {
      console.error('Coalesced async batch prediction error (backend continues serving):', err.message);
    } finally {
      flushInProgress = false;
      if (pendingDeviceQueue.size > 0) {
        enqueueBatchPrediction([]);
      }
    }
  }, env.PREDICT_BATCH_DELAY_MS);
}
