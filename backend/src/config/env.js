import 'dotenv/config';

const parsePositiveInt = (value, fallback) => {
  const num = Number.parseInt(value, 10);
  return Number.isFinite(num) && num > 0 ? num : fallback;
};

export const env = {
  PORT: parsePositiveInt(process.env.PORT, 5000),
  NODE_ENV: process.env.NODE_ENV || 'development',
  CLIENT_URL: process.env.CLIENT_URL || 'http://localhost:5173',
  MONGO_URI: process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/iotguard',
  REDIS_URL: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
  CACHE_TTL_DEVICES: parsePositiveInt(process.env.CACHE_TTL_DEVICES, 300),        // 5 minutes
  CACHE_TTL_DASHBOARD: parsePositiveInt(process.env.CACHE_TTL_DASHBOARD, 30),     // 30 seconds
  CACHE_TTL_PREDICTION: parsePositiveInt(process.env.CACHE_TTL_PREDICTION, 3600), // 1 hour
  CACHE_TTL_SHAP: parsePositiveInt(process.env.CACHE_TTL_SHAP, 3600),           // 1 hour
  PREDICT_BATCH_DELAY_MS: parsePositiveInt(process.env.PREDICT_BATCH_DELAY_MS, 4000),
  ML_SERVICE_URL: (process.env.ML_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, ''),
  ML_TIMEOUT_MS: parsePositiveInt(process.env.ML_TIMEOUT_MS, 30000),
  // 5-year default retains 2024 historical demo readings while demonstrating TTL retention
  SENSOR_TTL_SECONDS: parsePositiveInt(process.env.SENSOR_TTL_SECONDS, 157680000),
  // 90-day retention measured from insertion time (createdAt), safe for historical timestamps
  PREDICTION_TTL_SECONDS: parsePositiveInt(process.env.PREDICTION_TTL_SECONDS, 7776000),
  ALERT_TTL_SECONDS: parsePositiveInt(process.env.ALERT_TTL_SECONDS, 7776000),
};
