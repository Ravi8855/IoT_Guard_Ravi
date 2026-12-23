"""Preprocessing and vectorized LSTM inference utilities for IoTGuard."""

from __future__ import annotations

import logging
import time
from datetime import datetime, timezone

import numpy as np
import tensorflow as tf
from sklearn.impute import KNNImputer
from sklearn.preprocessing import StandardScaler

from app.core.config import (
    MC_DROPOUT_SAMPLES,
    MC_MAX_BATCH_ELEMENTS,
    NUM_FEATURES,
    SEQ_LEN,
)
from app.schemas.prediction import (
    PredictRequest,
    PredictResponse,
    UncertaintyInterval,
)

logger = logging.getLogger("iotguard.inference")

# Cache compiled tf.function callables per Keras model identity so repeated
# inference calls avoid retracing overhead while staying isolated across tests.
_DET_FN_CACHE: dict[int, tuple[tf.keras.Model, object]] = {}
_MC_FN_CACHE: dict[int, tuple[tf.keras.Model, object]] = {}


def _get_deterministic_fn(model: tf.keras.Model):
    mid = id(model)
    cached = _DET_FN_CACHE.get(mid)
    if cached is not None and cached[0] is model:
        return cached[1]

    @tf.function(reduce_retracing=True)
    def _run(x: tf.Tensor) -> tf.Tensor:
        return model(x, training=False)

    _DET_FN_CACHE[mid] = (model, _run)
    return _run


def _get_mc_fn(model: tf.keras.Model):
    mid = id(model)
    cached = _MC_FN_CACHE.get(mid)
    if cached is not None and cached[0] is model:
        return cached[1]

    @tf.function(reduce_retracing=True)
    def _run(x: tf.Tensor) -> tf.Tensor:
        # Keras Dropout generates independent masks per batch element when training=True.
        return model(x, training=True)

    _MC_FN_CACHE[mid] = (model, _run)
    return _run


def _forward_fill_2d(arr: np.ndarray) -> np.ndarray:
    """Apply causal forward-fill along time axis (rows) for each sensor column."""
    out = arr.copy()
    for col in range(out.shape[1]):
        last_valid = np.nan
        for row in range(out.shape[0]):
            val = out[row, col]
            if np.isnan(val):
                if not np.isnan(last_valid):
                    out[row, col] = last_valid
            else:
                last_valid = val
    return out


def preprocess_window(
    request: PredictRequest,
    imputer: KNNImputer,
    scaler: StandardScaler,
) -> tuple[np.ndarray, int]:
    """Convert raw 24-hour request readings into a single-scaled (24, 3) float32 array.

    Matches training preprocessing exactly:
        1. Causal forward-fill within the 24-hour window.
        2. Train-fitted KNNImputer for any remaining leading NaNs.
        3. Single pass of train-fitted StandardScaler (prevents double scaling).
    """
    raw = np.empty((SEQ_LEN, NUM_FEATURES), dtype=np.float64)
    for i, r in enumerate(request.readings):
        raw[i, 0] = np.nan if r.vibration is None else float(r.vibration)
        raw[i, 1] = np.nan if r.temperature is None else float(r.temperature)
        raw[i, 2] = np.nan if r.pressure is None else float(r.pressure)

    missing_count = int(np.isnan(raw).sum())
    if missing_count > 0:
        raw = _forward_fill_2d(raw)
        if np.isnan(raw).any():
            raw = imputer.transform(raw)

    if not np.isfinite(raw).all():
        raise ValueError("Sensor values remain non-finite after imputation.")

    scaled = scaler.transform(raw).astype(np.float32)
    return scaled, missing_count


def classify_risk(probability: float, threshold: float) -> tuple[str, bool]:
    """Map predicted probability to (risk_level, alert) using the saved threshold."""
    alert = probability >= threshold
    if alert:
        return "high", True
    if probability >= threshold * 0.5:
        return "medium", False
    return "low", False


