#!/usr/bin/env python3
"""
Turns an Engine Simulator loop bank into a LibreCorsa sound bank (`manifest.json` + mono Ogg Vorbis loops and
one-shots, the format `lc26-audio.ts` plays).

The loops come from engine-sim-unity-audio (https://github.com/Vangardo/engine-sim-unity-audio), which holds Engine
Simulator on its dynamometer at each rpm and throttle and writes a seamless whole-cycle loop:

  <bank>/rpm_####/load_###.wav     48 kHz mono, one per rpm row and load column

The full-load column becomes the `on` layer and the closed-throttle column the `off` (overrun) layer. Engine Simulator
records the exhaust outside the car, which is the `ext` view as it is; the `int` view is the same loop through the
cabin's transfer function (bulkhead and tunnel modes, the bonnet air box, the cabin's high-frequency loss), applied
circularly so each loop still closes on itself. The loops are levelled on fixed loudness ramps (`ON_RMS`, `OFF_RMS`)
that keep engine-sim's own on/off gap, so render the bank with the leveler off (the macOS patch in
`engine-sim/runtime-patches/` makes `levelerMaxGain`/`levelerMinGain` reach it) at `ENGINE_AUDIO_SYNTH_VOLUME=0.0015`.
The gear whine and final drive come from `synth_lc_gt3_bank.py`'s transaxle model, and the limiter is a 25 Hz stutter
of the top interior loop.

With `--drive` the up-shift one-shots are cut from a DriveRecorder `--hold` take of the drive trace (the ignition cut
simulated by Engine Simulator itself), one per gear change and view, each over our own synthesised dog-ring clack; the
down-shift one-shots carry no engine (the loops play the blip at the physics' revs), only that clack as the clutch
comes home and, on half of them, a short crackle of exhaust pops. The manifest's shift is `throttleCut` (the player
shuts the throttle through the cut, lifts it by the blip and plays the one-shots as they are: no dip of its own).
Without it the shift, backfire and pop one-shots are `synth_lc_gt3_bank.py`'s shapes.

With `--idle-take` the overrun layer's row at the physics' idle (`--idle-rpm`, 2047) is a long loop of a free-running
idle (DriveRecorder `--free-idle`) instead of the dynamometer's held one: the engine hunts about its idle and no two
combustions burn alike, where the held loop repeats one steady note.

Usage:
  uv run --python 3.14 --no-project --with numpy --with scipy \
    python3 -P scripts/audio/import_engine_sim_bank.py <GeneratedBanks/lc-gt3> [--out public/cars/lc-gt3/audio]
    [--ffmpeg ffmpeg] [--limiter-rpm 8000] [--preview <dir>] [--drive <Drives/hold.wav> [--cut-s 0.07]]
    [--loop-seconds 2.6] [--idle-take <Drives/free-idle.wav> [--idle-rpm 2047]]
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import math
import os
import re
import subprocess
import wave
from pathlib import Path

import numpy as np
from scipy import signal

HERE = Path(__file__).resolve().parent


def _load(name: str):
    spec = importlib.util.spec_from_file_location(name, HERE / f"{name}.py")
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


F1 = _load("synth_f1_2025_bank")
LC = _load("synth_lc_gt3_bank")
RATE = F1.RATE
rms = F1.rms

ON_RMS = (0.150, 0.215)
# The overrun (and idle) loops sit 5.5 dB under full load at idle and 4.4 dB at the top: Engine Simulator puts them
# 12-19 dB under, the AMG GT3's recorded bank 9 dB at idle and level at the top
OFF_RMS = (0.080, 0.130)

# The control unit's shift: the physics' 70 ms ignition cut on an up-shift with the throttle open (AmgGt3Config.ts,
# which the LC-GT3 shares), and on a down-shift the blip as the loops hear it: half open over 40 ms (a drive-by-wire
# throttle's slew), held to 90 ms and shut by 130 ms, inside the published 80-250 ms blips of 20-70 % opening. The
# physics' own blip (73 % in 10 ms) sets the revs; this one only sets how much of the on-load layer plays over them
SHIFT = {
    "style": "sequential",
    "cutS": 0.07,
    "throttleCut": True,
    "blip": {"level": 0.5, "riseS": 0.04, "holdS": 0.09, "endS": 0.13},
}


def read_wav(path: Path) -> np.ndarray:
    with wave.open(str(path), "rb") as w:
        sr, ch, sw, n = w.getframerate(), w.getnchannels(), w.getsampwidth(), w.getnframes()
        raw = w.readframes(n)
    if sw == 2:
        x = np.frombuffer(raw, "<i2").astype(np.float64) / 32768.0
    elif sw == 4:
        x = np.frombuffer(raw, "<i4").astype(np.float64) / 2147483648.0
    else:
        raise SystemExit(f"{path}: {sw * 8}-bit WAV is not supported")
    if ch > 1:
        x = x.reshape(-1, ch).mean(axis=1)
    if sr != RATE:
        # Resample the whole loop as one period so it still closes
        x = signal.resample(x, int(round(len(x) * RATE / sr)))
    return x


def loop_points(bank: Path) -> dict[int, dict[float, Path]]:
    """rpm → load (0..1) → loop file, from the folder names (and the bank JSON's measured rpm where it gives one)"""
    measured: dict[str, float] = {}
    meta = bank / "EngineAudioBank.json"
    if meta.exists():
        def walk(node):
            if isinstance(node, dict):
                path = next((node[k] for k in ("path", "file", "asset", "wav") if isinstance(node.get(k), str)), None)
                rpm = next((node[k] for k in ("measuredRpm", "rpm", "targetRpm") if isinstance(node.get(k), (int, float))), None)
                if path and rpm and path.endswith(".wav"):
                    measured[path.replace("\\", "/")] = float(rpm)
                for v in node.values():
                    walk(v)
            elif isinstance(node, list):
                for v in node:
                    walk(v)

        walk(json.loads(meta.read_text()))
    points: dict[int, dict[float, Path]] = {}
    for wav in sorted(bank.glob("rpm_*/load_*.wav")):
        m_rpm = re.match(r"rpm_(\d+)", wav.parent.name)
        m_load = re.match(r"load_(\d+)", wav.stem)
        if not (m_rpm and m_load):
            continue
        rel = f"{wav.parent.name}/{wav.name}"
        rpm = int(round(measured.get(rel, float(m_rpm.group(1)))))
        load = int(m_load.group(1)) / (100.0 if len(m_load.group(1)) <= 3 else 1000.0)
        points.setdefault(rpm, {})[load] = wav
    return points


def cabin(x: np.ndarray, rpm_norm: float, on: bool) -> np.ndarray:
    # Opened up on 8 Dec 2026: the old shell (a 1.5 kHz corner on the closed throttle, the upper modes at 0.4-0.8 over a
    # 0.35 floor) tilted the cockpit 39 dB down at 4 kHz against 125 Hz, which left the idle a hum 40 dB under the AMG
    # and M6 cockpits above 1 kHz. Now the tilt is 16-18 dB at 4 kHz with the closed throttle and a little more on load
    # (where the exhaust is brighter to start with): the floor higher, the low modes softer, the corner far higher
    formants = [
        (110.0 + 35.0 * rpm_norm, 1.8, 1.8 if on else 1.4),
        (235.0 + 70.0 * rpm_norm, 2.3, 1.4 if on else 1.1),
        (520.0 + 200.0 * rpm_norm, 2.4, 0.9 if on else 0.8),
        (1150.0 + 320.0 * rpm_norm, 2.4, 0.8 if on else 0.7),
    ]
    floor = 0.45 if on else 0.55
    lp = (4200.0 + 3000.0 * rpm_norm) if on else (5200.0 + 2800.0 * rpm_norm)
    slope = 2.0 if on else 1.6

    def tf(f: np.ndarray) -> np.ndarray:
        hp = (f / 30.0) ** 2 / (1.0 + (f / 30.0) ** 2)
        return F1.resonant_formants(f, formants, base=floor) * hp / (1.0 + (f / lp) ** slope)

    return F1.circular_filter(x, tf)


def read_take(path: Path) -> tuple[np.ndarray, list[dict[str, float]]]:
    """A DriveRecorder take and its `.rpm.csv` trace (t, csv_rpm, sim_rpm, csv_kmh, dyno torque, gear, throttle)"""
    x = read_wav(path)
    trace = path.with_suffix(".rpm.csv")
    lines = trace.read_text().strip().splitlines()
    cols = lines[0].split(",")
    rows = []
    for line in lines[1:]:
        v = line.split(",")
        rows.append({c: float(v[i]) if i < len(v) and v[i] else 0.0 for i, c in enumerate(cols)})
    return x, rows


def gear_clack(view: str, rng: np.random.Generator) -> np.ndarray:
    """The sequential box's dog rings going in: a short metal knock over a driveline thud (our own synthesis). The
    cockpit sits ahead of the transaxle and hears the thud; outside, the knock is faint under the exhaust"""
    n = int(0.12 * RATE)
    t = np.arange(n) / RATE
    metal = np.zeros(n)
    for f, tau in ((1650.0, 0.012), (2870.0, 0.009), (4120.0, 0.007), (5900.0, 0.005)):
        metal += rng.uniform(0.6, 1.0) * np.sin(2 * np.pi * f * rng.uniform(0.96, 1.04) * t + rng.uniform(0, 2 * np.pi)) * np.exp(-t / tau)
    thud = np.sin(2 * np.pi * rng.uniform(88.0, 104.0) * t) * np.exp(-t / 0.025) * (1 - np.exp(-t / 0.002))
    click = rng.standard_normal(n) * np.exp(-t / 0.0015)
    if view == "int":
        y = 1.0 * thud + 0.45 * metal + 0.25 * click
    else:
        y = 0.3 * thud + 0.3 * metal + 0.1 * click
    return y / (np.max(np.abs(y)) + 1e-9)


def idle_loop(take: Path, rpm: float, seconds: float = 10.0, xfade_s: float = 0.25, skip_s: float = 1.0) -> np.ndarray:
    """The idle as one long loop from a free-running take (DriveRecorder --free-idle: nothing holds the crank, so it
    hunts about its idle and no two cycles burn alike), stretched from the take's mean revs onto `rpm`. Its end is put
    where the recording best matches its start, and the last `xfade_s` crossfades into the start, so the loop closes
    in phase without a click; at `seconds` long the wander does not repeat at a rate the ear can follow"""
    x, rows = read_take(take)
    mean = float(np.mean([r["sim_rpm"] for r in rows if r["sim_rpm"] > 0]))
    x = signal.resample(x, int(round(len(x) * mean / rpm)))
    s, n, xf = int(skip_s * RATE), int(seconds * RATE), int(xfade_s * RATE)
    if s + n + int(0.06 * RATE) + xf > len(x):
        raise SystemExit(f"{take}: {len(x) / RATE:.1f} s is too short for a {seconds} s idle loop")
    head = x[s:s + xf]
    ends = np.arange(s + n - int(0.06 * RATE), s + n + int(0.06 * RATE))
    score = [float(np.dot(x[e:e + xf], head)) / (float(np.linalg.norm(x[e:e + xf])) + 1e-12) for e in ends]
    end = int(ends[int(np.argmax(score))])
    loop = x[s:end].copy()
    w = np.linspace(0.0, 1.0, xf)
    loop[:xf] = head * w + x[end:end + xf] * (1.0 - w)
    print(f"  idle take {take.name}: mean {mean:.0f} rpm onto {rpm:.0f}, loop {len(loop) / RATE:.2f} s")
    return loop


def downshift_shots(on_rms: float, pops: list[np.ndarray], variants: int = 6, seed: int = 11) -> dict[str, list[np.ndarray]]:
    """The down-shift's one-shots per view, with no engine in them: the loops play the blip at the physics' revs (the
    manifest's `shift.blip` lifts them onto the on-load layer), so an engine recording here would sound the blip twice,
    at its own pitch over theirs. What is left is the gearbox and the exhaust: the dog rings going in as the clutch
    comes home (the physics' 122-168 ms after the paddle), and on some, the exhaust crackling on the blip's trailing
    edge, one to three pops 30-90 ms apart"""
    rng = np.random.default_rng(seed)
    shots: dict[str, list[np.ndarray]] = {"gear_down_ext": [], "gear_down_int": []}
    for i in range(variants):
        engage = rng.uniform(0.115, 0.16)
        crackle: list[tuple[float, float, int]] = []
        if pops and i % 2 == 1:
            t = rng.uniform(0.13, 0.22)
            for _ in range(int(rng.integers(1, 4))):
                crackle.append((t, rng.uniform(0.45, 1.0), int(rng.integers(len(pops)))))
                t += rng.uniform(0.03, 0.09)
        clack_seed = int(rng.integers(1 << 30))
        for view in ("ext", "int"):
            y = np.zeros(int(0.5 * RATE))
            clack = gear_clack(view, np.random.default_rng(clack_seed)) * (0.35 if view == "int" else 0.12) * on_rms * 4
            d = int(engage * RATE)
            y[d:d + len(clack)] += clack[: len(y) - d]
            for at_s, g, k in crackle:
                pop = pops[k] * on_rms * (1.6 if view == "ext" else 1.0) * g
                d = int(at_s * RATE)
                m = min(len(pop), len(y) - d)
                y[d:d + m] += pop[:m]
            end = int(np.max(np.nonzero(np.abs(y) > 1e-4)[0])) + int(0.02 * RATE)
            y = y[: min(len(y), end)]
            fade = int(0.01 * RATE)
            y[-fade:] *= np.linspace(1, 0, fade)
            shots[f"gear_down_{view}"].append(y)
    return shots


def drive_shots(take: Path, cut_s: float, on_rms: float, lo_rpm: float, hi_rpm: float, seed: int = 7):
    """Up-shift one-shots per view from an Engine Simulator drive held on the physics' revs (DriveRecorder --hold): the
    re-fire after the ignition cut as Engine Simulator plays it. Each starts at the gear change, as the player fires
    it, without the steady engine sound before the event (the loops play that); the take's level is scaled so its
    sound before each up-shift sits at the bank's full-load level, so the cracks keep their own loudness against the
    loops. A dog-ring clack goes under each"""
    x, rows = read_take(take)
    offset = len(x) / RATE - rows[-1]["t"]
    rng = np.random.default_rng(seed)
    events = []
    for a, b in zip(rows, rows[1:]):
        if a["gear"] != b["gear"] and a["gear"] >= 1 and b["gear"] >= 1:
            events.append((b["t"], b["gear"] > a["gear"], a["csv_rpm"], int(a["gear"])))
    at = lambda t: int(round((t + offset) * RATE))
    # One scale for the whole take: its sound just before each up-shift (full load near the limiter) onto the bank's
    pre = [rms(x[at(t - 0.12):at(t - 0.01)]) for t, up, _, _ in events if up]
    k = on_rms / float(np.median(pre))
    # The cockpit loops are levelled after the cabin's filter, so the cockpit shots take out its gain the same way:
    # measured on the take's full-load sound before the first up-shift
    t0 = next(t for t, up, _, _ in events if up)
    ref = x[at(t0 - 0.25):at(t0 - 0.01)]
    cabin_gain = rms(cabin(ref, float(np.clip((7800 - lo_rpm) / max(1.0, hi_rpm - lo_rpm), 0, 1)), True)) / rms(ref)
    shots: dict[str, list[np.ndarray]] = {"gear_up_ext": [], "gear_up_int": []}
    seen: set[int] = set()
    for t, up, rpm, gear in events:
        # Up-shifts only (`downshift_shots` makes the down-shifts' sounds), one of each gear change (the drive repeats
        # the first ones)
        if not up or gear in seen:
            continue
        seen.add(gear)
        seg = x[at(t):at(t) + int(0.26 * RATE)] * k
        tt = np.arange(len(seg)) / RATE
        # Silent through the cut (the loops' overrun layer plays it), in 4 ms as the cylinders fire again, held through
        # the two re-fire cracks, then gone in ~40 ms
        start = cut_s - 0.012
        env = np.clip((tt - start) / 0.004, 0, 1) * np.where(tt < cut_s + 0.06, 1.0, np.exp(-(tt - cut_s - 0.06) / 0.04))
        bark = seg * env
        rpm_norm = (rpm - lo_rpm) / max(1.0, hi_rpm - lo_rpm)
        for view in ("ext", "int"):
            y = bark.copy()
            if view == "int":
                pad = np.concatenate([y, np.zeros(int(0.1 * RATE))])
                y = cabin(pad, float(np.clip(rpm_norm, 0, 1)), True)[: len(y)] / cabin_gain
            clack = gear_clack(view, rng) * (0.35 if view == "int" else 0.12) * on_rms * 4
            m = max(len(y), len(clack))
            y = np.pad(y, (0, m - len(y))) + np.pad(clack, (0, m - len(clack)))
            fade = int(0.01 * RATE)
            y[-fade:] *= np.linspace(1, 0, fade)
            shots[f"gear_up_{view}"].append(y)
    return shots


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("bank", type=Path)
    ap.add_argument("--out", type=Path, default=LC.DEFAULT_OUT_DIR)
    ap.add_argument("--ffmpeg", default=os.environ.get("FFMPEG", "ffmpeg"))
    ap.add_argument("--limiter-rpm", type=int, default=8000)
    ap.add_argument("--preview", type=Path, help="Also write rev-sweep MP3s (ext, int) here")
    ap.add_argument("--drive", type=Path, help="DriveRecorder --hold take (its .rpm.csv beside it) for the gear one-shots")
    ap.add_argument("--cut-s", type=float, default=SHIFT["cutS"], help="The take's ignition cut (s)")
    ap.add_argument("--loop-seconds", type=float, default=2.6, help="The loops' length, for the manifest")
    ap.add_argument("--idle-take", type=Path, help="DriveRecorder --free-idle take (its .rpm.csv beside it) for the idle row")
    ap.add_argument("--idle-rpm", type=float, default=2047.0, help="The physics' idle: the row the idle take plays at")
    args = ap.parse_args()

    points = loop_points(args.bank)
    rows = sorted(r for r, loads in points.items() if loads)
    if len(rows) < 3:
        raise SystemExit(f"{args.bank}: found {len(rows)} rpm rows (rpm_####/load_###.wav); need at least 3")
    lo_rpm, hi_rpm = rows[0], rows[-1]
    out: Path = args.out
    out.mkdir(parents=True, exist_ok=True)
    manifest = {
        "source": "Engine Simulator (AngeTheGreat, MIT) via engine-sim-unity-audio (MIT): scripts/audio/engine-sim/lc_gt3_v8.mr, scripts/audio/import_engine_sim_bank.py",
        "sampleRate": RATE,
        "loopSeconds": args.loop_seconds,
        "engine": {"ext": [], "int": []},
        "turbo": [],
        "transmission": [],
        "oneshots": [],
        "throttleCurve": {
            "ext": [[0.0, 0.0], [0.1, 0.22], [0.25, 0.52], [0.5, 0.8], [0.75, 0.94], [1.0, 1.0]],
            "int": [[0.0, 0.0], [0.1, 0.25], [0.25, 0.55], [0.5, 0.82], [0.75, 0.95], [1.0, 1.0]],
        },
        # The closed throttle's corner sits at 4.5 kHz: the off loops are already 12-19 dB darker than the on loops
        # from engine-sim itself, and a 2.2 kHz corner on top left the idle a hum
        "loadFilter": {"coastHz": 4500, "loadHz": 16000, "tauS": 0.025},
        "viewTone": {
            "int": {"peakHz": 200, "peakDb": 3.0, "peakQ": 1.3, "shelfHz": 4000, "shelfDb": -2.5},
            "ext": {"peakHz": 760, "peakDb": 1.8, "peakQ": 1.1, "shelfHz": 5000, "shelfDb": 1.5},
        },
        "shift": SHIFT if args.drive else {"style": "sequential", "cutS": 0.07},
        "lift": {"popMinRpm": 5000, "crackleMinRpm": 6200, "downshiftPopChance": 0.4},
        "limiterRetriggerS": 0.8,
    }

    written = {"manifest.json"}
    loops: dict[str, np.ndarray] = {}
    # The idle row's overrun layer is the free-running take, in place of the dynamometer's held loop at that rpm
    idle_row = min(rows, key=lambda r: abs(r - args.idle_rpm)) if args.idle_take else None
    if idle_row is not None and abs(idle_row - args.idle_rpm) > 25:
        raise SystemExit(f"--idle-take: no row within 25 rpm of {args.idle_rpm:.0f} (render one with --rpms)")
    idle = idle_loop(args.idle_take, idle_row) if args.idle_take else None
    for rpm in rows:
        loads = points[rpm]
        on_src = loads[max(loads)]
        off_src = loads[min(loads)]
        rpm_norm = (rpm - lo_rpm) / max(1, hi_rpm - lo_rpm)
        for layer, src in (("on", on_src), ("off", off_src)):
            free = idle is not None and layer == "off" and rpm == idle_row
            x = idle if free else read_wav(src)
            lo, hi = ON_RMS if layer == "on" else OFF_RMS
            target = lo + (hi - lo) * rpm_norm
            for view in ("ext", "int"):
                y = x if view == "ext" else cabin(x, rpm_norm, layer == "on")
                y = F1.level_loop(y, target, peak_ceiling=0.92)
                fn = f"engine_{view}_{layer}_{rpm}.ogg"
                loops[fn] = y
                F1.encode_ogg(args.ffmpeg, y, out / fn)
                written.add(fn)
                manifest["engine"][view].append({"file": fn, "layer": layer, "rpm": rpm, "channels": 1, "rms": round(rms(y), 4)})
                print(f"  {fn:<28} {len(y) / RATE:5.3f}s from {args.idle_take.name if free else src.relative_to(args.bank)}")
    for view in ("ext", "int"):
        manifest["engine"][view].sort(key=lambda e: (e["layer"], e["rpm"]))

    LC.add_driveline(out, args.ffmpeg, manifest, written)

    top_rpm = min(rows, key=lambda r: abs(r - args.limiter_rpm))
    top = loops[f"engine_int_on_{top_rpm}.ogg"]
    shots = [s for s in F1.synth_oneshots({"engine_int_on_13000.ogg": top}) if s[0] not in ("blowoff", "limiter")]
    gains: dict[str, float] = {}
    if args.drive:
        # The gear sounds from the drive, one per view as the player's `throttleCut` shift plays them (its own
        # gear click, cut bark and blip are off), in place of the synthesised ones
        pops = [w for role, _, w in shots if role == "pop_ext"]
        top_on = ON_RMS[0] + (ON_RMS[1] - ON_RMS[0]) * (min(top_rpm, 7800) - lo_rpm) / max(1, hi_rpm - lo_rpm)
        drive = drive_shots(args.drive, args.cut_s, top_on, lo_rpm, hi_rpm)
        drive.update(downshift_shots(top_on, pops))
        shots = [s for s in shots if s[0] not in ("gear_up", "gear_down", "shift_cut")]
        for role, waves in drive.items():
            for i, w in enumerate(waves, 1):
                peak = float(np.max(np.abs(w)))
                # Kept at the loops' scale: the file is normalised and its manifest gain puts it back
                fn = f"oneshot_{role}_{i}.ogg"
                shots.append((role, fn, w / peak * 0.9))
                gains[fn] = round(peak / 0.9, 4)
    n = int(0.78 * RATE)
    t = np.arange(n) / RATE
    gate = 0.12 + 0.88 * np.power(0.5 + 0.5 * np.cos(2.0 * math.pi * 25.0 * t), 2.0)
    shots.append(("limiter", "oneshot_limiter.ogg", F1.prepare_oneshot(np.resize(top.astype(np.float64), n) * gate, 0.78, 0.006, 0.035)))
    for role, fn, wav in shots:
        F1.encode_ogg(args.ffmpeg, wav, out / fn)
        written.add(fn)
        entry = {"file": fn, "role": role, "channels": 1, "seconds": round(len(wav) / RATE, 3), "peak": round(float(np.max(np.abs(wav))), 3)}
        if fn in gains:
            entry["gain"] = gains[fn]
        manifest["oneshots"].append(entry)

    for p in out.glob("*.ogg"):
        if p.name not in written:
            p.unlink()
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"Built {len(written) - 1} Ogg files from {len(rows)} rpm rows ({lo_rpm}-{hi_rpm} rpm) -> {out}")

    if args.preview:
        args.preview.mkdir(parents=True, exist_ok=True)
        sweep = [r for r in rows if r <= args.limiter_rpm]
        for view in ("ext", "int"):
            inputs: list[str] = []
            for r in sweep:
                # Each point held ≈ 2 s (the loops can be under 1 s) before a short crossfade to the next
                inputs += ["-stream_loop", "2", "-i", str(out / f"engine_{view}_on_{r}.ogg")]
            chain, prev = [], "[0]"
            for i in range(1, len(sweep)):
                tag = f"[a{i}]" if i < len(sweep) - 1 else ""
                chain.append(f"{prev}[{i}]acrossfade=d=0.25{tag}")
                prev = tag
            subprocess.run(
                [args.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", *inputs, "-filter_complex", ";".join(chain), "-b:a", "160k",
                 str(args.preview / f"lc-gt3-engine-preview-{view}.mp3")],
                check=True,
            )
        print(f"Previews -> {args.preview}")


if __name__ == "__main__":
    main()
