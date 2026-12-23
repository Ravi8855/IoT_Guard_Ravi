import axios from 'axios';

export const API_BASE_URL = (import.meta.env.VITE_API_URL || 'http://localhost:5000').replace(/\/+$/, '');

const http = axios.create({
  baseURL: `${API_BASE_URL}/api`,
  timeout: 30000,
  headers: { 'Content-Type': 'application/json' },
});

export async function fetchHealth() {
  const { data } = await http.get('/health');
  return data;
}

export async function fetchDashboardStats() {
  const { data } = await http.get('/dashboard/stats');
  return data;
}

export async function fetchDevices({ page = 1, limit = 50, status, risk_level } = {}) {
  const params = { page, limit };
  if (status) params.status = status;
  if (risk_level) params.risk_level = risk_level;
  const { data } = await http.get('/devices', { params });
  return data;
}

export async function fetchDevice(deviceId) {
  const { data } = await http.get(`/devices/${encodeURIComponent(deviceId)}`);
  return data;
}

export async function fetchSensorHistory(deviceId, { page = 1, limit = 120, from, to } = {}) {
  const params = { page, limit };
  if (from) params.from = from;
  if (to) params.to = to;
  const { data } = await http.get(`/sensors/${encodeURIComponent(deviceId)}/history`, { params });
  return data;
}

export async function fetchPrediction(deviceId, { explain = false, explainMethod = 'expected_ig', force = false } = {}) {
  const params = { horizon: '24h' };
  if (explain) {
    params.explain = 'true';
    params.explain_method = explainMethod;
  }
  if (force) params.force = 'true';
  const { data } = await http.get(`/predict/${encodeURIComponent(deviceId)}`, { params });
  return data;
}

export async function fetchAlerts({ page = 1, limit = 200, severity, device_id, acknowledged, category, range, hours, mode } = {}) {
  const params = { page, limit };
  if (severity) params.severity = severity;
  if (device_id) params.device_id = device_id;
  if (category) params.category = category;
  if (range) params.range = range;
  if (hours) params.hours = hours;
  if (mode) params.mode = mode;
  if (acknowledged !== undefined && acknowledged !== '') params.acknowledged = acknowledged;
  const { data } = await http.get('/alerts', { params });
  return data;
}

export function extractErrorMessage(err) {
  return (
    err?.response?.data?.message ||
    err?.response?.data?.error ||
    err?.message ||
    'Unable to reach backend service.'
  );
}
