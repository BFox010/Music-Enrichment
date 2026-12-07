"""Build blind evidence packets for genre and mood labelling."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import sys
from collections import defaultdict
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pipeline.config import REPO_ROOT  # noqa: E402
from pipeline.enrich_discogs import _extract_discogs_match, _query_for_track  # noqa: E402

FORBIDDEN = {
    "mood_tags", "mood_source", "mood_confidence", "mood_distance",
    "mood_tag_sources", "mood_tag_removed", "genres", "genre_backfill",
    "playlists", "curation_state", "saturation_tier", "play_count",
    "itunes_play_count", "itunes_skip_count", "peak_year", "first_scrobbled",
    "last_scrobbled",
}
AUDIO_SOURCE_NOTE = (
    "vendor estimate (Spotify-style); may be wrong, esp. tempo halving/doubling"
)


def _check_blind(value: object, path: tuple[str, ...] = ()) -> None:
    if isinstance(value, dict):
        for key, child in value.items():
            child_path = (*path, key)
            # Discogs release genres are raw evidence. The row's genres are derived.
            if key in FORBIDDEN and child_path != ("discogs", "genres"):
                raise ValueError(f"Forbidden packet key: {'.'.join(child_path)}")
            _check_blind(child, child_path)
    elif isinstance(value, list):
        for i, child in enumerate(value):
            _check_blind(child, (*path, str(i)))


def _discogs_evidence(row: dict, cache: dict) -> dict | None:
    _, key = _query_for_track(row, token="")
    entry = cache.get(key)
    # An empty search is the newest verdict (row styles may predate #184's
    # top-result fix); only a missing or failed lookup falls back to the row.
    if isinstance(entry, dict) and not entry.get("_error"):
        styles, genres, title = _extract_discogs_match(entry)
        source = "cache"
    else:
        styles = row.get("discogs_styles")
        genres = row.get("discogs_genres") or []
        title = row.get("discogs_match_title") or None
        if not (styles or genres or title):
            return None
        source = "row"
    return {
        "level": "album/release",
        "styles": styles,
        "genres": genres,
        "match_title": title,
        "from": source,
    }


def _packet(row: dict, cache: dict, commit: str) -> dict:
    duration = row.get("duration_ms")
    listeners = row.get("lastfm_listeners")
    audio = row.get("audio_features")
    if audio is not None:
        audio = {"source_note": AUDIO_SOURCE_NOTE,
                 **{k: v for k, v in audio.items() if k != "source_note"}}
    lastfm_tags = row.get("lastfm_tags")
    artist_tags = row.get("lastfm_artist_tags")
    packet = {
        "id": row["canonical_track_id"],
        "artist": row["artist"],
        "title": row["track"],
        "album": row.get("album"),
        "year": row.get("release_year"),
        "duration_s": round(duration / 1000) if duration is not None else None,
        "lastfm_listeners": int(listeners) if listeners is not None else None,
        "audio_features": audio,
        "lastfm_tags": (
            {"level": row.get("lastfm_tags_source") or None, "tags": lastfm_tags}
            if lastfm_tags else None
        ),
        "lastfm_artist_tags": {"level": "artist", "tags": artist_tags} if artist_tags else None,
        "discogs": _discogs_evidence(row, cache),
        "musicbrainz_genres": row.get("musicbrainz_genres") or None,
        "itunes_genre": row.get("itunes_genre") or None,
        "snapshot": commit,
    }
    _check_blind(packet)
    payload = json.dumps(packet, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    packet["content_sha256"] = hashlib.sha256(payload.encode("utf-8")).hexdigest()
    return packet


def _chunk_rows(rows: list[dict], size: int) -> list[list[dict]]:
    groups = defaultdict(list)
    for row in rows:
        groups[row["artist_normalized"], (row.get("album") or "").casefold()].append(row)

    chunks = []
    current = []
    for key in sorted(groups):
        group = groups[key]
        group.sort(key=lambda row: (row["track_normalized"], row["canonical_track_id"]))
        for start in range(0, len(group), size):
            piece = group[start:start + size]
            if len(current) + len(piece) > size:
                chunks.append(current)
                current = []
            current.extend(piece)
    if current:
        chunks.append(current)
    return chunks


def _read_snapshot(path: Path) -> tuple[str, str]:
    try:
        fields = dict(line.split("=", 1) for line in path.read_text(encoding="utf-8").splitlines())
        return fields["commit"], fields["tracks_sha256"]
    except FileNotFoundError:
        raise ValueError(f"No SNAPSHOT at {path}. Run --pin first.") from None
    except (ValueError, KeyError):
        raise ValueError(f"Invalid SNAPSHOT at {path}. Run --pin again.") from None


def _read_tracks(data: bytes, path: Path) -> list[dict]:
    rows = []
    for line_no, line in enumerate(data.decode("utf-8").split("\n"), start=1):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError as exc:
            raise ValueError(f"{path}:{line_no}: invalid JSONL row: {exc}") from exc
        if not isinstance(row, dict):
            raise ValueError(f"{path}:{line_no}: expected a JSON object")
        rows.append(row)
    return rows


def _select_rows(rows: list[dict], path: Path) -> list[dict]:
    with path.open(encoding="utf-8-sig", newline="") as fh:
        reader = csv.DictReader(fh)
        if "canonical_track_id" not in (reader.fieldnames or []):
            raise ValueError(f"{path} requires a canonical_track_id column")
        ids = {(row["canonical_track_id"] or "").strip() for row in reader}

    known_ids = {row["canonical_track_id"] for row in rows}
    unknown = ids - known_ids
    if unknown:
        raise ValueError("Unknown canonical_track_id values: " + ", ".join(map(repr, sorted(unknown))))
    return [row for row in rows if row["canonical_track_id"] in ids]


def _write_packets(out: Path, packet_chunks: list[list[dict]], manifest: dict, force: bool) -> None:
    out.mkdir(parents=True, exist_ok=True)
    existing = list(out.iterdir())
    if existing and not force:
        raise ValueError(f"Output directory {out} is non-empty. Use --force to rebuild.")
    for path in existing:
        if (path.name == "MANIFEST.json" or path.match("chunk_*.jsonl")) and (
            path.is_symlink() or path.is_file()
        ):
            path.unlink()

    for i, packets in enumerate(packet_chunks, start=1):
        filename = f"chunk_{i:03d}.jsonl"
        content = "".join(json.dumps(packet, ensure_ascii=False) + "\n" for packet in packets)
        data = content.encode("utf-8")
        (out / filename).write_bytes(data)
        manifest["chunks"].append({
            "file": filename,
            "sha256": hashlib.sha256(data).hexdigest(),
            "count": len(packets),
            "ids": [packet["id"] for packet in packets],
        })
    (out / "MANIFEST.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n"
    )


def main(argv: list[str] | None = None) -> int:
    labels_dir = REPO_ROOT / "docs" / "labels"
    snapshot = labels_dir / "SNAPSHOT"
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--pin", metavar="COMMIT_SHA")
    mode.add_argument("--ids", type=Path, metavar="CSV")
    mode.add_argument("--all", action="store_true")
    parser.add_argument("--tracks", type=Path, default=REPO_ROOT / "tracks.jsonl")
    parser.add_argument("--discogs-cache", type=Path, default=REPO_ROOT / ".cache" / "discogs.json")
    parser.add_argument("--out", type=Path, default=labels_dir / "packets")
    parser.add_argument("--chunk-size", type=int, default=50)
    parser.add_argument("--allow-drift", action="store_true")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args(argv)
    if args.chunk_size < 1:
        parser.error("--chunk-size must be positive")

    try:
        if args.pin is None:
            commit, pinned_hash = _read_snapshot(snapshot)
        data = args.tracks.read_bytes().replace(b"\r\n", b"\n")
        tracks_hash = hashlib.sha256(data).hexdigest()
        if args.pin is not None:
            labels_dir.mkdir(parents=True, exist_ok=True)
            snapshot.write_text(
                f"commit={args.pin}\ntracks_sha256={tracks_hash}\n", encoding="utf-8", newline="\n"
            )
            return 0
        if tracks_hash != pinned_hash and not args.allow_drift:
            raise ValueError(f"{args.tracks} does not match SNAPSHOT. Use --allow-drift to build anyway.")

        rows = _read_tracks(data, args.tracks)
        if args.ids is not None:
            rows = _select_rows(rows, args.ids)
        try:
            cache = json.loads(args.discogs_cache.read_text(encoding="utf-8"))
        except FileNotFoundError:
            cache = {}
        if not isinstance(cache, dict):
            raise ValueError(f"{args.discogs_cache} must contain a JSON object")

        packet_chunks = [
            [_packet(row, cache, commit) for row in chunk]
            for chunk in _chunk_rows(rows, args.chunk_size)
        ]
        manifest = {
            "snapshot": commit,
            "tracks_sha256": tracks_hash,
            "chunk_size": args.chunk_size,
            "selection": "all" if args.ids is None else f"ids:{args.ids.name}",
            "chunks": [],
        }
        _write_packets(args.out, packet_chunks, manifest, args.force)
    except (OSError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
