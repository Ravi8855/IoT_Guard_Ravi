import axios from 'axios';
import { env } from '../config/env.js';

export const mlClient = axios.create({
  baseURL: env.ML_SERVICE_URL,
  timeout: env.ML_TIMEOUT_MS,
  headers: { 'Content-Type': 'application/json' },
});

function formatMlError(err) {
  if (err.response) {
    const detail = err.response.data?.detail || err.response.statusText || 'ML service error';
    const message = typeof detail === 'string' ? detail : JSON.stringify(detail);
    const wrapped = new Error(`ML Service HTTP ${err.response.status}: ${message}`);
    wrapped.statusCode = err.response.status >= 500 ? 502 : err.response.status;
    return wrapped;
  }
  const wrapped = new Error(`ML Service unreachable at ${env.ML_SERVICE_URL}: ${err.message}`);
  wrapped.statusCode = 503;
  return wrapped;
}

export async function checkMlHealth() {
  try {
    const { data } = await mlClient.get('/health', { timeout: 3000 });
    return data;
  } catch (err) {
    return { status: 'unreachable', error: err.message };
  }
}

export async function getMlModelInfo() {
  try {
    const { data } = await mlClient.get('/model/info', { timeout: 5000 });
    return data;
  } catch (err) {
    throw formatMlError(err);
  }
}

export async function predictSingle(deviceId, readings) {
  try {
    const { data } = await mlClient.post('/predict', {
      device_id: deviceId,
      readings,
    });
    return data;
  } catch (err) {
    throw formatMlError(err);
  }
}

export async function predictBatch(devices) {
  if (!Array.isArray(devices) || devices.length === 0) {
    return { count: 0, predictions: [], total_latency_ms: 0 };
  }
  try {
    const { data } = await mlClient.post('/predict/batch', { devices });
    return data;
  } catch (err) {
    throw formatMlError(err);
  }
}

export async function explainSingle(deviceId, readings, method = 'expected_ig') {
  const safeMethod = method === 'gradient_explainer' ? 'gradient_explainer' : 'expected_ig';
  try {
    const { data } = await mlClient.post(`/explain?method=${safeMethod}`, {
      device_id: deviceId,
      readings,
    });
    return data;
  } catch (err) {
    throw formatMlError(err);
  }
}
