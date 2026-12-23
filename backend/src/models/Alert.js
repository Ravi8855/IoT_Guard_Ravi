import mongoose from 'mongoose';
import { env } from '../config/env.js';

const alertSchema = new mongoose.Schema(
  {
    device_id: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    timestamp: {
      type: Date,
      required: true,
      index: true,
    },
    severity: {
      type: String,
      enum: ['low', 'medium', 'high'],
      default: 'high',
      index: true,
    },
    type: {
      type: String,
      enum: ['failure_risk_24h', 'active_fault'],
      default: 'failure_risk_24h',
      index: true,
    },
    alert_category: {
      type: String,
      enum: ['forecast', 'physical_fault'],
      default: 'forecast',
      index: true,
    },
    failure_probability: {
      type: Number,
      default: null,
      min: 0,
      max: 1,
    },
    threshold: {
      type: Number,
      default: null,
    },
    message: {
      type: String,
      required: true,
    },
    acknowledged: {
      type: Boolean,
      default: false,
      index: true,
    },
    prediction_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Prediction',
      default: null,
    },
  },
  {
    collection: 'Alerts',
    timestamps: true,
  }
);

// Prevent duplicate alerts for the same device + anchor hour + type
alertSchema.index({ device_id: 1, timestamp: 1, type: 1 }, { unique: true });
alertSchema.index({ severity: 1, timestamp: -1 });
// TTL on insertion timestamp so historical 2024 demo alerts are retained
alertSchema.index({ createdAt: 1 }, { expireAfterSeconds: env.ALERT_TTL_SECONDS });

export const Alert = mongoose.model('Alert', alertSchema);
