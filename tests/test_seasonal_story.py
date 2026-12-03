"""Mood-first seasonal fields over alias-aware, full-history plays."""

import json
from dataclasses import replace
from datetime import datetime

import pytest
import app.data as data
import app.metrics as metrics
from app.main import api_seasonal


@pytest.fixture
def story(tmp_path):
    def load(tracks, plays, season="winter"):
        scrobbles = []
        for artist, track, stamp, count in plays:
            date = datetime.fromisoformat(stamp)
            scrobbles.extend([
                {"artist": artist, "track": track, "scrobbled_at": stamp,
                 "year": date.year, "month": date.month}
            ] * count)
        tp, sp = tmp_path / "tracks.jsonl", tmp_path / "scrobbles.jsonl"
        tp.write_text("".join(json.dumps(t) + "\n" for t in tracks), encoding="utf-8")
        sp.write_text("".join(json.dumps(s) + "\n" for s in scrobbles), encoding="utf-8")
        with data.use_paths(tp, sp):
            return json.loads(json.dumps(api_seasonal(season)))
    return load


def test_mood_mass_and_feature_means(story):
    tracks = [
        {"artist": "A", "track": "One", "identity_aliases": [["Alias", "Old"]],
         "mood_tags": ["Calm", "Dark", "Calm"],
         "audio_features": {"energy": 0.2, "valence": 0.0}},
        {"artist": "B", "track": "Two", "mood_tags": ["Calm"],
         "audio_features": {"energy": 0.8}},
        {"artist": "C", "track": "Three", "mood_tags": ["Bright"],
         "audio_features": {"energy": 0.5, "valence": 0.9}},
    ]
    plays = [
        ("Alias", "Old", "2024-12-01", 20),
        ("B", "Two", "2025-01-01", 10),
        ("A", "One", "2025-03-01", 10),
        ("C", "Three", "2025-07-01", 20),
        ("Unknown", "Missing", "2025-10-01", 50),
    ]
    body = story(tracks, plays)
    assert body["mood_profile"] == [
        {"mood": "Calm", "share": 0.6667, "rest_share": 0.1667},
        {"mood": "Dark", "share": 0.3333, "rest_share": 0.1667},
        {"mood": "Bright", "share": 0.0, "rest_share": 0.6667},
    ]
    for field in ("share", "rest_share"):
        assert sum(row[field] for row in body["mood_profile"]) == pytest.approx(1, abs=0.0002)
    assert body["vibe"] == {"energy": 0.4, "valence": 0.0,
                            "rest_energy": 0.4, "rest_valence": 0.6}
    assert body["compass"] == {
        "winter": {"energy": 0.4, "valence": 0.0, "plays": 30},
        "spring": {"energy": None, "valence": None, "plays": 10},
        "summer": {"energy": 0.5, "valence": 0.9, "plays": 20},
        "fall": {"energy": None, "valence": None, "plays": 50},
    }
    for season, values in body["compass"].items():
        other = story(tracks, plays, season)
        for feature in ("energy", "valence"):
            assert other["vibe"][feature] == values[feature]


def test_feature_threshold_is_per_feature_and_side(story):
    tracks = [
        {"artist": "A", "track": "One", "audio_features": {"energy": 0.12345}},
        {"artist": "B", "track": "Two", "audio_features": {"valence": 0.98765}},
    ]
    body = story(tracks, [
        ("A", "One", "2025-01-01", 20), ("B", "Two", "2025-01-01", 19),
        ("A", "One", "2025-03-01", 19), ("B", "Two", "2025-03-01", 20),
    ])
    assert body["vibe"] == {"energy": 0.123, "valence": None,
                            "rest_energy": None, "rest_valence": 0.988}


@pytest.mark.parametrize("season", ["winter", "summer"])
def test_empty_sides(story, season):
    body = story([{"artist": "A", "track": "One", "mood_tags": ["Calm"]}],
                 [("A", "One", "2025-01-01", 1)], season)
    assert body["mood_profile"] == [{"mood": "Calm", "share": float(season == "winter"),
                                     "rest_share": float(season != "winter")}]
    assert all(value is None for value in body["vibe"].values())
    empty = story([], [], season)
    assert empty["mood_profile"] == empty["only_here"] == empty["season_years"] == []
    assert all(row["plays"] == 0 for row in empty["compass"].values())


