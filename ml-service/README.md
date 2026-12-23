# IoTGuard ML Service

Python/FastAPI service for predictive maintenance on 50 industrial IoT machines.

## Synthetic Data Generation (Step 2)

### Files

- `scripts/generate_data.py` — Generates synthetic sensor telemetry (`data/raw/iot_sensors_stream.csv`).
- `scripts/validate_data.py` — Validates dataset quality, duplicates, missing values, status distribution, and physical trends, and generates Matplotlib charts under `reports/figures/`.

### Usage

Activate the virtual environment and run from `ml-service/`:

```powershell
.\venv\Scripts\Activate.ps1

# Generate primary realistic dataset (default)
python scripts/generate_data.py

# Optional: generate the preserved i.i.d. baseline assignment simulation
python scripts/generate_data.py --mode baseline

# Validate primary dataset and generate charts
python scripts/validate_data.py
```

### Simulation Assumptions

| Parameter | Value |
| --- | --- |
| Devices | 50 (`MCH_001` – `MCH_050`) |
| Readings per device | 2,000 (100,000 total rows) |
| Start timestamp | `2024-01-01 00:00:00` |
| Sampling interval | `21.6 minutes` (`1,296` seconds; `2,000 × 21.6 min = 30.0 days`) |
| Random seed | `42` |
| Columns | `device_id`, `timestamp`, `vibration`, `temperature`, `pressure`, `status` |
| Target status mix | ~80% `normal`, ~10% `degraded`, ~10% `fail` |
| Missing readings | ~5% of sensor cells (`vibration`, `temperature`, `pressure`) |

#### Physical & Temporal Modeling (`--mode realistic`, default)

1. **Per-machine baselines:** Each machine receives slightly different baseline operating levels drawn from Normal distributions to avoid identical synthetic clones:
   - Vibration: `N(2.0, 0.18)` mm/s RMS
   - Temperature: `N(65.0, 2.2)` °C
   - Pressure: `N(100.0, 2.0)` bar
2. **Diurnal variation:** A gentle 24-hour sinusoidal load cycle with randomized per-machine phase is superimposed on each sensor.
3. **Gradual pre-failure degradation:** Each lifecycle cycle follows `normal → degraded → fail → recovery (normal)`.
   - Initial cycle start offsets are staggered across machines so failures do not synchronize.
   - During `degraded` windows (~11.5–18 hours), latent wear severity accelerates smoothly (`progress^1.35`), causing **vibration and temperature to rise** while **pressure drops**.
   - Noise amplitude scales modestly with severity, and rare transient spikes (4% probability during `degraded`/`fail`) simulate intermittent mechanical shocks.
4. **Failure episodes:** Sustained high severity (~11.5–18 hours) with elevated vibration/temperature and depressed pressure.
5. **Maintenance recovery periods:** After each failure episode, the machine enters a recovery window (~5–8.6 hours) labeled `normal`, during which latent severity decays exponentially back toward baseline.
6. **Missing telemetry:** ~5% of sensor cells are set to `NaN` using a mix of 60% independent single-sensor dropouts and 40% brief multi-sensor packet outages (1–4 consecutive readings). Identifier and label columns (`device_id`, `timestamp`, `status`) remain non-null so records and ground-truth states stay traceable.

#### Optional Baseline Mode (`--mode baseline`)

Preserves the original assignment-style simulation: statuses are sampled independently with fixed probabilities `(0.80, 0.10, 0.10)` and stationary Gaussian readings are drawn per class without temporal degradation or recovery ramps. Writes to `data/raw/iot_sensors_baseline.csv` by default so it never overwrites the primary dataset.

#### Generated Charts

Running `scripts/validate_data.py` outputs:

- `reports/figures/sensor_trends.png` — 30-day vibration, temperature, and pressure series for `MCH_001` with shaded `degraded` and `fail` intervals.
- `reports/figures/status_distribution.png` — Actual vs target (80/10/10) status share and normalized mean sensor shift per status.
- `reports/figures/degradation_profile.png` — Median & IQR sensor trajectories aligned around failure onset (`t = -60` to `+75` steps), illustrating pre-failure drift and post-failure recovery.

## Data Preprocessing (Step 3)

### Usage

```powershell
.\venv\Scripts\Activate.ps1
python scripts/preprocess.py
```

### Pipeline & Leakage Prevention

