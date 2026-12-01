"""API window filtering over a temporary library, without network access."""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

import app.data as data
from app import metrics
from app.main import app


@pytest.fixture
def client(tmp_path):
    tracks = [
        {
            "artist": "A", "track": "One", "album": "Pair", "play_count": 10,
            "canonical_track_id": "one", "identity_aliases": [["Old A", "Old One"]],
            "audio_features": {"energy": 0.2}, "saturation_tier": 1, "genres": ["rock"],
        },
        {
            "artist": "A", "track": "Two", "album": "Pair", "play_count": 8,
            "audio_features": {"energy": 0.8}, "saturation_tier": 2,
        },
        {
            "artist": "B", "track": "Three", "album": "Other", "play_count": 100,
            "audio_features": {"energy": 0.9}, "saturation_tier": 3,
        },
    ]

    def play(artist, track, stamp, **extra):
        return {
            "artist": artist, "track": track, "scrobbled_at": stamp + "T12:00:00Z",
            "year": int(stamp[:4]), "month": int(stamp[5:7]),
            "hour": 12, "day_of_week": 0, **extra,
        }

    scrobbles = (
        [play("Old A", "Old One", "2020-06-15")] * 3
        + [play("Unknown", "Credit", "2020-06-16", canonical_track_id="one")]
        + [play("A", "Two", "2020-06-15")]
        + [play("B", "Three", "2020-01-15")] * 20
        + [play("A", "Two", "2021-01-15")]
        + [play("B", "Three", "2024-01-15")]
    )
    tp, sp = tmp_path / "tracks.jsonl", tmp_path / "scrobbles.jsonl"
    tp.write_text("".join(json.dumps(t) + "\n" for t in tracks), encoding="utf-8")
    sp.write_text("".join(json.dumps(s) + "\n" for s in scrobbles), encoding="utf-8")
    with data.use_paths(tp, sp):
        yield TestClient(app)


_ROUTES = [
    "/api/overview", "/api/timeline", "/api/time-of-day", "/api/albums",
    "/api/artist-trajectory", "/api/audio-features", "/api/saturation",
    "/api/top", "/api/forgotten-favorites",
]


@pytest.mark.parametrize("route", _ROUTES)
@pytest.mark.parametrize("window", ["all", "", "nonsense"])
def test_open_windows_preserve_all_time_response(client, route, window):
    assert client.get(route, params={"window": window}).json() == client.get(route).json()


@pytest.mark.parametrize("window", [
    "2020-06", "2020-summer", "2020-06-15:2020-06-16",
])
def test_window_forms_reach_every_endpoint(client, window):
    params = {"window": window}
    assert client.get("/api/timeline", params=params).json() == [{"period": "2020", "plays": 5}]
    tod = client.get("/api/time-of-day", params=params).json()
    assert tod == {
        "hour_weekday": [[12, 0, 5]],
        "calendar": [["2020-06-15", 4], ["2020-06-16", 1]], "years": [2020],
    }
    (album,) = client.get("/api/albums", params=params).json()
    assert album == {
        "id": "YQBwYWly", "album": "Pair", "artist": "A", "artwork_url": None,
        "track_count": 2, "plays": 5, "spread": 0.722, "year": None,
    }
    assert client.get("/api/artist-trajectory", params={**params, "top": 1}).json() == {
        "data": [["2020-06-01", 5, "A"]],
    }
    assert client.get("/api/top", params={**params, "n": 1}).json() == [{"name": "A", "plays": 5}]
    top = client.get("/api/top", params={**params, "dim": "tracks", "n": 1}).json()
    assert top[0]["track"] == "One" and top[0]["plays"] == 4
    af = client.get("/api/audio-features", params=params).json()
    assert [(p["track"], p["play_count"]) for p in af["scatter"]] == [("One", 4), ("Two", 1)]
    assert sum(b["count"] for b in af["histograms"]["energy"]) == 2
    assert client.get("/api/saturation", params=params).json() == [
        {"tier": "1", "count": 1}, {"tier": "2", "count": 1},
    ]
    overview = client.get("/api/overview", params=params).json()
    assert overview["scrobble_count"] == 5 and overview["track_count"] == 2
    assert overview["scrobble_range"] == {"first": 2020, "last": 2020}
    assert overview["coverage"]["genres"] == {"n": 1, "pct": 50.0}
    (forgotten,) = client.get(
        "/api/forgotten-favorites", params={**params, "min_peak": 3},
    ).json()
    assert forgotten["track"] == "One" and forgotten["peak_plays"] == 4
    assert forgotten["total_plays"] == 4 and forgotten["recent_plays"] == 0
    assert forgotten["recent_start"] == 2023 and forgotten["recent_end"] == 2024
    assert forgotten["as_of"] == "2024-01-15"
    assert forgotten["last_played"] == "2020-06-16"
    assert forgotten["sparkline"] == [[2020, 4]]


