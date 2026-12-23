import mongoose from 'mongoose';
import { env } from '../config/env.js';

const sensorReadingSchema = new mongoose.Schema(
  {
    timestamp: {
      type: Date,
      required: true,
    },
    metadata: {
      device_id: {
        type: String,
        required: true,
        trim: true,
      },
    },
    vibration: {
      type: Number,
      default: null,
    },
    temperature: {
      type: Number,
      default: null,
    },
    pressure: {
      type: Number,
      default: null,
    },
    status: {
      type: String,
      enum: ['normal', 'degraded', 'fail'],
      default: 'normal',
    },
  },
  {
    collection: 'SensorReadings',
    timeseries: {
      timeField: 'timestamp',
      metaField: 'metadata',
      granularity: 'minutes',
    },
    expireAfterSeconds: env.SENSOR_TTL_SECONDS,
    versionKey: false,
  }
);

sensorReadingSchema.index({ 'metadata.device_id': 1, timestamp: -1 });

export const SensorReading = mongoose.model('SensorReading', sensorReadingSchema);
