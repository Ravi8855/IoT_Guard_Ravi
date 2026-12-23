"""Dataset quality validation and visualization script for IoTGuard.

Validates data/raw/iot_sensors_stream.csv against schema, cadence, duplicate,
missingness, status distribution, and physical-trend expectations, then saves
Matplotlib charts to reports/figures/.

Usage:
    python scripts/validate_data.py
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")  # Non-interactive backend for script execution
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

BASE_DIR = Path(__file__).resolve().parent.parent
DEFAULT_INPUT = BASE_DIR / "data" / "raw" / "iot_sensors_stream.csv"
DEFAULT_PLOTS_DIR = BASE_DIR / "reports" / "figures"

EXPECTED_COLUMNS = ["device_id", "timestamp", "vibration", "temperature", "pressure", "status"]
SENSOR_COLS = ["vibration", "temperature", "pressure"]
STATUS_ORDER = ["normal", "degraded", "fail"]
STATUS_COLORS = {"normal": "#22c55e", "degraded": "#f59e0b", "fail": "#ef4444"}
EXPECTED_DEVICES = 50
EXPECTED_PER_DEVICE = 2000
EXPECTED_INTERVAL_SECONDS = 1296  # 21.6 minutes


def _check(name: str, passed: bool, detail: str, results: list[tuple[str, bool, str]]) -> None:
    results.append((name, passed, detail))
    tag = "PASS" if passed else "FAIL"
    print(f"  [{tag}] {name}: {detail}")


def _find_failure_onsets(df: pd.DataFrame) -> list[tuple[str, int]]:
    """Return (device_id, row_index_within_device) for transitions into 'fail'."""
    onsets: list[tuple[str, int]] = []
    for dev_id, group in df.groupby("device_id", sort=True):
        statuses = group["status"].to_numpy()
        for idx in range(1, len(statuses)):
            if statuses[idx] == "fail" and statuses[idx - 1] != "fail":
                onsets.append((dev_id, idx))
    return onsets


def generate_charts(df: pd.DataFrame, plots_dir: Path) -> list[Path]:
    """Generate sensor trend, status distribution, and degradation profile charts."""
    plots_dir.mkdir(parents=True, exist_ok=True)
    saved: list[Path] = []

    plt.rcParams.update(
        {
            "figure.facecolor": "#ffffff",
            "axes.facecolor": "#f8fafc",
            "axes.grid": True,
            "grid.alpha": 0.35,
            "grid.linestyle": "--",
            "font.size": 9,
        }
    )

    # 1. Single-machine 30-day sensor trend chart with shaded degraded/fail windows
    sample_id = "MCH_001" if "MCH_001" in df["device_id"].values else df["device_id"].iloc[0]
    dev = df[df["device_id"] == sample_id].sort_values("timestamp").reset_index(drop=True)

    fig, axes = plt.subplots(3, 1, figsize=(13, 8), sharex=True)
    sensor_meta = [
        ("vibration", "Vibration (mm/s RMS)", "#2563eb"),
        ("temperature", "Temperature (°C)", "#ea580c"),
        ("pressure", "Pressure (bar)", "#0d9488"),
    ]

    # Identify contiguous degraded / fail spans once for shading
    spans: list[tuple[pd.Timestamp, pd.Timestamp, str]] = []
    statuses = dev["status"].to_numpy()
    ts = dev["timestamp"].to_numpy()
    start = 0
    for i in range(1, len(statuses) + 1):
        if i == len(statuses) or statuses[i] != statuses[start]:
            if statuses[start] in ("degraded", "fail"):
                spans.append((ts[start], ts[i - 1], statuses[start]))
            start = i

    for ax, (col, label, color) in zip(axes, sensor_meta):
        ax.plot(dev["timestamp"], dev[col], color=color, linewidth=0.9, label=col.capitalize())
        for s_ts, e_ts, st in spans:
            ax.axvspan(s_ts, e_ts, color=STATUS_COLORS[st], alpha=0.18, linewidth=0)
        ax.set_ylabel(label, fontweight="bold")
        ax.spines["top"].set_visible(False)
        ax.spines["right"].set_visible(False)

    # Shared legend for status shading
    from matplotlib.patches import Patch

    legend_handles = [
        Patch(facecolor=STATUS_COLORS["degraded"], alpha=0.35, label="Degraded period"),
        Patch(facecolor=STATUS_COLORS["fail"], alpha=0.35, label="Failure episode"),
    ]
    axes[0].legend(handles=legend_handles, loc="upper right", ncol=2, frameon=True)
    axes[0].set_title(
        f"IoTGuard Sensor Trends — {sample_id} (30 Days, 21.6-min Interval, Missing Gaps Shown)",
        fontsize=12,
        fontweight="bold",
        pad=10,
    )
    axes[-1].set_xlabel("Timestamp", fontweight="bold")
    fig.autofmt_xdate()
    fig.tight_layout()

    trend_path = plots_dir / "sensor_trends.png"
    fig.savefig(trend_path, dpi=150)
    plt.close(fig)
    saved.append(trend_path)

    # 2. Status distribution & mean sensor levels by status
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12, 4.8))

    counts = df["status"].value_counts().reindex(STATUS_ORDER, fill_value=0)
    pcts = counts / len(df) * 100.0
    targets = [80.0, 10.0, 10.0]

    x = np.arange(len(STATUS_ORDER))
    bars = ax1.bar(
        x,
        pcts.values,
        width=0.58,
        color=[STATUS_COLORS[s] for s in STATUS_ORDER],
        edgecolor="#1e293b",
        linewidth=0.6,
        label="Actual (%)",
    )
    ax1.scatter(x, targets, color="#0f172a", zorder=5, s=45, marker="D", label="Target (%)")

    for bar, cnt, pct in zip(bars, counts.values, pcts.values):
        ax1.text(
            bar.get_x() + bar.get_width() / 2,
            bar.get_height() + 1.8,
            f"{pct:.2f}%\n({cnt:,})",
            ha="center",
            va="bottom",
            fontsize=8.5,
            fontweight="bold",
        )

    ax1.set_xticks(x)
    ax1.set_xticklabels([s.capitalize() for s in STATUS_ORDER], fontweight="bold")
    ax1.set_ylim(0, 96)
    ax1.set_ylabel("Share of Readings (%)", fontweight="bold")
    ax1.set_title("Status Distribution vs Target (80 / 10 / 10)", fontweight="bold")
    ax1.legend(loc="upper right", frameon=True)
    ax1.spines["top"].set_visible(False)
    ax1.spines["right"].set_visible(False)

    # Right panel: Normalized sensor means by status (showing opposing pressure trend)
    means = df.groupby("status")[SENSOR_COLS].mean().reindex(STATUS_ORDER)
    width = 0.25
    sensor_colors = ["#2563eb", "#ea580c", "#0d9488"]
    for idx, (col, color) in enumerate(zip(SENSOR_COLS, sensor_colors)):
        series = means[col]
        norm = (series - df[col].mean()) / df[col].std()
        ax2.bar(
            x + (idx - 1) * width,
            norm.values,
            width=width,
            color=color,
            edgecolor="#1e293b",
            linewidth=0.4,
            label=col.capitalize(),
        )

    ax2.axhline(0, color="#334155", linewidth=0.8)
    ax2.set_xticks(x)
    ax2.set_xticklabels([s.capitalize() for s in STATUS_ORDER], fontweight="bold")
    ax2.set_ylabel("Mean Z-Score (vs Overall Mean)", fontweight="bold")
    ax2.set_title("Mean Sensor Shift by Status", fontweight="bold")
    ax2.legend(loc="upper left", frameon=True)
    ax2.spines["top"].set_visible(False)
    ax2.spines["right"].set_visible(False)

    fig.tight_layout()
    status_path = plots_dir / "status_distribution.png"
    fig.savefig(status_path, dpi=150)
    plt.close(fig)
    saved.append(status_path)

    # 3. Aligned degradation & recovery profile around failure onset
    pre_window, post_window = 60, 75
    offsets = np.arange(-pre_window, post_window + 1)
    aligned = {col: [] for col in SENSOR_COLS}

    for dev_id, group in df.groupby("device_id", sort=True):
        group = group.sort_values("timestamp").reset_index(drop=True)
        st = group["status"].to_numpy()
        for idx in range(pre_window, len(st) - post_window):
            if st[idx] == "fail" and st[idx - 1] != "fail":
                for col in SENSOR_COLS:
                    aligned[col].append(group[col].to_numpy()[idx - pre_window : idx + post_window + 1])

    if aligned["vibration"]:
        fig, axes = plt.subplots(3, 1, figsize=(11, 7.5), sharex=True)
        for ax, (col, label, color) in zip(axes, sensor_meta):
            mat = np.vstack(aligned[col])
            med = np.nanmedian(mat, axis=0)
            q25 = np.nanpercentile(mat, 25, axis=0)
            q75 = np.nanpercentile(mat, 75, axis=0)
            ax.plot(offsets, med, color=color, linewidth=1.8, label="Median")
            ax.fill_between(offsets, q25, q75, color=color, alpha=0.2, label="IQR (25-75%)")
            ax.axvline(0, color=STATUS_COLORS["fail"], linestyle="--", linewidth=1.2, label="Failure onset (t=0)")
            ax.set_ylabel(label, fontweight="bold")
            ax.spines["top"].set_visible(False)
            ax.spines["right"].set_visible(False)

        n_events = len(aligned["vibration"])
        axes[0].legend(loc="upper left", ncol=3, frameon=True)
        axes[0].set_title(
            f"Average Degradation & Recovery Profile Around Failure Onset (n = {n_events} episodes)",
            fontsize=11.5,
            fontweight="bold",
            pad=10,
        )
        axes[-1].set_xlabel("Readings Relative to Failure Onset (1 step = 21.6 min)", fontweight="bold")
        fig.tight_layout()

        prof_path = plots_dir / "degradation_profile.png"
        fig.savefig(prof_path, dpi=150)
        plt.close(fig)
        saved.append(prof_path)

    return saved


def validate(input_path: Path, plots_dir: Path, skip_plots: bool = False) -> int:
    if not input_path.exists():
        print(f"ERROR: Dataset not found at {input_path}")
        return 1

    print(f"Loading dataset: {input_path}")
    df = pd.read_csv(input_path)
    df["timestamp"] = pd.to_datetime(df["timestamp"], errors="coerce")

    results: list[tuple[str, bool, str]] = []
    print("\n=== Quality Checks ===")

    # Schema & shape
    _check(
        "Columns match schema",
        list(df.columns) == EXPECTED_COLUMNS,
        f"found {list(df.columns)}",
        results,
    )
    _check(
        "Total row count",
        len(df) == EXPECTED_DEVICES * EXPECTED_PER_DEVICE,
        f"{len(df):,} rows (expected {EXPECTED_DEVICES * EXPECTED_PER_DEVICE:,})",
        results,
    )
    _check(
        "Device count",
        df["device_id"].nunique() == EXPECTED_DEVICES,
        f"{df['device_id'].nunique()} unique devices (expected {EXPECTED_DEVICES})",
        results,
    )

    counts_per_dev = df.groupby("device_id").size()
    _check(
        "Readings per device",
        bool((counts_per_dev == EXPECTED_PER_DEVICE).all()),
        f"min={counts_per_dev.min()}, max={counts_per_dev.max()}",
        results,
    )

    # Timestamps & interval check
    bad_ts = int(df["timestamp"].isna().sum())
    diffs = (
        df.sort_values(["device_id", "timestamp"])
        .groupby("device_id")["timestamp"]
        .diff()
        .dropna()
        .dt.total_seconds()
    )
    interval_ok = bad_ts == 0 and bool((diffs == EXPECTED_INTERVAL_SECONDS).all())
    _check(
        "Timestamp interval (21.6 min)",
        interval_ok,
        f"invalid_ts={bad_ts}, unique_deltas_sec={sorted(diffs.unique().tolist())[:5]}",
        results,
    )

    # Duplicates
    exact_dups = int(df.duplicated().sum())
    key_dups = int(df.duplicated(subset=["device_id", "timestamp"]).sum())
    _check(
        "No duplicate rows",
        exact_dups == 0 and key_dups == 0,
        f"exact={exact_dups}, (device_id, timestamp)={key_dups}",
        results,
    )

    # Missing values
    id_missing = int(df[["device_id", "timestamp", "status"]].isna().sum().sum())
    _check(
        "Metadata non-null",
        id_missing == 0,
        f"{id_missing} missing in device_id/timestamp/status",
        results,
    )
    sensor_missing_rate = float(df[SENSOR_COLS].isna().mean().mean())
    _check(
        "Sensor missing rate (~5%)",
        0.04 <= sensor_missing_rate <= 0.06,
        f"{sensor_missing_rate * 100:.2f}% across {SENSOR_COLS}",
        results,
    )

    # Status labels & distribution
    valid_labels = set(df["status"].unique()).issubset(set(STATUS_ORDER))
    pct = df["status"].value_counts(normalize=True) * 100.0
    n_pct, d_pct, f_pct = pct.get("normal", 0.0), pct.get("degraded", 0.0), pct.get("fail", 0.0)
    dist_ok = (
        valid_labels
        and 75.0 <= n_pct <= 85.0
        and 7.0 <= d_pct <= 13.0
        and 7.0 <= f_pct <= 13.0
    )
    _check(
        "Status distribution (~80/10/10)",
        dist_ok,
        f"normal={n_pct:.2f}%, degraded={d_pct:.2f}%, fail={f_pct:.2f}%",
        results,
    )

    # Physical bounds & directional relationship
    vib_pos = bool((df["vibration"].dropna() > 0).all())
    temp_ok = bool((df["temperature"].dropna() > 0).all())
    pres_pos = bool((df["pressure"].dropna() > 0).all())
    _check(
        "Positive physical values",
        vib_pos and temp_ok and pres_pos,
        f"vib>0:{vib_pos}, temp>0:{temp_ok}, pres>0:{pres_pos}",
        results,
    )

    means = df.groupby("status")[SENSOR_COLS].mean().reindex(STATUS_ORDER)
    trend_ok = (
        means.loc["normal", "vibration"] < means.loc["degraded", "vibration"] < means.loc["fail", "vibration"]
        and means.loc["normal", "temperature"] < means.loc["degraded", "temperature"] < means.loc["fail", "temperature"]
        and means.loc["normal", "pressure"] > means.loc["degraded", "pressure"] > means.loc["fail", "pressure"]
    )
    _check(
        "Physical failure trend direction",
        bool(trend_ok),
        "vibration & temp rise (normal < degraded < fail); pressure drops (normal > degraded > fail)",
        results,
    )

    # Recovery transitions check
    fail_onsets = _find_failure_onsets(df)
    recoveries = 0
    for _, grp in df.groupby("device_id", sort=True):
        st = grp.sort_values("timestamp")["status"].to_numpy()
        recoveries += int(np.sum((st[:-1] == "fail") & (st[1:] == "normal")))
    _check(
        "Failure & recovery episodes present",
        len(fail_onsets) > 0 and recoveries > 0,
        f"failure_onsets={len(fail_onsets)}, recoveries={recoveries}",
        results,
    )

    # Summary tables
    print("\n=== Dataset Summary ===")
    print(f"Rows: {len(df):,} | Columns: {df.shape[1]} | Time range: {df['timestamp'].min()} -> {df['timestamp'].max()}")
    span_days = (df["timestamp"].max() - df["timestamp"].min()).total_seconds() / 86400.0
    print(f"Span: {span_days:.2f} days (first to last timestamp; 2,000 x 21.6 min = 30.00 days)")

    print("\nMissing readings by column:")
    for col in EXPECTED_COLUMNS:
        miss = int(df[col].isna().sum())
        print(f"  {col:<12}: {miss:>6,} ({miss / len(df) * 100:5.2f}%)")

    print("\nStatus counts:")
    for label in STATUS_ORDER:
        cnt = int((df["status"] == label).sum())
        print(f"  {label:<10}: {cnt:>6,} ({cnt / len(df) * 100:5.2f}%)")

    print("\nOverall sensor statistics:")
    print(df[SENSOR_COLS].describe().round(3).to_string())

    print("\nMean sensor readings by status:")
    print(means.round(3).to_string())

    if not skip_plots:
        saved = generate_charts(df, plots_dir)
        print("\n=== Charts Generated ===")
        for p in saved:
            print(f"  {p}")

    failed = [r for r in results if not r[1]]
    print(f"\nValidation result: {len(results) - len(failed)}/{len(results)} checks passed.")
    return 0 if not failed else 1


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Validate synthetic IoTGuard sensor dataset.")
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT, help="CSV file to validate.")
    parser.add_argument("--plots-dir", type=Path, default=DEFAULT_PLOTS_DIR, help="Output folder for charts.")
    parser.add_argument("--no-plots", action="store_true", help="Skip chart generation.")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    sys.exit(validate(args.input, args.plots_dir, skip_plots=args.no_plots))


if __name__ == "__main__":
    main()