def mc_dropout_predict(
    model: tf.keras.Model,
    X_batch: np.ndarray,
    n_samples: int = MC_DROPOUT_SAMPLES,
    max_chunk_elements: int = MC_MAX_BATCH_ELEMENTS,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Vectorized MC Dropout using batched TensorFlow forward passes.

    Tiles each input window `n_samples` times along the batch axis so all stochastic
    passes execute inside a compiled `@tf.function` graph call while keeping independent
    dropout masks per element. Large batches are chunked by `max_chunk_elements` to
    bound peak memory usage.
    """
    arr = np.asarray(X_batch, dtype=np.float32)
    batch_size = arr.shape[0]
    if batch_size == 0:
        empty = np.empty((0,), dtype=np.float32)
        return empty, empty, empty, empty

    mc_fn = _get_mc_fn(model)

    # Expand to shape (n_samples * batch_size, seq_len, num_features)
    # Using tile keeps sample axis contiguous: reshaped as (n_samples, batch_size)
    tiled = np.tile(arr, (n_samples, 1, 1))
    total = tiled.shape[0]

    preds_flat = np.empty((total,), dtype=np.float32)
    chunk_size = max(1, int(max_chunk_elements))
    for start in range(0, total, chunk_size):
        end = min(start + chunk_size, total)
        chunk_tensor = tf.convert_to_tensor(tiled[start:end], dtype=tf.float32)
        preds_flat[start:end] = mc_fn(chunk_tensor).numpy().reshape(-1)

    samples = preds_flat.reshape(n_samples, batch_size)
    mean = samples.mean(axis=0)
    std = samples.std(axis=0)
    lower = np.percentile(samples, 2.5, axis=0)
    upper = np.percentile(samples, 97.5, axis=0)
    return mean, std, lower, upper


def _anchor_timestamp(request: PredictRequest) -> datetime:
    last_ts = request.readings[-1].timestamp
    if last_ts is not None:
        return last_ts
    return datetime.now(timezone.utc)


def predict_batch(
    requests: list[PredictRequest],
    model: tf.keras.Model,
    imputer: KNNImputer,
    scaler: StandardScaler,
    threshold: float,
    n_mc_samples: int = MC_DROPOUT_SAMPLES,
) -> tuple[list[PredictResponse], np.ndarray, float]:
    """Preprocess and run deterministic + vectorized MC Dropout inference for a batch."""
    t0 = time.perf_counter()

    windows: list[np.ndarray] = []
    missing_counts: list[int] = []
    for req in requests:
        seq, miss = preprocess_window(req, imputer, scaler)
        windows.append(seq)
        missing_counts.append(miss)

    X_batch = np.stack(windows, axis=0).astype(np.float32)

    # Compiled deterministic forward pass (training=False, exact parity with model.predict)
    det_fn = _get_deterministic_fn(model)
    probs = det_fn(tf.convert_to_tensor(X_batch, dtype=tf.float32)).numpy().reshape(-1)

    # Vectorized batched MC Dropout uncertainty estimation
    mc_mean, mc_std, ci_low, ci_high = mc_dropout_predict(model, X_batch, n_samples=n_mc_samples)

    total_ms = (time.perf_counter() - t0) * 1000.0
    per_item_ms = total_ms / max(len(requests), 1)

    responses: list[PredictResponse] = []
    for idx, req in enumerate(requests):
        prob = float(np.clip(probs[idx], 0.0, 1.0))
        risk_level, alert = classify_risk(prob, threshold)
        responses.append(
            PredictResponse(
                device_id=req.device_id,
                failure_probability=round(prob, 6),
                risk_level=risk_level,
                alert=alert,
                threshold=round(float(threshold), 4),
                uncertainty=UncertaintyInterval(
                    method="mc_dropout",
                    n_samples=n_mc_samples,
                    mean=round(float(np.clip(mc_mean[idx], 0.0, 1.0)), 6),
                    std=round(float(mc_std[idx]), 6),
                    lower_95=round(float(np.clip(ci_low[idx], 0.0, 1.0)), 6),
                    upper_95=round(float(np.clip(ci_high[idx], 0.0, 1.0)), 6),
                ),
                missing_values_imputed=missing_counts[idx],
                inference_latency_ms=round(per_item_ms, 2),
                timestamp=_anchor_timestamp(req),
            )
        )

    return responses, X_batch, total_ms