1. **Validation:** Verifies schema, timestamp parsing, duplicates, valid statuses, and positive finite sensor values.
2. **Hourly resampling (per device):** Averages `vibration`, `temperature`, and `pressure` into `1h` bins (`36,000` device-hours); aggregates `status` using worst-case severity (`fail > degraded > normal`) so short failures are preserved.
3. **Chronological 80/20 split:** Global cutoff between `2024-01-24 23:00:00` (train) and `2024-01-25 00:00:00` (test).
4. **Imputation & scaling (no leakage):** Causal forward-fill runs per device inside each split independently; `KNNImputer(n_neighbors=5)` and `StandardScaler` are fitted **only on training data**.
5. **Sequence generation:** Overlapping `24h` input windows (`vibration`, `temperature`, `pressure` only — `status` is never used as a feature) predicting `y = 1` if a new failure onset (`non-fail → fail`) occurs within the next `24h`, else `0`. Anchors currently in `fail` are excluded, and every window's full input and target horizon stays strictly inside its split.

### Saved Artifacts (`data/processed/`)

- `X_train.npy`, `X_test.npy` — Scaled 3D arrays `(N, 24, 3)`, `float32`
- `y_train.npy`, `y_test.npy` — Binary labels `(N,)`, `int64`
- `imputer.pkl`, `scaler.pkl` — Train-fitted Joblib transformers
- `train_metadata.csv`, `test_metadata.csv` — Sequence `device_id`, `window_start`, `timestamp`, `horizon_end`, `label`
- `metadata.json` — Pipeline parameters, split boundaries, shapes, and class counts

## LSTM Model Training (Step 4)

### Usage

```powershell
.\venv\Scripts\Activate.ps1
python scripts/train.py
```

### Architecture & Training Setup

- Input shape: `(24, 3)` (`vibration`, `temperature`, `pressure`)
- Layers: `LSTM(128, return_sequences=True)` → `Dropout(0.3)` → `LSTM(64)` → `Dropout(0.3)` → `Dense(32, relu)` → `Dense(1, sigmoid)` (`119,105` trainable parameters)
- Optimizer: `Adam(lr=1e-3)` | Loss: `binary_crossentropy` | Seed: `42`
- Max epochs: `30` | Batch size: `64` | Class weights (fit split only): `{0: 0.6089, 1: 2.7957}`
- Callbacks: `ModelCheckpoint` & `EarlyStopping(patience=6)` on `val_pr_auc`, `ReduceLROnPlateau(factor=0.5, patience=3)` on `val_loss`
- Strict chronological split with zero overlap between input and 24h forecast horizons:
  - Fit: `18,636` sequences (`3,333` positive, `2024-01-01 00:00:00` → `2024-01-20 03:00:00`)
  - Validation: `3,065` sequences (`637` positive, `2024-01-20 04:00:00` → `2024-01-24 23:00:00`)
  - Test (untouched): `4,435` sequences (`760` positive, `2024-01-25 00:00:00` → `2024-01-30 23:00:00`)
  - Dropped boundary windows: `2,143`
- `KNNImputer` and `StandardScaler` refitted strictly on the fitting subset and saved alongside the model.

### Actual Results (Best Epoch 26 / 30, Training Time 286.42s)

Alert threshold tuned strictly on validation F1: **`0.7800`** (Val F1 `0.7818`, Precision `0.9287`, Recall `0.6750`).

| Metric | Test (Val-Tuned `thr=0.7800`) | Test (Default `thr=0.5000`) |
| --- | ---: | ---: |
| Accuracy | 0.9242 | 0.8776 |
| Precision | 0.8732 | 0.6013 |
| Recall | 0.6526 | 0.8474 |
| F1 Score | 0.7470 | 0.7034 |
| ROC-AUC | 0.9462 | 0.9462 |
| PR-AUC | 0.8589 | 0.8589 |
| MAE (probabilities) | 0.1846 | 0.1846 |
| RMSE (probabilities) | 0.2996 | 0.2996 |
| Confusion Matrix `[TN, FP; FN, TP]` | `[3603, 72; 264, 496]` | `[3248, 427; 116, 644]` |

- **MC Dropout uncertainty (`n = 30` stochastic passes on test):** mean std `0.0295`, p95 std `0.0895`, mean 95% CI width `0.1031`, mean std on correct predictions `0.0266` vs incorrect predictions `0.0649`.

### Saved Artifacts

- `models/lstm_model.keras`, `models/lstm_model.h5`
- `models/scaler.pkl`, `models/imputer.pkl` (fitted on fit subset only)
- `models/threshold.json`
- `reports/training_history.png`, `reports/confusion_matrix.png`, `reports/roc_curve.png`, `reports/model_metrics.json`

