 # IoTGuard — Industrial Predictive Maintenance System                                                
            
**IoTGuard** is an end-to-end, full-stack predictive maintenance platform that monitors **50 industrial machines**, ingests time-series **vibration (mm/s RMS)**, **temperature (°C)**, and **pressure (PSI)** telemetry, and predicts machine failure within the next **24 hours** using an LSTM neural network with Monte Carlo Dropout uncertainty and auditable feature attributions (**ExpectedGradients-IG** and genuine **SHAP GradientExplainer**).

## Live Demo

- **Web Dashboard (Vercel):** https://iotguard-kappa.vercel.app
- **Backend API (Railway):** https://iotguard-backend-production.up.railway.app
- **ML Inference & Explainability Service (Railway):** https://iotguard-ml-service-production.up.railway.app
- **Live Health Check:** https://iotguard-backend-production.up.railway.app/api/health

> **Note:** The deployed demo runs on a curated historical 30-day simulation dataset (`Jan 2024`, 50 machines, 100,000 sensor readings). The dashboard explicitly separates **WebSocket connection status** from **telemetry data freshness** and labels historical demo data accordingly.

---

## Architecture

```mermaid
flowchart LR
    SIM["IoT Sensor Stream / Simulator<br/>(50 Machines · 1,000 readings/min)"] -->|POST /api/sensors/ingest| BE["Express 5 Backend<br/>(Node.js ES Modules · Port 5000)"]
    BE -->|Time-Series Bulk Insert| MDB[("MongoDB 7 / Atlas<br/>Devices · SensorReadings<br/>Predictions · Alerts")]
    BE <-->|TTL Cache & Invalidation| RDS[("Redis 7.2<br/>Device 5m · Stats 30s<br/>Pred/SHAP 1h")]
    BE <-->|/predict · /predict/batch · /explain| ML["FastAPI ML Service<br/>(TensorFlow/Keras LSTM · Port 8000)"]
    ML -->|Vectorized MC Dropout<br/>ExpectedGradients-IG / SHAP| ART[("Trained Artifacts<br/>lstm_model.keras<br/>scaler.pkl · imputer.pkl<br/>threshold.json")]
    BE -->|Socket.IO /realtime<br/>fleet & device rooms| FE["React 19 + Vite Dashboard<br/>(Tailwind v4 · Recharts · TanStack Table)"]
    FE <-->|REST APIs| BE
```

---

## Technology Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 19, Vite 6 (`React.lazy` + `Suspense` route splitting), Tailwind CSS v4, Recharts, TanStack Table, React Router DOM 7, Axios, Socket.IO Client, Lucide React, Cypress (E2E) |
| **Backend** | Node.js (v24 / ES modules), Express 5, Mongoose 9 (`mongodb` driver 7.9.1), Redis 4 client (graceful fallback), Socket.IO 4 (`/realtime`), Axios, dotenv, cors, Nodemon, Vitest 3 + Supertest + v8 Coverage |
| **ML Service** | Python 3.11 (Docker) / 3.13 (local), FastAPI, Uvicorn, TensorFlow 2.21 / Keras 3, SHAP 0.49.1 (`GradientExplainer`) + deterministic `ExpectedGradients-IG`, Pandas, NumPy, Scikit-learn, Matplotlib, Joblib, PyMongo, pytest + pytest-cov |
| **Infrastructure** | Docker Compose (MongoDB 7.0 & Redis 7.2), MongoDB Atlas (M0), Railway (Backend, ML Service, Redis), Vercel (Frontend SPA) |

---

## Key Features

