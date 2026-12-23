import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Alert } from '../src/models/Alert.js';
import { Device } from '../src/models/Device.js';
import { Prediction } from '../src/models/Prediction.js';
import { SensorReading } from '../src/models/SensorReading.js';
import * as mlService from '../src/services/ml.service.js';
import { runBatchPredictions } from '../src/services/prediction.service.js';
import {
  cacheDel,
  cacheDelByPattern,
  cacheGet,
  cacheKeys,
  cacheSet,
  invalidateDevicePredictionsCache,
} from '../src/services/cache.service.js';
import {
  emitDeviceStatus,
  emitNewAlert,
  emitPredictionUpdate,
  emitSensorUpdate,
  initRealtime,
  resetRealtimeDedupeState,
  scheduleDashboardUpdate,
} from '../src/sockets/realtime.js';
import app from '../src/app.js';

const TEST_MONGO_URI = process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017/iotguard_step9_test';

function buildHourlyReadings(deviceId, startIso, count = 24, status = 'normal') {
  const startMs = new Date(startIso).getTime();
  const rows = [];
  for (let h = 0; h < count; h += 1) {
    rows.push({
      device_id: deviceId,
      timestamp: new Date(startMs + h * 3600 * 1000).toISOString(),
      vibration: Number((2.1 + h * 0.05).toFixed(3)),
      temperature: Number((65.0 + h * 0.3).toFixed(3)),
      pressure: Number((99.0 - h * 0.25).toFixed(3)),
      status: h === count - 1 ? status : 'normal',
    });
  }
  return rows;
}

const mockMlPrediction = (deviceId, ts, override = {}) => ({
  device_id: deviceId,
  failure_probability: 0.85,
  risk_level: 'high',
  alert: true,
  threshold: 0.78,
  uncertainty: {
    method: 'mc_dropout',
    n_samples: 30,
    mean: 0.84,
    std: 0.03,
    lower_95: 0.78,
    upper_95: 0.91,
  },
  missing_values_imputed: 0,
  inference_latency_ms: 12.5,
  timestamp: ts,
  ...override,
});

beforeAll(async () => {
  await mongoose.connect(TEST_MONGO_URI);
  await Promise.all([
    Device.init(),
    SensorReading.init(),
    Prediction.init(),
    Alert.init(),
  ]);
});

afterAll(async () => {
  // Drop ONLY the isolated test database (never touches iotguard or Atlas)
  if (mongoose.connection.name === 'iotguard_step9_test') {
    await mongoose.connection.dropDatabase();
  }
  await mongoose.disconnect();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  resetRealtimeDedupeState();
  await Promise.all([
    Device.deleteMany({}),
    SensorReading.deleteMany({}),
    Prediction.deleteMany({}),
    Alert.deleteMany({}),
  ]);
});

describe('Health & Error Handling', () => {
  it('GET /api/health returns connected MongoDB and graceful Redis status', async () => {
    vi.spyOn(mlService, 'checkMlHealth').mockResolvedValue({
      status: 'ok',
      model_loaded: true,
      threshold: 0.78,
    });
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.mongodb).toBe('connected');
    expect(res.body.redis_connected).toBe(false);
    expect(res.body.ml_service).toBe('ok');
  });

  it('GET /api/health reports ML unreachable gracefully without crashing', async () => {
    vi.spyOn(mlService, 'checkMlHealth').mockResolvedValue({ status: 'unreachable', error: 'ECONNREFUSED' });
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.ml_service).toBe('unreachable');
  });

  it('returns 404 for unknown route', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
  });

  it('returns 400 for malformed JSON payload', async () => {
    const res = await request(app)
      .post('/api/sensors/ingest')
      .set('Content-Type', 'application/json')
      .send('{ bad json');
    expect(res.status).toBe(400);
  });
});

