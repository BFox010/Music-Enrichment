"""Apply the reviewed genre labels to Phase 8's rows, after the merge.

Phase 4c gives a track two or three parent genres, which split every play.
``docs/labels/genre_labels.jsonl`` holds one main genre per track. 4c's list is
regenerated each run, so labels must go on last. It stays as ``genres_derived``:
the switch can be undone, and an unlabelled (new) track gets its closest family.

After editing the label file, re-apply it without a pipeline run:
    python -m pipeline.genre_labels
"""

from __future__ import annotations

from pathlib import Path

from pipeline.config import REPO_ROOT, TRACKS_PATH, configure_logging, get_logger
from pipeline.schema import read_jsonl, write_jsonl

log = get_logger(__name__)

GENRE_LABELS_PATH: Path = REPO_ROOT / "docs" / "labels" / "genre_labels.jsonl"

# Phase 4c's vocabulary → the rubric's families (§2.2).
DERIVED_TO_FAMILY: dict[str, str] = {
    "Hip-Hop / Rap": "Hip-Hop",
    "R&B / Soul": "R&B / Soul",
    "Pop": "Pop",
    "Electronic": "Electronic / Dance",
    "Indie / Alternative": "Indie / Alternative",
    "Rock": "Rock / Punk / Emo",
    "Metal": "Metal / Hardcore",
    "Country / Folk": "Folk / Country / Singer-songwriter",
    "Jazz": "Jazz",
    "Experimental": "Other",
}

# A main genre that says "no answer" leaves the track unlabelled on the charts.
_ABSTAIN = frozenset({"unknown", "mixed"})

LabelIndex = dict[tuple[str, str], dict]


def load_labels(path: Path | None = None) -> LabelIndex:
    """Index labels by canonical id and by name pair.

    Both, because a canonical id moves when a row gains an ISRC or MBID, and a
    label must follow its track (the same reason Phase 8 matches on two keys).
    """
    path = GENRE_LABELS_PATH if path is None else path
    if not path.exists():
        log.warning("No genre labels at %s — every track falls back to its tags", path)
        return {}
    index: LabelIndex = {}
    for label in read_jsonl(path):
        index[("id", label["id"])] = label
        index.setdefault(("name", f"{label['artist_normalized']}|{label['track_normalized']}"), label)
    return index


def find_label(row: dict, labels: LabelIndex) -> dict | None:
    names = [(row.get("artist_normalized"), row.get("track_normalized"))]
    names += [tuple(a) for a in row.get("identity_aliases") or [] if len(a) == 2]
    keys = [("id", row.get("canonical_track_id"))] + [("name", f"{a}|{t}") for a, t in names]
    return next((labels[k] for k in keys if k in labels), None)


def derived_genres(new: dict, existing: dict | None) -> list[str]:
    """The tag-derived list for a merged row, never a label read back as a tag.

    ``existing["genres"]`` is the label once this module has run, so it only
    counts as derived on a row written before ``genres_derived`` existed.
    """
    if new.get("genres"):
        return list(new["genres"])
    existing = existing or {}
    if "genres_derived" in existing:
        return list(existing["genres_derived"] or [])
    return list(existing.get("genres") or [])


def apply_genre_label(row: dict, derived: list[str], labels: LabelIndex) -> None:
    """Set ``genres`` to one main genre, plus the label's detail fields, in place."""
    row["genres_derived"] = derived
    label = find_label(row, labels)
    if label is not None:
        primary = label["genre_primary"]
        row["genres"] = [] if primary in _ABSTAIN else [primary]
        row["genre_secondary"] = label.get("genre_secondary")
        row["genre_sub"] = list(label.get("genre_sub") or [])
        row["genre_source"] = "label"
        row["holiday"] = label.get("holiday")
        return
    row["genres"] = [DERIVED_TO_FAMILY.get(derived[0], "Other")] if derived else []
    row["genre_secondary"] = None
    row["genre_sub"] = []
    row["genre_source"] = "tags" if derived else None
    row["holiday"] = None


def relabel(tracks_path: Path, labels_path: Path | None = None) -> dict[str, int]:
    """Re-apply the labels to an existing tracks.jsonl without a pipeline run."""
    labels = load_labels(labels_path)
    rows = read_jsonl(tracks_path)
    for row in rows:
        apply_genre_label(row, derived_genres({}, row), labels)
    write_jsonl(rows, tracks_path)
    return {
        "total": len(rows),
        "labelled": sum(r["genre_source"] == "label" for r in rows),
        "from_tags": sum(r["genre_source"] == "tags" for r in rows),
        "no_genre": sum(not r["genres"] for r in rows),
        "holiday": sum(r["holiday"] is not None for r in rows),
    }


if __name__ == "__main__":
    configure_logging()
    log.info("Genre labels: %s", relabel(TRACKS_PATH))