- **Fleet Overview & Risk Heatmap:** Real-time KPI strip, risk distribution donut chart, interactive multi-sensor trend chart (distinct blue/orange/teal color palette with toggle pills), 50-machine risk heatmap, and recent alerts table.
- **Separated Status & Freshness:** WebSocket link status (`Socket Connected` / `Reconnecting`) is completely decoupled from sensor data freshness (`Fresh`, `Aging`, `Stale`), with an explicit historical demo banner when telemetry is older than 24 hours.
- **Active Fault Suppression:** Machines currently reporting physical `status === 'fail'` show **Active Fault** badges and **suppress** unsupported new-failure 24h forecasts and SHAP runs (since the LSTM predicts onset of *new* failure from non-failing states).
- **Alert Category Separation & Last-24h Filter:** Physical fault alerts (`type: 'active_fault'`) are separated from ML forecast alerts (`type: 'failure_risk_24h'`). The `?range=24h` filter works for both live streams and historical demo data (explicitly reporting `window_mode: 'live' | 'historical_anchor'`).
- **Consistent Engineering Units:** Vibration (`mm/s RMS`), Temperature (`°C`), Pressure (`PSI`) across schemas, data generators, charts, and tooltips. Unavailable sensor readings render cleanly as `N/A` / `Unavailable`.
- **Dual Attribution Methods:** On-demand feature attribution supports both deterministic **ExpectedGradients-IG (48 steps)** (default, low additivity residual) and genuine **SHAP `GradientExplainer` (MC sampling)**, transparently reporting reconstruction residuals without artificially modifying attribution values.
- **Resilient Caching & Fallback:** Redis accelerates reads with automatic invalidation on ingestion/prediction; when Redis or ML is unreachable, the backend degrades gracefully to MongoDB and stale-marked stored forecasts.
- **Coalesced Batch ML Inference:** Incoming sensor bursts are batched and debounced into vectorized `/predict/batch` calls rather than calling FastAPI per reading.

---

## Folder Structure

```text
IoT_Guard/
├── docker-compose.yml               # Local MongoDB 7.0 & Redis 7.2
├── render.yaml                      # Optional Render deployment blueprint
├── docs/
│   └── screenshots/                 # Real captured dashboard screenshots
├── frontend/                        # React + Vite + Tailwind CSS (port 5173)
│   ├── cypress/e2e/                 # End-to-end & screenshot Cypress specs
│   ├── src/
│   │   ├── components/              # Layout, MetricStrip, Heatmap, Gauge, ShapChart, Badges
│   │   ├── hooks/                   # useRealtime, useDevices, useDashboard
│   │   ├── pages/                   # Lazy-loaded Overview, Devices, DeviceDetail, Alerts, Analytics
│   │   ├── services/                # Axios API client & singleton Socket.IO client
│   │   └── utils/                   # Formatters, freshness checks, unit/color tokens
│   └── vercel.json                  # SPA rewrite rules
├── backend/                         # Express 5 + Mongoose 9 + Redis + Socket.IO (port 5000)
│   ├── scripts/                     # seed.js & simulator.js (1,000 readings/min)
│   ├── src/
│   │   ├── config/                  # env.js, db.js, redis.js
│   │   ├── controllers/             # REST request handlers
│   │   ├── middleware/              # logger, validation, centralized errorHandler
│   │   ├── models/                  # Device, SensorReading (time-series), Prediction, Alert
│   │   ├── routes/                  # /api/* Express routers
│   │   ├── services/                # sensor, prediction, dashboard, cache, ml
│   │   └── sockets/                 # /realtime namespace with rooms, dedupe & stale guards
│   └── tests/                       # Vitest + Supertest integration & unit suites
└── ml-service/                      # FastAPI + TensorFlow/Keras + SHAP (port 8000)
    ├── app/
    │   ├── api/                     # /health, /predict, /predict/batch, /explain, /model/info
    │   ├── core/                    # config, logging_config, model_store
    │   ├── schemas/                 # Pydantic request/response contracts (PSI units)
    │   └── services/                # vectorized inference & ExpectedGradients-IG / SHAP explainer
    ├── models/                      # lstm_model.keras, scaler.pkl, imputer.pkl, threshold.json
    ├── reports/                     # model_metrics.json, training/ROC/CM/SHAP plots
    ├── scripts/                     # generate_data, validate_data, preprocess, train, generate_shap_plots
    └── tests/                       # pytest + pytest-cov suite
```

---

## Dashboard Screenshots

*All screenshots were captured directly from the live application backed by populated MongoDB (50 machines, 100k+ readings), Redis, and the FastAPI LSTM service.*

### Overview Dashboard
![IoTGuard Overview Dashboard](docs/screenshots/01-overview.png)

### Machines Grid (Active Fault Suppression & Freshness Badges)
![IoTGuard Machines Page](docs/screenshots/02-machines.png)

### Device Details — 24h Forecast Gauge, Uncertainty Band & On-Demand SHAP Attribution
![IoTGuard Device Detail with SHAP](docs/screenshots/03-device-detail-shap.png)

### Device Details — Active Fault Suppression
![IoTGuard Active Fault Suppression](docs/screenshots/04-device-detail-fault.png)

### Alerts Log (Separated Forecast vs Physical Fault Categories & Last-24h Filter)
![IoTGuard Alerts Page](docs/screenshots/05-alerts.png)

