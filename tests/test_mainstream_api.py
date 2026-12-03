"""#150: mainstream meter over a temporary, alias-aware library."""

import json

import pytest
from fastapi.testclient import TestClient

import app.data as data
from app.main import app
import app.metrics as metrics
from app.metrics import _band, _mainstream_score


@pytest.fixture
def client(tmp_path):
    tracks = [
        {"artist": "Big", "track": "Hit", "canonical_track_id": "h", "lastfm_listeners": 2_000_000},
        {"artist": "Mid", "track": "Song", "canonical_track_id": "m", "lastfm_listeners": 300_000},
        {"artist": "Tiny", "track": "Cut", "canonical_track_id": "d", "lastfm_listeners": 900,
         "identity_aliases": [["tiny ft x", "cut"]]},
        {"artist": "Nobody", "track": "Unknown", "canonical_track_id": "u"},
    ]
    plays = [("Big", "Hit", 2024, 3), ("Mid", "Song", 2025, 5),
             ("Tiny ft X", "Cut", 2025, 4), ("Nobody", "Unknown", 2025, 2)]
    rows = [{"artist": a, "track": t, "year": y, "scrobbled_at": f"{y}-05-01T10:00:00Z"}
            for a, t, y, n in plays for _ in range(n)]
    tp, sp = tmp_path / "tracks.jsonl", tmp_path / "scrobbles.jsonl"
    tp.write_text("".join(json.dumps(t) + "\n" for t in tracks), encoding="utf-8")
    sp.write_text("".join(json.dumps(s) + "\n" for s in rows), encoding="utf-8")
    with data.use_paths(tp, sp):
        yield TestClient(app)


def test_bands_scores_and_lists(client, monkeypatch):
    monkeypatch.setattr(metrics, "MAINSTREAM_MIN_YEAR_PLAYS", 1)
    body = client.get("/api/mainstream").json()
    assert (body["plays"], body["covered"]) == (14, 12)  # Unknown has no listener count
    assert {b["key"]: b["plays"] for b in body["bands"]} == {"deep": 4, "niche": 0, "known": 5, "hit": 3}
    assert body["median_listeners"] == 300_000
    assert [(r["id"], r["plays"]) for r in body["deep_cuts"]] == [("d", 4)]  # via the alias
    assert [(r["id"], r["listeners"]) for r in body["hits"]] == [("h", 2_000_000)]
    assert [(y["year"], y["plays"]) for y in body["by_year"]] == [(2024, 3), (2025, 9)]


def test_window_narrows_everything(client):
    body = client.get("/api/mainstream?window=2024").json()
    assert body["covered"] == 3 and body["deep_cuts"] == [] and body["score"] == _mainstream_score([6.3])


def test_thin_years_are_left_off(client, monkeypatch):
    monkeypatch.setattr(metrics, "MAINSTREAM_MIN_YEAR_PLAYS", 5)  # 2024 has 3, 2025 has 9
    assert [y["year"] for y in client.get("/api/mainstream").json()["by_year"]] == [2025]


def test_empty_window_keeps_shape(client):
    body = client.get("/api/mainstream?window=1999").json()
    assert body["score"] is None and body["median_listeners"] is None and body["by_year"] == []
    assert all(b["pct"] == 0.0 for b in body["bands"])


def test_detail_carries_listeners(client):
    assert client.get("/api/track-history?id=h").json()["listeners"] == 2_000_000


@pytest.mark.parametrize("listeners,band", [(1, "deep"), (9_999, "deep"), (10_000, "niche"),
                                            (999_999, "known"), (1_000_000, "hit")])
def test_band_edges(listeners, band):
    assert _band(listeners) == band


def test_score_is_clamped_to_the_fixed_scale():
    assert _mainstream_score([1.0]) == 0 and _mainstream_score([9.0]) == 100
    assert _mainstream_score([4.75]) == 50


def test_band_pages_scroll_independently(client):
    body = client.get("/api/mainstream?top=1").json()
    assert (body["deep_total"], body["hits_total"]) == (1, 1)
    page = client.get("/api/mainstream/tracks?band=deep&offset=0&limit=5").json()
    assert page["total"] == 1 and [r["id"] for r in page["items"]] == ["d"]
    assert client.get("/api/mainstream/tracks?band=hit&offset=1").json()["items"] == []
    assert client.get("/api/mainstream/tracks?band=known").status_code == 422
    assert client.get("/api/mainstream/tracks?band=hit&window=1999").json()["total"] == 0