describe('Sensor Ingestion, Deduplication & Out-of-Order Guard', () => {
  it('rejects invalid ingest payloads', async () => {
    expect((await request(app).post('/api/sensors/ingest').send({})).status).toBe(400);
    expect((await request(app).post('/api/sensors/ingest').send({ readings: [null] })).status).toBe(400);
    expect(
      (await request(app).post('/api/sensors/ingest').send({ readings: [{ device_id: 'bad id!', timestamp: '2024-01-01T00:00:00Z' }] })).status
    ).toBe(400);
    expect(
      (await request(app).post('/api/sensors/ingest').send({ readings: [{ device_id: 'MCH_001', timestamp: 'not-a-date' }] })).status
    ).toBe(400);
    expect(
      (await request(app).post('/api/sensors/ingest').send({ readings: [{ device_id: 'MCH_001', timestamp: '2024-01-01T00:00:00Z', status: 'broken' }] })).status
    ).toBe(400);
    expect(
      (await request(app).post('/api/sensors/ingest').send({ readings: [{ device_id: 'MCH_001', timestamp: '2024-01-01T00:00:00Z', pressure: -10 }] })).status
    ).toBe(400);
  });

  it('bulk inserts readings, skips duplicates, and guards out-of-order device updates', async () => {
    const batch = buildHourlyReadings('MCH_001', '2024-01-25T00:00:00Z', 24, 'normal');
    const r1 = await request(app).post('/api/sensors/ingest?predict=false').send({ readings: batch });
    expect(r1.status).toBe(201);
    expect(r1.body.inserted).toBe(24);
    expect(r1.body.skipped_duplicates).toBe(0);

    // Re-ingest exact same readings -> all duplicates skipped
    const r2 = await request(app).post('/api/sensors/ingest?predict=false').send({ readings: batch });
    expect(r2.status).toBe(201);
    expect(r2.body.inserted).toBe(0);
    expect(r2.body.skipped_duplicates).toBe(24);

    // Send older out-of-order reading with status='fail' -> must NOT overwrite newer normal Device status
    const older = [{
      device_id: 'MCH_001',
      timestamp: '2024-01-24T12:00:00Z',
      vibration: 9.0,
      temperature: 105.0,
      pressure: 65.0,
      status: 'fail',
    }];
    const r3 = await request(app).post('/api/sensors/ingest?predict=false').send({ readings: older });
    expect(r3.status).toBe(201);
    const dev = await request(app).get('/api/devices/MCH_001');
    expect(dev.status).toBe(200);
    expect(dev.body.status).toBe('normal');
    expect(new Date(dev.body.last_seen).toISOString()).toBe('2024-01-25T23:00:00.000Z');
  });

  it('creates physical fault alert separated from forecast alerts on active fail status', async () => {
    const readings = buildHourlyReadings('MCH_009', '2024-01-25T00:00:00Z', 24, 'fail');
    const res = await request(app).post('/api/sensors/ingest?predict=false').send({ readings });
    expect(res.status).toBe(201);
    expect(res.body.fault_alerts_created).toBe(1);

    const faultAlerts = await request(app).get('/api/alerts?category=physical_fault');
    expect(faultAlerts.status).toBe(200);
    expect(faultAlerts.body.total).toBe(1);
    expect(faultAlerts.body.alerts[0].type).toBe('active_fault');
    expect(faultAlerts.body.alerts[0].alert_category).toBe('physical_fault');
    expect(faultAlerts.body.alerts[0].failure_probability).toBeNull();
  });

  it('paginates sensor history with date filters', async () => {
    const readings = buildHourlyReadings('MCH_002', '2024-01-25T00:00:00Z', 10, 'normal');
    await request(app).post('/api/sensors/ingest?predict=false').send({ readings });

    const res = await request(app).get(
      '/api/sensors/MCH_002/history?page=1&limit=4&from=2024-01-25T02:00:00Z&to=2024-01-25T08:00:00Z'
    );
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(7);
    expect(res.body.readings).toHaveLength(4);
  });
});

