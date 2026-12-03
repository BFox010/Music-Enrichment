import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

from pipeline import ingest_scrobbles
from pipeline.exclusions import scrobble_key
from pipeline.ingest_scrobbles import ingest_from_records

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import find_ghost_scrobbles as ghosts  # noqa: E402

T0 = datetime(2025, 2, 25, 9, tzinfo=timezone.utc)


def _row(seconds, track, artist="Band"):
    stamp = (T0 + timedelta(seconds=seconds)).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {"artist": artist, "track": track, "artist_normalized": artist.lower(),
            "track_normalized": track.lower(), "scrobbled_at": stamp}


def _loop(track, start, period, n):
    return [_row(start + i * period, track) for i in range(n)]


def test_two_loops_at_once_lose_their_repeats_but_keep_first_plays():
    rows = _loop("a", 0, 238, 8) + _loop("b", 100, 300, 6)
    found = ghosts.find_ghosts(rows)
    assert len(found) == 7 + 5 and {g["reason"] for g in found} == {"stacked-loop"}
    kept = {scrobble_key(r) for r in rows} - {scrobble_key(g) for g in found}
    assert kept == {scrobble_key(rows[0]), scrobble_key(rows[8])}


def test_a_lone_repeat_and_ordinary_listening_stay():
    rows = _loop("a", 0, 238, 10) + [_row(5000 + i * 200, f"t{i}") for i in range(10)]
    assert ghosts.find_ghosts(rows) == []


def test_a_loop_beside_short_runs_is_not_stacked():
    rows = _loop("a", 0, 238, 8) + _loop("b", 100, 300, 4)
    assert ghosts.find_ghosts(rows) == []


def test_double_submit_within_seconds():
    rows = [_row(0, "a"), _row(3, "a"), _row(400, "a")]
    found = ghosts.find_ghosts(rows)
    assert [(g["scrobbled_at"], g["reason"]) for g in found] == [(rows[1]["scrobbled_at"], "double-submit")]


def _rec(uts, track="Roads"):
    return {"artist": {"#text": "Portishead", "mbid": ""}, "name": track,
            "album": {"#text": "Dummy", "mbid": ""}, "date": {"uts": uts, "#text": ""}}


def test_ingest_drops_excluded_plays_from_disk_and_export(tmp_path, monkeypatch):
    out = tmp_path / "s.jsonl"
    ingest_from_records([_rec("1730606040"), _rec("1705320000")], output_path=out, mode="replace")
    bad = scrobble_key(json.loads(out.read_text().splitlines()[0]))
    monkeypatch.setattr(ingest_scrobbles, "load_exclusions", lambda: {bad})
    # The excluded play is on disk and in the export again: it goes, and that isn't a shrink.
    n = ingest_from_records([_rec("1730606040"), _rec("1705320000")], output_path=out, mode="append")
    rows = [json.loads(line) for line in out.read_text().splitlines() if line]
    assert n == 1 and [scrobble_key(r) for r in rows] != [bad] and len(rows) == 1
    n = ingest_from_records([_rec("1730606040"), _rec("1705320000")], output_path=out, mode="append")
    assert n == 1