def test_only_here_identity_thresholds_order_and_artwork(story):
    tracks = [
        {"artist": "Alpha", "track": "Hit", "album": "Disc",
         "identity_aliases": [["Old Alpha", "Old Hit"]]},
        {"artist": "Alpha", "track": "Cover", "album": "Disc", "artwork_url": "album.jpg"},
        {"artist": "Beta", "track": "Hit", "artwork_url": "track.jpg"},
        {"artist": "Exact", "track": "Hit"},
        {"artist": "Low Share", "track": "Hit"},
        {"artist": "Low Plays", "track": "Hit"},
    ]
    body = story(tracks, [
        ("Old Alpha", "Old Hit", "2025-01-01", 12),
        ("Beta", "Hit", "2025-01-01", 12),
        ("Exact", "Hit", "2025-01-01", 14), ("Exact", "Hit", "2025-07-01", 6),
        ("Low Share", "Hit", "2025-01-01", 9), ("Low Share", "Hit", "2025-07-01", 4),
        ("Low Plays", "Hit", "2025-01-01", 7),
        ("Unknown", "Orphan", "2025-01-01", 8),
    ])
    assert body["only_here"] == [
        {"name": "Exact", "plays": 14, "season_share": 0.7,
         "top_track": {"track": "Hit", "plays": 14}, "artwork_url": None},
        {"name": "Alpha", "plays": 12, "season_share": 1.0,
         "top_track": {"track": "Hit", "plays": 12}, "artwork_url": "album.jpg"},
        {"name": "Beta", "plays": 12, "season_share": 1.0,
         "top_track": {"track": "Hit", "plays": 12}, "artwork_url": "track.jpg"},
        {"name": "Unknown", "plays": 8, "season_share": 1.0,
         "top_track": {"track": "Orphan", "plays": 8}, "artwork_url": None},
    ]
    artwork = {row["artist"]: row["artwork_url"] for row in body["top_tracks"]}
    assert artwork["Alpha"] == "album.jpg"
    assert artwork["Beta"] == "track.jpg"
    assert artwork["Exact"] is None


def test_staples_by_season_year(story):
    body = story([{"artist": "A", "track": "One"}], [
        ("A", "One", "2023-12-01", 2), ("A", "One", "2024-01-01", 3),
        ("A", "One", "2024-12-01", 4), ("A", "One", "2026-02-01", 5),
        ("Unknown", "Orphan", "2027-12-01", 1),
        ("A", "One", "2024-07-01", 10),
    ])
    assert body["season_years"] == [2024, 2025, 2026, 2028]
    assert body["season_years"] == [row["season_year"] for row in body["years"]]
    staple, = body["staples"]
    assert staple["years"] == [2024, 2025, 2026]
    assert staple["by_year"] == {"2024": 5, "2025": 4, "2026": 5}
    assert sum(staple["by_year"].values()) == staple["plays"]


def test_artist_limit_top_track_and_single_scrobble_pass(story, monkeypatch):
    class SinglePass(list):
        def __iter__(self):
            assert not getattr(self, "visited", False)
            self.visited = True
            return super().__iter__()

    def snapshot():
        snap = data.get_snapshot()
        return replace(snap, scrobbles=SinglePass(snap.scrobbles))

    monkeypatch.setattr(metrics, "get_snapshot", snapshot)
    tracks, plays = [], []
    for i in range(10):
        artist = f"Artist {i:02}"
        tracks.extend([{"artist": artist, "track": "Hit"},
                       {"artist": artist, "track": "Other"}])
        plays.extend([(artist, "Hit", "2025-01-01", 8),
                      (artist, "Other", "2025-02-01", 2)])
    body = story(tracks, plays)
    assert [row["name"] for row in body["only_here"]] == [f"Artist {i:02}" for i in range(8)]
    assert all(row["plays"] == 10 and row["top_track"] == {"track": "Hit", "plays": 8}
               for row in body["only_here"])
