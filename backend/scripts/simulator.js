/**
 * Real-time IoT sensor stream simulator for IoTGuard.
 *
 * Streams ~1,000 sensor readings per minute across 50 devices through
 * POST /api/sensors/ingest without deleting any existing data.
 *
 * Timestamps advance monotonically from each device's latest stored reading,
 * preserving full >=24h history so ML predictions run seamlessly.
 *
 * Usage:
 *   node scripts/simulator.js                    # 1,000 readings/min for 15s
 *   node scripts/simulator.js --duration 60      # full 1 minute (1,000 readings)
 *   node scripts/simulator.js --duration 0       # run continuously until Ctrl+C
 *   node scripts/simulator.js --rate 1000 --batch-ms 1000 --no-predict
 */

import axios from 'axios';

function parseArg(name, fallback) {
  const prefix = `--${name}=`;
  const idx = process.argv.indexOf(`--${name}`);
  if (idx !== -1 && process.argv[idx + 1] !== undefined) {
    return process.argv[idx + 1];
  }
  const eq = process.argv.find((a) => a.startsWith(prefix));
  if (eq) return eq.slice(prefix.length);
  return fallback;
}

const API_URL = String(parseArg('api', process.env.API_URL || 'http://127.0.0.1:5000')).replace(/\/+$/, '');
const RATE_PER_MIN = Math.max(1, Number(parseArg('rate', 1000)));
const DURATION_SEC = Number(parseArg('duration', 15));
const BATCH_MS = Math.max(200, Number(parseArg('batch-ms', 1000)));
const PREDICT = !process.argv.includes('--no-predict');
const STEP_MS = Math.max(1000, Number(parseArg('step-sec', 180)) * 1000); // default +3 min per device step

function gaussianNoise(std = 1) {
  const u = Math.max(Math.random(), 1e-7);
  const v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) * std;
}

async function loadDevices() {
  const { data } = await axios.get(`${API_URL}/api/devices?limit=100`, { timeout: 5000 });
  const list = data.devices || [];
  if (list.length === 0) {
    throw new Error('No devices found in database. Run "npm run seed" first.');
  }

  return list.map((d, idx) => {
    const lastTs = d.latest_reading?.timestamp || d.last_seen || new Date().toISOString();
    // Assign realistic drifting baseline patterns
    const role = idx % 10 === 0 ? 'degrading' : idx % 17 === 0 ? 'high_risk' : 'normal';
    return {
      device_id: d.device_id,
      nextTsMs: new Date(lastTs).getTime() + STEP_MS,
      role,
      step: 0,
      vibBase: Number(d.latest_reading?.vibration ?? 2.1),
      tempBase: Number(d.latest_reading?.temperature ?? 65.5),
      presBase: Number(d.latest_reading?.pressure ?? 99.0),
    };
  });
}

function nextReading(state) {
  state.step += 1;
  let status = 'normal';
  let vib = state.vibBase;
  let temp = state.tempBase;
  let pres = state.presBase;

  if (state.role === 'degrading') {
    const ramp = Math.min(state.step * 0.08, 1.0);
    vib = 2.6 + 4.8 * ramp + gaussianNoise(0.25);
    temp = 70 + 28 * ramp + gaussianNoise(1.4);
    pres = 94 - 24 * ramp + gaussianNoise(1.3);
    status = ramp > 0.75 ? 'fail' : ramp > 0.25 ? 'degraded' : 'normal';
  } else if (state.role === 'high_risk') {
    vib = 7.6 + gaussianNoise(0.6);
    temp = 96 + gaussianNoise(2.5);
    pres = 72 + gaussianNoise(2.2);
    status = 'fail';
  } else {
    const wave = Math.sin(state.step / 6);
    vib = 2.1 + 0.15 * wave + gaussianNoise(0.22);
    temp = 65.5 + 1.5 * wave + gaussianNoise(1.2);
    pres = 99.2 - 0.8 * wave + gaussianNoise(1.1);
    status = 'normal';
  }

  const ts = new Date(state.nextTsMs).toISOString();
  state.nextTsMs += STEP_MS;

  return {
    device_id: state.device_id,
    timestamp: ts,
    vibration: Number(Math.max(0.1, vib).toFixed(4)),
    temperature: Number(Math.max(15.0, temp).toFixed(4)),
    pressure: Number(Math.max(10.0, pres).toFixed(4)),
    status,
  };
}

function percentile(arr, p) {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function main() {
  const devices = await loadDevices();
  const perTickTarget = (RATE_PER_MIN / 60) * (BATCH_MS / 1000);
  let accumulator = 0;
  let cursor = 0;

  let totalSent = 0;
  let totalInserted = 0;
  let totalSkipped = 0;
  let totalErrors = 0;
  const latencies = [];

  console.log(
    `Simulator starting: ${devices.length} devices | target=${RATE_PER_MIN}/min ` +
    `| batch=${BATCH_MS}ms | duration=${DURATION_SEC === 0 ? 'continuous' : `${DURATION_SEC}s`} ` +
    `| predict=${PREDICT}`
  );

  const startedAt = Date.now();
  const stopAt = DURATION_SEC > 0 ? startedAt + DURATION_SEC * 1000 : Infinity;

  let running = true;
  process.on('SIGINT', () => {
    running = false;
  });

  while (running && Date.now() < stopAt) {
    const tickStart = Date.now();
    accumulator += perTickTarget;
    const count = Math.floor(accumulator);
    accumulator -= count;

    if (count > 0) {
      const readings = [];
      for (let i = 0; i < count; i += 1) {
        readings.push(nextReading(devices[cursor % devices.length]));
        cursor += 1;
      }

      const url = `${API_URL}/api/sensors/ingest${PREDICT ? '' : '?predict=false'}`;
      const t0 = performance.now();
      try {
        const { data } = await axios.post(url, { readings }, { timeout: 10000 });
        const ms = performance.now() - t0;
        latencies.push(ms);
        totalSent += readings.length;
        totalInserted += data.inserted ?? 0;
        totalSkipped += data.skipped_duplicates ?? 0;
      } catch (err) {
        totalErrors += 1;
        console.error('Ingest error:', err.response?.data || err.message);
      }
    }

    const elapsedTick = Date.now() - tickStart;
    const sleepMs = Math.max(0, BATCH_MS - elapsedTick);
    const remainingMs = stopAt - Date.now();
    if (remainingMs <= 0 || (DURATION_SEC > 0 && remainingMs < sleepMs)) {
      break;
    }
    if (sleepMs > 0 && running) {
      await new Promise((resolve) => setTimeout(resolve, sleepMs));
    }
  }

  const totalSec = Math.max((Date.now() - startedAt) / 1000, 0.001);
  const avgMs = latencies.length > 0 ? latencies.reduce((a, b) => a + b, 0) / latencies.length : 0;

  console.log('\n=== Simulator Summary ===');
  console.log(`Elapsed       : ${totalSec.toFixed(2)}s`);
  console.log(`Total sent    : ${totalSent} | Inserted: ${totalInserted} | Skipped dupes: ${totalSkipped} | Errors: ${totalErrors}`);
  console.log(`Throughput    : ${(totalSent / totalSec).toFixed(2)} readings/sec (${((totalSent / totalSec) * 60).toFixed(0)} readings/min)`);
  console.log(`Ingest latency: avg=${avgMs.toFixed(2)}ms | p95=${percentile(latencies, 95).toFixed(2)}ms | batches=${latencies.length}`);
}

main().catch((err) => {
  console.error('Simulator failed:', err.message);
  process.exit(1);
});
