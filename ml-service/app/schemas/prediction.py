"""Pydantic request and response schemas for IoTGuard ML Service."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.core.config import SEQ_LEN


class SensorReading(BaseModel):
    """Single hourly sensor reading for one machine."""

    timestamp: datetime | None = Field(
        default=None,
        description="Optional ISO-8601 hourly timestamp. If provided for all readings, must be spaced 1 hour apart.",
    )
    vibration: float | None = Field(
        default=None,
        gt=0,
        description="Hourly mean vibration in mm/s RMS (nullable; imputed if missing).",
    )
    temperature: float | None = Field(
        default=None,
        gt=0,
        description="Hourly mean temperature in °C (nullable; imputed if missing).",
    )
    pressure: float | None = Field(
        default=None,
        gt=0,
        description="Hourly mean pressure in PSI (nullable; imputed if missing).",
    )


class PredictRequest(BaseModel):
    """Prediction request containing a device ID and 24 consecutive hourly readings."""

    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "device_id": "MCH_001",
                "readings": [
                    {
                        "timestamp": f"2024-01-25T{h:02d}:00:00",
                        "vibration": round(2.2 + 0.08 * h, 3),
                        "temperature": round(66.5 + 0.45 * h, 3),
                        "pressure": round(99.0 - 0.35 * h, 3),
                    }
                    for h in range(24)
                ],
            }
        }
    )

    device_id: str = Field(..., min_length=1, max_length=64, description="Unique machine identifier.")
    readings: list[SensorReading] = Field(
        ...,
        description=f"Exactly {SEQ_LEN} consecutive hourly sensor readings ordered oldest to newest.",
    )

    @field_validator("device_id")
    @classmethod
    def strip_device_id(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("device_id must not be blank.")
        return cleaned

    @model_validator(mode="after")
    def validate_readings_window(self) -> PredictRequest:
        if len(self.readings) != SEQ_LEN:
            raise ValueError(f"Expected exactly {SEQ_LEN} consecutive hourly readings, got {len(self.readings)}.")

        timestamps = [r.timestamp for r in self.readings]
        if any(ts is not None for ts in timestamps):
            if not all(ts is not None for ts in timestamps):
                raise ValueError("If timestamp is provided, every reading in the 24-hour window must include one.")
            for idx in range(1, len(timestamps)):
                delta = (timestamps[idx] - timestamps[idx - 1]).total_seconds()
                if abs(delta - 3600.0) > 1.0:
                    raise ValueError(
                        f"Readings must be consecutive hourly steps (3600s apart); "
                        f"found {delta:.0f}s between index {idx - 1} and {idx}."
                    )
        return self


class BatchPredictRequest(BaseModel):
    """Batch prediction request for multiple devices."""

    devices: list[PredictRequest] = Field(..., min_length=1, description="List of device prediction requests.")


class UncertaintyInterval(BaseModel):
    """Monte Carlo Dropout uncertainty summary for one prediction."""

    method: str = Field(default="mc_dropout", description="Uncertainty estimation method.")
    n_samples: int = Field(..., description="Number of stochastic forward passes.")
    mean: float = Field(..., ge=0.0, le=1.0, description="Mean failure probability across stochastic passes.")
    std: float = Field(..., ge=0.0, description="Standard deviation across stochastic passes.")
    lower_95: float = Field(..., ge=0.0, le=1.0, description="2.5th percentile of MC Dropout probability samples.")
    upper_95: float = Field(..., ge=0.0, le=1.0, description="97.5th percentile of MC Dropout probability samples.")


class PredictResponse(BaseModel):
    """Failure prediction response for a single machine."""

    device_id: str
    failure_probability: float = Field(..., ge=0.0, le=1.0, description="Predicted failure probability within next 24 hours.")
    risk_level: Literal["low", "medium", "high"]
    alert: bool = Field(..., description="True when failure_probability >= saved alert threshold.")
    threshold: float = Field(..., description="Validation-tuned alert threshold used for classification.")
    uncertainty: UncertaintyInterval
    missing_values_imputed: int = Field(..., ge=0, description="Count of missing sensor cells imputed in the window.")
    inference_latency_ms: float = Field(..., ge=0.0, description="End-to-end preprocessing and inference latency (ms).")
    timestamp: datetime = Field(..., description="Prediction anchor timestamp (last reading timestamp or UTC now).")


class BatchPredictResponse(BaseModel):
    """Batch prediction response containing results for each requested device."""

    count: int
    predictions: list[PredictResponse]
    total_latency_ms: float


class SensorShapContribution(BaseModel):
    """Aggregated SHAP contribution for one sensor across the 24-hour window."""

    sensor: Literal["vibration", "temperature", "pressure"]
    signed_contribution: float = Field(..., description="Sum of SHAP values across the 24 timesteps (+ increases risk).")
    abs_contribution: float = Field(..., ge=0.0, description="Absolute magnitude of aggregated signed contribution.")
    relative_importance: float = Field(..., ge=0.0, le=100.0, description="Share (%) of total absolute sensor contribution.")
    direction: Literal["increases_risk", "decreases_risk", "neutral"]


class ExplainResponse(BaseModel):
    """Prediction plus genuine SHAP explanation for a single machine."""

    device_id: str
    failure_probability: float = Field(..., ge=0.0, le=1.0)
    risk_level: Literal["low", "medium", "high"]
    alert: bool
    threshold: float
    uncertainty: UncertaintyInterval
    explainer: str = Field(..., description="Attribution explainer used (e.g., ExpectedGradients-IG or SHAP GradientExplainer).")
    explanation_method: Literal["expected_ig", "gradient_explainer"] = Field(
        default="expected_ig",
        description="Canonical method identifier distinguishing Expected Integrated Gradients from SHAP GradientExplainer.",
    )
    base_value: float = Field(..., description="Expected model output over representative training background.")
    reconstructed_probability: float | None = Field(
        default=None,
        description="Baseline plus sum of raw SHAP attributions across all sensors and timesteps.",
    )
    reconstruction_residual: float | None = Field(
        default=None,
        description="Additivity check residual: predicted probability minus (base_value + sum(SHAP)).",
    )
    nsamples: int | None = Field(
        default=None,
        description="Integration steps or Monte Carlo samples used for the explanation.",
    )
    contributions: list[SensorShapContribution]
    main_risk_increasing_sensor: str | None = Field(
        default=None,
        description="Sensor with the largest positive signed contribution (null if none increase risk).",
    )
    hourly_shap: dict[str, list[float]] = Field(
        ...,
        description="Raw 24-step SHAP attribution curve per sensor (oldest to newest hour).",
    )
    inference_latency_ms: float
    timestamp: datetime


class HealthResponse(BaseModel):
    """Service readiness and health response."""

    status: str
    service: str
    model_loaded: bool
    shap_ready: bool
    threshold: float | None = None
    timestamp: datetime


class ModelInfoResponse(BaseModel):
    """Metadata and benchmark metrics for the loaded LSTM model."""

    model_name: str
    model_format: str
    input_shape: list[int]
    feature_names: list[str]
    threshold: float
    threshold_source: str
    risk_bands: dict[str, str]
    best_epoch: int | None = None
    training_time_seconds: float | None = None
    validation_metrics: dict | None = None
    test_metrics: dict | None = None
    mc_dropout_summary: dict | None = None
    shap_explainer: str
    shap_background_size: int
