"""Seasonal API contracts over temporary, alias-aware JSONL history."""

import json
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

import app.data as data
from app.main import app
from app.metrics import window_predicate


@pytest.fixture
def seasonal_client(tmp_path):
    def library(tracks, plays):
        rows = []
        for artist, title, stamp, count in plays:
            d = datetime.fromisoformat(stamp)
            rows.extend([{"artist": artist, "track": title, "scrobbled_at": stamp + "Z",
                          "year": d.year, "month": d.month, "hour": d.hour,
                          "day_of_week": d.weekday()}] * count)
        tp, sp = tmp_path / "tracks.jsonl", tmp_path / "scrobbles.jsonl"
        tp.write_text("".join(json.dumps(t) + "\n" for t in tracks), encoding="utf-8")
        sp.write_text("".join(json.dumps(s) + "\n" for s in reversed(rows)), encoding="utf-8")
        return data.use_paths(tp, sp)
    tracks = [
        {"artist": "A", "track": "Staple", "canonical_track_id": "a",
         "identity_aliases": [["old", "title"]], "genres": ["Rock", "Rock"],
         "mood_tags": ["Calm"]},
        {"artist": "B", "track": "Twice", "canonical_track_id": "b", "genres": ["Pop"]},
        {"artist": "C", "track": "Rare", "canonical_track_id": "c", "genres": ["Rare"]},
    ]
    plays = [
        ("Old", "Title", "2023-12-01T10:00:00", 4),
        ("A", "Staple", "2024-01-01T10:00:00", 4),
        ("A", "Staple", "2024-12-01T10:00:00", 4),
        ("A", "Staple", "2026-02-01T10:00:00", 4),
        ("B", "Twice", "2025-01-01T20:00:00", 5),
        ("B", "Twice", "2026-01-01T20:00:00", 5),
        ("B", "Twice", "2023-03-01T20:00:00", 26),
        ("C", "Rare", "2026-02-02T20:00:00", 9),
    ]
    with library(tracks, plays):
        yield TestClient(app), library


@pytest.mark.parametrize("stamp,year,month,expected", [
    ("2025-12-31", 2025, 12, True), ("2026-01-01", 2026, 1, True),
    ("2026-02-28", 2026, 2, True), ("2026-03-01", 2026, 3, False),
    ("2025-02-28", 2025, 2, False), ("2026-12-01", 2026, 12, False),
])
def test_season_window(stamp, year, month, expected):
    assert window_predicate("2026-winter")({"scrobbled_at": stamp, "year": year, "month": month}) == expected


def test_seasonal_totals_baselines_and_years(seasonal_client):
    client, _ = seasonal_client
    response = client.get("/api/seasonal?season=winter")
    assert response.status_code == 200
    body = response.json()
    assert body["season"] == "winter"
    assert body["total"] == 35
    assert body["share"] == pytest.approx(35 / 61)
    assert body["active_days"] == 7
    assert body["plays_per_day"] == 5
    assert body["baseline_plays_per_day"] == 61 / 8
    assert body["artists"] == 3
    assert body["discoveries"] == 2
    assert body["years"] == [
        {"label": "2023–24", "season_year": 2024, "plays": 8, "top_artist": "A"},
        {"label": "2024–25", "season_year": 2025, "plays": 9, "top_artist": "B"},
        {"label": "2025–26", "season_year": 2026, "plays": 18, "top_artist": "C"},
    ]
    assert len(body["hours"]) == len(body["baseline_hours"]) == 24
    assert body["hours"][10] == 16
    assert body["hours"][20] == 19
    assert body["baseline_hours"][20] == pytest.approx(45 * 35 / 61)
    assert sum(body["baseline_hours"]) == pytest.approx(35)
    assert len(body["dow"]) == len(body["baseline_dow"]) == 7
    assert sum(body["dow"]) == 35
    assert sum(body["baseline_dow"]) == pytest.approx(35)
    assert body["dow"][0] == 13  # Monday=0: Jan 1 2024 and Feb 2 2026.
    spring = client.get("/api/seasonal?season=spring").json()
    assert spring["years"] == [{"label": "2023", "season_year": 2023, "plays": 26, "top_artist": "B"}]


