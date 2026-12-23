"""Generate SHAP summary and individual explanation plots for IoTGuard.

Uses the exact same ModelStore and ShapExplainService (GradientExplainer) used
by the FastAPI server so plots are consistent with live /explain responses.

Outputs:
    - reports/shap_summary.png
    - reports/shap_individual.png

Usage:
    python scripts/generate_shap_plots.py
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "2")
os.environ.setdefault("TF_ENABLE_ONEDNN_OPTS", "0")

BASE_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE_DIR))

import joblib
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import tensorflow as tf

from app.core.config import (
    DATA_PROCESSED_DIR,
    FEATURE_NAMES,
    PROCESSED_SCALER_PATH,
    REPORTS_DIR,
    SEED,
)
from app.core.logging_config import setup_logging
from app.core.model_store import store

logger = setup_logging()


def _load_test_in_model_space() -> tuple[np.ndarray, np.ndarray, np.ndarray, pd.DataFrame]:
    """Load test arrays and transform once into models/scaler.pkl space (no double scaling)."""
    X_test_prev = np.load(DATA_PROCESSED_DIR / "X_test.npy")
    y_test = np.load(DATA_PROCESSED_DIR / "y_test.npy")
    meta_test = pd.read_csv(DATA_PROCESSED_DIR / "test_metadata.csv")
    proc_scaler = joblib.load(PROCESSED_SCALER_PATH)

    shape = X_test_prev.shape
    raw = proc_scaler.inverse_transform(X_test_prev.reshape(-1, shape[-1]))
    X_test_model = store.scaler.transform(raw).reshape(shape).astype(np.float32)
    X_test_raw = raw.reshape(shape).astype(np.float32)
    return X_test_model, X_test_raw, y_test, meta_test


def plot_shap_summary(
    shap_vals: np.ndarray,
    X_raw_sample: np.ndarray,
    out_path: Path,
) -> None:
    """Create two-panel SHAP summary: global mean |SHAP| bar + signed beeswarm."""
    # Aggregate across 24 timesteps per sensor -> (N, 3)
    agg_shap = shap_vals.sum(axis=1)
    mean_raw = X_raw_sample.mean(axis=1)  # mean sensor value over 24h for coloring
    mean_abs = np.abs(agg_shap).mean(axis=0)
    total_abs = mean_abs.sum()
    rel_pct = mean_abs / total_abs * 100.0 if total_abs > 0 else np.zeros(3)

    order = np.argsort(mean_abs)  # ascending for horizontal bar
    labels = [FEATURE_NAMES[i].capitalize() for i in order]

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(13, 4.8), gridspec_kw={"width_ratios": [1.0, 1.3]})

    # Left: Global mean |SHAP| importance
    bar_colors = ["#2563eb", "#ea580c", "#0d9488"]
    bars = ax1.barh(
        np.arange(len(order)),
        mean_abs[order],
        color=[bar_colors[i] for i in order],
        edgecolor="#1e293b",
        linewidth=0.6,
        height=0.55,
    )
    for bar, val, pct in zip(bars, mean_abs[order], rel_pct[order]):
        ax1.text(
            val + mean_abs.max() * 0.03,
            bar.get_y() + bar.get_height() / 2,
            f"{val:.4f} ({pct:.1f}%)",
            va="center",
            fontsize=9,
            fontweight="bold",
        )
    ax1.set_yticks(np.arange(len(order)))
    ax1.set_yticklabels(labels, fontweight="bold")
    ax1.set_xlim(0, mean_abs.max() * 1.42)
    ax1.set_xlabel("Mean |Aggregated SHAP Value|", fontweight="bold")
    ax1.set_title("Global Sensor Importance", fontweight="bold")
    ax1.grid(axis="x", alpha=0.35, linestyle="--")
    ax1.spines["top"].set_visible(False)
    ax1.spines["right"].set_visible(False)

    # Right: Signed beeswarm across sampled test windows
    rng = np.random.default_rng(SEED)
    cmap = plt.get_cmap("coolwarm")
    for row_idx, feat_idx in enumerate(order):
        vals = agg_shap[:, feat_idx]
        fvals = mean_raw[:, feat_idx]
        vmin, vmax = np.percentile(fvals, 5), np.percentile(fvals, 95)
        norm = np.clip((fvals - vmin) / max(vmax - vmin, 1e-6), 0.0, 1.0)
        jitter = rng.uniform(-0.18, 0.18, size=len(vals))
        ax2.scatter(
            vals,
            np.full_like(vals, row_idx) + jitter,
            c=norm,
            cmap=cmap,
            s=28,
            alpha=0.82,
            edgecolors="#0f172a",
            linewidths=0.25,
        )

    ax2.axvline(0.0, color="#334155", linewidth=1.0, linestyle="--")
    ax2.set_yticks(np.arange(len(order)))
    ax2.set_yticklabels(labels, fontweight="bold")
    ax2.set_xlabel("Signed SHAP Contribution (Sum Over 24h)", fontweight="bold")
    ax2.set_title(f"SHAP Impact Distribution (n = {len(shap_vals)} Test Sequences)", fontweight="bold")
    ax2.grid(axis="x", alpha=0.35, linestyle="--")
    ax2.spines["top"].set_visible(False)
    ax2.spines["right"].set_visible(False)

    sm = plt.cm.ScalarMappable(cmap=cmap, norm=plt.Normalize(vmin=0, vmax=1))
    sm.set_array([])
    cbar = fig.colorbar(sm, ax=ax2, fraction=0.04, pad=0.03)
    cbar.set_ticks([0.0, 1.0])
    cbar.set_ticklabels(["Low value", "High value"])

    fig.suptitle("IoTGuard LSTM — SHAP Summary (GradientExplainer)", fontsize=13, fontweight="bold")
    fig.tight_layout()
    fig.savefig(out_path, dpi=150, bbox_inches="tight", pad_inches=0.18)
    plt.close(fig)


def plot_shap_individual(
    shap_seq: np.ndarray,
    prob: float,
    base_value: float,
    device_id: str,
    timestamp: str,
    true_label: int,
    out_path: Path,
) -> None:
    """Create individual explanation plot: signed sensor bar + 24h SHAP heatmap."""
    signed = shap_seq.sum(axis=0)
    abs_vals = np.abs(signed)
    total_abs = abs_vals.sum()
    rel_pct = abs_vals / total_abs * 100.0 if total_abs > 0 else np.zeros(3)

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(13, 4.8), gridspec_kw={"width_ratios": [1.0, 1.55]})

    # Left: Signed contribution per sensor
    y_pos = np.arange(len(FEATURE_NAMES))
    colors = ["#ef4444" if v >= 0 else "#2563eb" for v in signed]
    bars = ax1.barh(y_pos, signed, color=colors, edgecolor="#1e293b", linewidth=0.6, height=0.52)
    ax1.axvline(0.0, color="#0f172a", linewidth=0.9)

    span = max(float(np.abs(signed).max()), 1e-3)
    ax1.set_xlim(min(signed.min(), 0.0) - span * 0.42, max(signed.max(), 0.0) + span * 0.42)
    for bar, val, pct in zip(bars, signed, rel_pct):
        offset = span * 0.04 if val >= 0 else -span * 0.04
        ha = "left" if val >= 0 else "right"
        ax1.text(
            val + offset,
            bar.get_y() + bar.get_height() / 2,
            f"{val:+.4f}\n({pct:.1f}%)",
            va="center",
            ha=ha,
            fontsize=8.5,
            fontweight="bold",
        )

    ax1.set_yticks(y_pos)
    ax1.set_yticklabels([f.capitalize() for f in FEATURE_NAMES], fontweight="bold")
    ax1.set_xlabel("Signed SHAP Value (+ Increases Failure Risk)", fontweight="bold")
    ax1.set_title(f"Aggregated 24h Contributions\nBase={base_value:.3f} → Pred={prob:.3f} (True={true_label})", fontweight="bold")
    ax1.grid(axis="x", alpha=0.35, linestyle="--")
    ax1.spines["top"].set_visible(False)
    ax1.spines["right"].set_visible(False)

    # Right: 24-hour temporal SHAP heatmap
    vmax = max(float(np.abs(shap_seq).max()), 1e-4)
    im = ax2.imshow(
        shap_seq.T,
        aspect="auto",
        cmap="RdBu_r",
        vmin=-vmax,
        vmax=vmax,
    )
    cbar = fig.colorbar(im, ax=ax2, fraction=0.04, pad=0.03)
    cbar.set_label("Hourly SHAP value", fontweight="bold")

    ax2.set_yticks(y_pos)
    ax2.set_yticklabels([f.capitalize() for f in FEATURE_NAMES], fontweight="bold")
    xticks = [0, 5, 11, 17, 23]
    ax2.set_xticks(xticks)
    ax2.set_xticklabels([f"t-{23 - t}h" for t in xticks])
    ax2.set_xlabel("Lookback Hour (Oldest → Prediction Anchor)", fontweight="bold")
    ax2.set_title("Temporal SHAP Heatmap (24 Hours)", fontweight="bold")

    fig.suptitle(
        f"Individual SHAP Explanation — {device_id} @ {timestamp} (Pred Prob = {prob:.4f})",
        fontsize=12.5,
        fontweight="bold",
    )
    fig.tight_layout()
    fig.savefig(out_path, dpi=150, bbox_inches="tight", pad_inches=0.18)
    plt.close(fig)


def main() -> int:
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    store.load()
    if store.shap_service is None:
        raise RuntimeError("SHAP service failed to initialize.")

    X_test_model, X_test_raw, y_test, meta_test = _load_test_in_model_space()
    probs = store.model(tf.convert_to_tensor(X_test_model, dtype=tf.float32), training=False).numpy().reshape(-1)

    # Stratified representative sample of 80 test windows for summary plot
    rng = np.random.default_rng(SEED)
    pos_idx = np.where(y_test == 1)[0]
    neg_idx = np.where(y_test == 0)[0]
    sample_idx = np.concatenate(
        [
            rng.choice(neg_idx, size=min(48, len(neg_idx)), replace=False),
            rng.choice(pos_idx, size=min(32, len(pos_idx)), replace=False),
        ]
    )
    rng.shuffle(sample_idx)

    logger.info("Computing SHAP summary over %d test sequences...", len(sample_idx))
    shap_summary_vals = store.shap_service.compute_shap_values(X_test_model[sample_idx])
    summary_path = REPORTS_DIR / "shap_summary.png"
    plot_shap_summary(shap_summary_vals, X_test_raw[sample_idx], summary_path)
    logger.info("Saved %s", summary_path)

    # Choose a clear true-positive high-risk test sample for individual explanation
    tp_candidates = np.where((y_test == 1) & (probs >= store.threshold))[0]
    chosen_idx = int(tp_candidates[np.argmax(probs[tp_candidates])]) if len(tp_candidates) > 0 else int(np.argmax(probs))

    shap_ind = store.shap_service.compute_shap_values(X_test_model[chosen_idx : chosen_idx + 1])[0]
    contributions, main_sensor, _ = store.shap_service.aggregate_single(shap_ind)

    ind_path = REPORTS_DIR / "shap_individual.png"
    row = meta_test.iloc[chosen_idx]
    plot_shap_individual(
        shap_seq=shap_ind,
        prob=float(probs[chosen_idx]),
        base_value=store.shap_service.base_value,
        device_id=str(row["device_id"]),
        timestamp=str(row["timestamp"]),
        true_label=int(y_test[chosen_idx]),
        out_path=ind_path,
    )
    logger.info("Saved %s", ind_path)

    print(f"\nGlobal Mean |Aggregated SHAP| (n={len(sample_idx)} test windows):")
    global_abs = np.abs(shap_summary_vals.sum(axis=1)).mean(axis=0)
    total = float(global_abs.sum())
    for i, name in enumerate(FEATURE_NAMES):
        print(f"  {name:<12}: {global_abs[i]:.5f} ({global_abs[i] / total * 100:5.2f}%)")

    print(f"\nIndividual Sample: {row['device_id']} @ {row['timestamp']} | true={int(y_test[chosen_idx])} | pred={probs[chosen_idx]:.4f}")
    print(f"  main_risk_increasing_sensor: {main_sensor}")
    for c in contributions:
        print(f"  {c.sensor:<12}: signed={c.signed_contribution:+.5f}, rel={c.relative_importance:5.2f}%, dir={c.direction}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
