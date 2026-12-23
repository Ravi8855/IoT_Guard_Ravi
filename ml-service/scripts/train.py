"""LSTM training, validation threshold tuning, evaluation, and MC Dropout uncertainty for IoTGuard.

Pipeline:
    1. Load preprocessed .npy arrays, metadata CSVs, and preprocessing artifacts.
    2. Split training data chronologically into non-overlapping fit & validation subsets
       (no overlapping input or 24-hour forecast windows across split boundaries).
    3. Refit KNNImputer and StandardScaler strictly on the fitting subset only,
       saving matching artifacts to models/imputer.pkl and models/scaler.pkl.
    4. Train the 2-layer LSTM with class weights, EarlyStopping, ReduceLROnPlateau,
       and ModelCheckpoint (up to 30 epochs, batch size 64, seed 42).
    5. Tune the binary alert threshold strictly on the validation subset (maximizing F1).
    6. Evaluate once on the untouched chronological test subset, including MC Dropout
       predictive uncertainty estimation.
    7. Save models, threshold, metrics JSON, and diagnostic Matplotlib plots.

Usage:
    python scripts/train.py
"""

from __future__ import annotations

import json
import os
import random
import sys
import time
from pathlib import Path

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "2")
os.environ.setdefault("TF_ENABLE_ONEDNN_OPTS", "0")

import joblib
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import tensorflow as tf
from sklearn.impute import KNNImputer
from sklearn.metrics import (
    accuracy_score,
    average_precision_score,
    confusion_matrix,
    f1_score,
    mean_absolute_error,
    precision_recall_curve,
    precision_score,
    recall_score,
    roc_auc_score,
    roc_curve,
    root_mean_squared_error,
)
from sklearn.preprocessing import StandardScaler
from sklearn.utils.class_weight import compute_class_weight

# Reproducibility
SEED = 42
random.seed(SEED)
np.random.seed(SEED)
tf.random.set_seed(SEED)

# Paths
BASE_DIR = Path(__file__).resolve().parent.parent
PROCESSED_DIR = BASE_DIR / "data" / "processed"
MODELS_DIR = BASE_DIR / "models"
REPORTS_DIR = BASE_DIR / "reports"

# Training configuration
SEQ_LEN = 24
NUM_FEATURES = 3
FIT_RATIO_WITHIN_TRAIN = 0.80
MAX_EPOCHS = 30
BATCH_SIZE = 64
LEARNING_RATE = 1e-3
MC_DROPOUT_SAMPLES = 30
KNN_NEIGHBORS = 5


def set_seeds(seed: int = SEED) -> None:
    random.seed(seed)
    np.random.seed(seed)
    tf.random.set_seed(seed)


def load_preprocessed() -> tuple[
    np.ndarray,
    np.ndarray,
    np.ndarray,
    np.ndarray,
    pd.DataFrame,
    pd.DataFrame,
    StandardScaler,
]:
    """Load preprocessed .npy files, metadata CSVs, and scaler used to create them."""
    X_train = np.load(PROCESSED_DIR / "X_train.npy")
    y_train = np.load(PROCESSED_DIR / "y_train.npy")
    X_test = np.load(PROCESSED_DIR / "X_test.npy")
    y_test = np.load(PROCESSED_DIR / "y_test.npy")

    meta_train = pd.read_csv(
        PROCESSED_DIR / "train_metadata.csv",
        parse_dates=["window_start", "timestamp", "horizon_end"],
    )
    meta_test = pd.read_csv(
        PROCESSED_DIR / "test_metadata.csv",
        parse_dates=["window_start", "timestamp", "horizon_end"],
    )
    existing_scaler: StandardScaler = joblib.load(PROCESSED_DIR / "scaler.pkl")

    assert len(X_train) == len(y_train) == len(meta_train)
    assert len(X_test) == len(y_test) == len(meta_test)
    assert X_train.shape[1:] == (SEQ_LEN, NUM_FEATURES)
    assert X_test.shape[1:] == (SEQ_LEN, NUM_FEATURES)

    return X_train, y_train, X_test, y_test, meta_train, meta_test, existing_scaler


