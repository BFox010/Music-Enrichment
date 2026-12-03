"""Scrobbles proven not to be listening, kept out of scrobbles.jsonl for good.

scrobble_exclusions.jsonl holds each removed row whole, plus a ``reason``
("stacked-loop" | "double-submit"); deleting a line restores that play on the
next ingest or sync. scripts/find_ghost_scrobbles.py finds and applies them.
"""

from __future__ import annotations

import json
from pathlib import Path

from pipeline.config import SCROBBLE_EXCLUSIONS_PATH


def scrobble_key(row: dict) -> tuple[str, str, str]:
    """The ingest dedupe key: (scrobbled_at, artist_normalized, track_normalized)."""
    return (row["scrobbled_at"], row["artist_normalized"], row["track_normalized"])


def load_exclusions(path: Path = SCROBBLE_EXCLUSIONS_PATH) -> set[tuple[str, str, str]]:
    if not path.exists():
        return set()
    keys = set()
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            if line.strip():
                keys.add(scrobble_key(json.loads(line)))
    return keys
