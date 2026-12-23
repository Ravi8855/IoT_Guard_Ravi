FROM python:3.11-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    TF_CPP_MIN_LOG_LEVEL=2 \
    TF_ENABLE_ONEDNN_OPTS=0 \
    PORT=8000

# Minimal system libs required by TensorFlow/Matplotlib wheels
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt ./
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY models ./models
COPY reports/model_metrics.json ./reports/model_metrics.json
COPY data/processed/X_train.npy ./data/processed/X_train.npy
COPY data/processed/y_train.npy ./data/processed/y_train.npy
COPY data/processed/train_metadata.csv ./data/processed/train_metadata.csv
COPY data/processed/scaler.pkl ./data/processed/scaler.pkl

EXPOSE 8000

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
