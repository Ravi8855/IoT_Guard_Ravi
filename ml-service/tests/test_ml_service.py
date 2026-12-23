"""Comprehensive pytest suite for IoTGuard ML Service (inference, SHAP, API, schemas)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import numpy as np
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.core.config import FEATURE_NAMES, MAX_BATCH_SIZE, SEQ_LEN
from app.core.model_store import ModelStore, store
from app.main import app
from app.schemas.prediction import PredictRequest, SensorReading
from app.services.explainer import ShapExplainService
from app.services.inference import (
    _forward_fill_2d,
    classify_risk,
    mc_dropout_predict,
    predict_batch,
    preprocess_window,
)


def _make_readings(
    *,
    vib_base: float = 2.1,
    vib_step: float = 0.02,
    temp_base: float = 65.0,
    temp_step: float = 0.1,
    pres_base: float = 99.0,
    pres_step: float = -0.1,
    include_timestamps: bool = True,
    start: datetime | None = None,
    missing_indices: dict[int, tuple[str, ...]] | None = None,
) -> list[dict]:
    start_ts = start or datetime(2024, 1, 25, 0, 0, 0, tzinfo=timezone.utc)
    rows: list[dict] = []
    for h in range(SEQ_LEN):
        item: dict = {
            "vibration": round(vib_base + vib_step * h, 4),
            "temperature": round(temp_base + temp_step * h, 4),
            "pressure": round(max(10.0, pres_base + pres_step * h), 4),
        }
        if include_timestamps:
            item["timestamp"] = (start_ts + timedelta(hours=h)).isoformat()
        if missing_indices and h in missing_indices:
            for col in missing_indices[h]:
                item[col] = None
        rows.append(item)
    return rows


@pytest.fixture(scope="session")
def loaded_store() -> ModelStore:
    if not store.is_ready:
        store.load()
    return store


@pytest.fixture(scope="session")
def client(loaded_store: ModelStore) -> TestClient:
    with patch.object(loaded_store, "load"):
        with TestClient(app) as c:
            yield c


# ---------------------------------------------------------------------------
# Schema & validation tests
# ---------------------------------------------------------------------------

def test_schema_pressure_unit_is_psi():
    desc = SensorReading.model_fields["pressure"].description or ""
    assert "PSI" in desc
    assert "bar" not in desc.lower()


def test_schema_rejects_wrong_length():
    with pytest.raises(ValidationError):
        PredictRequest(device_id="MCH_001", readings=_make_readings()[:10])


def test_schema_rejects_blank_device_id():
    with pytest.raises(ValidationError):
        PredictRequest(device_id="   ", readings=_make_readings())


def test_schema_rejects_non_hourly_timestamps():
    readings = _make_readings()
    readings[5]["timestamp"] = (
        datetime(2024, 1, 25, 5, 30, 0, tzinfo=timezone.utc).isoformat()
    )
    with pytest.raises(ValidationError):
        PredictRequest(device_id="MCH_001", readings=readings)


def test_schema_rejects_partial_timestamps():
    readings = _make_readings()
    readings[3]["timestamp"] = None
    with pytest.raises(ValidationError):
        PredictRequest(device_id="MCH_001", readings=readings)


def test_schema_rejects_negative_sensor():
    readings = _make_readings()
    readings[0]["pressure"] = -5.0
    with pytest.raises(ValidationError):
        PredictRequest(device_id="MCH_001", readings=readings)


def test_schema_strips_device_id_and_allows_no_timestamps():
    req = PredictRequest(device_id="  MCH_007  ", readings=_make_readings(include_timestamps=False))
    assert req.device_id == "MCH_007"


# ---------------------------------------------------------------------------
# Preprocessing & inference unit tests
# ---------------------------------------------------------------------------

def test_forward_fill_causal():
    arr = np.array(
        [
            [np.nan, 10.0, 100.0],
            [2.0, np.nan, 99.0],
            [np.nan, np.nan, np.nan],
            [3.0, 12.0, 98.0],
        ],
        dtype=np.float64,
    )
    out = _forward_fill_2d(arr)
    assert np.isnan(out[0, 0])  # leading NaN preserved for KNN imputer
    assert out[1, 1] == 10.0
    assert out[2, 0] == 2.0
    assert out[2, 1] == 10.0
    assert out[2, 2] == 99.0


def test_preprocess_single_scaling_and_imputation(loaded_store: ModelStore):
    readings = _make_readings(missing_indices={0: ("vibration",), 4: ("temperature", "pressure")})
    req = PredictRequest(device_id="MCH_001", readings=readings)
    scaled, missing = preprocess_window(req, loaded_store.imputer, loaded_store.scaler)
    assert scaled.shape == (SEQ_LEN, 3)
    assert scaled.dtype == np.float32
    assert missing == 3
    assert np.isfinite(scaled).all()

    # Check single scaling (inverse transform must recover physical range, not z-score range)
    recovered = loaded_store.scaler.inverse_transform(scaled)
    assert 50.0 < float(recovered[:, 1].mean()) < 110.0
    assert 50.0 < float(recovered[:, 2].mean()) < 120.0


def test_classify_risk_bands():
    assert classify_risk(0.10, 0.78) == ("low", False)
    assert classify_risk(0.3899, 0.78) == ("low", False)
    assert classify_risk(0.39, 0.78) == ("medium", False)
    assert classify_risk(0.7799, 0.78) == ("medium", False)
    assert classify_risk(0.78, 0.78) == ("high", True)
    assert classify_risk(0.95, 0.78) == ("high", True)


def test_mc_dropout_empty_batch(loaded_store: ModelStore):
    empty = np.empty((0, SEQ_LEN, 3), dtype=np.float32)
    mean, std, lo, hi = mc_dropout_predict(loaded_store.model, empty, n_samples=10)
    assert mean.shape == (0,)
    assert std.shape == (0,)
    assert lo.shape == (0,)
    assert hi.shape == (0,)


def test_mc_dropout_vectorized_independent_and_bounded(loaded_store: ModelStore):
    req = PredictRequest(
        device_id="MCH_001",
        readings=_make_readings(vib_base=3.0, vib_step=0.12, temp_base=72.0, temp_step=0.6, pres_base=93.0, pres_step=-0.5),
    )
    seq, _ = preprocess_window(req, loaded_store.imputer, loaded_store.scaler)
    batch = np.stack([seq, seq * 0.9], axis=0)
    mean, std, lo, hi = mc_dropout_predict(loaded_store.model, batch, n_samples=30, max_chunk_elements=25)
    assert mean.shape == (2,)
    assert np.all((0.0 <= lo) & (lo <= hi) & (hi <= 1.0))
    assert float(std.max()) > 0.0  # independent dropout masks produce non-zero spread


def test_deterministic_prediction_parity(loaded_store: ModelStore):
    req = PredictRequest(
        device_id="MCH_001",
        readings=_make_readings(vib_base=2.2, vib_step=0.14, temp_base=66.5, temp_step=0.8, pres_base=99.0, pres_step=-0.7),
    )
    responses, X_batch, latency_ms = predict_batch(
        [req], loaded_store.model, loaded_store.imputer, loaded_store.scaler, loaded_store.threshold
    )
    direct = float(loaded_store.model.predict(X_batch, verbose=0).reshape(-1)[0])
    assert abs(responses[0].failure_probability - direct) < 1e-5
    assert latency_ms >= 0.0


# ---------------------------------------------------------------------------
# SHAP / ExpectedGradients-IG tests
# ---------------------------------------------------------------------------

def test_expected_ig_additivity_and_stability(loaded_store: ModelStore):
    req = PredictRequest(
        device_id="MCH_001",
        readings=_make_readings(vib_base=2.6, vib_step=0.1, temp_base=69.0, temp_step=0.5, pres_base=96.0, pres_step=-0.4),
    )
    responses, X_batch, _ = predict_batch(
        [req], loaded_store.model, loaded_store.imputer, loaded_store.scaler, loaded_store.threshold
    )
    sv1 = loaded_store.shap_service.compute_shap_values(X_batch)
    sv2 = loaded_store.shap_service.compute_shap_values(X_batch)
    assert sv1.shape == (1, SEQ_LEN, 3)
    assert np.max(np.abs(sv1 - sv2)) < 1e-6  # deterministic stability

    reconstructed, residual = loaded_store.shap_service.audit_additivity(
        responses[0].failure_probability, sv1[0]
    )
    assert 0.0 <= reconstructed <= 1.5
    assert abs(residual) < 0.08  # tight additivity without artificial rescaling

    contribs, main_sensor, hourly = loaded_store.shap_service.aggregate_single(sv1[0])
    assert len(contribs) == 3
    assert set(hourly.keys()) == set(FEATURE_NAMES)
    assert all(len(v) == SEQ_LEN for v in hourly.values())
    total_pct = sum(c.relative_importance for c in contribs)
    assert 99.5 <= total_pct <= 100.5
    if main_sensor is not None:
        assert main_sensor in FEATURE_NAMES


def test_aggregate_single_neutral_case(loaded_store: ModelStore):
    zeros = np.zeros((SEQ_LEN, 3), dtype=np.float32)
    contribs, main_sensor, _ = loaded_store.shap_service.aggregate_single(zeros)
    assert main_sensor is None
    assert all(c.direction == "neutral" for c in contribs)
    assert all(c.relative_importance == 0.0 for c in contribs)


def test_gradient_explainer_fallback_mode(loaded_store: ModelStore):
    bg = loaded_store.shap_service.background[:16]
    ge_service = ShapExplainService(
        model=loaded_store.model,
        background=bg,
        nsamples=20,
        method="gradient_explainer",
    )
    vals = ge_service.compute_shap_values(bg[:1])
    assert vals.shape == (1, SEQ_LEN, 3)


# ---------------------------------------------------------------------------
# FastAPI endpoint tests
# ---------------------------------------------------------------------------

def test_api_health(client: TestClient):
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["model_loaded"] is True
    assert body["shap_ready"] is True
    assert body["threshold"] == pytest.approx(0.78, abs=0.01)


def test_api_model_info(client: TestClient):
    res = client.get("/model/info")
    assert res.status_code == 200
    body = res.json()
    assert body["input_shape"] == [SEQ_LEN, 3]
    assert body["feature_names"] == list(FEATURE_NAMES)
    assert body["shap_background_size"] > 0


def test_api_predict_single_and_batch(client: TestClient):
    payload_high = {
        "device_id": "MCH_001",
        "readings": _make_readings(
            vib_base=2.2, vib_step=0.22, temp_base=66.5, temp_step=1.2, pres_base=99.0, pres_step=-1.0
        ),
    }
    payload_low = {
        "device_id": "MCH_002",
        "readings": _make_readings(
            vib_base=1.9, vib_step=0.0, temp_base=64.0, temp_step=0.0, pres_base=100.5, pres_step=0.0
        ),
    }

    r1 = client.post("/predict", json=payload_high)
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1["device_id"] == "MCH_001"
    assert 0.0 <= d1["failure_probability"] <= 1.0
    assert d1["uncertainty"]["n_samples"] == 30

    rb = client.post("/predict/batch", json={"devices": [payload_high, payload_low]})
    assert rb.status_code == 200
    db = rb.json()
    assert db["count"] == 2
    assert len(db["predictions"]) == 2
    assert abs(db["predictions"][0]["failure_probability"] - d1["failure_probability"]) < 1e-5


def test_api_explain(client: TestClient):
    payload = {
        "device_id": "MCH_001",
        "readings": _make_readings(
            vib_base=2.5, vib_step=0.14, temp_base=68.0, temp_step=0.8, pres_base=97.0, pres_step=-0.7
        ),
    }
    res = client.post("/explain", json=payload)
    assert res.status_code == 200
    body = res.json()
    assert "reconstruction_residual" in body
    assert abs(body["reconstruction_residual"]) < 0.08
    assert len(body["contributions"]) == 3
    assert "ExpectedGradients-IG" in body["explainer"]
    assert body["explanation_method"] == "expected_ig"

    # Verify genuine SHAP GradientExplainer remains accessible & clearly distinguished
    res_ge = client.post("/explain?method=gradient_explainer", json=payload)
    assert res_ge.status_code == 200
    body_ge = res_ge.json()
    assert body_ge["explanation_method"] == "gradient_explainer"
    assert "SHAP GradientExplainer" in body_ge["explainer"]
    assert len(body_ge["contributions"]) == 3


def test_api_error_paths(client: TestClient):
    # Invalid payload -> 422
    r_bad = client.post("/predict", json={"device_id": "MCH_001", "readings": []})
    assert r_bad.status_code == 422

    # Batch over max -> 400
    one = {"device_id": "MCH_001", "readings": _make_readings(include_timestamps=False)}
    r_big = client.post("/predict/batch", json={"devices": [one] * (MAX_BATCH_SIZE + 1)})
    assert r_big.status_code == 400

    # SHAP unavailable -> 503
    with patch.object(store, "shap_service", None):
        r_noshap = client.post("/explain", json=one)
        assert r_noshap.status_code == 503

    # Model not ready -> 503
    with patch.object(store, "model", None):
        r_nomodel = client.post("/predict", json=one)
        assert r_nomodel.status_code == 503