def test_year_window_and_calendar_year_intersect(client):
    body = client.get("/api/time-of-day", params={"window": "2020", "year": 2021}).json()
    assert body["calendar"] == []
    assert body["hour_weekday"] == [[12, 0, 25]]
    assert body["years"] == [2020]
    body = client.get("/api/time-of-day", params={"year": 2021}).json()
    assert body["calendar"] == [["2021-01-15", 1]]
    assert body["years"] == [2020, 2021, 2024]
    assert client.get("/api/timeline", params={"window": "2021", "by": "month"}).json() == [
        {"period": "2021-01", "plays": 1},
    ]


def test_album_spread_keeps_unplayed_library_tracks(client):
    (album,) = client.get("/api/albums", params={"window": "2021"}).json()
    assert album["plays"] == 1 and album["track_count"] == 2
    assert album["spread"] == 0.0
    assert client.get("/api/albums", params={"window": "2021", "min_tracks": 3}).json() == []


@pytest.mark.parametrize("route", _ROUTES + ["/api/top?dim=tracks"])
def test_empty_window_keeps_response_shape(client, route):
    separator = "&" if "?" in route else "?"
    response = client.get(f"{route}{separator}window=1999")
    assert response.status_code == 200
    body = response.json()
    if route == "/api/overview":
        assert body["track_count"] == body["scrobble_count"] == 0
        assert body["scrobble_range"] == {}
        assert all(v == {"n": 0, "pct": 0.0} for v in body["coverage"].values())
    elif route == "/api/time-of-day":
        assert body == {"hour_weekday": [], "calendar": [], "years": []}
    elif route == "/api/artist-trajectory":
        assert body == {"data": []}
    elif route == "/api/audio-features":
        assert body == {"histograms": {}, "scatter": []}
    else:
        assert body == []


@pytest.mark.parametrize("route", _ROUTES)
def test_predicate_compiled_once_per_request(client, monkeypatch, route):
    calls = []
    original = metrics.window_predicate

    def compile_window(window):
        calls.append(window)
        return original(window)

    monkeypatch.setattr(metrics, "window_predicate", compile_window)
    assert client.get(route, params={"window": "2020"}).status_code == 200
    assert calls == ["2020"]


def test_window_requests_do_not_change_shared_counts(client):
    before = client.get("/api/top?dim=tracks").json()
    for route in _ROUTES:
        client.get(route, params={"window": "2020-06"})
    assert client.get("/api/top?dim=tracks").json() == before


def test_forgotten_favorites_recent_counts_stay_at_full_history_anchor(client):
    (row,) = client.get(
        "/api/forgotten-favorites", params={"window": "2020-01-01:2024-01-15", "min_peak": 5},
    ).json()
    assert row["track"] == "Three"
    assert row["peak_plays"] == 20 and row["recent_plays"] == 1
    assert row["total_plays"] == 21 and row["score"] == 20.0
    assert row["recent_start"] == 2023 and row["recent_end"] == 2024
