"""Mood classifier evaluation — measures what the audio features can actually infer.

Answers "for which moods can audio features reproduce the owner's judgement at
all?" by k-fold cross-validation over the exact training join Phase 6 uses
(``classify_moods.build_training``), and derives the allowlist the centroid path
is permitted to emit. Current numbers live in ``mood_eval.json`` — nothing here
hard-codes which moods pass; don't reintroduce a hand-maintained list. The report
is fingerprinted to its audit file so Phase 6 can tell when it has gone stale.

Usage:
    python -m pipeline.evaluate_moods
"""

from __future__ import annotations

import json
import sys
from collections import Counter
from pathlib import Path
from typing import Any

from pipeline.config import (
    MOOD_AUDIT_FILENAME,
    MOOD_CATEGORIES,
    REPO_ROOT,
    TRACKS_PATH,
    configure_logging,
    get_logger,
)

log = get_logger(__name__)

# Committed, so the allowlist is reviewable in diffs instead of being recomputed
# invisibly at import time.
MOOD_EVAL_PATH: Path = REPO_ROOT / "mood_eval.json"

# Precision, not F1: a false tag is a wrong statement shown as fact, a missing one
# an honest gap the labeling queue can fill.
ALLOWLIST_MIN_PRECISION: float = 0.45

# A precision bar alone admits common moods at chance: a mood on 40% of tracks
# scores ~0.40 by guessing it everywhere. Lift is precision over base rate.
ALLOWLIST_MIN_LIFT: float = 1.5

# Folds and seed are fixed so the report is reproducible across runs; a shifting
# allowlist would make pipeline output non-deterministic.
DEFAULT_FOLDS: int = 5
DEFAULT_SEED: int = 7


def _shuffled(rows: list[Any], seed: int) -> list[Any]:
    """Deterministic shuffle, seeded per call so no caller can consume shared RNG
    state and make the report drift between runs.
    """
    import random

    out = list(rows)
    random.Random(seed).shuffle(out)
    return out


def cross_validate(
    training: list[tuple[list[str], dict]],
    stats: dict[str, dict[str, float]],
    *,
    folds: int = DEFAULT_FOLDS,
    seed: int = DEFAULT_SEED,
    percentile: float | None = None,
) -> dict[str, Any]:
    """k-fold CV over ``(mood_tags, audio_features)`` rows, with suppression
    disabled — measures the features' raw ability to recover the owner's
    judgement, not the effect of current policy.

    Returns ``{per_mood: {mood: {...}}, macro_f1, exact_match, n, folds, seed}``.
    """
    # Imported here rather than at module scope: classify_moods imports this
    # module for the allowlist, so a top-level import would be circular.
    from pipeline.classify_moods import (
        calibrate_thresholds,
        classify_track,
        compute_centroids,
    )

    rows = _shuffled(training, seed)
    if len(rows) < folds or not rows:
        log.warning("Too few training rows (%d) for %d folds", len(rows), folds)
        return {"per_mood": {}, "macro_f1": 0.0, "exact_match": 0.0, "n": len(rows)}

    buckets = [rows[i::folds] for i in range(folds)]
    tp: Counter[str] = Counter()
    fp: Counter[str] = Counter()
    fn: Counter[str] = Counter()
    exact = 0
    n = 0

    for i in range(folds):
        test = buckets[i]
        train = [r for j, b in enumerate(buckets) if j != i for r in b]
        centroids = compute_centroids(train, stats)
        # Training fold only — calibrating on all rows leaks the held-out labels.
        # Must mirror what classify() ships, or the report describes a different
        # classifier than the one in production.
        thresholds = (
            calibrate_thresholds(train, stats, centroids, percentile=percentile)
            if percentile is not None
            else calibrate_thresholds(train, stats, centroids)
        )
        for mood_tags, features in test:
            # allowed_moods=None disables gating: we want the unfiltered answer.
            predicted, _ = classify_track(
                features, stats, centroids,
                thresholds=thresholds,
                allowed_moods=None,
            )
            truth, pred = set(mood_tags), set(predicted)
            n += 1
            if truth == pred:
                exact += 1
            for m in pred & truth:
                tp[m] += 1
            for m in pred - truth:
                fp[m] += 1
            for m in truth - pred:
                fn[m] += 1

    per_mood: dict[str, dict[str, float]] = {}
    for mood in MOOD_CATEGORIES:
        support = tp[mood] + fn[mood]
        if not support:
            continue
        precision = tp[mood] / (tp[mood] + fp[mood]) if (tp[mood] + fp[mood]) else 0.0
        base_rate = support / n
        lift = precision / base_rate if base_rate else 0.0
        recall = tp[mood] / support
        f1 = (
            2 * precision * recall / (precision + recall)
            if (precision + recall)
            else 0.0
        )
        per_mood[mood] = {
            "precision": round(precision, 4),
            "recall": round(recall, 4),
            "f1": round(f1, 4),
            "support": support,
            "base_rate": round(base_rate, 4),
            "lift": round(lift, 4),
        }

    macro_f1 = (
        sum(m["f1"] for m in per_mood.values()) / len(per_mood) if per_mood else 0.0
    )
    return {
        "per_mood": per_mood,
        "macro_f1": round(macro_f1, 4),
        "exact_match": round(exact / n, 4) if n else 0.0,
        "n": n,
        "folds": folds,
        "seed": seed,
    }