### Fleet Analytics (PSI Units & Risk vs Physical Status Comparisons)
![IoTGuard Analytics Page](docs/screenshots/06-analytics.png)

---

## Installation & Setup

### Prerequisites
- Node.js 20+ (tested on v24.8.0)
- Python 3.11+ (Docker image uses `python:3.11-slim`; tested locally on 3.13.3)
- Docker Desktop (for local MongoDB & Redis) or MongoDB Atlas

### 1. Clone & Configure Environment Files

```powershell
git clone https://github.com/Ravi8855/IoT_Guard.git
cd IoT_Guard

Copy-Item frontend\.env.example frontend\.env
Copy-Item backend\.env.example backend\.env
Copy-Item ml-service\.env.example ml-service\.env
```

### 2. Start MongoDB & Redis via Docker Compose

```powershell
docker compose up -d
```

*(If MongoDB is already running locally, start only Redis with `docker compose up -d redis`.)*

### 3. Start the ML Service (Port `8000`)

```powershell
cd ml-service
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --host 127.0.0.1 --port 8000
```

### 4. Seed Database & Start Backend (Port `5000`)

```powershell
cd backend
npm install

# Populate 50 machines and 100,000 time-series readings (+ optional initial predictions)
node scripts/seed.js --predict

# Optional flags:
#   --reset         clear local collections and reseed
#   --shift-to-now  shift historical 2024 timestamps forward to current UTC time

npm run dev
```

### 5. Start Frontend (Port `5173`)

```powershell
cd frontend
npm install
npm run dev
```

---

## Environment Configuration

| Service | Variable | Default / Example | Purpose |
| --- | --- | --- | --- |
| **Frontend** | `VITE_API_URL` | `http://localhost:5000` | Express REST API base URL |
| **Frontend** | `VITE_SOCKET_URL` | `http://localhost:5000` | Socket.IO `/realtime` origin |
| **Backend** | `PORT` | `5000` | HTTP server port |
| **Backend** | `CLIENT_URL` | `http://localhost:5173` | Allowed CORS origin (credentials enabled) |
| **Backend** | `MONGO_URI` | `mongodb://127.0.0.1:27017/iotguard` | MongoDB connection string |
| **Backend** | `REDIS_URL` | `redis://127.0.0.1:6379` | Redis cache URL (optional; degrades gracefully) |
| **Backend** | `ML_SERVICE_URL` | `http://127.0.0.1:8000` | FastAPI inference service URL |
| **Backend** | `CACHE_TTL_DEVICES` / `DASHBOARD` / `PREDICTION` / `SHAP` | `300` / `30` / `3600` / `3600` | Redis TTLs (seconds) |
| **Backend** | `SENSOR_TTL_SECONDS` | `157680000` (5 yrs) | Time-series TTL (retains 2024 demo data) |
| **ML Service** | `ALLOWED_ORIGINS` | `http://localhost:5173,http://localhost:5000` | Comma-separated CORS origins |
| **ML Service** | `MC_DROPOUT_SAMPLES` | `30` | Stochastic MC Dropout passes |
| **ML Service** | `MC_MAX_BATCH_ELEMENTS` | `512` | Chunk cap for vectorized MC Dropout |
| **ML Service** | `EXPLAIN_IG_STEPS` | `48` | Midpoint Riemann steps for `ExpectedGradients-IG` |
| **ML Service** | `SHAP_NSAMPLES` | `200` | MC samples for `shap.GradientExplainer` |

---

## Dataset Generation & Assumptions

Generated deterministically (`seed = 42`) by [`ml-service/scripts/generate_data.py`](ml-service/scripts/generate_data.py) and validated by [`ml-service/scripts/validate_data.py`](ml-service/scripts/validate_data.py) (12/12 quality checks passed):

