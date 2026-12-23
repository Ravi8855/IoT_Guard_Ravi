/**
 * Socket.IO /realtime namespace with device rooms, fleet-wide broadcasts,
 * duplicate suppression, and stale-prediction guards.
 */

let realtimeNsp = null;

// In-memory dedupe & ordering guards
const lastSensorTsByDevice = new Map();
const lastPredictionSigByDevice = new Map();
const lastPredictionTsByDevice = new Map();
const lastDeviceStateByDevice = new Map();
const lastDeviceRiskByDevice = new Map();
const emittedAlertIds = new Set();

let dashboardDebounceTimer = null;
let pendingDashboardFetcher = null;

const MAX_ALERT_DEDUPE_CACHE = 5000;

export function initRealtime(io) {
  realtimeNsp = io.of('/realtime');

  realtimeNsp.on('connection', (socket) => {
    // Join fleet-wide updates room by default
    socket.join('fleet');

    socket.on('fleet:subscribe', () => {
      socket.join('fleet');
    });

    socket.on('fleet:unsubscribe', () => {
      socket.leave('fleet');
    });

    socket.on('device:subscribe', (payload) => {
      const deviceId = typeof payload === 'string' ? payload : payload?.device_id;
      if (deviceId && /^[A-Za-z0-9_-]{1,64}$/.test(deviceId)) {
        socket.join(`device:${deviceId}`);
      }
    });

    socket.on('device:unsubscribe', (payload) => {
      const deviceId = typeof payload === 'string' ? payload : payload?.device_id;
      if (deviceId) {
        socket.leave(`device:${deviceId}`);
      }
    });
  });

  console.log('Socket.IO namespace /realtime initialized');
  return realtimeNsp;
}

export function getRealtimeNamespace() {
  return realtimeNsp;
}

export function emitSensorUpdate(reading) {
  if (!realtimeNsp || !reading?.device_id) return false;
  const tsMs = new Date(reading.timestamp).getTime();
  if (!Number.isFinite(tsMs)) return false;

  const prev = lastSensorTsByDevice.get(reading.device_id) || 0;
  if (tsMs <= prev) return false; // suppress duplicate/stale readings
  lastSensorTsByDevice.set(reading.device_id, tsMs);

  const payload = {
    device_id: reading.device_id,
    timestamp: new Date(tsMs).toISOString(),
    vibration: reading.vibration,
    temperature: reading.temperature,
    pressure: reading.pressure,
    status: reading.status,
  };

  // Emit to both device-specific room and fleet room without duplicating to sockets in both
  realtimeNsp.to(`device:${reading.device_id}`).to('fleet').emit('sensor:update', payload);
  return true;
}

export function emitPredictionUpdate(prediction) {
  if (!realtimeNsp || !prediction?.device_id) return false;
  const windowEndMs = new Date(prediction.window_end).getTime();
  if (!Number.isFinite(windowEndMs)) return false;

  const prevTs = lastPredictionTsByDevice.get(prediction.device_id) || 0;
  if (windowEndMs < prevTs) return false; // reject stale predictions

  const sig = `${windowEndMs}:${prediction.failure_probability}:${prediction.risk_level}:${Boolean(prediction.alert)}`;
  if (lastPredictionSigByDevice.get(prediction.device_id) === sig) {
    return false; // suppress identical duplicate prediction emits
  }
  lastPredictionTsByDevice.set(prediction.device_id, windowEndMs);
  lastPredictionSigByDevice.set(prediction.device_id, sig);

  const payload = {
    device_id: prediction.device_id,
    horizon: prediction.horizon || '24h',
    window_start: prediction.window_start,
    window_end: prediction.window_end,
    failure_probability: prediction.failure_probability,
    risk_level: prediction.risk_level,
    alert: prediction.alert,
    threshold: prediction.threshold,
    uncertainty: prediction.uncertainty,
  };

  realtimeNsp.to(`device:${prediction.device_id}`).to('fleet').emit('prediction:update', payload);
  return true;
}

export function emitDeviceStatus({ device_id, status, risk_level = undefined, last_seen = null }) {
  if (!realtimeNsp || !device_id) return false;
  const effectiveRisk =
    risk_level !== undefined ? risk_level : lastDeviceRiskByDevice.get(device_id) ?? null;
  if (risk_level !== undefined) {
    lastDeviceRiskByDevice.set(device_id, risk_level);
  }
  const signature = `${status || ''}:${effectiveRisk || ''}`;
  if (lastDeviceStateByDevice.get(device_id) === signature) {
    return false; // suppress unchanged duplicate status emits
  }
  lastDeviceStateByDevice.set(device_id, signature);

  const payload = {
    device_id,
    status,
    risk_level: effectiveRisk,
    last_seen: last_seen ? new Date(last_seen).toISOString() : new Date().toISOString(),
  };

  realtimeNsp.to(`device:${device_id}`).to('fleet').emit('device:status', payload);
  return true;
}

export function emitNewAlert(alertDoc) {
  if (!realtimeNsp || !alertDoc) return false;
  const id = String(alertDoc._id || `${alertDoc.device_id}:${alertDoc.timestamp}:${alertDoc.type || 'failure_risk_24h'}`);
  if (emittedAlertIds.has(id)) return false; // suppress duplicate alert emits

  if (emittedAlertIds.size >= MAX_ALERT_DEDUPE_CACHE) {
    emittedAlertIds.clear();
  }
  emittedAlertIds.add(id);

  const payload = {
    _id: alertDoc._id,
    device_id: alertDoc.device_id,
    timestamp: alertDoc.timestamp,
    severity: alertDoc.severity,
    type: alertDoc.type,
    alert_category: alertDoc.alert_category || (alertDoc.type === 'active_fault' ? 'physical_fault' : 'forecast'),
    failure_probability: alertDoc.failure_probability,
    threshold: alertDoc.threshold,
    message: alertDoc.message,
  };

  realtimeNsp.to(`device:${alertDoc.device_id}`).to('fleet').emit('alert:new', payload);
  return true;
}

/**
 * Debounced dashboard:update broadcast so high-rate ingestion emits cleanly.
 */
export function scheduleDashboardUpdate(fetcherFn, delayMs = 1500) {
  if (!realtimeNsp) return;
  pendingDashboardFetcher = fetcherFn;
  if (dashboardDebounceTimer) return;

  dashboardDebounceTimer = setTimeout(async () => {
    dashboardDebounceTimer = null;
    const fn = pendingDashboardFetcher;
    pendingDashboardFetcher = null;
    if (!fn || !realtimeNsp) return;
    try {
      const stats = await fn();
      realtimeNsp.to('fleet').emit('dashboard:update', stats);
    } catch (err) {
      console.warn('Failed to emit dashboard:update:', err.message);
    }
  }, delayMs);
}

export function resetRealtimeDedupeState() {
  lastSensorTsByDevice.clear();
  lastPredictionSigByDevice.clear();
  lastPredictionTsByDevice.clear();
  lastDeviceStateByDevice.clear();
  lastDeviceRiskByDevice.clear();
  emittedAlertIds.clear();
}
