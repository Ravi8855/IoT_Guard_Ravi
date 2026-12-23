"""Centralized configuration and artifact paths for IoTGuard ML Service."""

from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent.parent
MODELS_DIR = BASE_DIR / "models"
DATA_PROCESSED_DIR = BASE_DIR / "data" / "processed"
REPORTS_DIR = BASE_DIR / "reports"

# Trained model artifacts (loaded once at FastAPI startup)
MODEL_PATH = MODELS_DIR / "lstm_model.keras"
SCALER_PATH = MODELS_DIR / "scaler.pkl"
IMPUTER_PATH = MODELS_DIR / "imputer.pkl"
THRESHOLD_PATH = MODELS_DIR / "threshold.json"
METRICS_PATH = REPORTS_DIR / "model_metrics.json"

# Processed training arrays (used ONLY to build representative SHAP background)
X_TRAIN_PATH = DATA_PROCESSED_DIR / "X_train.npy"
Y_TRAIN_PATH = DATA_PROCESSED_DIR / "y_train.npy"
TRAIN_META_PATH = DATA_PROCESSED_DIR / "train_metadata.csv"
PROCESSED_SCALER_PATH = DATA_PROCESSED_DIR / "scaler.pkl"

# Model contract
FEATURE_NAMES = ("vibration", "temperature", "pressure")
SEQ_LEN = 24
NUM_FEATURES = 3
SEED = 42

# Runtime settings (overridable via environment)
APP_NAME = os.getenv("APP_NAME", "IoTGuard ML Service")
APP_VERSION = "0.2.0"
MC_DROPOUT_SAMPLES = int(os.getenv("MC_DROPOUT_SAMPLES", "30"))
MC_MAX_BATCH_ELEMENTS = int(os.getenv("MC_MAX_BATCH_ELEMENTS", "512"))
SHAP_BACKGROUND_SIZE = int(os.getenv("SHAP_BACKGROUND_SIZE", "80"))
SHAP_NSAMPLES = int(os.getenv("SHAP_NSAMPLES", "200"))
EXPLAIN_IG_STEPS = int(os.getenv("EXPLAIN_IG_STEPS", "48"))
MAX_BATCH_SIZE = int(os.getenv("MAX_BATCH_SIZE", "100"))