describe('Devices & Dashboard APIs', () => {
  it('lists/filters devices and returns 404/400 on missing or invalid deviceId', async () => {
    await request(app).post('/api/sensors/ingest?predict=false').send({
      readings: buildHourlyReadings('MCH_010', '2024-01-25T00:00:00Z', 3, 'degraded'),
    });
    const listRes = await request(app).get('/api/devices?status=degraded');
    expect(listRes.status).toBe(200);
    expect(listRes.body.total).toBe(1);
    expect(listRes.body.devices[0].device_id).toBe('MCH_010');

    expect((await request(app).get('/api/devices/MCH_999')).status).toBe(404);
    expect((await request(app).get('/api/devices/bad!id')).status).toBe(400);
  });

  it('returns dashboard stats with freshness metadata and separated alert counts', async () => {
    await request(app).post('/api/sensors/ingest?predict=false').send({
      readings: buildHourlyReadings('MCH_011', '2024-01-25T00:00:00Z', 24, 'fail'),
    });
    const res = await request(app).get('/api/dashboard/stats');
    expect(res.status).toBe(200);
    expect(res.body.devices.total).toBe(1);
    expect(res.body.devices.active_faults).toBe(1);
    expect(res.body.readings.is_stale).toBe(true);
    expect(res.body.readings.data_mode).toBe('historical_demo');
    expect(res.body.alerts.physical_faults).toBe(1);
    expect(res.body.alerts.forecast_high).toBe(0);
  });
});

describe('Predictions, Active Fault Suppression, In-Flight Dedupe & ML Fallback', () => {
  it('rejects unsupported horizon and insufficient history', async () => {
    expect((await request(app).get('/api/predict/MCH_001?horizon=48h')).status).toBe(400);
    await request(app).post('/api/sensors/ingest?predict=false').send({
      readings: buildHourlyReadings('MCH_003', '2024-01-25T00:00:00Z', 5, 'normal'),
    });
    const res = await request(app).get('/api/predict/MCH_003?horizon=24h');
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('Insufficient Data');
  });

  it('suppresses new-failure forecast for machines already in active FAULT', async () => {
    const spy = vi.spyOn(mlService, 'predictSingle');
    await request(app).post('/api/sensors/ingest?predict=false').send({
      readings: buildHourlyReadings('MCH_004', '2024-01-25T00:00:00Z', 24, 'fail'),
    });
    const res = await request(app).get('/api/predict/MCH_004?horizon=24h');
    expect(res.status).toBe(200);
    expect(res.body.forecast_suppressed).toBe(true);
    expect(res.body.suppression_reason).toBe('active_fault');
    expect(res.body.prediction).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent in-flight predictions and persists forecast alert once', async () => {
    await request(app).post('/api/sensors/ingest?predict=false').send({
      readings: buildHourlyReadings('MCH_005', '2024-01-25T00:00:00Z', 24, 'normal'),
    });

    const spy = vi.spyOn(mlService, 'predictSingle').mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(mockMlPrediction('MCH_005', '2024-01-25T23:00:00.000Z')), 40))
    );

    const [a, b] = await Promise.all([
      request(app).get('/api/predict/MCH_005?horizon=24h'),
      request(app).get('/api/predict/MCH_005?horizon=24h'),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);

    const alerts = await request(app).get('/api/alerts?category=forecast');
    expect(alerts.body.total).toBe(1);
    expect(alerts.body.alerts[0].alert_category).toBe('forecast');
    expect(alerts.body.alerts[0].severity).toBe('high');

    // Subsequent call reads from MongoDB cache
    const c = await request(app).get('/api/predict/MCH_005?horizon=24h');
    expect(c.body.cached).toBe(true);
    expect(c.body.cache_source).toBe('mongodb');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('returns SHAP explanation with reconstruction residual when explain=true', async () => {
    await request(app).post('/api/sensors/ingest?predict=false').send({
      readings: buildHourlyReadings('MCH_006', '2024-01-25T00:00:00Z', 24, 'normal'),
    });
    vi.spyOn(mlService, 'explainSingle').mockResolvedValue({
      ...mockMlPrediction('MCH_006', '2024-01-25T23:00:00.000Z'),
      explainer: 'ExpectedGradients-IG (48 steps)',
      base_value: 0.2667,
      reconstructed_probability: 0.842,
      reconstruction_residual: 0.008,
      nsamples: 48,
      contributions: [
        { sensor: 'vibration', signed_contribution: 0.35, abs_contribution: 0.35, relative_importance: 60, direction: 'increases_risk' },
        { sensor: 'pressure', signed_contribution: 0.15, abs_contribution: 0.15, relative_importance: 26, direction: 'increases_risk' },
        { sensor: 'temperature', signed_contribution: 0.08, abs_contribution: 0.08, relative_importance: 14, direction: 'increases_risk' },
      ],
      main_risk_increasing_sensor: 'vibration',
      hourly_shap: { vibration: Array(24).fill(0.01), temperature: Array(24).fill(0.003), pressure: Array(24).fill(0.006) },
    });

    const res = await request(app).get('/api/predict/MCH_006?horizon=24h&explain=true');
    expect(res.status).toBe(200);
    expect(res.body.prediction.explanation.reconstruction_residual).toBe(0.008);
    expect(res.body.prediction.explanation.main_risk_increasing_sensor).toBe('vibration');
  });

  it('gracefully returns stale stored forecast when ML service is unavailable', async () => {
    await request(app).post('/api/sensors/ingest?predict=false').send({
      readings: buildHourlyReadings('MCH_007', '2024-01-25T00:00:00Z', 24, 'normal'),
    });
    vi.spyOn(mlService, 'predictSingle').mockResolvedValueOnce(
      mockMlPrediction('MCH_007', '2024-01-25T23:00:00.000Z')
    );
    expect((await request(app).get('/api/predict/MCH_007?horizon=24h')).status).toBe(200);

    // Add 1 more hour so a new forecast would normally call ML, then fail ML with 503
    await request(app).post('/api/sensors/ingest?predict=false').send({
      readings: [{
        device_id: 'MCH_007',
        timestamp: '2024-01-26T00:00:00Z',
        vibration: 3.1,
        temperature: 75.0,
        pressure: 91.0,
        status: 'degraded',
      }],
    });
    const downErr = new Error('ML Service unreachable');
    downErr.statusCode = 503;
    vi.spyOn(mlService, 'predictSingle').mockRejectedValueOnce(downErr);

    const res = await request(app).get('/api/predict/MCH_007?horizon=24h');
    expect(res.status).toBe(200);
    expect(res.body.stale).toBe(true);
    expect(res.body.ml_unavailable).toBe(true);
    expect(res.body.cache_source).toBe('mongodb_fallback');
  });
});

