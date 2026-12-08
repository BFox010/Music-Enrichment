"""Build the genre, mood and tempo baselines from plan §5.

M0 is a fixed translation of old tags. Energy takes high (Hype, Fast, Dance)
before low (Slow, Sad), then mid. Brightness takes dark (Dark, Sad, Moody)
before bright (Happy, Sunny, Uplifting), then neutral. Love, Heartbreak,
Heavy Bass and Groove have no grid signal. An empty tag list gives unknown.

M1/M1g and T0/T1 record their thresholds in each verdict's `cuts` field.
Values on the thresholds occupy the middle bin. Fitting breaks equal scores
by proximity to the original cuts, then by the lower thresholds.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import sys
from bisect import bisect_left, bisect_right
from collections import Counter
from pathlib import Path
from statistics import quantiles

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pipeline.config import TRACKS_PATH  # noqa: E402
from pipeline.derive_genres import (  # noqa: E402
    GENRE_TAG_MAP, ITUNES_GENRE_MAP, normalize_tag_key,
)
from pipeline.schema import tag_tier  # noqa: E402
from scripts.draw_label_sets import g0_family  # noqa: E402
from scripts.label_vocab import GRID  # noqa: E402

HIP_HOP = "Hip-Hop"
SOUL = "R&B / Soul"
INDIE = "Indie / Alternative"
ROCK = "Rock / Punk / Emo"
METAL = "Metal / Hardcore"
ELECTRONIC = "Electronic / Dance"
FOLK = "Folk / Country / Singer-songwriter"
G0_FAMILIES = {
    "Hip-Hop / Rap": HIP_HOP, "R&B / Soul": SOUL, "Pop": "Pop",
    "Electronic": ELECTRONIC, "Indie / Alternative": INDIE, "Rock": ROCK,
    "Metal": METAL, "Country / Folk": FOLK, "Jazz": "Jazz",
    "Experimental": "Other", "unknown": "unknown",
}
TAG_GENRES = {normalize_tag_key(tag): genres for tag, genres in GENRE_TAG_MAP.items()}
# Full-key repairs and normalized heads share the same vocabulary.
G1_HEADS = {
    "rap": HIP_HOP, "hip hop": HIP_HOP, "trap": HIP_HOP, "drill": HIP_HOP,
    "phonk": HIP_HOP,
    "pop": "Pop", "indie pop": INDIE, "dream pop": INDIE, "bedroom pop": INDIE,
    "art pop": INDIE, "synth pop": "Pop", "synthpop": "Pop",
    "rock": ROCK, "punk": ROCK, "emo": ROCK,
    "dance punk": ROCK, "new wave": ROCK,
    "metal": METAL, "metalcore": METAL, "deathcore": METAL, "hardcore": METAL,
    "soul": SOUL, "r b": SOUL, "rnb": SOUL, "funk": SOUL,
    "house": ELECTRONIC, "techno": ELECTRONIC, "electronic": ELECTRONIC,
    "electronica": ELECTRONIC, "disco": ELECTRONIC, "industrial": ELECTRONIC,
    "indietronica": INDIE, "neo psychedelia": INDIE, "jazz": "Jazz", "folk": FOLK,
}
MOOD_ENERGY = (("high", {"hype", "fast", "dance"}), ("low", {"slow", "sad"}))
MOOD_BRIGHTNESS = (("dark", {"dark", "sad", "moody"}),
                   ("bright", {"happy", "sunny", "uplifting"}))
GRID_CELLS = {axes: cell for cell, axes in GRID.items()}
ENERGY = ("low", "mid", "high")
BRIGHTNESS = ("dark", "neutral", "bright")
TEMPO = ("slow", "mid", "fast")
TEMPO_SEEDS = (95, 130)


def tag_family(tag: str) -> str | None:
    key = normalize_tag_key(tag)
    genres = TAG_GENRES.get(key, [])
    if key in G1_HEADS:
        return G1_HEADS[key]
    if len(genres) == 1:
        return G0_FAMILIES.get(genres[0], "Other")
    if not genres:
        return None
    words = key.split()
    first, last = words[0], words[-1]
    if last == "pop":
        return G1_HEADS.get(f"{first} pop", G1_HEADS[last])
    for head in ("hip hop", "r b", last):
        if (key == head or key.endswith(f" {head}")) and head in G1_HEADS:
            return G1_HEADS[head]
    return "Other"


def g1_genres(row: dict) -> tuple[str, str | None]:
    tier = tag_tier(row)
    tags = row.get("lastfm_tags") or []
    support = Counter()
    close = set()
    itunes = (row.get("itunes_genre") or "").strip()
    family = tag_family(itunes)
    if family is None and itunes.casefold() in ITUNES_GENRE_MAP:
        genres = ITUNES_GENRE_MAP[itunes.casefold()]
        family = G0_FAMILIES.get(genres[0], "Other") if genres else "Other"
    if family:
        support[family] += 3
        close.add(family)

    artist = (row.get("lastfm_artist_tags") or []) + (tags if tier == "artist" else [])
    for evidence, weight in (
        (tags if tier == "track" else [], 3),
        (row.get("discogs_styles") or [], 2),
        (tags if tier == "album" else [], 1.5),
        (artist, 1),
        (row.get("musicbrainz_genres") or [], 1),
    ):
        for tag in {normalize_tag_key(tag) for tag in evidence}:
            family = tag_family(tag)
            if family:
                support[family] += weight
                if weight >= 2:
                    close.add(family)
    ranked = sorted(support, key=lambda family: (-support[family], family))
    if not ranked:
        return "unknown", None
    primary, *others = ranked
    if others and support[primary] == support[others[0]]:
        return "mixed", None
    secondary = next((family for family in others
                      if family in close and support[family] >= 0.6 * support[primary]), None)
    return primary, secondary


def m0_axes(tags: list[str]) -> tuple[str | None, str | None]:
    if not tags:
        return None, None
    keys = {tag.strip().casefold() for tag in tags}
    energy = next((axis for axis, triggers in MOOD_ENERGY if keys & triggers), "mid")
    brightness = next((axis for axis, triggers in MOOD_BRIGHTNESS if keys & triggers), "neutral")
    return energy, brightness


def feature(row: dict, key: str) -> float | None:
    value = (row.get("audio_features") or {}).get(key)
    if type(value) in (int, float) and math.isfinite(value):
        return value
    return None


def bucket(value: float, cuts: tuple[float, float]) -> int:
    return 0 if value < cuts[0] else 2 if value > cuts[1] else 1


def fit_cuts(samples: list[tuple[float, int]], seeds: tuple[float, float],
             first: int, last: int) -> tuple[float, float]:
    """Maximize agreement on a 0.05 grid whose bounds are given in ticks."""
    if not samples:
        return seeds
    values = [sorted(value for value, target in samples if target == bin_)
              for bin_ in range(3)]
    low, mid, high = values
    best_pair = best_lower = None
    cuts = seeds
    # The agreement objective separates into contributions from each cut.
    for tick in range(first, last + 1):
        cut = tick / 20
        if best_lower is not None:
            lower_score, lower_distance, lower_tick = best_lower
            score = lower_score + bisect_right(mid, cut) + len(high) - bisect_right(high, cut)
            distance = lower_distance - abs(tick - seeds[1] * 20)
            pair = (score, distance, lower_tick, -tick)
            if best_pair is None or pair > best_pair:
                best_pair = pair
                cuts = (-lower_tick / 20, cut)
        candidate = (bisect_left(low, cut) - bisect_left(mid, cut),
                     -abs(tick - seeds[0] * 20), -tick)
        if best_lower is None or candidate > best_lower:
            best_lower = candidate
    return cuts


def library_cuts(tracks: list[dict], key: str) -> tuple[float, float]:
    values = [value for track in tracks if (value := feature(track, key)) is not None]
    if not values:
        return 1 / 3, 2 / 3
    return tuple(quantiles(values, n=3, method="inclusive"))


def _mood_samples(dev: list[dict], key: str, axis: int,
                  values: tuple[str, ...]) -> list[tuple[float, int]]:
    return [(value, values.index(GRID[row["mood_primary"]][axis]))
            for row in dev if row.get("mood_primary") in GRID
            and (value := feature(row, key)) is not None]


def calibrate(tracks: list[dict], owner: list[dict] | None) -> dict:
    cuts = {key: library_cuts(tracks, key) for key in ("energy", "valence")}
    cuts["tempo"] = TEMPO_SEEDS
    if owner is None:
        return cuts
    by_id = {row["canonical_track_id"]: row for row in tracks}
    dev = [{**by_id[row["canonical_track_id"]], **row} for row in owner
           if row["canonical_track_id"] in by_id]
    for key, axis, values in (("energy", 0, ENERGY), ("valence", 1, BRIGHTNESS)):
        cuts[key] = fit_cuts(_mood_samples(dev, key, axis, values), cuts[key], 0, 20)
    cuts["valence_by_g0"] = {}
    for group, hip_hop in (("Hip-Hop", True), ("rest", False)):
        subset = [row for row in dev if (g0_family(row) == "Hip-Hop / Rap") == hip_hop]
        samples = _mood_samples(subset, "valence", 1, BRIGHTNESS)
        cuts["valence_by_g0"][group] = fit_cuts(samples, cuts["valence"], 0, 20)
    tempo = [(value, TEMPO.index(row["tempo_feel"])) for row in dev
             if row.get("tempo_feel") in TEMPO and (value := feature(row, "tempo")) is not None]
    if tempo:
        bpms = [*TEMPO_SEEDS, *(value for value, _ in tempo)]
        cuts["tempo"] = fit_cuts(tempo, TEMPO_SEEDS, max(0, math.floor(min(bpms) * 20) - 1),
                                 math.ceil(max(bpms) * 20) + 1)
    return cuts


def _mood(label: str, energy: str | None, brightness: str | None, **extra) -> dict:
    return {"baseline": label, "mood_primary": GRID_CELLS.get((energy, brightness), "unknown"),
            "energy": energy, "brightness": brightness, **extra}


def verdicts(track: dict, cuts: dict) -> list[dict]:
    g0 = G0_FAMILIES.get(g0_family(track), "Other")
    primary, secondary = g1_genres(track)
    rows = [
        {"baseline": "G0", "genre_primary": g0, "genre_secondary": None},
        {"baseline": "G1", "genre_primary": primary, "genre_secondary": secondary},
        _mood("M0", *m0_axes(track.get("mood_tags") or [])),
    ]
    energy, valence, tempo = (feature(track, key) for key in ("energy", "valence", "tempo"))
    by_g0 = cuts.get("valence_by_g0")
    mood_cuts = [("M1", cuts["valence"])]
    if by_g0 is not None:
        mood_cuts.append(("M1g", by_g0["Hip-Hop" if g0 == HIP_HOP else "rest"]))
    for label, valence_cuts in mood_cuts:
        known = energy is not None and valence is not None
        rows.append(_mood(label, ENERGY[bucket(energy, cuts["energy"])] if known else None,
                          BRIGHTNESS[bucket(valence, valence_cuts)] if known else None,
                          cuts={"energy": cuts["energy"], "valence": valence_cuts}))
    tempo_feel = TEMPO[bucket(tempo, cuts["tempo"])] if tempo is not None else "unknown"
    tempo_row = {"tempo_feel": tempo_feel, "cuts": {"tempo": cuts["tempo"]}}
    rows.append({"baseline": "T0", **tempo_row})
    rows.append({"baseline": "T1", **tempo_row,
                 "double_time_candidate": tempo is not None and tempo >= 140
                 and g0 in (HIP_HOP, SOUL)})
    return [{"id": track["canonical_track_id"], **row} for row in rows]


def read_csv(path: Path) -> list[dict]:
    with path.open(encoding="utf-8-sig", newline="") as fh:
        return list(csv.DictReader(fh))


def read_jsonl(path: Path) -> list[dict]:
    with path.open(encoding="utf-8") as fh:
        return [json.loads(line) for line in fh if line.strip()]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--ids", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--fit-owner", type=Path)
    parser.add_argument("--tracks", type=Path, default=TRACKS_PATH)
    args = parser.parse_args(argv)
    try:
        ids = list(dict.fromkeys(row["canonical_track_id"] for row in read_csv(args.ids)))
        tracks = read_jsonl(args.tracks)
        by_id = {row["canonical_track_id"]: row for row in tracks}
        missing = [track_id for track_id in ids if track_id not in by_id]
        if missing:
            raise ValueError(f"{len(missing)} IDs missing from tracks, e.g. {missing[0]}")
        owner = read_csv(args.fit_owner) if args.fit_owner else None
        cuts = calibrate(tracks, owner)
        args.out.parent.mkdir(parents=True, exist_ok=True)
        with args.out.open("w", encoding="utf-8", newline="\n") as fh:
            for track_id in ids:
                for row in verdicts(by_id[track_id], cuts):
                    fh.write(json.dumps(row, ensure_ascii=False) + "\n")
    except (OSError, ValueError, KeyError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    print(f"Cuts: {json.dumps(cuts)}")
    print(f"Wrote baselines for {len(ids)} tracks to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
