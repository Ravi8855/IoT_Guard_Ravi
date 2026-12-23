"""Health check endpoint for IoTGuard ML Service."""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter

from app.core.model_store import store
from app.schemas.prediction import HealthResponse

router = APIRouter(tags=["health"])


@router.get("/health", response_model=HealthResponse, summary="Check service and model readiness")
def health_check() -> HealthResponse:
    return HealthResponse(
        status="ok" if store.is_ready else "degraded",
        service="iotguard-ml-service",
        model_loaded=store.is_ready,
        shap_ready=store.shap_service is not None,
        threshold=round(store.threshold, 4) if store.threshold is not None else None,
        timestamp=datetime.now(timezone.utc),
    )