def test_lift_threshold_and_alias_staples(seasonal_client):
    client, _ = seasonal_client
    body = client.get("/api/seasonal?season=winter").json()
    assert body["defining"]["genres"] == [
        # Against the other 26 plays. Rock is never heard outside winter: 0.5 floor.
        {"name": "Rock", "plays": 16, "lift": pytest.approx((16 / 35) / (0.5 / 26))},
        {"name": "Pop", "plays": 10, "lift": pytest.approx((10 / 35) / (26 / 26))},
    ]
    assert body["defining"]["moods"] == [
        {"name": "Calm", "plays": 16, "lift": pytest.approx((16 / 35) / (0.5 / 26))}]
    assert [r["name"] for r in body["defining"]["artists"]] == ["A", "B"]
    assert body["top_tracks"][0] == {"id": "a", "artist": "A", "track": "Staple", "plays": 16, "artwork_url": None}
    staple = body["staples"][0]
    assert len(body["staples"]) == 1
    top = {k: v for k, v in body["top_tracks"][0].items() if k != "artwork_url"}
    assert {k: v for k, v in staple.items() if k != "by_year"} == dict(top, years=[2024, 2025, 2026])
    assert sum(staple["by_year"].values()) == 16


def test_empty_season_and_empty_history(seasonal_client):
    client, library = seasonal_client
    body = client.get("/api/seasonal?season=summer").json()
    assert body["total"] == body["share"] == body["plays_per_day"] == 0
    assert body["years"] == body["top_tracks"] == body["staples"] == []
    assert body["baseline_hours"] == [0.0] * 24
    with library([], []):
        body = client.get("/api/seasonal?season=winter").json()
        assert body["baseline_plays_per_day"] == 0
        assert body["discoveries"] == body["artists"] == 0


@pytest.mark.parametrize("query", ["", "?season=autumn", "?season=Winter", "?season=winterx"])
def test_invalid_season(seasonal_client, query):
    client, _ = seasonal_client
    assert client.get("/api/seasonal" + query).status_code == 422

def test_rankings_limits_and_ties(seasonal_client):
    client, library = seasonal_client
    tracks, plays = [], []
    for i in range(22):
        artist, title = f"Artist {i:02}", f"Song {i:02}"
        tracks.append({"artist": artist, "track": title, "canonical_track_id": str(i),
                       "genres": [artist]})
        for year in (2023, 2024, 2025):
            plays.append((artist, title, f"{year}-01-01T10:00:00", i + 4))
    # More years outranks a larger play count for staples.
    plays.append(("Artist 00", "Song 00", "2026-01-01T10:00:00", 1))
    with library(tracks, plays):
        body = client.get("/api/seasonal?season=winter").json()
    assert len(body["top_tracks"]) == 20
    assert [r["id"] for r in body["top_tracks"][:2]] == ["21", "20"]
    assert len(body["staples"]) == 12
    assert [r["id"] for r in body["staples"][:3]] == ["0", "21", "20"]
    assert len(body["defining"]["genres"]) == 6
    assert [r["plays"] for r in body["defining"]["genres"]] == [75, 72, 69, 66, 63, 60]


def test_unmatched_plays_keep_history_totals(seasonal_client):
    client, library = seasonal_client
    with library([], [("Unknown", "Orphan", "2025-12-01T10:00:00", 1)]):
        body = client.get("/api/seasonal?season=winter").json()
    assert body["total"] == 1
    assert body["years"] == [{"label": "2025–26", "season_year": 2026, "plays": 1, "top_artist": None}]
    assert body["top_tracks"] == []
    assert body["defining"] == {"genres": [], "moods": [], "artists": []}
    assert body["artists"] == 1  # an unmatched play still names an artist
    assert body["top_albums"] == []


def test_top_albums_with_covers(seasonal_client):
    client, library = seasonal_client
    tracks = [
        {"artist": "A", "track": "One", "album": "Disc", "canonical_track_id": "1"},
        {"artist": "A", "track": "Two", "album": "Disc", "canonical_track_id": "2",
         "artwork_url": "https://img/disc.jpg"},
        {"artist": "B", "track": "Solo", "album": "Single", "canonical_track_id": "3"},
    ]
    plays = [("A", "One", "2025-12-01T10:00:00", 2), ("A", "Two", "2026-01-01T10:00:00", 1),
             ("B", "Solo", "2026-01-02T10:00:00", 4), ("A", "One", "2025-07-01T10:00:00", 9)]
    with library(tracks, plays):
        body = client.get("/api/seasonal?season=winter").json()
        albums = client.get("/api/albums").json()
    assert [(a["album"], a["plays"], a["artwork_url"]) for a in body["top_albums"]] == [
        ("Single", 4, None), ("Disc", 3, "https://img/disc.jpg")]
    disc = next(a for a in albums if a["album"] == "Disc")
    assert disc["id"] == body["top_albums"][1]["id"] and disc["artwork_url"] == "https://img/disc.jpg"
