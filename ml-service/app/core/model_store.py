"""Startup model & artifact registry loaded once during FastAPI lifespan."""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass

import joblib
import numpy as np
import pandas as pd
import tensorflow as tf
from sklearn.impute import KNNImputer
from sklearn.preprocessing import StandardScaler

from app.core.config import (
    EXPLAIN_IG_STEPS,
    IMPUTER_PATH,
    METRICS_PATH,
    MODEL_PATH,
    PROCESSED_SCALER_PATH,
    SCALER_PATH,
    SEED,
    SHAP_BACKGROUND_SIZE,
    SHAP_NSAMPLES,
    THRESHOLD_PATH,
    TRAIN_META_PATH,
    X_TRAIN_PATH,
    Y_TRAIN_PATH,
)
from app.services.explainer import ShapExplainService

logger = logging.getLogger("iotguard.model_store")


@dataclass
class ModelStore:
    """In-memory container holding loaded ML artifacts and SHAP explainer."""

    model: tf.keras.Model | None = None
    scaler: StandardScaler | None = None
    imputer: KNNImputer | None = None
    threshold: float | None = None
    threshold_info: dict | None = None
    metrics: dict | None = None
    shap_service: ShapExplainService | None = None
    background_size: int = 0

    @property
    def is_ready(self) -> bool:
        return all(
            item is not None
            for item in (self.model, self.scaler, self.imputer, self.threshold)
        )

    def _build_shap_background(self) -> np.ndarray:
        """Build a stratified background set from the training FIT subset only.

        Converts X_train from processed-scaler space back to raw sensor units and
        scales ONCE with models/scaler.pkl so background matches the model input space.
        """
        X_train = np.load(X_TRAIN_PATH)
        y_train = np.load(Y_TRAIN_PATH)
        meta_train = pd.read_csv(TRAIN_META_PATH, parse_dates=["horizon_end"])
        proc_scaler: StandardScaler = joblib.load(PROCESSED_SCALER_PATH)

        # Restrict strictly to fit subset recorded during training
        if self.metrics and "splits" in self.metrics and "fit_end" in self.metrics["splits"]:
            fit_end = pd.Timestamp(self.metrics["splits"]["fit_end"])
            fit_mask = (meta_train["horizon_end"] <= fit_end).to_numpy()
            X_pool = X_train[fit_mask]
            y_pool = y_train[fit_mask]
        else:
            X_pool = X_train
            y_pool = y_train

        # Stratified sample matching class balance
        rng = np.random.default_rng(SEED)
        pos_idx = np.where(y_pool == 1)[0]
        neg_idx = np.where(y_pool == 0)[0]

        pos_ratio = len(pos_idx) / max(len(y_pool), 1)
        n_pos = max(1, min(len(pos_idx), int(round(SHAP_BACKGROUND_SIZE * pos_ratio))))
        n_neg = max(1, min(len(neg_idx), SHAP_BACKGROUND_SIZE - n_pos))

        chosen = np.concatenate(
            [
                rng.choice(neg_idx, size=n_neg, replace=False),
                rng.choice(pos_idx, size=n_pos, replace=False),
            ]
        )
        rng.shuffle(chosen)

        subset_prev = X_pool[chosen]
        shape = subset_prev.shape
        raw = proc_scaler.inverse_transform(subset_prev.reshape(-1, shape[-1]))
        # Scale strictly ONCE using models/scaler.pkl
        rescaled = self.scaler.transform(raw).reshape(shape).astype(np.float32)
        return rescaled

    def load(self) -> None:
        """Load all trained model artifacts and initialize SHAP once at startup."""
        logger.info("Loading model artifacts from %s", MODEL_PATH.parent)

        for required in (MODEL_PATH, SCALER_PATH, IMPUTER_PATH, THRESHOLD_PATH):
            if not required.exists():
                raise FileNotFoundError(f"Required artifact missing: {required}")

        self.model = tf.keras.models.load_model(MODEL_PATH, compile=False)
        self.scaler = joblib.load(SCALER_PATH)
        self.imputer = joblib.load(IMPUTER_PATH)
        self.threshold_info = json.loads(THRESHOLD_PATH.read_text(encoding="utf-8"))
        self.threshold = float(self.threshold_info["threshold"])

        if METRICS_PATH.exists():
            self.metrics = json.loads(METRICS_PATH.read_text(encoding="utf-8"))

        logger.info(
            "Loaded LSTM model (%s), scaler, imputer, and threshold=%.4f",
            MODEL_PATH.name,
            self.threshold,
        )

        # Initialize SHAP GradientExplainer over stratified fit background
        if all(p.exists() for p in (X_TRAIN_PATH, Y_TRAIN_PATH, TRAIN_META_PATH, PROCESSED_SCALER_PATH)):
            background = self._build_shap_background()
            self.background_size = int(len(background))
            self.shap_service = ShapExplainService(
                model=self.model,
                background=background,
                nsamples=SHAP_NSAMPLES,
                ig_steps=EXPLAIN_IG_STEPS,
                method="expected_ig",
            )
        else:
            logger.warning("Training arrays not found; SHAP explainability will be unavailable.")


store = ModelStore()
