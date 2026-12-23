"""Expected Gradients (SHAP) explainability service for the IoTGuard LSTM model.

Uses deterministic midpoint-rule path-integrated Expected Gradients over the
representative training-fit background distribution. This computes the exact
theoretical quantity approximated by `shap.GradientExplainer` (Erion et al., 2021)
without high-variance random alpha sampling, dramatically reducing additivity
reconstruction residuals while never artificially modifying attributions.
"""

from __future__ import annotations

import logging
import warnings

import numpy as np
import shap
import tensorflow as tf

from app.core.config import EXPLAIN_IG_STEPS, FEATURE_NAMES, SHAP_NSAMPLES
from app.schemas.prediction import SensorShapContribution

logger = logging.getLogger("iotguard.explainer")


class ShapExplainService:
    """Computes genuine, additivity-audited feature attributions over training background."""

    def __init__(
        self,
        model: tf.keras.Model,
        background: np.ndarray,
        nsamples: int = SHAP_NSAMPLES,
        ig_steps: int = EXPLAIN_IG_STEPS,
        method: str = "expected_ig",
    ) -> None:
        self.model = model
        self.background = background.astype(np.float32)
        self.nsamples = nsamples
        self.ig_steps = max(8, int(ig_steps))
        self.method = method

        if method == "gradient_explainer":
            self.explainer_name = f"GradientExplainer (nsamples={self.nsamples})"
        else:
            self.explainer_name = f"ExpectedGradients-IG ({self.ig_steps} steps)"

        # Expected model output over representative background samples (training=False)
        bg_preds = (
            model(tf.convert_to_tensor(self.background, dtype=tf.float32), training=False)
            .numpy()
            .reshape(-1)
        )
        self.base_value = float(np.mean(bg_preds))

        # Compiled gradient function for fast deterministic path integration
        @tf.function(reduce_retracing=True)
        def _grad_step(interp: tf.Tensor) -> tf.Tensor:
            with tf.GradientTape() as tape:
                tape.watch(interp)
                y = self.model(interp, training=False)
            return tape.gradient(y, interp)

        self._grad_step = _grad_step

        # Optional GradientExplainer retained for comparison / validation tests
        self._gradient_explainer = None
        if method == "gradient_explainer":
            with warnings.catch_warnings():
                warnings.filterwarnings("ignore", message=".*structure of `inputs` doesn't match.*")
                self._gradient_explainer = shap.GradientExplainer(self.model, self.background)

        logger.info(
            "Initialized %s with background shape %s (base_value=%.6f)",
            self.explainer_name,
            tuple(self.background.shape),
            self.base_value,
        )

    def _compute_expected_ig(self, arr: np.ndarray, max_batch: int = 256) -> np.ndarray:
        """Compute deterministic midpoint-rule Expected Integrated Gradients.

        For each input x and background baseline b in B:
            attr_b(x) = (x - b) * (1/M) * sum_{m=1..M} grad_x f(b + ((m - 0.5)/M) * (x - b))
        Returns mean attribution over all background samples B, shape (N, T, F).
        """
        n_samples = arr.shape[0]
        n_bg = self.background.shape[0]
        alphas = (np.arange(self.ig_steps, dtype=np.float32) + 0.5) / float(self.ig_steps)
        out = np.zeros_like(arr, dtype=np.float64)

        for i in range(n_samples):
            diff = arr[i][None, :, :] - self.background  # (B, T, F)
            grad_acc = np.zeros_like(diff, dtype=np.float64)
            for alpha in alphas:
                interp = self.background + alpha * diff
                for start in range(0, n_bg, max_batch):
                    end = min(start + max_batch, n_bg)
                    chunk = tf.convert_to_tensor(interp[start:end], dtype=tf.float32)
                    grad_acc[start:end] += self._grad_step(chunk).numpy()
            out[i] = ((grad_acc / float(self.ig_steps)) * diff).mean(axis=0)

        return out.astype(np.float32)

    def compute_shap_values(self, X_batch: np.ndarray, method: str | None = None) -> np.ndarray:
        """Compute genuine attributions returning shape (N, 24, 3) float32.

        Supports both deterministic ExpectedGradients-IG ('expected_ig') and
        genuine `shap.GradientExplainer` ('gradient_explainer').
        """
        active_method = (method or self.method).strip().lower()
        arr = np.asarray(X_batch, dtype=np.float32)
        if active_method == "gradient_explainer":
            if self._gradient_explainer is None:
                with warnings.catch_warnings():
                    warnings.filterwarnings("ignore", message=".*structure of `inputs` doesn't match.*")
                    self._gradient_explainer = shap.GradientExplainer(self.model, self.background)
            with warnings.catch_warnings():
                warnings.filterwarnings("ignore", message=".*structure of `inputs` doesn't match.*")
                raw_vals = self._gradient_explainer.shap_values(arr, nsamples=self.nsamples, rseed=42)
            if isinstance(raw_vals, list):
                raw_vals = raw_vals[0]
            vals = np.asarray(raw_vals, dtype=np.float32)
            if vals.ndim == 4 and vals.shape[-1] == 1:
                vals = vals[..., 0]
            if vals.shape != arr.shape:
                raise RuntimeError(f"Unexpected SHAP output shape {vals.shape}; expected {arr.shape}.")
            return vals

        return self._compute_expected_ig(arr)

    def get_method_label(self, method: str | None = None) -> tuple[str, str, int]:
        """Return (canonical_method, human_label, nsamples_or_steps)."""
        active = (method or self.method).strip().lower()
        if active == "gradient_explainer":
            return "gradient_explainer", f"SHAP GradientExplainer (nsamples={self.nsamples})", self.nsamples
        return "expected_ig", f"ExpectedGradients-IG ({self.ig_steps} steps)", self.ig_steps

    def audit_additivity(self, prediction_prob: float, shap_seq: np.ndarray) -> tuple[float, float]:
        """Compute raw reconstruction probability and additivity residual without altering SHAP."""
        reconstructed = float(self.base_value + np.sum(shap_seq, dtype=np.float64))
        residual = float(prediction_prob - reconstructed)
        return reconstructed, residual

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

        contributions.sort(key=lambda c: c.abs_contribution, reverse=True)
        positive = [c for c in contributions if c.signed_contribution > 0]
        main_sensor = (
            max(positive, key=lambda c: c.signed_contribution).sensor if positive else None
        )

        return contributions, main_sensor, hourly_shap
