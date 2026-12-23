"""Genuine SHAP explainability service using GradientExplainer for the LSTM model."""

from __future__ import annotations

import logging
import warnings

import numpy as np
import shap
import tensorflow as tf

from app.core.config import FEATURE_NAMES, SHAP_NSAMPLES
from app.schemas.prediction import SensorShapContribution

logger = logging.getLogger("iotguard.explainer")


class ShapExplainService:
    """Wraps shap.GradientExplainer initialized once over training background data."""

    def __init__(
        self,
        model: tf.keras.Model,
        background: np.ndarray,
        nsamples: int = SHAP_NSAMPLES,
    ) -> None:
        self.model = model
        self.background = background.astype(np.float32)
        self.nsamples = nsamples
        self.explainer_name = "GradientExplainer"

        # Expected model output over representative background samples
        bg_preds = model(tf.convert_to_tensor(self.background, dtype=tf.float32), training=False).numpy().reshape(-1)
        self.base_value = float(np.mean(bg_preds))

        with warnings.catch_warnings():
            warnings.filterwarnings("ignore", message=".*structure of `inputs` doesn't match.*")
            self._explainer = shap.GradientExplainer(self.model, self.background)

        logger.info(
            "Initialized SHAP %s with background shape %s (base_value=%.4f, nsamples=%d)",
            self.explainer_name,
            tuple(self.background.shape),
            self.base_value,
            self.nsamples,
        )

    def compute_shap_values(self, X_batch: np.ndarray) -> np.ndarray:
        """Compute SHAP attributions returning shape (N, 24, 3) float32."""
        arr = X_batch.astype(np.float32)
        with warnings.catch_warnings():
            warnings.filterwarnings("ignore", message=".*structure of `inputs` doesn't match.*")
            raw_vals = self._explainer.shap_values(arr, nsamples=self.nsamples)

        if isinstance(raw_vals, list):
            raw_vals = raw_vals[0]
        vals = np.asarray(raw_vals, dtype=np.float32)
        # Squeeze trailing output dimension (N, 24, 3, 1) -> (N, 24, 3)
        if vals.ndim == 4 and vals.shape[-1] == 1:
            vals = vals[..., 0]
        if vals.shape != arr.shape:
            raise RuntimeError(f"Unexpected SHAP output shape {vals.shape}; expected {arr.shape}.")
        return vals

    def aggregate_single(
        self,
        shap_seq: np.ndarray,
    ) -> tuple[list[SensorShapContribution], str | None, dict[str, list[float]]]:
        """Aggregate (24, 3) SHAP values across timesteps per sensor.

        Returns:
            contributions: sorted SensorShapContribution list (highest abs importance first)
            main_risk_increasing_sensor: sensor with largest positive signed contribution (or None)
            hourly_shap: dict mapping sensor name -> 24 signed SHAP values (oldest to newest)
        """
        signed = shap_seq.sum(axis=0)  # shape (3,)
        abs_vals = np.abs(signed)
        total_abs = float(abs_vals.sum())

        contributions: list[SensorShapContribution] = []
        hourly_shap: dict[str, list[float]] = {}

        for idx, name in enumerate(FEATURE_NAMES):
            s_val = float(signed[idx])
            a_val = float(abs_vals[idx])
            rel_pct = (a_val / total_abs * 100.0) if total_abs > 0 else 0.0
            if s_val > 1e-6:
                direction = "increases_risk"
            elif s_val < -1e-6:
                direction = "decreases_risk"
            else:
                direction = "neutral"

            contributions.append(
                SensorShapContribution(
                    sensor=name,
                    signed_contribution=round(s_val, 6),
                    abs_contribution=round(a_val, 6),
                    relative_importance=round(rel_pct, 2),
                    direction=direction,
                )
            )
            hourly_shap[name] = [round(float(v), 6) for v in shap_seq[:, idx]]

        # Sort by relative importance descending
        contributions.sort(key=lambda c: c.abs_contribution, reverse=True)

        # Main risk-increasing sensor = largest strictly positive signed contribution
        positive = [c for c in contributions if c.signed_contribution > 0]
        main_sensor = (
            max(positive, key=lambda c: c.signed_contribution).sensor if positive else None
        )

        return contributions, main_sensor, hourly_shap
