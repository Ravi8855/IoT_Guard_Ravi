import mongoose from 'mongoose';

const deviceSchema = new mongoose.Schema(
  {
    device_id: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    name: {
      type: String,
      default: '',
    },
    status: {
      type: String,
      enum: ['normal', 'degraded', 'fail'],
      default: 'normal',
      index: true,
    },
    latest_reading: {
      timestamp: { type: Date, default: null },
      vibration: { type: Number, default: null },
      temperature: { type: Number, default: null },
      pressure: { type: Number, default: null },
    },
    latest_prediction: {
      failure_probability: { type: Number, default: null },
      risk_level: { type: String, enum: ['low', 'medium', 'high', null], default: null },
      alert: { type: Boolean, default: false },
      threshold: { type: Number, default: null },
      timestamp: { type: Date, default: null },
    },
    last_seen: {
      type: Date,
      default: null,
      index: true,
    },
  },
  {
    collection: 'Devices',
    timestamps: true,
  }
);

deviceSchema.index({ 'latest_prediction.risk_level': 1 });

export const Device = mongoose.model('Device', deviceSchema);
