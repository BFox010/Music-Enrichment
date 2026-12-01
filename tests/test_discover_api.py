"""#151: discovery suggestions over a temporary library and a fake Last.fm."""

import json

import pytest
from fastapi.testclient import TestClient

import app.data as data
import app.discover as discover
from app.main import app


class _FakeLastfm:
    def __init__(self, answers: dict[str, dict]) -> None:
        self.answers = answers
        self.keys: list[str] = []

    def get(self, _url, params, cache_key, **_kw):
        self.keys.append(cache_key)
        return self.answers.get(cache_key, {"error": 6, "message": "not found"})

    def flush(self) -> None:
        pass


def _similar_artists(*pairs):
    return {"similarartists": {"artist": [{"name": n, "match": m} for n, m in pairs]}}


def _similar_tracks(*triples):
    return {"similartracks": {"track": [{"name": t, "artist": {"name": a}, "match": m}
                                        for a, t, m in triples]}}


@pytest.fixture
def client(tmp_path, monkeypatch):
    tracks = [
        {"artist": "Seed", "track": "Big", "canonical_track_id": "s"},
        {"artist": "Other", "track": "Song (Drank) [Bonus Track]", "canonical_track_id": "o",
         "identity_aliases": [["old name", "song"]]},
    ]
    plays = [("Seed", "Big", 2025, 9), ("Other", "Song (Drank) [Bonus Track]", 2024, 1)]
    rows = [{"artist": a, "track": t, "year": y, "scrobbled_at": f"{y}-07-01T10:00:00Z"}
            for a, t, y, n in plays for _ in range(n)]
    tp, sp = tmp_path / "tracks.jsonl", tmp_path / "scrobbles.jsonl"
    tp.write_text("".join(json.dumps(t) + "\n" for t in tracks), encoding="utf-8")
    sp.write_text("".join(json.dumps(s) + "\n" for s in rows), encoding="utf-8")
    fake = _FakeLastfm({
        "similar-artist|seed": _similar_artists(("Other", 0.9), ("Old Name", 0.8),
                                                ("New A", 0.5), ("New B", 1.0)),
        "similar-artist|other": _similar_artists(("New A", 1.0)),
        "similar-track|seed|big": _similar_tracks(
            ("Other", "Song (Drank)", 1.0),                       # in the library, decorated
            ("New A", "One", 0.9), ("New A", "Two", 0.8), ("New A", "Three", 0.7),
            ("New B", "Four", 0.1)),
    })
    monkeypatch.setenv("LASTFM_API_KEY", "test-key")
    monkeypatch.setattr(discover, "_get_client", lambda: fake)
    with data.use_paths(tp, sp):
        yield TestClient(app), fake


def test_suggests_only_what_the_library_lacks(client):
    c, _ = client
    body = c.get("/api/discover").json()
    # New B 1.0*ln(10) = 2.30; New A 0.5*ln(10) + 1.0*ln(2) = 1.84, i.e. 80.
    assert [(a["artist"], a["score"]) for a in body["artists"]] == [("New B", 100), ("New A", 80)]
    assert body["artists"][1]["because"] == ["Seed", "Other"]
    assert body["artists"][0]["url"].endswith("term=New%20B")
    # Library track hidden despite its decoration; New A capped at two tracks.
    assert [(t["artist"], t["track"]) for t in body["tracks"]] == [
        ("New A", "One"), ("New A", "Two"), ("New B", "Four")]
    assert body["seeds"] == {"artists": 2, "tracks": 2}


def test_window_picks_the_seeds(client):
    c, fake = client
    body = c.get("/api/discover?window=2024").json()
    assert body["seeds"] == {"artists": 1, "tracks": 1}
    assert [a["artist"] for a in body["artists"]] == ["New A"]
    assert "similar-artist|seed" not in fake.keys


def test_no_key_says_so(client, monkeypatch):
    c, fake = client
    monkeypatch.delenv("LASTFM_API_KEY")
    body = c.get("/api/discover").json()
    assert body["error"] == "no_key" and body["artists"] == [] and fake.keys == []


def test_empty_window_is_empty(client):
    c, _ = client
    body = c.get("/api/discover?window=1999").json()
    assert body["artists"] == [] and body["tracks"] == [] and body["error"] is None