describe('Alerts Last-24-Hour & Category Filters', () => {
  it('filters alerts to last 24h window anchored to historical data when data is >24h old', async () => {
    await Alert.insertMany([
      {
        device_id: 'MCH_001',
        timestamp: new Date('2024-01-30T23:00:00Z'),
        type: 'failure_risk_24h',
        alert_category: 'forecast',
        severity: 'high',
        failure_probability: 0.91,
        threshold: 0.78,
        message: 'Recent historical alert',
      },
      {
        device_id: 'MCH_002',
        timestamp: new Date('2024-01-20T10:00:00Z'),
        type: 'failure_risk_24h',
        alert_category: 'forecast',
        severity: 'high',
        failure_probability: 0.85,
        threshold: 0.78,
        message: 'Old alert outside 24h window',
      },
    ]);

    const res = await request(app).get('/api/alerts?range=24h');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.alerts[0].device_id).toBe('MCH_001');
    expect(res.body.window.window_mode).toBe('historical_anchor');

    // Explicit wall-clock mode excludes historical 2024 alerts
    const wallRes = await request(app).get('/api/alerts?range=24h&mode=wall');
    expect(wallRes.status).toBe(200);
    expect(wallRes.body.total).toBe(0);
    expect(wallRes.body.window.window_mode).toBe('live');
  });
});

