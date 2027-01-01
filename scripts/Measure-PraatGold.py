#!/usr/bin/env python3
"""
FF-266 (T-05): Golden-truth acoustic reference extractor using Praat (praat-parselmouth).

Measures local WAV recordings offline ($0.00, zero network) and emits an anonymous
`praatReference` JSON table matching the exact schema expected by
`integration/coach/validation-comparator.mjs` (FF-270 / T-09):

  DSP_METRICS:
    - f0MedianHz      (Praat autocorrelation pitch median over voiced frames, 75-400 Hz)
    - f0StdSemitones  (SD in semitones relative to f0MedianHz over P5-P95 voiced frames)
    - pitchRangeSt    (P95 - P5 pitch range in semitones over voiced frames)
    - speechRateSps   (manual syllables / speechDurationSec if annotated; else Praat intensity peaks)
    - endingFadeDb    (mean intensity in final 400 ms minus phrase-body intensity, negative = fade)
    - cadenceRate     (manual cadenceRate if annotated; else share of phrases falling <= -1.5 st at end)
    - fillerCount     (manual annotation only; strictly null when not annotated — never coerced to 0)
    - hnrDb           (Praat harmonicity_cc median over valid frames > -200 dB)
    - lufs            (ITU-R BS.1770-4 K-weighted integrated loudness, gated -70 LUFS / -10 LU)

Privacy fail-closed guarantee:
  Output JSON NEVER includes audio blobs, WAV filenames, file paths, speaker names, or transcripts.

Usage:
  pip install praat-parselmouth numpy
  python scripts/Measure-PraatGold.py --manifest <corpus>/manifest.json --output praat-reference.json
  python scripts/Measure-PraatGold.py --wav-dir <corpus> --annotations <corpus>/annotations.json --output praat-reference.json
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import pathlib
import re
import sys
from typing import Any, Dict, List, Optional, Tuple

DSP_METRICS: Tuple[str, ...] = (
    "f0MedianHz",
    "f0StdSemitones",
    "pitchRangeSt",
    "speechRateSps",
    "endingFadeDb",
    "cadenceRate",
    "fillerCount",
    "hnrDb",
    "lufs",
)

SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_.-]{1,48}$")
FORBIDDEN_KEY_RE = re.compile(
    r"audio|wav|filePath|path|transcript|speakerName|email", re.IGNORECASE
)
FORBIDDEN_VALUE_RE = re.compile(
    r"(?:data:audio/|\.(?:wav|mp3|m4a|flac|ogg|opus)\b|[A-Za-z]:\\|/Users/|/home/)",
    re.IGNORECASE,
)


def finite_or_none(value: Any, digits: int = 4) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    val = float(value)
    if not math.isfinite(val):
        return None
    return round(val, digits)


def assert_safe_id(value: Any, label: str = "sampleId") -> str:
    if (
        not isinstance(value, str)
        or not SAFE_ID_RE.match(value)
        or FORBIDDEN_VALUE_RE.search(value)
    ):
        raise ValueError(f"validation_invalid_{label}")
    return value


def assert_no_audio_or_paths(value: Any, hint: str = "output") -> None:
    if isinstance(value, str):
        if FORBIDDEN_VALUE_RE.search(value):
            raise ValueError(f"validation_personal_or_audio_ref_blocked:{hint}")
        return
    if isinstance(value, list):
        for idx, item in enumerate(value):
            assert_no_audio_or_paths(item, f"{hint}[{idx}]")
        return
    if isinstance(value, dict):
        for key, val in value.items():
            if FORBIDDEN_KEY_RE.search(str(key)) and val is not None:
                raise ValueError(f"validation_forbidden_field:{key}")
            assert_no_audio_or_paths(val, f"{hint}.{key}")


def compute_lufs_bs1770(samples: Any, sample_rate_hz: float) -> Optional[float]:
    """ITU-R BS.1770-4 K-weighted integrated loudness (mirrors vad-segmenter.mjs)."""
    if samples is None or len(samples) == 0 or not (sample_rate_hz > 0):
        return None
    sr = float(sample_rate_hz)
    if round(sr) == 48000:
        s1b0, s1b1, s1b2 = 1.53512485958697, -2.69169618940638, 1.19839281085285
        s1a1, s1a2 = -1.69065929318241, 0.73248077421585
        s2b0, s2b1, s2b2 = 1.0, -2.0, 1.0
        s2a1, s2a2 = -1.99004745483398, 0.99007225036621
    else:
        f0 = 1681.974450955533
        gain_db = 3.999843853973347
        q1 = 0.7071752369554196
        k1 = math.tan(math.pi * f0 / sr)
        vh = 10.0 ** (gain_db / 20.0)
        vb = vh ** 0.4996667741545416
        a0 = 1.0 + k1 / q1 + k1 * k1
        s1b0 = (vh + vb * k1 / q1 + k1 * k1) / a0
        s1b1 = 2.0 * (k1 * k1 - vh) / a0
        s1b2 = (vh - vb * k1 / q1 + k1 * k1) / a0
        s1a1 = 2.0 * (k1 * k1 - 1.0) / a0
        s1a2 = (1.0 - k1 / q1 + k1 * k1) / a0

        f0h = 38.13547087602444
        qh = 0.5003270373238773
        kh = math.tan(math.pi * f0h / sr)
        a0h = 1.0 + kh / qh + kh * kh
        s2b0 = 1.0 / a0h
        s2b1 = -2.0 / a0h
        s2b2 = 1.0 / a0h
        s2a1 = 2.0 * (kh * kh - 1.0) / a0h
        s2a2 = (1.0 - kh / qh + kh * kh) / a0h

    z1a = z1b = z2a = z2b = 0.0
    n = len(samples)
    prefix = [0.0] * (n + 1)
    for idx in range(n):
        x = float(samples[idx])
        y1 = s1b0 * x + z1a
        z1a = s1b1 * x - s1a1 * y1 + z1b
        z1b = s1b2 * x - s1a2 * y1
        y2 = s2b0 * y1 + z2a
        z2a = s2b1 * y1 - s2a1 * y2 + z2b
        z2b = s2b2 * y1 - s2a2 * y2
        prefix[idx + 1] = prefix[idx] + y2 * y2

    block_samples = max(1, round(sr * 0.4))
    step_samples = max(1, round(sr * 0.1))

    def mean_sq(a: int, b: int) -> float:
        return (prefix[b] - prefix[a]) / (b - a) if b > a else 0.0

    def to_lufs(ms: float) -> float:
        return -0.691 + 10.0 * math.log10(ms) if ms > 1e-12 else -96.0

    blocks: List[float] = []
    if n < block_samples:
        blocks.append(mean_sq(0, n))
    else:
        pos = 0
        while pos + block_samples <= n:
            blocks.append(mean_sq(pos, pos + block_samples))
            pos += step_samples

    abs_gate = 10.0 ** ((-70.0 + 0.691) / 10.0)
    abs_passed = [ms for ms in blocks if ms > abs_gate]
    if not abs_passed:
        return -70.0
    abs_mean = sum(abs_passed) / len(abs_passed)
    rel_gate_lufs = to_lufs(abs_mean) - 10.0
    rel_gate = 10.0 ** ((rel_gate_lufs + 0.691) / 10.0)
    rel_passed = [ms for ms in abs_passed if ms > rel_gate]
    integrated_ms = (
        sum(rel_passed) / len(rel_passed) if rel_passed else abs_mean
    )
    clamped = max(-70.0, min(6.0, to_lufs(integrated_ms)))
    return finite_or_none(clamped, 2)


def detect_speech_phrases(
    times: List[float],
    intensity_db: List[float],
    min_pause_sec: float = 0.20,
    min_phrase_sec: float = 0.45,
) -> List[Tuple[float, float]]:
    """Splits speech into phrases separated by pauses >= 200 ms (FF-266 spec)."""
    finite_db = sorted(v for v in intensity_db if math.isfinite(v) and v > -120.0)
    if len(finite_db) < 10:
        return []
    p15 = finite_db[int(0.15 * (len(finite_db) - 1))]
    p90 = finite_db[int(0.90 * (len(finite_db) - 1))]
    threshold = max(p15 + 8.0, p90 - 25.0)

    raw_active: List[Tuple[float, float]] = []
    in_seg = False
    seg_start = 0.0
    for idx, val in enumerate(intensity_db):
        active = math.isfinite(val) and val >= threshold
        if active and not in_seg:
            in_seg = True
            seg_start = times[idx]
        elif not active and in_seg:
            in_seg = False
            raw_active.append((seg_start, times[idx]))
    if in_seg:
        raw_active.append((seg_start, times[-1]))

    if not raw_active:
        return []

    merged: List[Tuple[float, float]] = [raw_active[0]]
    for start, end in raw_active[1:]:
        prev_start, prev_end = merged[-1]
        if start - prev_end < min_pause_sec:
            merged[-1] = (prev_start, end)
        else:
            merged.append((start, end))

    return [(s, e) for s, e in merged if (e - s) >= min_phrase_sec]


def estimate_syllable_rate_praat(
    times: List[float],
    intensity_db: List[float],
    pitch_hz: List[float],
    phrases: List[Tuple[float, float]],
) -> Optional[float]:
    """Praat-style intensity nucleus peak detector (de Jong & Wempe 2009) over voiced speech."""
    speech_sec = sum(max(0.0, e - s) for s, e in phrases)
    if speech_sec < 0.5 or len(intensity_db) < 5:
        return None
    valid_db = sorted(v for v in intensity_db if math.isfinite(v) and v > -120.0)
    if not valid_db:
        return None
    p95 = valid_db[int(0.95 * (len(valid_db) - 1))]
    floor_db = p95 - 22.0
    min_dip_db = 2.0
    min_peak_gap_sec = 0.11

    peaks = 0
    last_peak_t = -1.0
    last_valley_db = -120.0

    for i in range(1, len(intensity_db) - 1):
        t = times[i]
        v = intensity_db[i]
        if not math.isfinite(v):
            continue
        if v < last_valley_db:
            last_valley_db = v
        in_phrase = any(s <= t <= e for s, e in phrases)
        if not in_phrase:
            last_valley_db = v
            continue
        voiced = i < len(pitch_hz) and math.isfinite(pitch_hz[i]) and pitch_hz[i] > 0.0
        is_local_max = v >= intensity_db[i - 1] and v > intensity_db[i + 1]
        if (
            voiced
            and is_local_max
            and v >= floor_db
            and (v - last_valley_db) >= min_dip_db
            and (t - last_peak_t) >= min_peak_gap_sec
        ):
            peaks += 1
            last_peak_t = t
            last_valley_db = v

    return finite_or_none(peaks / speech_sec, 3) if peaks > 0 else None


def measure_wav_with_parselmouth(
    wav_path: pathlib.Path,
    annotation: Optional[Dict[str, Any]] = None,
    pitch_floor_hz: float = 75.0,
    pitch_ceiling_hz: float = 400.0,
) -> Dict[str, Optional[float]]:
    import numpy as np  # type: ignore
    import parselmouth  # type: ignore

    ann = annotation if isinstance(annotation, dict) else {}
    sound = parselmouth.Sound(str(wav_path))
    if sound.n_channels > 1:
        sound = sound.convert_to_mono()

    # 1. Pitch F0 (Praat autocorrelation)
    pitch = sound.to_pitch_ac(
        time_step=0.01,
        pitch_floor=pitch_floor_hz,
        pitch_ceiling=pitch_ceiling_hz,
    )
    pitch_times = [float(t) for t in pitch.xs()]
    pitch_vals = [float(pitch.get_value_at_time(t) or 0.0) for t in pitch_times]
    voiced_f0 = sorted(v for v in pitch_vals if math.isfinite(v) and v > 0.0)

    f0_median_hz: Optional[float] = None
    f0_std_st: Optional[float] = None
    pitch_range_st: Optional[float] = None

    if len(voiced_f0) >= 5:
        arr = np.asarray(voiced_f0, dtype=np.float64)
        med = float(np.median(arr))
        p5 = float(np.percentile(arr, 5))
        p95 = float(np.percentile(arr, 95))
        f0_median_hz = finite_or_none(med, 2)
        if p5 > 0.0 and p95 >= p5:
            pitch_range_st = finite_or_none(12.0 * math.log2(p95 / p5), 2)
            trimmed = arr[(arr >= p5) & (arr <= p95)]
            if len(trimmed) >= 3 and med > 0.0:
                semitones = 12.0 * np.log2(trimmed / med)
                f0_std_st = finite_or_none(float(np.std(semitones, ddof=0)), 3)

    # 2. Intensity & phrases (>= 200 ms pauses)
    intensity = sound.to_intensity(
        minimum_pitch=pitch_floor_hz,
        time_step=0.01,
        subtract_mean=True,
    )
    int_times = [float(t) for t in intensity.xs()]
    int_vals = [
        float(v) if math.isfinite(v) else -120.0
        for v in intensity.values[0].tolist()
    ]
    pitch_on_int = [
        float(pitch.get_value_at_time(t) or 0.0) for t in int_times
    ]

    manual_phrases = ann.get("phrasesSec")
    if isinstance(manual_phrases, list) and manual_phrases:
        phrases = [
            (float(p[0]), float(p[1]))
            for p in manual_phrases
            if isinstance(p, (list, tuple)) and len(p) == 2 and float(p[1]) > float(p[0])
        ]
    else:
        phrases = detect_speech_phrases(int_times, int_vals, min_pause_sec=0.20)

    # 3. Speech rate (manual syllables take precedence per FF-266 spec)
    speech_rate_sps: Optional[float] = None
    manual_syllables = finite_or_none(ann.get("syllables"), 4)
    manual_speech_sec = finite_or_none(ann.get("speechDurationSec"), 4)
    if (
        manual_syllables is not None
        and manual_syllables > 0
        and manual_speech_sec is not None
        and manual_speech_sec > 0
    ):
        speech_rate_sps = finite_or_none(manual_syllables / manual_speech_sec, 3)
    elif finite_or_none(ann.get("speechRateSps"), 4) is not None:
        speech_rate_sps = finite_or_none(ann.get("speechRateSps"), 3)
    else:
        speech_rate_sps = estimate_syllable_rate_praat(
            int_times, int_vals, pitch_on_int, phrases
        )

    # 4. Ending fade (dB) and cadence rate (0..1)
    ending_fades: List[float] = []
    cadence_hits: List[int] = []
    for start_t, end_t in phrases:
        dur = end_t - start_t
        if dur < 0.8:
            continue
        tail_start = max(start_t + 0.35, end_t - 0.40)
        body_db = [
            v
            for t, v in zip(int_times, int_vals)
            if start_t <= t < tail_start and v > -100.0
        ]
        tail_db = [
            v
            for t, v in zip(int_times, int_vals)
            if tail_start <= t <= end_t and v > -100.0
        ]
        if len(body_db) >= 5 and len(tail_db) >= 3:
            ending_fades.append(
                (sum(tail_db) / len(tail_db)) - (sum(body_db) / len(body_db))
            )

        cad_start = max(start_t + 0.35, end_t - 0.30)
        body_f0 = [
            v
            for t, v in zip(int_times, pitch_on_int)
            if start_t <= t < cad_start and v > 0.0
        ]
        tail_f0 = [
            v
            for t, v in zip(int_times, pitch_on_int)
            if cad_start <= t <= end_t and v > 0.0
        ]
        if len(body_f0) >= 3 and len(tail_f0) >= 2:
            body_med = float(np.median(np.asarray(body_f0, dtype=np.float64)))
            tail_med = float(np.median(np.asarray(tail_f0, dtype=np.float64)))
            if body_med > 0.0 and tail_med > 0.0:
                delta_st = 12.0 * math.log2(tail_med / body_med)
                cadence_hits.append(1 if delta_st <= -1.5 else 0)

    ending_fade_db = (
        finite_or_none(sum(ending_fades) / len(ending_fades), 2)
        if ending_fades
        else None
    )
    if finite_or_none(ann.get("cadenceRate"), 4) is not None:
        cadence_rate = finite_or_none(ann.get("cadenceRate"), 3)
    elif cadence_hits:
        cadence_rate = finite_or_none(sum(cadence_hits) / len(cadence_hits), 3)
    else:
        cadence_rate = None

    # 5. Manual filler count (strictly null if not manually annotated)
    filler_count = finite_or_none(ann.get("fillerCount"), 0)

    # 6. HNR (Praat cross-correlation harmonicity)
    harmonicity = sound.to_harmonicity_cc(
        time_step=0.01,
        minimum_pitch=pitch_floor_hz,
    )
    hnr_vals = [
        float(v)
        for v in harmonicity.values[0].tolist()
        if math.isfinite(v) and v > -199.0
    ]
    hnr_db = (
        finite_or_none(float(np.median(np.asarray(hnr_vals, dtype=np.float64))), 2)
        if len(hnr_vals) >= 3
        else None
    )

    # 7. Integrated LUFS (ITU-R BS.1770-4)
    lufs = compute_lufs_bs1770(sound.values[0], sound.sampling_frequency)

    return {
        "f0MedianHz": f0_median_hz,
        "f0StdSemitones": f0_std_st,
        "pitchRangeSt": pitch_range_st,
        "speechRateSps": speech_rate_sps,
        "endingFadeDb": ending_fade_db,
        "cadenceRate": cadence_rate,
        "fillerCount": filler_count,
        "hnrDb": hnr_db,
        "lufs": lufs,
    }


def load_sample_specs(
    manifest_path: Optional[pathlib.Path],
    wav_dir: Optional[pathlib.Path],
    annotations_path: Optional[pathlib.Path],
) -> List[Tuple[str, pathlib.Path, Dict[str, Any]]]:
    extra_annotations: Dict[str, Dict[str, Any]] = {}
    if annotations_path:
        raw_ann = json.loads(annotations_path.read_text(encoding="utf-8"))
        if isinstance(raw_ann, dict):
            extra_annotations = {
                str(k): v for k, v in raw_ann.items() if isinstance(v, dict)
            }

    specs: List[Tuple[str, pathlib.Path, Dict[str, Any]]] = []
    if manifest_path:
        base_dir = manifest_path.parent
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        entries = manifest.get("samples", []) if isinstance(manifest, dict) else []
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            sid = assert_safe_id(entry.get("sampleId"), "praat_sampleId")
            rel_file = entry.get("file")
            if not isinstance(rel_file, str) or not rel_file.strip():
                raise ValueError(f"missing_file_for_sample:{sid}")
            wav_file = (base_dir / rel_file).resolve()
            merged_ann = {}
            if isinstance(entry.get("annotations"), dict):
                merged_ann.update(entry["annotations"])
            if sid in extra_annotations:
                merged_ann.update(extra_annotations[sid])
            specs.append((sid, wav_file, merged_ann))
    elif wav_dir:
        for wav_file in sorted(wav_dir.glob("*.wav")):
            sid = assert_safe_id(wav_file.stem, "praat_sampleId")
            specs.append((sid, wav_file.resolve(), extra_annotations.get(sid, {})))
    else:
        raise ValueError("Provide either --manifest or --wav-dir")

    seen = set()
    for sid, _, _ in specs:
        if sid in seen:
            raise ValueError(f"duplicate_sample_id:{sid}")
        seen.add(sid)
    return specs


def build_reference_payload(
    rows: List[Dict[str, Any]],
) -> Dict[str, Any]:
    sanitized_rows: List[Dict[str, Any]] = []
    for row in rows:
        sid = assert_safe_id(row.get("sampleId"), "praat_sampleId")
        raw_metrics = row.get("metrics") if isinstance(row.get("metrics"), dict) else {}
        metrics = {key: finite_or_none(raw_metrics.get(key), 4) for key in DSP_METRICS}
        sanitized_rows.append({"sampleId": sid, "metrics": metrics})

    payload: Dict[str, Any] = {
        "schemaVersion": 1,
        "task": "FF-266_T05",
        "tool": "praat-parselmouth",
        "generatedAtUtc": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sampleCount": len(sanitized_rows),
        "praatReference": sanitized_rows,
    }
    assert_no_audio_or_paths(payload, "praat_gold_output")
    return payload


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="FF-266 (T-05): Measure local voice corpus WAV files with Praat/parselmouth."
    )
    parser.add_argument("--manifest", type=pathlib.Path, help="Path to corpus manifest.json")
    parser.add_argument("--wav-dir", type=pathlib.Path, help="Directory of <SAMPLE_ID>.wav files")
    parser.add_argument("--annotations", type=pathlib.Path, help="Optional manual annotations JSON")
    parser.add_argument("--output", type=pathlib.Path, required=True, help="Output anonymous JSON file")
    parser.add_argument("--pitch-floor", type=float, default=75.0, help="Praat pitch floor Hz (default 75)")
    parser.add_argument("--pitch-ceiling", type=float, default=400.0, help="Praat pitch ceiling Hz (default 400)")
    args = parser.parse_args(argv)

    try:
        import parselmouth  # noqa: F401
        import numpy  # noqa: F401
    except ImportError:
        sys.stderr.write(
            "Missing dependencies: install with `pip install praat-parselmouth numpy`.\n"
        )
        return 2

    specs = load_sample_specs(args.manifest, args.wav_dir, args.annotations)
    rows: List[Dict[str, Any]] = []
    for sid, wav_file, ann in specs:
        if not wav_file.is_file():
            raise FileNotFoundError(f"Missing WAV file for sample {sid}")
        metrics = measure_wav_with_parselmouth(
            wav_file,
            annotation=ann,
            pitch_floor_hz=args.pitch_floor,
            pitch_ceiling_hz=args.pitch_ceiling,
        )
        rows.append({"sampleId": sid, "metrics": metrics})

    payload = build_reference_payload(rows)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    sys.stdout.write(
        f"FF-266 Praat reference written: {payload['sampleCount']} samples (0 paths/audio/PII).\n"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
