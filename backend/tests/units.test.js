import { afterEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import * as dbMod from '../src/config/db.js';
import * as redisMod from '../src/config/redis.js';
import { listAlerts } from '../src/controllers/alert.controller.js';
import { fetchDashboardStats } from '../src/controllers/dashboard.controller.js';
import { getDeviceById, listDevices } from '../src/controllers/device.controller.js';
import { AppError, errorHandler } from '../src/middleware/errorHandler.js';
import { parsePagination, validateIngestPayload } from '../src/middleware/validate.js';
import { Alert } from '../src/models/Alert.js';
import { Device } from '../src/models/Device.js';
import * as cacheService from '../src/services/cache.service.js';
import { getDashboardStats } from '../src/services/dashboard.service.js';
import * as mlService from '../src/services/ml.service.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Config & Environment', () => {
  it('exposes validated integer defaults', () => {
    expect(env.PORT).toBeGreaterThan(0);
    expect(env.CACHE_TTL_DEVICES).toBeGreaterThan(0);
    expect(env.CACHE_TTL_DASHBOARD).toBeGreaterThan(0);
    expect(env.CACHE_TTL_PREDICTION).toBeGreaterThan(0);
    expect(env.CACHE_TTL_SHAP).toBeGreaterThan(0);
    expect(env.ML_SERVICE_URL).not.toMatch(/\/$/);
  });
});

describe('Redis Cache Service (Connected & Error Branches)', () => {
  it('reads, writes, deletes, scans, and invalidates when Redis client is ready', async () => {
    const store = new Map();
    const fakeRedis = {
      isReady: true,
      get: vi.fn(async (k) => store.get(k) ?? null),
      set: vi.fn(async (k, v) => {
        store.set(k, v);
        return 'OK';
      }),
      del: vi.fn(async (keys) => {
        const arr = Array.isArray(keys) ? keys : [keys];
        let count = 0;
        for (const k of arr) {
          if (store.delete(k)) count += 1;
        }
        return count;
      }),
      scanIterator: vi.fn(async function* ({ MATCH }) {
        const prefix = MATCH.replace('*', '');
        for (const k of Array.from(store.keys())) {
          if (k.startsWith(prefix)) yield k;
        }
      }),
    };

    vi.spyOn(redisMod, 'getRedisClient').mockReturnValue(fakeRedis);

    expect(await cacheService.cacheSet(cacheService.cacheKeys.device('MCH_001'), { status: 'normal' }, 300)).toBe(true);
    expect(await cacheService.cacheGet(cacheService.cacheKeys.device('MCH_001'))).toEqual({ status: 'normal' });
    expect(await cacheService.cacheGet('missing')).toBeNull();
    expect(await cacheService.cacheSet(cacheService.cacheKeys.devicesList('p=1'), { devices: [] }, 300)).toBe(true);
    expect(await cacheService.cacheSet(cacheService.cacheKeys.dashboardStats(), { total: 1 }, 30)).toBe(true);
    expect(await cacheService.cacheSet(cacheService.cacheKeys.prediction('MCH_001', '24h', 't1'), { ok: 1 }, 3600)).toBe(true);
    expect(await cacheService.cacheSet(cacheService.cacheKeys.shap('MCH_001', '24h', 't1', 'expected_ig'), { ok: 1 }, 3600)).toBe(true);
    expect(await cacheService.cacheSet(cacheService.cacheKeys.shap('MCH_001', '24h', 't1', 'gradient_explainer'), { ok: 2 }, 3600)).toBe(true);

    expect(await cacheService.cacheDel([])).toBe(0);
    expect(await cacheService.cacheDel(cacheService.cacheKeys.device('MCH_001'))).toBe(1);
    await cacheService.invalidateDevicesCache(['MCH_001']);
    await cacheService.invalidateDashboardCache();
    await cacheService.invalidateDevicePredictionsCache('MCH_001');
    expect(store.size).toBe(0);
  });

  it('catches Redis command errors cleanly without crashing', async () => {
    const brokenRedis = {
      isReady: true,
      get: vi.fn(async () => { throw new Error('READONLY'); }),
      set: vi.fn(async () => { throw new Error('OOM'); }),
      del: vi.fn(async () => { throw new Error('ERR'); }),
      scanIterator: vi.fn(async function* () { throw new Error('CONNRESET'); }),
    };
    vi.spyOn(redisMod, 'getRedisClient').mockReturnValue(brokenRedis);

    expect(await cacheService.cacheGet('k')).toBeNull();
    expect(await cacheService.cacheSet('k', 'v', 10)).toBe(false);
    expect(await cacheService.cacheDel(['k'])).toBe(0);
    expect(await cacheService.cacheDelByPattern('k:*')).toBe(0);
  });

  it('reports Redis disconnected state helpers cleanly', async () => {
    expect(redisMod.getRedisStatus()).toBe('not_configured');
    expect(redisMod.isRedisConnected()).toBe(false);
    await expect(redisMod.disconnectRedis()).resolves.toBeUndefined();
  });
});