describe('Socket.IO /realtime Dedupe & Stale Guards', () => {
  it('suppresses duplicate sensors, identical predictions, duplicate alerts, and stale risk flips', () => {
    const emit = vi.fn();
    const fakeNsp = {
      on: vi.fn(),
      to: vi.fn(() => ({ to: vi.fn(() => ({ emit })), emit })),
    };
    initRealtime({ of: () => fakeNsp });

    expect(emitSensorUpdate({ device_id: 'MCH_001', timestamp: '2024-01-25T10:00:00Z', vibration: 2.1, temperature: 65, pressure: 99, status: 'normal' })).toBe(true);
    expect(emitSensorUpdate({ device_id: 'MCH_001', timestamp: '2024-01-25T10:00:00Z', vibration: 2.1, temperature: 65, pressure: 99, status: 'normal' })).toBe(false);
    expect(emitSensorUpdate({ device_id: 'MCH_001', timestamp: '2024-01-25T09:00:00Z', vibration: 2.0, temperature: 64, pressure: 99, status: 'normal' })).toBe(false);

    const pred = { device_id: 'MCH_001', window_end: '2024-01-25T10:00:00Z', failure_probability: 0.85, risk_level: 'high', alert: true };
    expect(emitPredictionUpdate(pred)).toBe(true);
    expect(emitPredictionUpdate(pred)).toBe(false); // identical same-hour duplicate suppressed
    expect(emitPredictionUpdate({ ...pred, window_end: '2024-01-25T09:00:00Z' })).toBe(false); // stale dropped

    // Device status preserves last known risk_level when sensor update omits it
    expect(emitDeviceStatus({ device_id: 'MCH_001', status: 'normal', risk_level: 'high' })).toBe(true);
    expect(emitDeviceStatus({ device_id: 'MCH_001', status: 'normal' })).toBe(false);

    // Alert emitted only once per ID
    const alert = { _id: 'a1', device_id: 'MCH_001', timestamp: '2024-01-25T10:00:00Z', severity: 'high', type: 'failure_risk_24h', message: 'msg' };
    expect(emitNewAlert(alert)).toBe(true);
    expect(emitNewAlert(alert)).toBe(false);

    // Debounced dashboard update fires cleanly
    scheduleDashboardUpdate(async () => ({ devices: { total: 1 } }), 10);
  });
});

describe('Batch Predictions & Graceful Cache Helpers', () => {
  it('skips active FAULT devices, insufficient data, and duplicates in runBatchPredictions', async () => {
    await request(app).post('/api/sensors/ingest?predict=false').send({
      readings: [
        ...buildHourlyReadings('MCH_OK', '2024-01-25T00:00:00Z', 24, 'normal'),
        ...buildHourlyReadings('MCH_FLT', '2024-01-25T00:00:00Z', 24, 'fail'),
        ...buildHourlyReadings('MCH_LOW', '2024-01-25T00:00:00Z', 5, 'normal'),
      ],
    });
    const batchSpy = vi.spyOn(mlService, 'predictBatch').mockResolvedValue({
      count: 1,
      predictions: [mockMlPrediction('MCH_OK', '2024-01-25T23:00:00.000Z')],
      total_latency_ms: 25,
    });

    const first = await runBatchPredictions(['MCH_OK', 'MCH_FLT', 'MCH_LOW']);
    expect(first.predicted).toBe(1);
    expect(first.alerts_triggered).toBe(1);
    expect(first.skipped_active_fault).toBe(1);
    expect(first.skipped_insufficient).toBe(1);
    expect(batchSpy).toHaveBeenCalledTimes(1);

    // Second run skips duplicate
    const second = await runBatchPredictions(['MCH_OK', 'MCH_FLT', 'MCH_LOW']);
    expect(second.predicted).toBe(0);
    expect(second.skipped_duplicate).toBe(1);
  });

  it('cache helpers degrade gracefully when Redis is disconnected', async () => {
    expect(await cacheGet(cacheKeys.dashboardStats())).toBeNull();
    expect(await cacheSet(cacheKeys.device('MCH_001'), { ok: true }, 60)).toBe(false);
    expect(await cacheDel(cacheKeys.device('MCH_001'))).toBe(0);
    expect(await cacheDelByPattern(cacheKeys.devicesListPattern())).toBe(0);
    await expect(invalidateDevicePredictionsCache('MCH_001')).resolves.toBeUndefined();
  });

  it('ml.service wrappers handle unreachable server gracefully', async () => {
    const emptyBatch = await mlService.predictBatch([]);
    expect(emptyBatch.count).toBe(0);
    const health = await mlService.checkMlHealth();
    expect(health).toHaveProperty('status');
  });

  it('validates alert query filters for acknowledged, device_id, type, and from/to', async () => {
    await Alert.create({
      device_id: 'MCH_055',
      timestamp: new Date('2024-01-28T12:00:00Z'),
      type: 'failure_risk_24h',
      alert_category: 'forecast',
      severity: 'high',
      failure_probability: 0.88,
      threshold: 0.78,
      message: 'Filter test',
      acknowledged: false,
    });
    const res = await request(app).get(
      '/api/alerts?device_id=MCH_055&severity=high&type=failure_risk_24h&acknowledged=false&from=2024-01-28T00:00:00Z&to=2024-01-28T23:59:59Z'
    );
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
  });
});
