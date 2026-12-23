import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { fileURLToPath } from 'url';
import { connectDB, disconnectDB } from '../src/config/db.js';
import { Alert } from '../src/models/Alert.js';
import { Device } from '../src/models/Device.js';
import { Prediction } from '../src/models/Prediction.js';
import { SensorReading } from '../src/models/SensorReading.js';
import { runBatchPredictions } from '../src/services/prediction.service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_CSV = path.resolve(__dirname, '../../ml-service/data/raw/iot_sensors_stream.csv');
const args = new Set(process.argv.slice(2));
const RESET = args.has('--reset');
const PREDICT = args.has('--predict');
const SHIFT_TO_NOW = args.has('--shift-to-now');

const BATCH_SIZE = 5000;

function parseFloatOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

async function seed() {
  if (!fs.existsSync(DEFAULT_CSV)) {
    throw new Error(`CSV file not found at ${DEFAULT_CSV}`);
  }

  await connectDB();

  // Ensure time-series collection & indexes exist before inserting
  await Promise.all([
    Device.init(),
    SensorReading.init(),
    Prediction.init(),
    Alert.init(),
  ]);

  if (RESET) {
    console.log('Clearing existing IoTGuard collections (--reset)...');
    await Promise.all([
      Device.deleteMany({}),
      SensorReading.deleteMany({}),
      Prediction.deleteMany({}),
      Alert.deleteMany({}),
    ]);
  } else {
    const existingCount = await SensorReading.estimatedDocumentCount();
    if (existingCount > 0) {
      console.log(
        `SensorReadings already contains ${existingCount.toLocaleString()} documents. ` +
        'Re-run with --reset to clear and reseed.'
      );
      if (PREDICT) {
        const deviceIds = (await Device.find({}, { device_id: 1, _id: 0 }).sort({ device_id: 1 }).lean())
          .map((d) => d.device_id);
        console.log(`Running batch predictions for ${deviceIds.length} devices...`);
        const predSummary = await runBatchPredictions(deviceIds);
        console.log('Prediction summary:', predSummary);
      }
      await disconnectDB();
      return;
    }
  }

  // First pass max timestamp only when --shift-to-now is enabled
  let shiftOffsetMs = 0;
  if (SHIFT_TO_NOW) {
    const rlMax = readline.createInterface({
      input: fs.createReadStream(DEFAULT_CSV),
      crlfDelay: Infinity,
    });
    let header = true;
    let maxTs = 0;
    for await (const line of rlMax) {
      if (header) {
        header = false;
        continue;
      }
      if (!line) continue;
      const parts = line.split(',');
      const t = new Date(`${parts[1]}Z`).getTime();
      if (t > maxTs) maxTs = t;
    }
    shiftOffsetMs = Date.now() - maxTs;
    console.log(`Shifting historical timestamps forward by ${(shiftOffsetMs / 86400000).toFixed(1)} days.`);
  }

  console.log(`Reading CSV: ${DEFAULT_CSV}`);
  const rl = readline.createInterface({
    input: fs.createReadStream(DEFAULT_CSV),
    crlfDelay: Infinity,
  });

  let isHeader = true;
  let batch = [];
  let totalInserted = 0;
  const latestByDevice = new Map();

  for await (const line of rl) {
    if (isHeader) {
      isHeader = false;
      continue;
    }
    if (!line.trim()) continue;

    const [deviceId, rawTs, vib, temp, pres, status] = line.split(',');
    // Interpret naive CSV timestamps explicitly as UTC so hourly bins match ML preprocessing
    const baseMs = new Date(`${rawTs}Z`).getTime();
    const timestamp = new Date(baseMs + shiftOffsetMs);

    const doc = {
      timestamp,
      metadata: { device_id: deviceId },
      vibration: parseFloatOrNull(vib),
      temperature: parseFloatOrNull(temp),
      pressure: parseFloatOrNull(pres),
      status: status || 'normal',
    };
    batch.push(doc);

    const prev = latestByDevice.get(deviceId);
    if (!prev || timestamp > prev.timestamp) {
      latestByDevice.set(deviceId, doc);
    }

    if (batch.length >= BATCH_SIZE) {
      await SensorReading.insertMany(batch, { ordered: false });
      totalInserted += batch.length;
      batch = [];
      process.stdout.write(`\rInserted ${totalInserted.toLocaleString()} readings...`);
    }
  }

  if (batch.length > 0) {
    await SensorReading.insertMany(batch, { ordered: false });
    totalInserted += batch.length;
  }
  console.log(`\nTotal SensorReadings inserted: ${totalInserted.toLocaleString()}`);

  const deviceOps = [];
  for (const [deviceId, latest] of latestByDevice.entries()) {
    deviceOps.push({
      updateOne: {
        filter: { device_id: deviceId },
        update: {
          $setOnInsert: {
            device_id: deviceId,
            name: `Machine ${deviceId}`,
          },
          $set: {
            status: latest.status,
            last_seen: latest.timestamp,
            latest_reading: {
              timestamp: latest.timestamp,
              vibration: latest.vibration,
              temperature: latest.temperature,
              pressure: latest.pressure,
            },
          },
        },
        upsert: true,
      },
    });
  }

  const bulkRes = await Device.bulkWrite(deviceOps, { ordered: false });
  if (bulkRes.mongoose?.validationErrors?.length) {
    throw new Error(`Device bulkWrite validation errors: ${bulkRes.mongoose.validationErrors[0].message}`);
  }
  console.log(`Upserted ${deviceOps.length} Devices (upsertedCount=${bulkRes.upsertedCount}, modifiedCount=${bulkRes.modifiedCount}).`);

  if (PREDICT) {
    const deviceIds = Array.from(latestByDevice.keys()).sort();
    console.log(`Triggering batch ML predictions for ${deviceIds.length} devices via /predict/batch...`);
    const predSummary = await runBatchPredictions(deviceIds);
    console.log('Prediction summary:', predSummary);
  }

  const [devCount, srCount, predCount, alertCount] = await Promise.all([
    Device.countDocuments(),
    SensorReading.estimatedDocumentCount(),
    Prediction.countDocuments(),
    Alert.countDocuments(),
  ]);
  console.log('\nDatabase counts:', {
    Devices: devCount,
    SensorReadings: srCount,
    Predictions: predCount,
    Alerts: alertCount,
  });

  await disconnectDB();
}

seed().catch(async (err) => {
  console.error('Seed failed:', err);
  await disconnectDB().catch(() => {});
  process.exit(1);
});