describe('ML Service Client (Success & Error Wrapping)', () => {
  it('calls health, model info, predict, batch, and explain methods via axios client', async () => {
    const getSpy = vi.spyOn(mlService.mlClient, 'get').mockResolvedValueOnce({ data: { status: 'ok' } });
    expect(await mlService.checkMlHealth()).toEqual({ status: 'ok' });

    getSpy.mockResolvedValueOnce({ data: { model_name: 'iotguard_lstm' } });
    expect(await mlService.getMlModelInfo()).toEqual({ model_name: 'iotguard_lstm' });

    const postSpy = vi.spyOn(mlService.mlClient, 'post');
    postSpy.mockResolvedValueOnce({ data: { failure_probability: 0.5 } });
    expect(await mlService.predictSingle('MCH_001', [])).toEqual({ failure_probability: 0.5 });

    postSpy.mockResolvedValueOnce({ data: { count: 1, predictions: [{ device_id: 'MCH_001' }] } });
    expect(await mlService.predictBatch([{ device_id: 'MCH_001', readings: [] }])).toEqual({
      count: 1,
      predictions: [{ device_id: 'MCH_001' }],
    });

    postSpy.mockResolvedValueOnce({ data: { explainer: 'SHAP GradientExplainer' } });
    expect(await mlService.explainSingle('MCH_001', [], 'gradient_explainer')).toEqual({
      explainer: 'SHAP GradientExplainer',
    });
    expect(postSpy).toHaveBeenLastCalledWith('/explain?method=gradient_explainer', {
      device_id: 'MCH_001',
      readings: [],
    });

    postSpy.mockResolvedValueOnce({ data: { explainer: 'ExpectedGradients-IG' } });
    await mlService.explainSingle('MCH_001', [], 'expected_ig');
    expect(postSpy).toHaveBeenLastCalledWith('/explain?method=expected_ig', {
      device_id: 'MCH_001',
      readings: [],
    });
  });

  it('formats 4xx, 5xx, and network errors accurately', async () => {
    const getSpy = vi.spyOn(mlService.mlClient, 'get').mockRejectedValueOnce(new Error('timeout'));
    expect(await mlService.checkMlHealth()).toEqual({ status: 'unreachable', error: 'timeout' });

    getSpy.mockRejectedValueOnce({ response: { status: 503, data: { detail: 'loading' } } });
    await expect(mlService.getMlModelInfo()).rejects.toMatchObject({ statusCode: 502 });

    const postSpy = vi.spyOn(mlService.mlClient, 'post');
    postSpy.mockRejectedValueOnce({ response: { status: 422, data: { detail: [{ msg: 'bad' }] } } });
    await expect(mlService.predictSingle('MCH_001', [])).rejects.toMatchObject({ statusCode: 422 });

    postSpy.mockRejectedValueOnce({ message: 'ECONNREFUSED' });
    await expect(mlService.predictBatch([{ device_id: 'MCH_001' }])).rejects.toMatchObject({ statusCode: 503 });

    postSpy.mockRejectedValueOnce({ response: { status: 500, statusText: 'ISE' } });
    await expect(mlService.explainSingle('MCH_001', [])).rejects.toMatchObject({ statusCode: 502 });
  });
});

