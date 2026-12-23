import mongoose from 'mongoose';
import { env } from '../config/env.js';

const uncertaintySchema = new mongoose.Schema(
  {
    method: { type: String, default: 'mc_dropout' },
    n_samples: { type: Number, required: true },
    mean: { type: Number, required: true },
    std: { type: Number, required: true },
    lower_95: { type: Number, required: true },
    upper_95: { type: Number, required: true },
  },
  { _id: false }
);

const predictionSchema = new mongoose.Schema(
  {
    device_id: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    horizon: {
      type: String,
      default: '24h',
      enum: ['24h'],
    },
    window_start: {
      type: Date,
      required: true,
    },
    window_end: {
      type: Date,
      required: true,
      index: true,
    },
    failure_probability: {
      type: Number,
      required: true,
      min: 0,
      max: 1,
    },
    risk_level: {
      type: String,
      required: true,
      enum: ['low', 'medium', 'high'],
      index: true,
    },
    alert: {
      type: Boolean,
      required: true,
      index: true,
    },
    threshold: {
      type: Number,
      required: true,
    },
    uncertainty: {
      type: uncertaintySchema,
      required: true,
    },
    missing_values_imputed: {
      type: Number,
      default: 0,
    },
    inference_latency_ms: {
      type: Number,
      default: null,
    },
    explanation: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
  },
  {
    collection: 'Predictions',
    timestamps: true,
  }
);

// Prevent duplicate predictions for the same device + anchor hour + horizon
predictionSchema.index({ device_id: 1, window_end: 1, horizon: 1 }, { unique: true });
predictionSchema.index({ device_id: 1, window_end: -1 });
// TTL on insertion timestamp so historical 2024 demo timestamps are retained
predictionSchema.index({ createdAt: 1 }, { expireAfterSeconds: env.PREDICTION_TTL_SECONDS });

export const Prediction = mongoose.model('Prediction', predictionSchema);