## FastAPI Inference & SHAP Explainability (Step 5)

### Running the Service

```powershell
.\venv\Scripts\Activate.ps1
uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Interactive Swagger docs: `http://127.0.0.1:8000/docs` (OpenAPI JSON at `/openapi.json`).

### Regenerating SHAP Plots

```powershell
.\venv\Scripts\Activate.ps1
python scripts/generate_shap_plots.py
```

Outputs:

- `reports/shap_summary.png` — Global mean `|SHAP|` importance and signed impact distribution across 80 stratified test sequences (`GradientExplainer`, `nsamples=200`).
- `reports/shap_individual.png` — Aggregated 24h signed contributions and hourly SHAP heatmap for a high-risk test window (`MCH_001 @ 2024-01-28 11:00:00`).

### Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Service, model, and SHAP readiness + loaded threshold |
| `GET` | `/model/info` | Architecture metadata, risk bands, threshold, and metrics |
| `POST` | `/predict` | Single-device 24h failure prediction with MC Dropout uncertainty |
| `POST` | `/predict/batch` | Batch prediction for up to 100 devices |
| `POST` | `/explain` | Prediction + genuine SHAP `GradientExplainer` sensor attributions |

Risk bands (derived from validation-tuned threshold `0.7800`):

- `low`: `< 0.3900` (`alert: false`)
- `medium`: `0.3900` to `< 0.7800` (`alert: false`)
- `high`: `>= 0.7800` (`alert: true`)

### Example Request (`POST /predict` and `POST /explain`)

Requires `device_id` and **exactly 24** consecutive hourly readings (`timestamp` optional; if provided, must be spaced `3600s` apart). Missing sensor values (`null`) are handled via causal forward-fill followed by `models/imputer.pkl`, then scaled **once** with `models/scaler.pkl`.

```json
{
  "device_id": "MCH_001",
  "readings": [
    {
      "timestamp": "2024-01-27T08:00:00",
      "vibration": 2.34,
      "temperature": 67.12,
      "pressure": 98.45
    }
    // ... 24 consecutive hourly objects total
  ]
}
```

### Example Response (`POST /predict`)

```json
{
  "device_id": "MCH_001",
  "failure_probability": 0.989517,
  "risk_level": "high",
  "alert": true,
  "threshold": 0.78,
  "uncertainty": {
    "method": "mc_dropout",
    "n_samples": 30,
    "mean": 0.981734,
    "std": 0.015722,
    "lower_95": 0.943852,
    "upper_95": 0.998198
  },
  "missing_values_imputed": 0,
  "inference_latency_ms": 4270.87,
  "timestamp": "2024-01-28T07:00:00"
}
```

### Example Response (`POST /explain`, `hourly_shap` truncated for brevity)

```json
{
  "device_id": "MCH_001",
  "failure_probability": 0.989517,
  "risk_level": "high",
  "alert": true,
  "threshold": 0.78,
  "explainer": "GradientExplainer",
  "base_value": 0.266659,
  "contributions": [
    {
      "sensor": "vibration",
      "signed_contribution": 0.274342,
      "abs_contribution": 0.274342,
      "relative_importance": 46.25,
      "direction": "increases_risk"
    },
    {
      "sensor": "temperature",
      "signed_contribution": 0.172674,
      "abs_contribution": 0.172674,
      "relative_importance": 29.11,
      "direction": "increases_risk"
    },
    {
      "sensor": "pressure",
      "signed_contribution": 0.146121,
      "abs_contribution": 0.146121,
      "relative_importance": 24.64,
      "direction": "increases_risk"
    }
  ],
  "main_risk_increasing_sensor": "vibration",
  "hourly_shap": { "vibration": ["...24 values..."], "temperature": ["..."], "pressure": ["..."] },
  "inference_latency_ms": 5959.81,
  "timestamp": "2024-01-28T07:00:00"
}
```

### Example Batch Request (`POST /predict/batch`)

```json
{
  "devices": [
    { "device_id": "MCH_001", "readings": [ /* 24 readings */ ] },
    { "device_id": "MCH_002", "readings": [ /* 24 readings */ ] }
  ]
}
```

### Global SHAP Importance Summary (`n = 80` test sequences)

| Sensor | Mean `|Aggregated SHAP|` | Share |
| --- | ---: | ---: |
| `vibration` | 0.1778 | 43.7% |
| `pressure` | 0.1228 | 30.2% |
| `temperature` | 0.1062 | 26.1% |