describe('Middleware Edge Branches', () => {
  it('handles AppError with details, ValidationError, CastError, and generic 500', () => {
    const makeRes = () => {
      const res = { code: null, body: null };
      res.status = (c) => { res.code = c; return res; };
      res.json = (b) => { res.body = b; return res; };
      return res;
    };

    const r1 = makeRes();
    errorHandler(new AppError(400, 'Bad', { field: 'x' }), {}, r1, () => {});
    expect(r1.code).toBe(400);
    expect(r1.body.details).toEqual({ field: 'x' });

    const r2 = makeRes();
    const valErr = new Error('validation failed');
    valErr.name = 'ValidationError';
    errorHandler(valErr, {}, r2, () => {});
    expect(r2.code).toBe(400);

    const r3 = makeRes();
    const castErr = new Error('cast failed');
    castErr.name = 'CastError';
    errorHandler(castErr, {}, r3, () => {});
    expect(r3.code).toBe(400);

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r4 = makeRes();
    errorHandler(new Error('boom'), {}, r4, () => {});
    expect(r4.code).toBe(500);
    expect(errSpy).toHaveBeenCalled();
  });

  it('validates pagination bounds and oversized ingest batches', () => {
    expect(parsePagination({ page: '0', limit: '9999' }, { defaultLimit: 20, maxLimit: 100 })).toEqual({
      page: 1,
      limit: 100,
      skip: 0,
    });
    expect(parsePagination({})).toEqual({ page: 1, limit: 50, skip: 0 });

    const next = vi.fn();
    const huge = Array.from({ length: 50001 }, () => ({}));
    validateIngestPayload({ body: { readings: huge } }, {}, next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400 }));
  });

  it('covers cache-hit and error-forwarding branches in controllers & dashboard service', async () => {
    const makeRes = () => {
      const res = { code: null, body: null };
      res.status = (c) => { res.code = c; return res; };
      res.json = (b) => { res.body = b; return res; };
      return res;
    };

    // Dashboard cache hit
    vi.spyOn(cacheService, 'cacheGet').mockResolvedValueOnce({ devices: { total: 50 } });
    expect((await getDashboardStats()).cache_hit).toBe(true);

    // Dashboard controller next(err)
    vi.spyOn(cacheService, 'cacheGet').mockRejectedValueOnce(new Error('cache boom'));
    const nextDash = vi.fn();
    await fetchDashboardStats({}, makeRes(), nextDash);
    expect(nextDash).toHaveBeenCalled();

    // Device list & detail Redis cache hits
    vi.spyOn(cacheService, 'cacheGet').mockResolvedValueOnce({ total: 1, devices: [] });
    const rList = makeRes();
    await listDevices({ query: { risk_level: 'high' } }, rList, vi.fn());
    expect(rList.body.cache_hit).toBe(true);

    vi.spyOn(cacheService, 'cacheGet').mockResolvedValueOnce({ device_id: 'MCH_001' });
    const rOne = makeRes();
    await getDeviceById({ params: { deviceId: 'MCH_001' } }, rOne, vi.fn());
    expect(rOne.body.cache_hit).toBe(true);

    // Controller error forwarding
    vi.spyOn(cacheService, 'cacheGet').mockRejectedValueOnce(new Error('db fail'));
    const nextDev = vi.fn();
    await listDevices({ query: {} }, makeRes(), nextDev);
    expect(nextDev).toHaveBeenCalled();

    vi.spyOn(Alert, 'countDocuments').mockRejectedValueOnce(new Error('alert fail'));
    const nextAlert = vi.fn();
    await listAlerts({ query: {} }, makeRes(), nextAlert);
    expect(nextAlert).toHaveBeenCalled();

    vi.spyOn(Device, 'findOne').mockRejectedValueOnce(new Error('find fail'));
    const nextOne = vi.fn();
    await getDeviceById({ params: { deviceId: 'MCH_001' } }, makeRes(), nextOne);
    expect(nextOne).toHaveBeenCalled();

    // DB connection helper check
    expect(typeof dbMod.isDBConnected()).toBe('boolean');
  });
});
