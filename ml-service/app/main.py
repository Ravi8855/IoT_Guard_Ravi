"""FastAPI entry point for IoTGuard ML Service."""

from __future__ import annotations

import os
from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.health import router as health_router
from app.api.predict import router as predict_router
from app.core.config import APP_NAME, APP_VERSION
from app.core.logging_config import setup_logging
from app.core.model_store import store

load_dotenv()
logger = setup_logging()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Load trained ML artifacts and SHAP explainer exactly once at startup."""
    logger.info("Starting %s v%s", APP_NAME, APP_VERSION)
    store.load()
    logger.info("Startup complete — model and SHAP explainer ready.")
    yield
    logger.info("Shutting down %s", APP_NAME)


app = FastAPI(
    title=APP_NAME,
    version=APP_VERSION,
    description=(
        "Predictive maintenance inference and SHAP explainability API for IoTGuard. "
        "Predicts industrial machine failure within the next 24 hours from 24 consecutive "
        "hourly readings of vibration, temperature, and pressure."
    ),
    lifespan=lifespan,
)

allowed_origins = [
    origin.strip()
    for origin in os.getenv(
        "ALLOWED_ORIGINS", "http://localhost:5173,http://localhost:5000"
    ).split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(Exception)
async def unhandled_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
    logger.exception("Unhandled exception: %s", exc)
    return JSONResponse(
        status_code=500,
        content={"detail": "An unexpected server error occurred."},
    )


app.include_router(health_router)
app.include_router(predict_router)
