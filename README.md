# IoTGuard

Predictive maintenance system for industrial IoT devices. IoTGuard monitors 50 industrial machines, processes vibration, temperature, and pressure readings, and predicts machine failure within the next 24 hours.

## Project Structure

```text
IoT_Guard/
├── docker-compose.yml        # MongoDB and Redis services
├── frontend/                 # React + Vite + Tailwind CSS (port 5173)
│   └── src/
│       ├── components/
│       ├── hooks/
│       ├── pages/
│       └── services/
├── backend/                  # Node.js + Express + Socket.IO (ES modules, port 5000)
│   └── src/
│       ├── config/
│       ├── controllers/
│       ├── middleware/
│       ├── models/
│       ├── routes/
│       ├── services/
│       └── sockets/
└── ml-service/               # Python + FastAPI + TensorFlow/Keras (port 8000)
    └── app/
        ├── api/
        ├── core/
        ├── models/
        ├── schemas/
        └── services/
```

## Service Ports & Health Checks

| Service | Port | Health Endpoint |
| --- | --- | --- |
| Frontend (Vite + React) | `5173` | `http://localhost:5173` |
| Backend (Express + Socket.IO) | `5000` | `http://localhost:5000/health` |
| ML Service (FastAPI) | `8000` | `http://localhost:8000/health` |
| MongoDB | `27017` | `localhost:27017` |
| Redis | `6379` | `localhost:6379` |

## Local Setup

### 1. Environment Variables

Copy each `.env.example` file to `.env` inside its service directory and adjust values as needed:

```powershell
Copy-Item frontend\.env.example frontend\.env
Copy-Item backend\.env.example backend\.env
Copy-Item ml-service\.env.example ml-service\.env
```

### 2. Infrastructure (MongoDB & Redis)

```powershell
docker compose up -d
```

### 3. Frontend

```powershell
cd frontend
npm install
npm run dev
```

### 4. Backend

```powershell
cd backend
npm install
npm run dev
```

### 5. ML Service

```powershell
cd ml-service
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

> **Note:** Python 3.11 is recommended for maximum compatibility across ML dependencies. If Python 3.11 is installed alongside another version, create the virtual environment with `py -3.11 -m venv venv`.

## Backend REST API & MongoDB (Step 6)

### Setup & Seeding

```powershell
cd backend
Copy-Item .env.example .env
npm install

# Populate MongoDB (50 devices, 100,000 time-series readings) from generated CSV
npm run seed

# Optional flags:
#   node scripts/seed.js --reset          # clear collections and reseed
#   node scripts/seed.js --predict        # run /predict/batch for all 50 devices
#   node scripts/seed.js --shift-to-now   # shift historical 2024 timestamps to current time

npm run dev
```

> Historical 2024 demo timestamps are retained by default: `SensorReadings` uses a configurable 5-year TTL (`SENSOR_TTL_SECONDS=157680000`), while `Predictions` and `Alerts` apply 90-day TTL on `createdAt` (insertion time).

### MongoDB Collections

- `Devices` — unique `device_id`, latest status, reading snapshot, and prediction snapshot.
- `SensorReadings` — native MongoDB time-series collection (`timeField: timestamp`, `metaField: metadata`, `granularity: minutes`).
- `Predictions` — deduplicated by `(device_id, window_end, horizon)` with MC Dropout uncertainty and optional cached SHAP explanation.
- `Alerts` — deduplicated by `(device_id, timestamp, type)` created when `failure_probability >= threshold` from the ML service.

### Endpoints (Port `5000`)

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Backend, MongoDB, and ML service readiness |
| `POST` | `/api/sensors/ingest` | Bulk insert reading arrays (`?predict=false` skips async `/predict/batch`) |
| `GET` | `/api/devices` | Paginated device list (`?page=&limit=&status=&risk_level=`) |
| `GET` | `/api/devices/:deviceId` | Single device details with latest reading & prediction |
| `GET` | `/api/sensors/:deviceId/history` | Paginated time-series history (`?from=&to=&page=&limit=`) |
| `GET` | `/api/predict/:deviceId?horizon=24h` | Cached/fresh 24h prediction (`&explain=true` includes SHAP, `&at=<ISO>` selects anchor hour, `&force=true` bypasses cache) |
| `GET` | `/api/alerts` | Paginated alerts (`?severity=high&device_id=&acknowledged=&from=&to=`) |
| `GET` | `/api/dashboard/stats` | Fleet counts, status/risk breakdown, predictions, and active high alerts |

## Redis Caching, Socket.IO & Simulator (Step 7)

### Start Redis Only (Docker Compose)

When MongoDB is already running locally:

```powershell
docker compose up -d redis
```

### Redis Cache TTLs & Invalidation

Backend starts and serves requests cleanly even if Redis is unavailable (automatic MongoDB fallback).

| Resource | Key Pattern | TTL | Invalidated On |
| --- | --- | ---: | --- |
| Device metadata | `iotguard:device:<id>`, `iotguard:devices:list:*` | `300s` (5 min) | New readings or new prediction for device |
| Dashboard stats | `iotguard:dashboard:stats` | `30s` | New readings or new prediction |
| Predictions | `iotguard:pred:<id>:24h:<window_end>` | `3600s` (1 hr) | Refreshed on new prediction |
| SHAP explanations | `iotguard:shap:<id>:24h:<window_end>` | `3600s` (1 hr) | Refreshed on `/explain` |

### Socket.IO Real-Time Namespace (`/realtime`)

Connect to `ws://localhost:5000/realtime`. Sockets join the `fleet` room by default.

**Client-to-server room events:**
- `device:subscribe` (`{ device_id: "MCH_001" }`) / `device:unsubscribe`
- `fleet:subscribe` / `fleet:unsubscribe`

**Server-to-client events (emitted after successful DB writes, deduplicated & stale-guarded):**
- `sensor:update` — Latest ingested reading (`device_id`, `timestamp`, `vibration`, `temperature`, `pressure`, `status`)
- `prediction:update` — Fresh 24h failure prediction + MC Dropout uncertainty (drops older `window_end`)
- `alert:new` — Newly inserted high-risk alert crossing the ML threshold (emitted once per alert ID)
- `device:status` — Device `status` / `risk_level` transition (suppressed when unchanged)
- `dashboard:update` — Debounced fleet summary statistics broadcast to `fleet`

### High-Rate Sensor Simulator (1,000 readings/min)

Streams continuous realistic readings across all 50 devices via `POST /api/sensors/ingest` without deleting existing data. Timestamps advance forward from each device's latest stored reading, preserving >=24h history for ML predictions.

```powershell
cd backend

# Default: 1,000 readings/min for 15 seconds (with coalesced async /predict/batch)
npm run simulate

# Full 1-minute run (1,000 readings)
node scripts/simulator.js --rate 1000 --duration 60

# Run continuously until Ctrl+C
node scripts/simulator.js --rate 1000 --duration 0

# Raw ingest benchmark without queuing predictions
node scripts/simulator.js --rate 1000 --duration 15 --no-predict
```


