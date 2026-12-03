"""Find scrobbles that can't be listening, and optionally move them into scrobble_exclusions.jsonl.

stacked-loop: a scrobbler fault re-submits tracks at exactly their own length, several at once.
A track repeating at a fixed period while another such loop runs inside its span is proof: two
songs can't each be on repeat at the same time. Each loop's first play stays; its repeats go.
double-submit: the same track again within DOUBLE_SECONDS. A lone repeat-one loop is left alone.

Usage:
    python scripts/find_ghost_scrobbles.py            # report only
    python scripts/find_ghost_scrobbles.py --apply    # exclude, rewrite scrobbles + play counts
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

from pipeline.config import SCROBBLE_EXCLUSIONS_PATH, SCROBBLES_PATH, TRACKS_PATH  # noqa: E402
from pipeline.exclusions import scrobble_key  # noqa: E402
from pipeline.schema import atomic_open  # noqa: E402

JITTER = 3            # seconds a loop's period may wander
MIN_REPEATS = 4       # repeats after the first play before a run counts as a loop
PERIOD = (60, 900)    # seconds; a loop's period is one track length
MIN_SHARED = 2        # another loop's plays inside this loop's span to call them stacked
DOUBLE_SECONDS = 10


def _seconds(row: dict) -> float:
    return datetime.fromisoformat(row["scrobbled_at"].replace("Z", "+00:00")).timestamp()


def _loops(rows: list[dict]) -> list[list[dict]]:
    """Runs of one track at a steady period, from rows sorted by time."""
    by_track = defaultdict(list)
    for row in rows:
        by_track[(row["artist_normalized"], row["track_normalized"])].append(row)
    runs = []
    for plays in by_track.values():
        i = 0
        while i < len(plays) - 1:
            period = plays[i + 1]["_t"] - plays[i]["_t"]
            j = i + 1
            while j + 1 < len(plays) and abs(plays[j + 1]["_t"] - plays[j]["_t"] - period) <= JITTER:
                j += 1
            if j - i >= MIN_REPEATS and PERIOD[0] <= period <= PERIOD[1]:
                runs.append(plays[i:j + 1])
            i = j if j > i + 1 else i + 1
    return runs


def find_ghosts(rows: list[dict]) -> list[dict]:
    """Rows to exclude, each a copy with a ``reason``."""
    for row in rows:
        row["_t"] = _seconds(row)
    rows = sorted(rows, key=lambda r: r["_t"])
    runs = _loops(rows)
    spans = [(run[0]["_t"], run[-1]["_t"], run) for run in runs]
    ghosts = {}
    for a, b, run in spans:
        key = (run[0]["artist_normalized"], run[0]["track_normalized"])
        stacked = any(
            sum(a <= p["_t"] <= b for p in other) >= MIN_SHARED
            for c, d, other in spans
            if other is not run and c < b and a < d
            and (other[0]["artist_normalized"], other[0]["track_normalized"]) != key
        )
        if stacked:
            for p in run[1:]:
                ghosts[id(p)] = (p, "stacked-loop")
    last = {}
    for row in rows:
        key = (row["artist_normalized"], row["track_normalized"])
        if key in last and row["_t"] - last[key]["_t"] <= DOUBLE_SECONDS and id(row) not in ghosts:
            ghosts[id(row)] = (row, "double-submit")
        last[key] = row
    return [
        {**{k: v for k, v in row.items() if k != "_t"}, "reason": reason}
        for row, reason in sorted(ghosts.values(), key=lambda g: g[0]["_t"])
    ]


def _read(path: Path) -> list[dict]:
    with open(path, encoding="utf-8") as fh:
        return [json.loads(line) for line in fh if line.strip()]


def _write(path: Path, rows: list[dict]) -> None:
    with atomic_open(path) as fh:
        for row in rows:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")


def apply(ghosts: list[dict]) -> None:
    """Record the ghosts, drop them from scrobbles.jsonl and take them off their tracks' counts."""
    from app import data, metrics

    data.load()
    snap = data.get_snapshot()
    index = metrics._track_index(snap)
    minus = Counter()
    for g in ghosts:
        track = metrics._lookup(index, g)
        if track is not None:
            minus[metrics._name_key(track)] += 1

    recorded = _read(SCROBBLE_EXCLUSIONS_PATH) if SCROBBLE_EXCLUSIONS_PATH.exists() else []
    known = {scrobble_key(r) for r in recorded}
    _write(SCROBBLE_EXCLUSIONS_PATH, recorded + [g for g in ghosts if scrobble_key(g) not in known])
    gone = {scrobble_key(g) for g in ghosts}
    _write(SCROBBLES_PATH, [r for r in _read(SCROBBLES_PATH) if scrobble_key(r) not in gone])
    tracks = _read(TRACKS_PATH)
    for t in tracks:
        n = minus.get(metrics._name_key(t))
        if n:
            t["play_count"] = int(t.get("play_count") or 0) - n
    _write(TRACKS_PATH, tracks)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args(argv)
    ghosts = find_ghosts(_read(SCROBBLES_PATH))
    reasons = Counter(g["reason"] for g in ghosts)
    days = Counter(g["scrobbled_at"][:10] for g in ghosts)
    print(f"{len(ghosts)} ghost scrobbles: {dict(reasons)}")
    for day, n in days.most_common(10):
        print(f"  {day}  {n}")
    if args.apply and ghosts:
        apply(ghosts)
        print("Applied: see scrobble_exclusions.jsonl")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