def split_train_chronologically(
    X_train: np.ndarray,
    y_train: np.ndarray,
    meta_train: pd.DataFrame,
    meta_test: pd.DataFrame,
    fit_ratio: float = FIT_RATIO_WITHIN_TRAIN,
) -> tuple[dict, dict, dict]:
    """Split training sequences into strictly non-overlapping chronological fit & val sets.

    Ensures:
      - Every fit window's full 24h input AND 24h target horizon ends <= fit_end.
      - Every val window's full 24h input starts >= val_start (where val_start > fit_end).
      - No overlap between fit, val, and test input/forecast windows.
    """
    all_ts = pd.Index(
        pd.concat([meta_train["window_start"], meta_train["horizon_end"]]).unique()
    ).sort_values()

    cutoff_idx = int(np.floor(len(all_ts) * fit_ratio))
    fit_end = pd.Timestamp(all_ts[cutoff_idx - 1])
    val_start = pd.Timestamp(all_ts[cutoff_idx])

    fit_mask = (meta_train["horizon_end"] <= fit_end).to_numpy()
    val_mask = (meta_train["window_start"] >= val_start).to_numpy()

    meta_fit = meta_train.loc[fit_mask].reset_index(drop=True)
    meta_val = meta_train.loc[val_mask].reset_index(drop=True)

    assert len(meta_fit) > 0 and len(meta_val) > 0, "Fit or val split is empty!"
    assert meta_fit["horizon_end"].max() < meta_val["window_start"].min(), (
        "Overlap detected between fit target horizon and val input window!"
    )
    assert meta_val["horizon_end"].max() < meta_test["window_start"].min(), (
        "Overlap detected between val target horizon and test input window!"
    )

    dropped_boundary = int(len(meta_train) - fit_mask.sum() - val_mask.sum())

    fit_data = {"X": X_train[fit_mask], "y": y_train[fit_mask], "meta": meta_fit}
    val_data = {"X": X_train[val_mask], "y": y_train[val_mask], "meta": meta_val}
    split_info = {
        "fit_start": str(meta_fit["window_start"].min()),
        "fit_end": str(fit_end),
        "fit_max_horizon_end": str(meta_fit["horizon_end"].max()),
        "val_min_window_start": str(meta_val["window_start"].min()),
        "val_start": str(val_start),
        "val_end": str(meta_val["horizon_end"].max()),
        "test_min_window_start": str(meta_test["window_start"].min()),
        "test_end": str(meta_test["horizon_end"].max()),
        "dropped_boundary_windows": dropped_boundary,
    }
    return fit_data, val_data, split_info


def _inverse_scale_sequences(X_scaled: np.ndarray, scaler: StandardScaler) -> np.ndarray:
    shape = X_scaled.shape
    return scaler.inverse_transform(X_scaled.reshape(-1, shape[-1])).reshape(shape)


def _extract_unique_hourly_rows(X_raw: np.ndarray, meta: pd.DataFrame) -> np.ndarray:
    """Recover unique (device_id, hourly_timestamp) rows from overlapping 24h windows.

    Avoids overweighting interior hours when fitting the scaler and KNN imputer.
    """
    records = {}
    window_starts = meta["window_start"].to_numpy()
    device_ids = meta["device_id"].to_numpy()
    for i in range(len(meta)):
        dev = device_ids[i]
        t0 = pd.Timestamp(window_starts[i])
        for step in range(X_raw.shape[1]):
            key = (dev, t0 + pd.Timedelta(hours=step))
            if key not in records:
                records[key] = X_raw[i, step]
    return np.asarray(list(records.values()), dtype=np.float64)


def fit_preprocessing_on_fit_only(
    X_fit_prev_scaled: np.ndarray,
    X_val_prev_scaled: np.ndarray,
    X_test_prev_scaled: np.ndarray,
    meta_fit: pd.DataFrame,
    existing_scaler: StandardScaler,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, KNNImputer, StandardScaler]:
    """Invert Step 3 scaling and refit KNNImputer & StandardScaler strictly on fit subset."""
    X_fit_raw = _inverse_scale_sequences(X_fit_prev_scaled, existing_scaler)
    X_val_raw = _inverse_scale_sequences(X_val_prev_scaled, existing_scaler)
    X_test_raw = _inverse_scale_sequences(X_test_prev_scaled, existing_scaler)

    fit_unique = _extract_unique_hourly_rows(X_fit_raw, meta_fit)

    imputer = KNNImputer(n_neighbors=KNN_NEIGHBORS)
    fit_unique_imp = imputer.fit_transform(fit_unique)

    scaler = StandardScaler()
    scaler.fit(fit_unique_imp)

    def _transform_seq(X_arr: np.ndarray) -> np.ndarray:
        shape = X_arr.shape
        flat = X_arr.reshape(-1, shape[-1]).astype(np.float64)
        if np.isnan(flat).any():
            flat = imputer.transform(flat)
        scaled = scaler.transform(flat)
        return scaled.reshape(shape).astype(np.float32)

    return (
        _transform_seq(X_fit_raw),
        _transform_seq(X_val_raw),
        _transform_seq(X_test_raw),
        imputer,
        scaler,
    )


