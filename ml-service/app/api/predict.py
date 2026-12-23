"""Inference, SHAP explainability, and model info endpoints for IoTGuard."""

from __future__ import annotations

import logging
import time

from typing import Literal

from fastapi import APIRouter, HTTPException, Query, status

from app.core.config import FEATURE_NAMES, MAX_BATCH_SIZE, MC_DROPOUT_SAMPLES, NUM_FEATURES, SEQ_LEN
from app.core.model_store import store
from app.schemas.prediction import (
    BatchPredictRequest,
    BatchPredictResponse,
    ExplainResponse,
    ModelInfoResponse,
    PredictRequest,
    PredictResponse,
)
from app.services.inference import predict_batch

logger = logging.getLogger("iotguard.api")
router = APIRouter(tags=["inference"])


def _ensure_ready() -> None:
    if not store.is_ready:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Model artifacts are not loaded yet.",
        )


@router.post(
    "/predict",
    response_model=PredictResponse,
    summary="Predict 24-hour failure risk for a single device",
)
def predict_single(payload: PredictRequest) -> PredictResponse:
    """Accept 24 consecutive hourly readings and return failure probability, risk level,
    alert flag, and MC Dropout uncertainty interval."""
    _ensure_ready()
    try:
        responses, _, _ = predict_batch(
            requests=[payload],
            model=store.model,
            imputer=store.imputer,
            scaler=store.scaler,
            threshold=store.threshold,
            n_mc_samples=MC_DROPOUT_SAMPLES,
        )
        return responses[0]
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Prediction failed for device %s", payload.device_id)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Internal error during failure prediction.",
        ) from exc


@router.post(
    "/predict/batch",
    response_model=BatchPredictResponse,
    summary="Predict 24-hour failure risk for multiple devices",
)
def predict_multiple(payload: BatchPredictRequest) -> BatchPredictResponse:
    """Run vectorized LSTM + MC Dropout inference across multiple devices in one request."""
    _ensure_ready()
    if len(payload.devices) > MAX_BATCH_SIZE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Batch size {len(payload.devices)} exceeds maximum of {MAX_BATCH_SIZE}.",
        )
    try:
        responses, _, total_ms = predict_batch(
            requests=payload.devices,
            model=store.model,
            imputer=store.imputer,
            scaler=store.scaler,
            threshold=store.threshold,
            n_mc_samples=MC_DROPOUT_SAMPLES,
        )
        return BatchPredictResponse(
            count=len(responses),
            predictions=responses,
            total_latency_ms=round(total_ms, 2),
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Batch prediction failed")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Internal error during batch prediction.",
        ) from exc


@router.post(
    "/explain",
    response_model=ExplainResponse,
    summary="Predict failure risk and explain sensor contributions using SHAP",
)
def explain_single(
    payload: PredictRequest,
    method: Literal["expected_ig", "gradient_explainer"] = Query(
        default="expected_ig",
        description="Attribution method: 'expected_ig' (deterministic midpoint Expected Integrated Gradients) or 'gradient_explainer' (genuine shap.GradientExplainer Monte Carlo sampling).",
    ),
) -> ExplainResponse:
    """Return prediction, MC Dropout uncertainty, and feature attributions aggregated
    across the 24 hourly timesteps per sensor using either ExpectedGradients-IG or
    genuine SHAP GradientExplainer."""
    _ensure_ready()
    if store.shap_service is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="SHAP explainer is not available.",
        )

    t0 = time.perf_counter()
    try:
        responses, X_batch, _ = predict_batch(
            requests=[payload],
            model=store.model,
            imputer=store.imputer,
            scaler=store.scaler,
            threshold=store.threshold,
            n_mc_samples=MC_DROPOUT_SAMPLES,
        )
        pred = responses[0]

        canon_method, explainer_label, n_steps_used = store.shap_service.get_method_label(method)
        shap_vals = store.shap_service.compute_shap_values(X_batch, method=canon_method)
        contributions, main_sensor, hourly_shap = store.shap_service.aggregate_single(shap_vals[0])
        reconstructed, residual = store.shap_service.audit_additivity(
            pred.failure_probability, shap_vals[0]
        )
        total_ms = (time.perf_counter() - t0) * 1000.0

        return ExplainResponse(
            device_id=pred.device_id,
            failure_probability=pred.failure_probability,
            risk_level=pred.risk_level,
            alert=pred.alert,
            threshold=pred.threshold,
            uncertainty=pred.uncertainty,
            explainer=explainer_label,
            explanation_method=canon_method,
            base_value=round(store.shap_service.base_value, 6),
            reconstructed_probability=round(reconstructed, 6),
            reconstruction_residual=round(residual, 6),
            nsamples=n_steps_used,
            contributions=contributions,
            main_risk_increasing_sensor=main_sensor,
            hourly_shap=hourly_shap,
            inference_latency_ms=round(total_ms, 2),
            timestamp=pred.timestamp,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("SHAP explanation failed for device %s", payload.device_id)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Internal error during SHAP explanation.",
        ) from exc


@router.get(
    "/model/info",
    response_model=ModelInfoResponse,
    summary="Get loaded LSTM model metadata and benchmark metrics",
)
def model_info() -> ModelInfoResponse:
    """Return architecture contract, threshold config, SHAP info, and test/validation metrics."""
    _ensure_ready()
    metrics = store.metrics or {}
    hp = metrics.get("hyperparameters", {})
    thr = store.threshold

    return ModelInfoResponse(
        model_name=metrics.get("model", "iotguard_lstm"),
        model_format="keras",
        input_shape=[SEQ_LEN, NUM_FEATURES],
        feature_names=list(FEATURE_NAMES),
        threshold=round(thr, 4),
        threshold_source=(store.threshold_info or {}).get("tuned_on", "validation_split_only"),
        risk_bands={
            "low": f"< {thr * 0.5:.4f}",
            "medium": f"{thr * 0.5:.4f} to < {thr:.4f}",
            "high": f">= {thr:.4f}",
        },
        best_epoch=hp.get("best_epoch"),
        training_time_seconds=metrics.get("training_time_seconds"),
        validation_metrics=metrics.get("validation_metrics_tuned"),
        test_metrics=metrics.get("test_metrics_tuned"),
        mc_dropout_summary={
            k: v
            for k, v in (metrics.get("mc_dropout_test") or {}).items()
            if k != "mc_mean_test_metrics"
        }
        or None,
        shap_explainer=store.shap_service.explainer_name if store.shap_service else "unavailable",
        shap_background_size=store.background_size,
    )