def derive_allowlist(
    report: dict[str, Any],
    *,
    min_precision: float = ALLOWLIST_MIN_PRECISION,
    min_lift: float = ALLOWLIST_MIN_LIFT,
) -> frozenset[str]:
    """Moods clearing both ``min_precision`` and ``min_lift``.

    A mood the features cannot infer is better left blank than guessed: an empty
    mood is an honest gap, while a guessed one is presented to the reader as
    fact.
    """
    per_mood = report.get("per_mood") or {}
    return frozenset(
        mood
        for mood, m in per_mood.items()
        if m.get("precision", 0.0) >= min_precision
        and m.get("lift", 0.0) >= min_lift
        and mood in MOOD_CATEGORIES
    )


def load_report(path: Path = MOOD_EVAL_PATH) -> dict[str, Any]:
    """Read a previously written report; ``{}`` when absent."""
    if not path.exists():
        return {}
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except (json.JSONDecodeError, OSError):
        log.warning("Unreadable mood eval report at %s", path)
        return {}


def evaluate(
    tracks_path: Path = TRACKS_PATH,
    output_path: Path = MOOD_EVAL_PATH,
    run_log_path: Path | None = None,
) -> dict[str, Any]:
    """Cross-validate the classifier's training rows and write the report."""
    configure_logging(run_log_path)
    log.info("=== Mood classifier evaluation ===")

    from pipeline.classify_moods import (
        build_training,
        compute_global_stats,
        load_audit_with_fingerprint,
    )

    if not tracks_path.exists():
        raise FileNotFoundError(f"No tracks file at {tracks_path}")

    tracks: list[dict] = []
    with open(tracks_path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                tracks.append(json.loads(line))

    stats = compute_global_stats(
        [t["audio_features"] for t in tracks if t.get("audio_features")]
    )
    audit_rows, audit_sha256 = load_audit_with_fingerprint(REPO_ROOT / MOOD_AUDIT_FILENAME)
    training = build_training(audit_rows, tracks)
    log.info("Owner-labeled training rows with features: %d", len(training))

    report = cross_validate(training, stats)
    report["training_rows"] = len(training)
    report["audit_sha256"] = audit_sha256
    allowed = derive_allowlist(report)
    report["allowlist"] = sorted(allowed)
    report["min_precision"] = ALLOWLIST_MIN_PRECISION
    report["min_lift"] = ALLOWLIST_MIN_LIFT
    report["withheld"] = sorted(set(report.get("per_mood", {})) - allowed)

    with open(output_path, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(report, fh, indent=2, ensure_ascii=False)
        fh.write("\n")

    log.info(
        "macro F1=%.3f  exact=%.1f%%  n=%d",
        report["macro_f1"],
        report["exact_match"] * 100,
        report["n"],
    )
    log.info("Centroid may emit : %s", ", ".join(report["allowlist"]) or "(none)")
    log.info("Withheld          : %s", ", ".join(report["withheld"]) or "(none)")
    log.info("Wrote → %s", output_path)
    return report


if __name__ == "__main__":
    evaluate()
    sys.exit(0)