def build_lstm_model(input_shape: tuple[int, int] = (SEQ_LEN, NUM_FEATURES)) -> tf.keras.Model:
    """Build the requested 2-layer LSTM architecture."""
    model = tf.keras.Sequential(
        [
            tf.keras.layers.Input(shape=input_shape, name="sensor_sequence"),
            tf.keras.layers.LSTM(128, return_sequences=True, name="lstm_128"),
            tf.keras.layers.Dropout(0.3, name="dropout_1"),
            tf.keras.layers.LSTM(64, name="lstm_64"),
            tf.keras.layers.Dropout(0.3, name="dropout_2"),
            tf.keras.layers.Dense(32, activation="relu", name="dense_32"),
            tf.keras.layers.Dense(1, activation="sigmoid", name="failure_probability"),
        ],
        name="iotguard_lstm",
    )
    model.compile(
        optimizer=tf.keras.optimizers.Adam(learning_rate=LEARNING_RATE),
        loss="binary_crossentropy",
        metrics=[
            tf.keras.metrics.BinaryAccuracy(name="accuracy"),
            tf.keras.metrics.Precision(name="precision"),
            tf.keras.metrics.Recall(name="recall"),
            tf.keras.metrics.AUC(name="roc_auc"),
            tf.keras.metrics.AUC(name="pr_auc", curve="PR"),
        ],
    )
    return model


def tune_threshold_on_validation(y_val: np.ndarray, val_probs: np.ndarray) -> dict:
    """Select the binary alert threshold maximizing F1 strictly on validation predictions."""
    thresholds = np.linspace(0.05, 0.95, 181)
    best = {"threshold": 0.5, "f1": -1.0, "precision": 0.0, "recall": 0.0}
    for thr in thresholds:
        preds = (val_probs >= thr).astype(int)
        f1 = float(f1_score(y_val, preds, zero_division=0))
        if f1 > best["f1"]:
            best = {
                "threshold": round(float(thr), 4),
                "f1": f1,
                "precision": float(precision_score(y_val, preds, zero_division=0)),
                "recall": float(recall_score(y_val, preds, zero_division=0)),
            }
    best["selection_metric"] = "f1"
    best["tuned_on"] = "validation_split_only"
    return best


def compute_metrics(y_true: np.ndarray, probs: np.ndarray, threshold: float) -> dict:
    """Compute full classification, ranking, calibration, and confusion-matrix metrics."""
    preds = (probs >= threshold).astype(int)
    cm = confusion_matrix(y_true, preds, labels=[0, 1])
    tn, fp, fn, tp = (int(v) for v in cm.ravel())
    return {
        "threshold": round(float(threshold), 4),
        "accuracy": round(float(accuracy_score(y_true, preds)), 6),
        "precision": round(float(precision_score(y_true, preds, zero_division=0)), 6),
        "recall": round(float(recall_score(y_true, preds, zero_division=0)), 6),
        "f1": round(float(f1_score(y_true, preds, zero_division=0)), 6),
        "roc_auc": round(float(roc_auc_score(y_true, probs)), 6),
        "pr_auc": round(float(average_precision_score(y_true, probs)), 6),
        "mae": round(float(mean_absolute_error(y_true, probs)), 6),
        "rmse": round(float(root_mean_squared_error(y_true, probs)), 6),
        "confusion_matrix": {"tn": tn, "fp": fp, "fn": fn, "tp": tp, "matrix": [[tn, fp], [fn, tp]]},
    }


