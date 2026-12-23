"""Data preprocessing pipeline for IoTGuard failure-prediction LSTM.

Loads raw 21.6-minute telemetry, validates data quality, resamples hourly per device,
splits chronologically (80/20) with strict leakage prevention, imputes missing values
(per-device forward-fill within split + train-fitted KNNImputer), scales features with
a train-fitted StandardScaler, builds overlapping 24-hour sequences targeting new
failures within the next 24 hours, excludes devices currently in failure, and saves
processed arrays, fitted transformers, and sequence metadata to data/processed/.

Usage:
    python scripts/preprocess.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from sklearn.impute import KNNImputer
from sklearn.preprocessing import StandardScaler

BASE_DIR = Path(__file__).resolve().parent.parent
RAW_DATA_PATH = BASE_DIR / "data" / "raw" / "iot_sensors_stream.csv"
PROCESSED_DIR = BASE_DIR / "data" / "processed"

FEATURE_COLS = ["vibration", "temperature", "pressure"]
REQUIRED_COLS = ["device_id", "timestamp", *FEATURE_COLS, "status"]
VALID_STATUSES = {"normal", "degraded", "fail"}
STATUS_SEVERITY = {"normal": 0, "degraded": 1, "fail": 2}
SEVERITY_TO_STATUS = {v: k for k, v in STATUS_SEVERITY.items()}

RESAMPLE_FREQ = "1h"
SEQ_LEN = 24       # 24-hour input lookback window
HORIZON = 24       # predict new failure within next 24 hours
TRAIN_RATIO = 0.80
KNN_NEIGHBORS = 5


def load_and_validate(path: Path) -> pd.DataFrame:
    """Load raw CSV and validate schema, timestamps, duplicates, and sensor values."""
    if not path.exists():
        raise FileNotFoundError(f"Raw dataset not found: {path}")

    df = pd.read_csv(path)

    missing_cols = [c for c in REQUIRED_COLS if c not in df.columns]
    if missing_cols:
        raise ValueError(f"Missing required columns: {missing_cols}")

    df = df[REQUIRED_COLS].copy()
    df["timestamp"] = pd.to_datetime(df["timestamp"], errors="coerce")

    bad_ts = int(df["timestamp"].isna().sum())
    if bad_ts > 0:
        raise ValueError(f"Found {bad_ts} unparseable timestamps.")

    null_meta = int(df[["device_id", "timestamp", "status"]].isna().sum().sum())
    if null_meta > 0:
        raise ValueError(f"Found {null_meta} null values in metadata columns.")

    invalid_statuses = set(df["status"].unique()) - VALID_STATUSES
    if invalid_statuses:
        raise ValueError(f"Found invalid status labels: {invalid_statuses}")

    exact_dups = int(df.duplicated().sum())
    key_dups = int(df.duplicated(subset=["device_id", "timestamp"]).sum())
    if exact_dups > 0 or key_dups > 0:
        raise ValueError(f"Duplicate rows found (exact={exact_dups}, key={key_dups}).")

    # Sensor sanity checks on non-null values
    for col in FEATURE_COLS:
        df[col] = pd.to_numeric(df[col], errors="coerce")
        valid = df[col].dropna()
        if not np.isfinite(valid).all():
            raise ValueError(f"Non-finite values found in {col}.")
        if (valid <= 0).any():
            neg_count = int((valid <= 0).sum())
            raise ValueError(f"Found {neg_count} non-positive values in {col}.")

    df = df.sort_values(["device_id", "timestamp"]).reset_index(drop=True)

    print("=== Raw Data Validation ===")
    print(f"Rows: {len(df):,} | Devices: {df['device_id'].nunique()}")
    print(f"Time range: {df['timestamp'].min()} -> {df['timestamp'].max()}")
    print(f"Duplicates: exact={exact_dups}, (device_id, timestamp)={key_dups}")
    print("Raw missing values:")
    for col in FEATURE_COLS:
        cnt = int(df[col].isna().sum())
        print(f"  {col:<12}: {cnt:>6,} ({cnt / len(df) * 100:5.2f}%)")

    return df


def resample_hourly(df: pd.DataFrame) -> pd.DataFrame:
    """Group by device_id and resample sensor readings and status hourly.

    - Sensors (vibration, temperature, pressure): hourly mean.
    - Status: worst-case severity within each hour (fail > degraded > normal)
      so short failure episodes are never masked by averaging.
    """
    work = df.copy()
    work["severity"] = work["status"].map(STATUS_SEVERITY).astype(int)

    parts: list[pd.DataFrame] = []
    for device_id, group in work.groupby("device_id", sort=True):
        g = group.set_index("timestamp").sort_index()
        sensor_hourly = g[FEATURE_COLS].resample(RESAMPLE_FREQ).mean()
        sev_hourly = g["severity"].resample(RESAMPLE_FREQ).max()

        hourly = sensor_hourly.copy()
        hourly["device_id"] = device_id
        hourly["status"] = sev_hourly.map(SEVERITY_TO_STATUS)
        hourly = hourly.reset_index()

        # Drop empty bins only if status is missing (should not occur for continuous series)
        if hourly["status"].isna().any():
            hourly["status"] = hourly["status"].ffill()
        parts.append(hourly)

    result = pd.concat(parts, ignore_index=True)
    result = result[["device_id", "timestamp", *FEATURE_COLS, "status"]]
    result = result.sort_values(["device_id", "timestamp"]).reset_index(drop=True)

    print("\n=== Hourly Resampling ===")
    counts = result.groupby("device_id").size()
    print(
        f"Hourly rows: {len(result):,} | Devices: {result['device_id'].nunique()} "
        f"| Hours/device: min={counts.min()}, max={counts.max()}"
    )
    print("Missing values after hourly aggregation:")
    for col in FEATURE_COLS:
        cnt = int(result[col].isna().sum())
        print(f"  {col:<12}: {cnt:>6,} ({cnt / len(result) * 100:5.2f}%)")

    return result


def chronological_split(df: pd.DataFrame, train_ratio: float) -> tuple[pd.DataFrame, pd.DataFrame, pd.Timestamp, pd.Timestamp]:
    """Split all devices chronologically at a single global cutoff timestamp."""
    unique_ts = np.sort(df["timestamp"].unique())
    split_idx = int(np.floor(len(unique_ts) * train_ratio))
    train_end = pd.Timestamp(unique_ts[split_idx - 1])
    test_start = pd.Timestamp(unique_ts[split_idx])

    train_df = df[df["timestamp"] <= train_end].copy().reset_index(drop=True)
    test_df = df[df["timestamp"] >= test_start].copy().reset_index(drop=True)

    # Guard against any timestamp overlap
    assert train_df["timestamp"].max() < test_df["timestamp"].min(), "Chronological overlap detected!"

    print("\n=== Chronological 80/20 Split ===")
    print(f"Train: {train_df['timestamp'].min()} -> {train_end} ({split_idx} hrs/device, {len(train_df):,} rows)")
    print(f"Test : {test_start} -> {test_df['timestamp'].max()} ({len(unique_ts) - split_idx} hrs/device, {len(test_df):,} rows)")

    return train_df, test_df, train_end, test_start


def _forward_fill_per_device(df: pd.DataFrame) -> pd.DataFrame:
    """Apply causal forward-fill inside each device (never back-fill from future)."""
    out = df.sort_values(["device_id", "timestamp"]).copy()
    out[FEATURE_COLS] = out.groupby("device_id", sort=False)[FEATURE_COLS].ffill()
    return out


def impute_and_scale(
    train_df: pd.DataFrame,
    test_df: pd.DataFrame,
) -> tuple[pd.DataFrame, pd.DataFrame, KNNImputer, StandardScaler]:
    """Forward-fill per device within each split, then fit KNNImputer & StandardScaler on train only."""
    # Step 1: Causal forward-fill independently inside train and test
    train_ff = _forward_fill_per_device(train_df)
    test_ff = _forward_fill_per_device(test_df)

    print("\n=== Missing Value Check (After Causal Forward-Fill) ===")
    for name, part in (("Train", train_ff), ("Test", test_ff)):
        miss = {col: int(part[col].isna().sum()) for col in FEATURE_COLS}
        print(f"  {name:<5}: {miss}")

    # Step 2: Fit KNNImputer ONLY on training sensor features (status never included)
    imputer = KNNImputer(n_neighbors=KNN_NEIGHBORS)
    train_imputed_arr = imputer.fit_transform(train_ff[FEATURE_COLS].to_numpy(dtype=np.float64))
    test_imputed_arr = imputer.transform(test_ff[FEATURE_COLS].to_numpy(dtype=np.float64))

    train_out = train_ff.copy()
    test_out = test_ff.copy()
    train_out[FEATURE_COLS] = train_imputed_arr
    test_out[FEATURE_COLS] = test_imputed_arr

    print("\n=== Missing Value Check (After Train-Fitted KNN Imputation) ===")
    train_rem = int(train_out[FEATURE_COLS].isna().sum().sum())
    test_rem = int(test_out[FEATURE_COLS].isna().sum().sum())
    print(f"  Train remaining NaNs: {train_rem}")
    print(f"  Test  remaining NaNs: {test_rem}")
    assert train_rem == 0 and test_rem == 0, "NaNs remain after KNN imputation!"

    # Step 3: Fit StandardScaler ONLY on imputed training features
    scaler = StandardScaler()
    train_out[FEATURE_COLS] = scaler.fit_transform(train_out[FEATURE_COLS].to_numpy(dtype=np.float64))
    test_out[FEATURE_COLS] = scaler.transform(test_out[FEATURE_COLS].to_numpy(dtype=np.float64))

    return train_out, test_out, imputer, scaler


def build_sequences(
    df: pd.DataFrame,
    seq_len: int = SEQ_LEN,
    horizon: int = HORIZON,
) -> tuple[np.ndarray, np.ndarray, pd.DataFrame, int]:
    """Create overlapping 24-hour sequences strictly within one split & per device.

    For each prediction anchor hour t:
      - Input window : [t - seq_len + 1, ..., t] (FEATURE_COLS only; never status)
      - Target horizon: [t + 1, ..., t + horizon]
      - Excluded if status[t] == 'fail' (device currently in failure).
      - Label y = 1 if a new failure onset (non-fail -> fail) occurs in [t + 1, t + horizon],
        else 0.

    Returns:
        X: float32 array of shape (N, seq_len, len(FEATURE_COLS))
        y: int64 array of shape (N,)
        meta: DataFrame preserving device_id, window_start, timestamp (anchor), horizon_end, label
        excluded_in_failure: count of anchor windows skipped because status[t] == 'fail'
    """
    sequences: list[np.ndarray] = []
    labels: list[int] = []
    meta_rows: list[dict] = []
    excluded_in_failure = 0

    for device_id, group in df.groupby("device_id", sort=True):
        g = group.sort_values("timestamp").reset_index(drop=True)
        n = len(g)
        if n < seq_len + horizon:
            continue

        # Strictly numeric sensor matrix; 'status' is used ONLY for labels/exclusion
        features = g[FEATURE_COLS].to_numpy(dtype=np.float32)
        timestamps = g["timestamp"].to_numpy()
        is_fail = (g["status"].to_numpy() == "fail")

        # Verify contiguous 1-hour spacing per device inside split
        ts_diffs = np.diff(timestamps).astype("timedelta64[s]").astype(np.int64)
        if not np.all(ts_diffs == 3600):
            raise ValueError(f"Non-contiguous hourly timestamps for device {device_id}.")

        # New failure onset indicator: True when transitioning from non-fail -> fail
        fail_onset = np.zeros(n, dtype=bool)
        fail_onset[1:] = is_fail[1:] & (~is_fail[:-1])

        # Anchor t covers input [t - seq_len + 1 .. t] and target [t + 1 .. t + horizon]
        for t in range(seq_len - 1, n - horizon):
            if is_fail[t]:
                excluded_in_failure += 1
                continue

            window = features[t - seq_len + 1 : t + 1]
            # New failure occurring within next 24 hours
            target = int(np.any(fail_onset[t + 1 : t + horizon + 1]))

            sequences.append(window)
            labels.append(target)
            meta_rows.append(
                {
                    "device_id": device_id,
                    "window_start": pd.Timestamp(timestamps[t - seq_len + 1]),
                    "timestamp": pd.Timestamp(timestamps[t]),
                    "horizon_end": pd.Timestamp(timestamps[t + horizon]),
                    "label": target,
                }
            )

    X = np.asarray(sequences, dtype=np.float32)
    y = np.asarray(labels, dtype=np.int64)
    meta = pd.DataFrame(meta_rows)
    return X, y, meta, excluded_in_failure


def _print_class_distribution(name: str, y: np.ndarray, excluded: int) -> None:
    total = len(y)
    pos = int((y == 1).sum())
    neg = int((y == 0).sum())
    print(f"  {name:<5}: total={total:>6,} | class 0={neg:>6,} ({neg / total * 100:5.2f}%) "
          f"| class 1={pos:>6,} ({pos / total * 100:5.2f}%) | excluded(in_fail)={excluded:>4,}")


def main() -> int:
    df_raw = load_and_validate(RAW_DATA_PATH)
    df_hourly = resample_hourly(df_raw)

    train_raw, test_raw, train_end, test_start = chronological_split(df_hourly, TRAIN_RATIO)
    train_proc, test_proc, imputer, scaler = impute_and_scale(train_raw, test_raw)

    X_train, y_train, meta_train, excl_train = build_sequences(train_proc, SEQ_LEN, HORIZON)
    X_test, y_test, meta_test, excl_test = build_sequences(test_proc, SEQ_LEN, HORIZON)

    # Final leakage & integrity assertions
    assert "status" not in FEATURE_COLS, "status must never be an input feature!"
    assert X_train.shape[1:] == (SEQ_LEN, len(FEATURE_COLS))
    assert X_test.shape[1:] == (SEQ_LEN, len(FEATURE_COLS))
    assert np.isfinite(X_train).all() and np.isfinite(X_test).all(), "Non-finite values in output arrays!"
    assert meta_train["horizon_end"].max() <= train_end, "Train target horizon leaked into test!"
    assert meta_test["window_start"].min() >= test_start, "Test input window leaked from train!"

    print("\n=== Sequence Shapes ===")
    print(f"  X_train: {X_train.shape} ({X_train.dtype}) | y_train: {y_train.shape} ({y_train.dtype})")
    print(f"  X_test : {X_test.shape} ({X_test.dtype}) | y_test : {y_test.shape} ({y_test.dtype})")

    print("\n=== Class Distribution (1 = New Failure in Next 24h) ===")
    _print_class_distribution("Train", y_train, excl_train)
    _print_class_distribution("Test", y_test, excl_test)

    print("\n=== Leakage Prevention Checks ===")
    print(f"  Feature columns         : {FEATURE_COLS} ('status' excluded)")
    print(f"  Train max horizon_end   : {meta_train['horizon_end'].max()} (<= {train_end})")
    print(f"  Test  min window_start  : {meta_test['window_start'].min()} (>= {test_start})")
    print(f"  Imputer & scaler fitted : train split only")
    print(f"  NaNs / Infs in outputs  : 0")

    # Save artifacts
    PROCESSED_DIR.mkdir(parents=True, exist_ok=True)
    np.save(PROCESSED_DIR / "X_train.npy", X_train)
    np.save(PROCESSED_DIR / "X_test.npy", X_test)
    np.save(PROCESSED_DIR / "y_train.npy", y_train)
    np.save(PROCESSED_DIR / "y_test.npy", y_test)
    joblib.dump(imputer, PROCESSED_DIR / "imputer.pkl")
    joblib.dump(scaler, PROCESSED_DIR / "scaler.pkl")
    meta_train.to_csv(PROCESSED_DIR / "train_metadata.csv", index=False)
    meta_test.to_csv(PROCESSED_DIR / "test_metadata.csv", index=False)

    summary = {
        "source_csv": str(RAW_DATA_PATH.relative_to(BASE_DIR)),
        "feature_cols": FEATURE_COLS,
        "resample_freq": RESAMPLE_FREQ,
        "seq_len_hours": SEQ_LEN,
        "horizon_hours": HORIZON,
        "train_ratio": TRAIN_RATIO,
        "knn_neighbors": KNN_NEIGHBORS,
        "train_end_time": str(train_end),
        "test_start_time": str(test_start),
        "X_train_shape": list(X_train.shape),
        "X_test_shape": list(X_test.shape),
        "y_train_positive": int((y_train == 1).sum()),
        "y_train_negative": int((y_train == 0).sum()),
        "y_train_excluded_in_failure": excl_train,
        "y_test_positive": int((y_test == 1).sum()),
        "y_test_negative": int((y_test == 0).sum()),
        "y_test_excluded_in_failure": excl_test,
    }
    (PROCESSED_DIR / "metadata.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")

    print(f"\nSaved processed artifacts to: {PROCESSED_DIR}")
    for fname in [
        "X_train.npy",
        "X_test.npy",
        "y_train.npy",
        "y_test.npy",
        "imputer.pkl",
        "scaler.pkl",
        "train_metadata.csv",
        "test_metadata.csv",
        "metadata.json",
    ]:
        fpath = PROCESSED_DIR / fname
        size_kb = fpath.stat().st_size / 1024.0
        print(f"  {fname:<22} ({size_kb:,.1f} KB)")

    return 0


if __name__ == "__main__":
    sys.exit(main())