- **Fleet:** 50 machines (`MCH_001`–`MCH_050`), 2,000 readings each (**100,000 total rows**)
- **Timeline:** 30 days starting `2024-01-01`, interval **21.6 minutes** (1,296 seconds)
- **Columns:** `device_id`, `timestamp`, `vibration` (mm/s RMS), `temperature` (°C), `pressure` (PSI), `status`
- **Status distribution:** `81.67%` normal, `9.20%` degraded, `9.13%` fail (target ~80/10/10)
- **Physics-inspired degradation:** Gradual rising vibration (`~2.0 → 8.2 mm/s`) & temperature (`~65 → 101 °C`), falling pressure (`~100 → 69 PSI`), diurnal load cycles, transient spikes under stress, recovery periods, and **~4.98%** simulated missing readings.
- **Note on baseline simulation:** An optional `--mode baseline` reproduces the simpler starter simulation into `data/raw/iot_sensors_baseline.csv`.
- **Design rationale vs. starter snippet:** The assignment starter snippet generates independent random failure spikes with no temporal lead-up. The primary generator models realistic **gradual degradation + recovery** so the LSTM genuinely learns temporal precursors before failure. `device_id` uses zero-padded strings (`MCH_001`–`MCH_050`) consistently across ML, MongoDB, Express, and React for human-readable routing and sorting.

---

## Preprocessing & LSTM Training

1. **Hourly resampling & leakage-free splits:** [`ml-service/scripts/preprocess.py`](ml-service/scripts/preprocess.py) resamples readings hourly (36,000 device-hours), uses `vibration`, `temperature`, `pressure` only (`status` is **never** an input feature), excludes currently-failing anchor hours, and builds overlapping 24-hour input windows predicting whether a **new failure onset** occurs within the next 24 hours.
2. **Chronological fit / val / test split:** Boundary windows overlapping across split timestamps are dropped (`2,143` dropped):
   - **Fit:** `18,636` windows (`3,333` positive) — `2024-01-01 00:00` to `2024-01-20 03:00`
   - **Validation:** `3,065` windows (`637` positive) — `2024-01-20 04:00` to `2024-01-24 23:00`
   - **Untouched Test:** `4,435` windows (`760` positive) — `2024-01-25 00:00` to `2024-01-30 23:00`
3. **Architecture** ([`ml-service/scripts/train.py`](ml-service/scripts/train.py)): `LSTM(128, return_sequences=True) → Dropout(0.3) → LSTM(64) → Dropout(0.3) → Dense(32, relu) → Dense(1, sigmoid)` (`119,105` params), Adam (`lr=1e-3`), binary cross-entropy, class weights `{0: 0.6089, 1: 2.7957}`, batch size `64`, `EarlyStopping`, `ReduceLROnPlateau`, `ModelCheckpoint` (**best epoch: 26/30**, training time **`286.42s`** CPU).
4. **Threshold tuning:** F1-optimal threshold selected strictly on **validation data only**: **`0.7800`** (risk bands: low `< 0.39`, medium `0.39–0.7799`, high `≥ 0.78`).

### Actual Untouched Test Metrics (`threshold = 0.78`)

| Metric | Validation (`thr=0.78`) | Test (`thr=0.78`) | Test (default `thr=0.50`) |
| --- | ---: | ---: | ---: |
| **Accuracy** | 0.9217 | **0.9242** | 0.8776 |
| **Precision** | 0.9287 | **0.8732** | 0.6013 |
| **Recall** | 0.6750 | **0.6526** | 0.8474 |
| **F1 Score** | 0.7818 | **0.7470** | 0.7034 |
| **ROC-AUC** | 0.9344 | **0.9462** | 0.9462 |
| **PR-AUC** | 0.8693 | **0.8589** | 0.8589 |
| **MAE / RMSE** | 0.1896 / 0.3035 | **0.1846 / 0.2996** | 0.1846 / 0.2996 |
| **Confusion Matrix** | `TN=2395, FP=33, FN=207, TP=430` | **`TN=3603, FP=72, FN=264, TP=496`** | `TN=3248, FP=427, FN=116, TP=644` |

| Training History | Confusion Matrix | ROC Curve |
| :---: | :---: | :---: |
| ![Training History](ml-service/reports/training_history.png) | ![Confusion Matrix](ml-service/reports/confusion_matrix.png) | ![ROC Curve](ml-service/reports/roc_curve.png) |

---

## Explainability: ExpectedGradients-IG vs SHAP GradientExplainer

Both attribution methods are served via `POST /explain?method=<expected_ig|gradient_explainer>` and exposed via a selector on the Device Detail page. Neither method modifies or rescales attribution values; reconstruction residuals (`f(x) − (base_value + ΣSHAP)`) are reported honestly on every response.

