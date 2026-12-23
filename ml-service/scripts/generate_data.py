"""Synthetic IoT sensor data generator for IoTGuard.

Generates time-series readings (vibration, temperature, pressure) for 50 industrial
machines over 30 days (2,000 readings per machine at 21.6-minute intervals).

Modes:
    - realistic (default): Stateful machine lifecycle with per-machine baselines,
      diurnal cycles, gradual pre-failure degradation, failure episodes, maintenance
      recovery periods, ~80/10/10 status distribution, and ~5% missing sensor values.
    - baseline (optional): Simple i.i.d. assignment-style simulation preserved as an
      optional baseline for comparison (no temporal degradation or recovery ramps).

Usage:
    python scripts/generate_data.py
    python scripts/generate_data.py --mode baseline
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import pandas as pd

# Dataset configuration
NUM_DEVICES = 50
READINGS_PER_DEVICE = 2000
START_DATE = "2024-01-01 00:00:00"
INTERVAL_MINUTES = 21.6  # 2000 * 21.6 min = 43,200 min = 30.0 days exact
INTERVAL_SECONDS = int(round(INTERVAL_MINUTES * 60))  # 1296 seconds
MISSING_RATE = 0.05
RANDOM_SEED = 42

BASE_DIR = Path(__file__).resolve().parent.parent
DEFAULT_REALISTIC_OUTPUT = BASE_DIR / "data" / "raw" / "iot_sensors_stream.csv"
DEFAULT_BASELINE_OUTPUT = BASE_DIR / "data" / "raw" / "iot_sensors_baseline.csv"


def build_timestamps() -> pd.DatetimeIndex:
    """Create the 2,000-step timestamp index spaced 21.6 minutes apart."""
    return pd.date_range(
        start=START_DATE,
        periods=READINGS_PER_DEVICE,
        freq=f"{INTERVAL_SECONDS}s",
    )


def _generate_device_lifecycle(
    rng: np.random.Generator,
    n_steps: int,
) -> tuple[np.ndarray, np.ndarray]:
    """Generate status sequence and degradation severity curve in [0, 1].

    Each machine repeats a realistic cycle:
        normal -> gradual degraded ramp -> fail episode -> recovery (labeled normal)

    Durations are calibrated so the aggregate distribution across 50 machines
    lands close to 80% normal, 10% degraded, and 10% fail.

    Returns:
        statuses: string array of shape (n_steps,) with values in {normal, degraded, fail}
        severity: float array of shape (n_steps,) representing latent wear level [0.0, 1.0+]
    """
    statuses = np.full(n_steps, "normal", dtype=object)
    severity = np.zeros(n_steps, dtype=float)

    t = 0
    # Stagger initial operating age so machines don't all fail simultaneously
    first_cycle = True

    while t < n_steps:
        if first_cycle:
            normal_len = int(rng.integers(120, 420))
            first_cycle = False
        else:
            # Mean normal run length ~310 steps (~4.6 days)
            normal_len = int(rng.integers(240, 400))

        degraded_len = int(rng.integers(32, 50))   # ~11.5 - 18 hours pre-failure ramp
        fail_len = int(rng.integers(32, 50))       # ~11.5 - 18 hours failure episode
        recovery_len = int(rng.integers(14, 24))   # ~5 - 8.6 hours post-maintenance cooldown

        # Normal steady operation
        normal_end = min(t + normal_len, n_steps)
        statuses[t:normal_end] = "normal"
        # Mild ambient wear drift before official degradation begins
        if normal_end > t:
            severity[t:normal_end] = np.linspace(0.0, 0.08, normal_end - t)
        t = normal_end
        if t >= n_steps:
            break

        # Gradual degradation phase (smoothly ramps severity from 0.12 to 0.72)
        deg_end = min(t + degraded_len, n_steps)
        statuses[t:deg_end] = "degraded"
        if deg_end > t:
            progress = np.linspace(0.0, 1.0, deg_end - t)
            # Slightly convex acceleration captures accelerating mechanical wear
            ramp = 0.12 + 0.60 * (progress ** 1.35)
            severity[t:deg_end] = ramp
        t = deg_end
        if t >= n_steps:
            break

        # Failure phase (high severity with slight fluctuation around peak)
        fail_end = min(t + fail_len, n_steps)
        statuses[t:fail_end] = "fail"
        if fail_end > t:
            progress = np.linspace(0.0, 1.0, fail_end - t)
            severity[t:fail_end] = 0.80 + 0.25 * np.sin(progress * np.pi)
        t = fail_end
        if t >= n_steps:
            break

        # Post-maintenance recovery phase (labeled normal, exponential decay to baseline)
        rec_end = min(t + recovery_len, n_steps)
        statuses[t:rec_end] = "normal"
        if rec_end > t:
            decay = np.exp(-np.linspace(0.0, 4.0, rec_end - t))
            severity[t:rec_end] = 0.45 * decay
        t = rec_end

    return statuses, severity


def _apply_missing_values(
    df: pd.DataFrame,
    rng: np.random.Generator,
    missing_rate: float,
) -> pd.DataFrame:
    """Inject ~missing_rate NaNs across vibration, temperature, and pressure.

    Combines independent sensor dropouts with brief multi-sensor packet drops
    to mimic realistic industrial telemetry gaps while keeping device_id,
    timestamp, and status intact.
    """
    sensor_cols = ["vibration", "temperature", "pressure"]
    n_rows = len(df)
    mask = np.zeros((n_rows, len(sensor_cols)), dtype=bool)

    # 60% of missingness from independent single-sensor dropouts
    indep_rate = missing_rate * 0.60
    mask |= rng.random((n_rows, len(sensor_cols))) < indep_rate

    # Remaining ~40% from brief simultaneous telemetry outages (1-4 steps)
    target_packet_cells = int(round(n_rows * len(sensor_cols) * missing_rate * 0.40))
    added_cells = 0
    while added_cells < target_packet_cells:
        burst_len = int(rng.integers(1, 5))
        start = int(rng.integers(0, n_rows - burst_len + 1))
        already = mask[start : start + burst_len, :].sum()
        mask[start : start + burst_len, :] = True
        now = mask[start : start + burst_len, :].sum()
        added_cells += int(now - already)

    # Top up or leave close to target (already very close to 5.0%)
    out = df.copy()
    for col_idx, col in enumerate(sensor_cols):
        values = out[col].to_numpy(dtype=float, copy=True)
        values[mask[:, col_idx]] = np.nan
        out[col] = values

    return out


def generate_realistic_dataset(seed: int = RANDOM_SEED) -> pd.DataFrame:
    """Generate the primary realistic IoTGuard dataset."""
    rng = np.random.default_rng(seed)
    timestamps = build_timestamps()
    # Daily cycle (~66.67 readings per day)
    steps = np.arange(READINGS_PER_DEVICE, dtype=float)
    steps_per_day = 24.0 * 60.0 / INTERVAL_MINUTES

    frames: list[pd.DataFrame] = []

    for i in range(1, NUM_DEVICES + 1):
        device_id = f"MCH_{i:03d}"
        statuses, severity = _generate_device_lifecycle(rng, READINGS_PER_DEVICE)

        # Device-specific operating baselines
        vib_base = rng.normal(2.0, 0.18)    # mm/s RMS
        temp_base = rng.normal(65.0, 2.2)   # °C
        pres_base = rng.normal(100.0, 2.0)  # PSI
        phase = rng.uniform(0.0, 2.0 * np.pi)

        # Subtle diurnal load cycle
        diurnal = np.sin(2.0 * np.pi * steps / steps_per_day + phase)

        # Sensor noise scales slightly with degradation severity
        noise_scale = 1.0 + 0.8 * severity

        # Gradual increase in vibration and temperature, decrease in pressure
        vibration = (
            vib_base
            + 0.12 * diurnal
            + 6.2 * severity
            + rng.normal(0.0, 0.25, READINGS_PER_DEVICE) * noise_scale
        )
        temperature = (
            temp_base
            + 1.6 * diurnal
            + 36.0 * severity
            + rng.normal(0.0, 1.5, READINGS_PER_DEVICE) * noise_scale
        )
        pressure = (
            pres_base
            - 0.9 * diurnal
            - 31.0 * severity
            + rng.normal(0.0, 1.4, READINGS_PER_DEVICE) * noise_scale
        )

        # Rare transient spikes during degraded/fail states
        stressed = np.isin(statuses, ["degraded", "fail"])
        spike_mask = stressed & (rng.random(READINGS_PER_DEVICE) < 0.04)
        vibration[spike_mask] += rng.uniform(0.8, 2.2, spike_mask.sum())
        temperature[spike_mask] += rng.uniform(3.0, 8.0, spike_mask.sum())
        pressure[spike_mask] -= rng.uniform(3.0, 7.0, spike_mask.sum())

        # Physical lower bounds
        vibration = np.round(np.clip(vibration, 0.1, None), 4)
        temperature = np.round(np.clip(temperature, 15.0, None), 4)
        pressure = np.round(np.clip(pressure, 10.0, None), 4)

        frames.append(
            pd.DataFrame(
                {
                    "device_id": device_id,
                    "timestamp": timestamps,
                    "vibration": vibration,
                    "temperature": temperature,
                    "pressure": pressure,
                    "status": statuses,
                }
            )
        )

    df = pd.concat(frames, ignore_index=True)
    df = _apply_missing_values(df, rng, MISSING_RATE)
    return df


def generate_baseline_dataset(seed: int = RANDOM_SEED) -> pd.DataFrame:
    """Original assignment-style i.i.d. baseline simulation (optional).

    Samples status independently with probabilities (0.80, 0.10, 0.10) and draws
    stationary Gaussian readings per class without temporal degradation/recovery.
    """
    rng = np.random.default_rng(seed)
    timestamps = build_timestamps()

    class_params = {
        "normal":   {"vib": (2.0, 0.35), "temp": (65.0, 3.0), "pres": (100.0, 2.5)},
        "degraded": {"vib": (4.8, 0.70), "temp": (83.0, 4.0), "pres": (84.0, 3.5)},
        "fail":     {"vib": (8.0, 1.00), "temp": (102.0, 5.0), "pres": (68.0, 4.5)},
    }

    frames: list[pd.DataFrame] = []
    for i in range(1, NUM_DEVICES + 1):
        device_id = f"MCH_{i:03d}"
        statuses = rng.choice(
            ["normal", "degraded", "fail"],
            size=READINGS_PER_DEVICE,
            p=[0.80, 0.10, 0.10],
        )

        vibration = np.empty(READINGS_PER_DEVICE, dtype=float)
        temperature = np.empty(READINGS_PER_DEVICE, dtype=float)
        pressure = np.empty(READINGS_PER_DEVICE, dtype=float)

        for label, params in class_params.items():
            idx = statuses == label
            count = int(idx.sum())
            vibration[idx] = rng.normal(*params["vib"], size=count)
            temperature[idx] = rng.normal(*params["temp"], size=count)
            pressure[idx] = rng.normal(*params["pres"], size=count)

        frames.append(
            pd.DataFrame(
                {
                    "device_id": device_id,
                    "timestamp": timestamps,
                    "vibration": np.round(np.clip(vibration, 0.1, None), 4),
                    "temperature": np.round(np.clip(temperature, 15.0, None), 4),
                    "pressure": np.round(np.clip(pressure, 10.0, None), 4),
                    "status": statuses,
                }
            )
        )

    df = pd.concat(frames, ignore_index=True)
    df = _apply_missing_values(df, rng, MISSING_RATE)
    return df


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Generate synthetic IoTGuard sensor data.")
    parser.add_argument(
        "--mode",
        choices=["realistic", "baseline"],
        default="realistic",
        help="Simulation mode: 'realistic' (default) or 'baseline' (original i.i.d. version).",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=RANDOM_SEED,
        help=f"Random seed (default: {RANDOM_SEED}).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Optional custom output CSV path.",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    if args.mode == "realistic":
        output_path = args.output or DEFAULT_REALISTIC_OUTPUT
        df = generate_realistic_dataset(seed=args.seed)
    else:
        output_path = args.output or DEFAULT_BASELINE_OUTPUT
        df = generate_baseline_dataset(seed=args.seed)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(output_path, index=False)

    print(f"Mode: {args.mode} | Seed: {args.seed}")
    print(f"Saved dataset to: {output_path}")
    print(f"Shape: {df.shape[0]:,} rows x {df.shape[1]} columns")
    print(f"Devices: {df['device_id'].nunique()} | Time span: {df['timestamp'].min()} -> {df['timestamp'].max()}")
    print("\nStatus distribution:")
    dist = df["status"].value_counts(normalize=True).mul(100).round(2)
    counts = df["status"].value_counts()
    for label in ["normal", "degraded", "fail"]:
        print(f"  {label:<10}: {counts.get(label, 0):>6,} ({dist.get(label, 0.0):5.2f}%)")

    sensor_cols = ["vibration", "temperature", "pressure"]
    print("\nMissing values (% of rows):")
    for col in sensor_cols:
        miss = df[col].isna().sum()
        print(f"  {col:<12}: {miss:>6,} ({miss / len(df) * 100:5.2f}%)")


if __name__ == "__main__":
    main()
