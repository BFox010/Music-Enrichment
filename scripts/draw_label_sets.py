"""Draw the test and development track IDs for the owner's blind labels (plan §6.1).

Each play band gets a fixed quota. Within a band, tracks are sorted by period,
listener band, G0 family and a seeded hash, then picked at even intervals, so
every stratum is spread across the sample without needing a quota per cell.
The test set is drawn first and the development set from what remains, so the
two never overlap. Each row records its selection probability, which the
scorer uses to weight share estimates (plan §6.1).
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import sys
from collections import Counter
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pipeline.config import REPO_ROOT  # noqa: E402
from pipeline.derive_genres import _genres_from_itunes, _genres_from_tags  # noqa: E402

SEED = "atlas-labels-2026-12-07"
TEST_QUOTA = {"top": 50, "upper": 40, "repeat": 30, "once": 30}
DEV_QUOTA = {"top": 35, "upper": 25, "repeat": 20, "once": 20}
FIELDS = ["canonical_track_id", "play_band", "period", "listener_band",
          "g0_family", "selection_prob"]
# Shown to the owner for the Hip-Hop split question (Q3); kept out of both sets.
Q3_TRACKS = {
    ("danny brown", "grown up"), ("a ap rocky", "lord pretty flacko jodye 2 lpfj2"),
    ("freddie dredd", "in my blood feat genshin slim guerilla"), ("baby keem", "stats"),
    ("game", "hate it or love it feat 50 cent"),
    ("danger mouse and black thought", "strangers feat a ap rocky and run the jewels"),
    ("travis scott", "lost forever feat westside gunn"),
    ("kendrick lamar", "for sale interlude"), ("kendrick lamar", "for sale"),
    ("mac miller", "love lost"), ("nappy roots", "no static feat greg nice"),
}


def g0_family(row: dict) -> str:
    """Today's genres collapsed to one, by the fixed source priority of G0 (§5)."""
    tier = row.get("lastfm_tags_source")
    tags = row.get("lastfm_tags") or []
    for genres in (
        _genres_from_itunes(row.get("itunes_genre")),
        _genres_from_tags(tags) if tier == "track" else [],
        _genres_from_tags(row.get("discogs_styles") or []),
        _genres_from_tags(tags) if tier == "album" else [],
        _genres_from_tags(row.get("lastfm_artist_tags") or []),
        _genres_from_tags(tags) if tier == "artist" else [],
        row.get("genres") or [],
    ):
        if genres:
            return genres[0]
    return "unknown"


def _period(row: dict) -> str:
    year = int((row.get("first_scrobbled") or "0000")[:4])
    return "<=2022" if year <= 2022 else ("2023-24" if year <= 2024 else "2025-26")


def _listener_band(row: dict) -> str:
    n = row.get("lastfm_listeners")
    if n is None or int(n) < 10_000:
        return "<10k"
    return "10k-50k" if int(n) < 50_000 else ">50k"


def _hash(track_id: str) -> str:
    return hashlib.sha256(f"{SEED}:{track_id}".encode("utf-8")).hexdigest()


def annotate(rows: list[dict]) -> list[dict]:
    ranked = sorted(rows, key=lambda r: (-int(r.get("play_count") or 0), r["canonical_track_id"]))
    out = []
    for rank, row in enumerate(ranked, start=1):
        plays = int(row.get("play_count") or 0)
        band = ("top" if rank <= 440 else "upper" if rank <= 1327
                else "repeat" if plays >= 2 else "once")
        out.append({
            "canonical_track_id": row["canonical_track_id"],
            "key": (row.get("artist_normalized"), row.get("track_normalized")),
            "play_band": band,
            "period": _period(row),
            "listener_band": _listener_band(row),
            "g0_family": g0_family(row),
        })
    return out


def _systematic(pool: list[dict], n: int) -> list[dict]:
    pool = sorted(pool, key=lambda r: (r["period"], r["listener_band"], r["g0_family"],
                                       _hash(r["canonical_track_id"])))
    if n >= len(pool):
        return pool
    step = len(pool) / n
    start = int(_hash("start")[:8], 16) / 0xFFFFFFFF * step
    return [pool[int(start + i * step)] for i in range(n)]


def draw(tracks: list[dict], quota: dict[str, int], exclude: set[str]) -> list[dict]:
    picked = []
    for band, n in quota.items():
        pool = [t for t in tracks if t["play_band"] == band and t["canonical_track_id"] not in exclude]
        for t in _systematic(pool, n):
            picked.append({**{k: t[k] for k in FIELDS[:-1]},
                           "selection_prob": f"{min(1.0, n / len(pool)):.6f}"})
    return sorted(picked, key=lambda r: r["canonical_track_id"])


def _write(path: Path, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="\n") as fh:
        writer = csv.DictWriter(fh, fieldnames=FIELDS, lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--tracks", type=Path, default=REPO_ROOT / "tracks.jsonl")
    parser.add_argument("--out", type=Path, default=REPO_ROOT / "docs" / "labels" / "gold")
    args = parser.parse_args(argv)

    rows = [json.loads(line) for line in args.tracks.read_text(encoding="utf-8").splitlines() if line.strip()]
    tracks = annotate(rows)
    q3 = {t["canonical_track_id"] for t in tracks if t["key"] in Q3_TRACKS}
    if len(q3) < 10:
        print(f"Error: only {len(q3)} of the 10 Q3 tracks found", file=sys.stderr)
        return 1
    test = draw(tracks, TEST_QUOTA, q3)
    dev = draw(tracks, DEV_QUOTA, q3 | {t["canonical_track_id"] for t in test})
    _write(args.out / "test_ids.csv", test)
    _write(args.out / "dev_ids.csv", dev)

    for name, picked in (("test", test), ("dev", dev)):
        print(f"{name}: {len(picked)} tracks")
        for field in ("play_band", "period", "listener_band"):
            print(f"  {field}: {dict(sorted(Counter(r[field] for r in picked).items()))}")
        print(f"  g0_family: {dict(Counter(r['g0_family'] for r in picked).most_common())}")
    print(f"Q3 tracks excluded: {len(q3)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