| Method (`bg = 80` stratified fit windows, 12 diverse samples) | MAE Residual | RMSE Residual | Max \|Residual\| | Repeatability |
| --- | ---: | ---: | ---: | ---: |
| `SHAP GradientExplainer` (`nsamples=200`, MC sampling) | 0.225339 | 0.336295 | 0.985827 | Seed/MC variance |
| `SHAP GradientExplainer` (`nsamples=1200`, `rseed=42`) | 0.072180 | 0.090790 | 0.186910 | Seed-dependent |
| **`ExpectedGradients-IG` (`48` midpoint steps, default)** | **0.021058** | **0.028296** | **0.071029** | **`0.00e+00`** |

| Global SHAP Summary | Individual 24h Explanation |
| :---: | :---: |
| ![SHAP Summary](ml-service/reports/shap_summary.png) | ![SHAP Individual](ml-service/reports/shap_individual.png) |

*(Global mean share across representative test sequences: Vibration `43.71%`, Pressure `30.19%`, Temperature `26.11%`.)*

---

## REST API & Socket.IO Documentation

### Backend REST API (Port `5000`)

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/health` | MongoDB, Redis, and ML service readiness |
| `POST` | `/api/sensors/ingest` | Bulk insert readings array (`?predict=false` skips async `/predict/batch`); creates deduplicated `active_fault` alerts on `fail` transitions |
| `GET` | `/api/devices` | Paginated machines (`?page=&limit=&status=&risk_level=`, Redis 5m TTL) |
| `GET` | `/api/devices/:deviceId` | Single machine details with latest reading & prediction |
| `GET` | `/api/sensors/:deviceId/history` | Paginated raw telemetry (`?from=&to=&page=&limit=`) |
| `GET` | `/api/predict/:deviceId?horizon=24h` | Cached/fresh forecast (`&explain=true&explain_method=expected_ig\|gradient_explainer&at=<ISO>&force=true`). Suppresses forecast for active `fail` machines |
| `GET` | `/api/alerts` | Paginated alerts (`?severity=&category=forecast\|physical_fault&type=&range=24h&mode=auto\|wall&device_id=&acknowledged=&from=&to=`) |
| `GET` | `/api/dashboard/stats` | Fleet counts, freshness metadata (`is_stale`, `data_mode`), separated `forecast_high` & `physical_faults` counts (Redis 30s TTL) |

### ML Service API (Port `8000`, Swagger at `/docs`)

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/health` | Readiness, model loaded flag, SHAP ready flag, threshold |
| `GET` | `/model/info` | Architecture, input shape `[24, 3]`, threshold bands, validation/test metrics |
| `POST` | `/predict` | Single 24h window prediction + vectorized MC Dropout uncertainty |
| `POST` | `/predict/batch` | Vectorized batch prediction (up to `MAX_BATCH_SIZE=100` devices) |
| `POST` | `/explain?method=expected_ig\|gradient_explainer` | Prediction + sensor attributions + additivity residual |

### Socket.IO Namespace (`/realtime`)
- **Client → Server:** `fleet:subscribe`, `fleet:unsubscribe`, `device:subscribe` (`{ device_id }`), `device:unsubscribe`
- **Server → Client (deduplicated & stale-guarded, emitted after DB commit):** `sensor:update`, `prediction:update`, `alert:new`, `device:status`, debounced `dashboard:update`

---

## Optional MongoDB Time-Series Sharding Setup

Single-node MongoDB (local Docker) and MongoDB Atlas M0 (free tier) do not support horizontal sharding. For multi-shard production scale (thousands of machines), use MongoDB Atlas M30+ or a sharded cluster and shard `SensorReadings` on a compound hashed/ranged key aligned with query patterns:

```javascript
// Connect to mongos router
sh.enableSharding("iotguard");

// Compound shard key balances writes across devices while supporting time-range pruning
sh.shardCollection("iotguard.SensorReadings", {
  "metadata.device_id": 1,
  timestamp: 1
});

// Verify shard distribution
db.SensorReadings.getShardDistribution();
```

*(Note: `Devices`, `Predictions`, and `Alerts` remain relatively small and can stay on the primary shard with their existing unique dedupe and TTL indexes.)*

---

## Performance Benchmarks

### Summary Benchmark Table

| Horizon | MAE (prob) | RMSE (prob) | Latency (N=1) | Latency (N=50 batch) |
| --- | ---: | ---: | ---: | ---: |
| `24h` | `0.1846` | `0.2996` | **`7.99 ms`** (MC Dropout, 30 passes) | **`228.77 ms`** (4.58 ms/device) |