def predict_mc_dropout(
    model: tf.keras.Model,
    X: np.ndarray,
    n_samples: int = MC_DROPOUT_SAMPLES,
    batch_size: int = 256,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Estimate predictive mean and uncertainty via Monte Carlo Dropout.

    Runs n_samples stochastic forward passes with training=True so Dropout(0.3)
    remains active during inference.
    """
    n = len(X)
    all_samples = np.empty((n_samples, n), dtype=np.float32)

    for s in range(n_samples):
        preds_chunks: list[np.ndarray] = []
        for start in range(0, n, batch_size):
            batch = tf.convert_to_tensor(X[start : start + batch_size], dtype=tf.float32)
            out = model(batch, training=True).numpy().reshape(-1)
            preds_chunks.append(out)
        all_samples[s] = np.concatenate(preds_chunks)

    mc_mean = all_samples.mean(axis=0)
    mc_std = all_samples.std(axis=0)
    ci_low = np.percentile(all_samples, 2.5, axis=0)
    ci_high = np.percentile(all_samples, 97.5, axis=0)
    return mc_mean, mc_std, ci_low, ci_high


def save_training_history_plot(history: dict, best_epoch: int, out_path: Path) -> None:
    epochs = np.arange(1, len(history["loss"]) + 1)
    fig, axes = plt.subplots(2, 2, figsize=(12, 8))

    panels = [
        ("loss", "val_loss", "Binary Crossentropy Loss (Class-Weighted)", "Loss"),
        ("pr_auc", "val_pr_auc", "Precision-Recall AUC (Monitor)", "PR-AUC"),
        ("roc_auc", "val_roc_auc", "ROC-AUC", "ROC-AUC"),
        ("recall", "val_recall", "Recall (Failure Detection)", "Recall"),
    ]
    for ax, (tr_key, va_key, title, ylabel) in zip(axes.ravel(), panels):
        ax.plot(epochs, history[tr_key], label="Train (fit)", linewidth=1.8, color="#2563eb")
        ax.plot(epochs, history[va_key], label="Validation", linewidth=1.8, color="#ea580c")
        ax.axvline(best_epoch, color="#16a34a", linestyle="--", linewidth=1.2, label=f"Best epoch ({best_epoch})")
        ax.set_title(title, fontweight="bold")
        ax.set_xlabel("Epoch")
        ax.set_ylabel(ylabel)
        ax.grid(True, alpha=0.35, linestyle="--")
        ax.legend(frameon=True, fontsize=8)
        ax.spines["top"].set_visible(False)
        ax.spines["right"].set_visible(False)

    fig.suptitle("IoTGuard LSTM Training History", fontsize=13, fontweight="bold")
    fig.tight_layout()
    fig.savefig(out_path, dpi=150)
    plt.close(fig)


def save_confusion_matrix_plot(cm_dict: dict, threshold: float, out_path: Path) -> None:
    mat = np.array(cm_dict["matrix"], dtype=int)
    row_sums = mat.sum(axis=1, keepdims=True)
    pct = np.divide(mat, row_sums, where=row_sums > 0) * 100.0

    fig, ax = plt.subplots(figsize=(6.8, 5.2))
    im = ax.imshow(mat, cmap="Blues")
    fig.colorbar(im, ax=ax, fraction=0.046, pad=0.04)

    labels = ["No Failure (0)", "Failure <=24h (1)"]
    ax.set_xticks([0, 1])
    ax.set_yticks([0, 1])
    ax.set_xticklabels(labels, fontweight="bold")
    ax.set_yticklabels(labels, fontweight="bold")
    ax.set_xlabel("Predicted Label", fontweight="bold")
    ax.set_ylabel("True Label", fontweight="bold")
    ax.set_title(f"Test Confusion Matrix (Threshold = {threshold:.4f})", fontweight="bold", pad=12)

    thresh_color = mat.max() / 2.0
    for i in range(2):
        for j in range(2):
            color = "white" if mat[i, j] > thresh_color else "#0f172a"
            ax.text(
                j,
                i,
                f"{mat[i, j]:,}\n({pct[i, j]:.1f}%)",
                ha="center",
                va="center",
                color=color,
                fontsize=11,
                fontweight="bold",
            )

    fig.tight_layout()
    fig.savefig(out_path, dpi=150, bbox_inches="tight", pad_inches=0.2)
    plt.close(fig)


def save_roc_pr_plot(
    y_test: np.ndarray,
    test_probs: np.ndarray,
    roc_auc: float,
    pr_auc: float,
    threshold: float,
    out_path: Path,
) -> None:
    fpr, tpr, roc_thr = roc_curve(y_test, test_probs)
    prec, rec, pr_thr = precision_recall_curve(y_test, test_probs)

    preds = (test_probs >= threshold).astype(int)
    op_recall = recall_score(y_test, preds, zero_division=0)
    op_precision = precision_score(y_test, preds, zero_division=0)
    tn, fp, fn, tp = confusion_matrix(y_test, preds, labels=[0, 1]).ravel()
    op_fpr = fp / (fp + tn) if (fp + tn) > 0 else 0.0

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12, 5))

    # ROC curve
    ax1.plot(fpr, tpr, color="#2563eb", linewidth=2.0, label=f"LSTM (ROC-AUC = {roc_auc:.4f})")
    ax1.plot([0, 1], [0, 1], color="#64748b", linestyle="--", linewidth=1.0, label="Random")
    ax1.scatter([op_fpr], [op_recall], color="#ef4444", s=65, zorder=5, label=f"Thr = {threshold:.4f}")
    ax1.set_title("ROC Curve (Untouched Test Set)", fontweight="bold")
    ax1.set_xlabel("False Positive Rate", fontweight="bold")
    ax1.set_ylabel("True Positive Rate (Recall)", fontweight="bold")
    ax1.grid(True, alpha=0.35, linestyle="--")
    ax1.legend(loc="lower right", frameon=True)
    ax1.spines["top"].set_visible(False)
    ax1.spines["right"].set_visible(False)

    # Precision-Recall curve
    baseline = float(np.mean(y_test))
    ax2.plot(rec, prec, color="#ea580c", linewidth=2.0, label=f"LSTM (PR-AUC = {pr_auc:.4f})")
    ax2.axhline(baseline, color="#64748b", linestyle="--", linewidth=1.0, label=f"Baseline ({baseline:.3f})")
    ax2.scatter([op_recall], [op_precision], color="#ef4444", s=65, zorder=5, label=f"Thr = {threshold:.4f}")
    ax2.set_title("Precision-Recall Curve (Untouched Test Set)", fontweight="bold")
    ax2.set_xlabel("Recall", fontweight="bold")
    ax2.set_ylabel("Precision", fontweight="bold")
    ax2.grid(True, alpha=0.35, linestyle="--")
    ax2.legend(loc="lower left", frameon=True)
    ax2.spines["top"].set_visible(False)
    ax2.spines["right"].set_visible(False)

    fig.tight_layout()
    fig.savefig(out_path, dpi=150)
    plt.close(fig)


def main() -> int:
    set_seeds(SEED)
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)

    print("=== Step 1: Load Preprocessed Data ===")
    X_train_all, y_train_all, X_test_prev, y_test, meta_train, meta_test, existing_scaler = load_preprocessed()
    print(f"Loaded X_train={X_train_all.shape}, X_test={X_test_prev.shape}")

    print("\n=== Step 2: Chronological Fit / Validation Split (Inside Train) ===")
    fit_data, val_data, split_info = split_train_chronologically(
        X_train_all, y_train_all, meta_train, meta_test, FIT_RATIO_WITHIN_TRAIN
    )
    print(f"Fit  : {fit_data['X'].shape} | pos={int(fit_data['y'].sum()):,} ({fit_data['y'].mean()*100:.2f}%)")
    print(f"Val  : {val_data['X'].shape} | pos={int(val_data['y'].sum()):,} ({val_data['y'].mean()*100:.2f}%)")
    print(f"Test : {X_test_prev.shape} | pos={int(y_test.sum()):,} ({y_test.mean()*100:.2f}%)")
    print(f"Dropped boundary windows (preventing overlap): {split_info['dropped_boundary_windows']:,}")
    print(f"Fit max horizon_end   : {split_info['fit_max_horizon_end']} < Val min window_start: {split_info['val_min_window_start']}")
    print(f"Val max horizon_end   : {split_info['val_end']} < Test min window_start: {split_info['test_min_window_start']}")

    print("\n=== Step 3: Fit Imputer & Scaler on Fit Subset Only ===")
    X_fit, X_val, X_test, imputer, scaler = fit_preprocessing_on_fit_only(
        fit_data["X"],
        val_data["X"],
        X_test_prev,
        fit_data["meta"],
        existing_scaler,
    )
    y_fit, y_val = fit_data["y"], val_data["y"]
    print(f"Fit scaler.mean_ : {np.round(scaler.mean_, 4)}")
    print(f"Fit scaler.scale_: {np.round(scaler.scale_, 4)}")

    # Compute class weights on fit subset only
    classes = np.array([0, 1])
    weights = compute_class_weight(class_weight="balanced", classes=classes, y=y_fit)
    class_weight = {0: float(weights[0]), 1: float(weights[1])}
    print(f"\nClass weights (fit only): { {k: round(v, 4) for k, v in class_weight.items()} }")

    print("\n=== Step 4: Build & Train LSTM Model ===")
    model = build_lstm_model((SEQ_LEN, NUM_FEATURES))
    model.summary()

    keras_path = MODELS_DIR / "lstm_model.keras"
    h5_path = MODELS_DIR / "lstm_model.h5"

    callbacks = [
        tf.keras.callbacks.ModelCheckpoint(
            filepath=str(keras_path),
            monitor="val_pr_auc",
            mode="max",
            save_best_only=True,
            verbose=1,
        ),
        tf.keras.callbacks.EarlyStopping(
            monitor="val_pr_auc",
            mode="max",
            patience=6,
            restore_best_weights=True,
            verbose=1,
        ),
        tf.keras.callbacks.ReduceLROnPlateau(
            monitor="val_loss",
            mode="min",
            factor=0.5,
            patience=3,
            min_lr=1e-5,
            verbose=1,
        ),
    ]

    t0 = time.perf_counter()
    history_obj = model.fit(
        X_fit,
        y_fit,
        validation_data=(X_val, y_val),
        epochs=MAX_EPOCHS,
        batch_size=BATCH_SIZE,
        class_weight=class_weight,
        callbacks=callbacks,
        verbose=2,
    )
    train_seconds = time.perf_counter() - t0
    history = {k: [float(v) for v in vals] for k, vals in history_obj.history.items()}

    best_epoch = int(np.argmax(history["val_pr_auc"]) + 1)
    epochs_ran = len(history["loss"])
    print(f"\nTraining finished in {train_seconds:.2f}s ({epochs_ran} epochs ran, best epoch = {best_epoch})")

    # Ensure best checkpoint is loaded and save matching .h5 + transformers
    best_model = tf.keras.models.load_model(keras_path)
    best_model.save(h5_path)
    joblib.dump(scaler, MODELS_DIR / "scaler.pkl")
    joblib.dump(imputer, MODELS_DIR / "imputer.pkl")

    print("\n=== Step 5: Tune Alert Threshold on Validation Only ===")
    val_probs = best_model.predict(X_val, batch_size=256, verbose=0).reshape(-1)
    threshold_info = tune_threshold_on_validation(y_val, val_probs)
    threshold = threshold_info["threshold"]
    val_metrics_tuned = compute_metrics(y_val, val_probs, threshold)
    print(
        f"Best validation threshold = {threshold:.4f} "
        f"(Val F1={val_metrics_tuned['f1']:.4f}, P={val_metrics_tuned['precision']:.4f}, R={val_metrics_tuned['recall']:.4f})"
    )

    (MODELS_DIR / "threshold.json").write_text(json.dumps(threshold_info, indent=2), encoding="utf-8")

    print("\n=== Step 6: Evaluate Once on Untouched Test Data ===")
    test_probs = best_model.predict(X_test, batch_size=256, verbose=0).reshape(-1)
    test_metrics_tuned = compute_metrics(y_test, test_probs, threshold)
    test_metrics_default = compute_metrics(y_test, test_probs, 0.5)

    print(f"Test (val-tuned thr={threshold:.4f}):")
    for k in ("accuracy", "precision", "recall", "f1", "roc_auc", "pr_auc", "mae", "rmse"):
        print(f"  {k:<10}: {test_metrics_tuned[k]:.4f}")
    cm = test_metrics_tuned["confusion_matrix"]
    print(f"  confusion : TN={cm['tn']}, FP={cm['fp']}, FN={cm['fn']}, TP={cm['tp']}")

    print("\n=== Step 7: MC Dropout Prediction Uncertainty ===")
    mc_mean, mc_std, ci_low, ci_high = predict_mc_dropout(best_model, X_test, n_samples=MC_DROPOUT_SAMPLES)
    mc_metrics = compute_metrics(y_test, mc_mean, threshold)
    test_preds = (test_probs >= threshold).astype(int)
    correct_mask = test_preds == y_test

    mc_summary = {
        "n_samples": MC_DROPOUT_SAMPLES,
        "mean_std_overall": round(float(mc_std.mean()), 6),
        "max_std": round(float(mc_std.max()), 6),
        "p95_std": round(float(np.percentile(mc_std, 95)), 6),
        "mean_ci95_width": round(float((ci_high - ci_low).mean()), 6),
        "mean_std_correct": round(float(mc_std[correct_mask].mean()), 6),
        "mean_std_incorrect": round(float(mc_std[~correct_mask].mean()), 6) if (~correct_mask).any() else 0.0,
        "mc_mean_test_metrics": mc_metrics,
    }
    print(
        f"MC Dropout (n={MC_DROPOUT_SAMPLES}): mean_std={mc_summary['mean_std_overall']:.4f}, "
        f"p95_std={mc_summary['p95_std']:.4f}, "
        f"correct_std={mc_summary['mean_std_correct']:.4f}, "
        f"incorrect_std={mc_summary['mean_std_incorrect']:.4f}"
    )

    print("\n=== Step 8: Save Reports & Plots ===")
    save_training_history_plot(history, best_epoch, REPORTS_DIR / "training_history.png")
    save_confusion_matrix_plot(test_metrics_tuned["confusion_matrix"], threshold, REPORTS_DIR / "confusion_matrix.png")
    save_roc_pr_plot(
        y_test,
        test_probs,
        test_metrics_tuned["roc_auc"],
        test_metrics_tuned["pr_auc"],
        threshold,
        REPORTS_DIR / "roc_curve.png",
    )

    report = {
        "model": "iotguard_lstm",
        "seed": SEED,
        "input_shape": [SEQ_LEN, NUM_FEATURES],
        "hyperparameters": {
            "optimizer": "adam",
            "learning_rate": LEARNING_RATE,
            "loss": "binary_crossentropy",
            "batch_size": BATCH_SIZE,
            "max_epochs": MAX_EPOCHS,
            "epochs_ran": epochs_ran,
            "best_epoch": best_epoch,
            "class_weight": {str(k): round(v, 6) for k, v in class_weight.items()},
        },
        "training_time_seconds": round(train_seconds, 2),
        "splits": {
            **split_info,
            "fit_count": int(len(y_fit)),
            "fit_positive": int(y_fit.sum()),
            "val_count": int(len(y_val)),
            "val_positive": int(y_val.sum()),
            "test_count": int(len(y_test)),
            "test_positive": int(y_test.sum()),
        },
        "preprocessing_fit_only": {
            "scaler_mean": [round(float(v), 6) for v in scaler.mean_],
            "scaler_scale": [round(float(v), 6) for v in scaler.scale_],
            "imputer_neighbors": KNN_NEIGHBORS,
        },
        "threshold_tuning": threshold_info,
        "validation_metrics_tuned": val_metrics_tuned,
        "test_metrics_tuned": test_metrics_tuned,
        "test_metrics_default_0_5": test_metrics_default,
        "mc_dropout_test": mc_summary,
        "best_epoch_history": {k: round(v[best_epoch - 1], 6) for k, v in history.items()},
    }
    (REPORTS_DIR / "model_metrics.json").write_text(json.dumps(report, indent=2), encoding="utf-8")

    saved_files = [
        MODELS_DIR / "lstm_model.keras",
        MODELS_DIR / "lstm_model.h5",
        MODELS_DIR / "scaler.pkl",
        MODELS_DIR / "imputer.pkl",
        MODELS_DIR / "threshold.json",
        REPORTS_DIR / "training_history.png",
        REPORTS_DIR / "confusion_matrix.png",
        REPORTS_DIR / "roc_curve.png",
        REPORTS_DIR / "model_metrics.json",
    ]
    for p in saved_files:
        print(f"  {p} ({p.stat().st_size / 1024:,.1f} KB)")

    return 0


if __name__ == "__main__":
    sys.exit(main())