> **Metric note:** The LSTM outputs a **binary 24-hour failure probability `[0, 1]`** trained with class weights (`{0: 0.6089, 1: 2.7957}`), not continuous sensor-value regression. Accordingly, probability MAE (`0.1846`) reflects class-weighted calibration rather than sensor-unit error. Ranking and classification performance on the untouched test set are **ROC-AUC `0.9462`**, **PR-AUC `0.8589`**, **Accuracy `92.42%`**, and **Precision `87.32%`** at the validation-tuned threshold `0.78`. Both `ml-service/models/lstm_model.h5` and `ml-service/models/lstm_model.keras` are committed in this repository.

### Vectorized MC Dropout (30 stochastic passes, CPU)

| Batch Size | Before (Python Loop) | After (Vectorized `@tf.function`) | Speedup |
| --- | ---: | ---: | ---: |
| `N = 1` | 3,723.04 ms | **7.99 ms** | **466.0×** |
| `N = 10` | 4,942.27 ms | **48.81 ms** | **101.3×** |
| `N = 50` | 4,334.75 ms | **228.77 ms** | **18.9×** |

- Deterministic parity vs direct Keras: `2.98e-08`
- Independent dropout draws: `30/30` unique per window (`corr(std) = 0.9909` vs baseline)

### High-Throughput Simulator (62s live run, `predict=true`)

```powershell
cd backend
node scripts/simulator.js --rate 1000 --duration 62
```

- **Elapsed:** `61.68s` · **Sent / Inserted:** `1,033 / 1,033` · **Duplicates / Errors:** `0 / 0`
- **Throughput:** `16.75 readings/sec` (**`1,005 readings/min`**)
- **Ingest latency:** **`avg = 106.99 ms`**, **`p95 = 164.96 ms`** across 62 batches with coalesced async `/predict/batch` enabled.

### Redis Caching & Frontend Bundle
- Dashboard stats latency (Step 7 benchmark): `206–403 ms → 5.7–6.1 ms` (cache hit).
- Prediction/SHAP latency: `~10 s → 25.7 ms` (cache hit).
- Frontend initial app chunk (`React.lazy` + `Suspense` + `manualChunks`): `964.48 kB` single bundle → **`231.23 kB` (`72.35 kB` gzip)** initial JS + per-route lazy chunks (`7.5–18.2 kB`), **0 Vite chunk warnings**.

---

## Testing & Coverage

```powershell
# 1. ML service (pytest + pytest-cov)
cd ml-service
.\venv\Scripts\pytest.exe

# 2. Backend API & unit tests (Vitest + Supertest + v8 coverage)
cd backend
npm run test:coverage

# 3. Frontend E2E (Cypress against built preview)
cd frontend
npm run build
# Windows PowerShell inside IDE shells may inherit ELECTRON_RUN_AS_NODE=1:
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
npm run test:e2e
```

| Test Suite | Tests | Result | Coverage |
| --- | ---: | --- | --- |
| **ML Service (`pytest`)** | 21 | **21/21 passed** | **94%** (`529` stmts, `32` missed) |
| **Backend (`vitest` + `supertest`)** | 30 | **30/30 passed** | **90.98%** stmts/lines · **92.30%** funcs · **79.21%** branches (all `src/` except `server.js`) |
| **Frontend E2E (`cypress`)** | 6 | **6/6 passed** | Overview, Machines, Device Detail (both attribution methods), Fault suppression, Alerts 24h & categories, Analytics mobile overflow |
| **Security Audit (`npm audit --omit=dev`)** | — | **0 prod vulns** | Backend: `0` prod vulns (`mongoose@9.13.6`, `mongodb@7.9.1`); Frontend: `0` total vulns |

---

## Limitations & Future Improvements

- **Synthetic dataset:** Telemetry follows simulated degradation profiles rather than real factory PLC/SCADA streams; real deployments should validate sensor calibration and re-tune the alert threshold per asset class.
- **Historical timestamp anchoring:** The live demo displays `Jan 2024` timestamps (clearly flagged in the UI); live plant deployments would continuously stream real-time MQTT/OPC-UA readings.
- **Forecast scope:** The model predicts *onset of new failure* within 24 hours from non-failing windows; machines already in physical `fail` suppress new-failure forecasts until reset.
- **Future work:** Add alert acknowledgement & maintenance ticketing workflows, user authentication/RBAC, multi-horizon RUL regression, Prometheus/OpenTelemetry metrics, and automated CI/CD GitHub Actions running pytest, Vitest, and Cypress on pull requests.
