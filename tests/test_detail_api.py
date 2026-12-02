"""Detail endpoints use temporary JSONL snapshots, without network access."""

import json
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

import app.data as data
from app.main import app


@pytest.fixture
def detail_client(tmp_path):
    tracks = [
        {"canonical_track_id": "mbid:one", "track": "Café", "artist": "Beyoncé",
         "album": "Été", "play_count": 4, "identity_aliases": [["old credit", "old title"]]},
        {"canonical_track_id": "isrc:two", "track": "Encore", "artist": " Beyoncé ",
         "album": " été ", "play_count": 2, "artwork_url": "https://img/ete.jpg"},
        {"canonical_track_id": "norm:quiet", "track": "Quiet", "artist": "Beyoncé",
         "album": "Été", "play_count": 0},
        {"canonical_track_id": "norm:other", "track": "Café reprise", "artist": "Other",
         "album": "Other album", "play_count": 999},
        {"track": "No identity", "artist": "Other", "album": "Other album"},
    ]

    def play(cid, stamp, **fields):
        return {"canonical_track_id": cid, "scrobbled_at": stamp,
                "year": int(stamp[:4]), "month": int(stamp[5:7]), **fields}

    scrobbles = [
        play(None, "2023-12-01T00:00:00Z", artist="Old Credit", track="Old Title", album="Old album"),
        play("mbid:one", "2023-12-31T23:00:00Z", artist="wrong", track="wrong"),
        play("stale:id", "2024-03-01T00:00:00Z", artist="Beyoncé", track="Café"),
        play("mbid:one", "2024-03-02T00:00:00Z"),
        play("isrc:two", "2024-03-03T00:00:00Z"),
        play("isrc:two", "2024-03-04T00:00:00Z"),
        play("norm:other", "2024-03-05T00:00:00Z"),
        play(None, "2024-03-06T00:00:00Z", artist="Unknown", track="Orphan"),
    ]
    tp, sp = tmp_path / "tracks.jsonl", tmp_path / "scrobbles.jsonl"
    tp.write_text("".join(json.dumps(t) + "\n" for t in tracks), encoding="utf-8")
    sp.write_text("".join(json.dumps(s) + "\n" for s in reversed(scrobbles)), encoding="utf-8")
    with data.use_paths(tp, sp):
        yield TestClient(app)


def album_id(client):
    return client.get("/api/search", params={"q": "ete"}).json()["albums"][0]["id"]


class TestSearch:
    def test_shape_alias_counts_and_scrobble_ranking(self, detail_client):
        body = detail_client.get("/api/search").json()
        assert set(body) == {"tracks", "albums"}
        assert [r["plays"] for r in body["tracks"]] == [4, 2, 1, 0]
        assert body["tracks"][0] == {
            "id": "mbid:one", "track": "Café", "artist": "Beyoncé", "album": "Été", "plays": 4,
            "artwork_url": "https://img/ete.jpg",  # no cover of its own: the album's
        }
        assert body["albums"][0] == {
            "id": album_id(detail_client), "album": "Été", "artist": "Beyoncé",
            "plays": 6, "track_count": 3, "artwork_url": "https://img/ete.jpg",
        }

    @pytest.mark.parametrize("q,expected", [
        ("CAFÉ", ["mbid:one", "norm:other"]),
        ("cafe", ["mbid:one", "norm:other"]),
        ("bEyOnCe", ["mbid:one", "isrc:two", "norm:quiet"]),
        ("ete", ["mbid:one", "isrc:two", "norm:quiet"]),
        ("enc", ["isrc:two"]),
        ("no match", []),
    ])
    def test_substring_case_and_diacritics(self, detail_client, q, expected):
        body = detail_client.get("/api/search", params={"q": q}).json()
        assert [r["id"] for r in body["tracks"]] == expected

    def test_limit_applies_to_each_group(self, detail_client):
        body = detail_client.get("/api/search?limit=1").json()
        assert len(body["tracks"]) == len(body["albums"]) == 1
        assert detail_client.get("/api/search?limit=0").status_code == 422

    def test_album_key_is_url_safe_and_stable_after_reload(self, detail_client):
        key = album_id(detail_client)
        assert set(key) <= set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")
        data.reload()
        assert album_id(detail_client) == key
        assert detail_client.get("/api/album-history", params={"id": key}).status_code == 200


class TestTrackHistory:
    def test_full_history_aliases_gaps_peak_and_dates(self, detail_client):
        response = detail_client.get("/api/track-history", params={"id": "mbid:one"})
        assert response.status_code == 200
        assert response.json() == {
            "track": "Café", "artist": "Beyoncé", "album": "Été", "artwork_url": "https://img/ete.jpg",
            "listeners": None,
            "total": 4,
            "first": "2023-12-01T00:00:00Z", "last": "2024-03-02T00:00:00Z",
            "days_since_last": (datetime.now(timezone.utc).date() - datetime(2024, 3, 2).date()).days,
            "peak": {"period": "2024", "plays": 2},  # tie goes to the later year
            "monthly": [["2023-12", 2], ["2024-01", 0], ["2024-02", 0], ["2024-03", 2]],
            "yearly": {"2023": 2, "2024": 2},
        }

    @pytest.mark.parametrize("window,total", [
        ("2023", 2), ("2024-03", 2), ("2024-spring", 2),
        ("2024-03-02:2024-03-02", 1), ("all", 4), ("bad", 4), ("", 4),
    ])
    def test_window(self, detail_client, window, total):
        body = detail_client.get("/api/track-history", params={"id": "mbid:one", "window": window}).json()
        assert body["total"] == total
        assert sum(n for _, n in body["monthly"]) == total
        assert sum(body["yearly"].values()) == total

    @pytest.mark.parametrize("cid,window", [("mbid:one", "1999"), ("norm:quiet", "all")])
    def test_known_track_without_plays(self, detail_client, cid, window):
        response = detail_client.get("/api/track-history", params={"id": cid, "window": window})
        assert response.status_code == 200
        body = response.json()
        assert body["total"] == 0
        assert body["first"] is body["last"] is body["days_since_last"] is None
        assert body["peak"] == {"period": None, "plays": 0}
        assert body["monthly"] == [] and body["yearly"] == {}


class TestAlbumHistory:
    def test_aggregate_and_shared_spread(self, detail_client):
        body = detail_client.get("/api/album-history", params={"id": album_id(detail_client)}).json()
        assert body["album"] == "Été" and body["artist"] == "Beyoncé" and body["track"] == ""
        assert body["total"] == 6
        assert body["first"] == "2023-12-01T00:00:00Z"
        assert body["last"] == "2024-03-04T00:00:00Z"
        assert body["peak"] == {"period": "2024", "plays": 4}
        assert body["monthly"] == [["2023-12", 2], ["2024-01", 0], ["2024-02", 0], ["2024-03", 4]]
        assert body["yearly"] == {"2023": 2, "2024": 4}
        assert body["tracks"] == [
            {"id": "mbid:one", "track": "Café", "plays": 4},
            {"id": "isrc:two", "track": "Encore", "plays": 2},
            {"id": "norm:quiet", "track": "Quiet", "plays": 0},
        ]
        albums = detail_client.get("/api/albums?min_tracks=1").json()
        assert body["spread"] == next(a["spread"] for a in albums if a["track_count"] == 3)
        assert body["spread"] == 0.579

    def test_window_keeps_zero_play_library_tracks_in_spread(self, detail_client):
        body = detail_client.get("/api/album-history", params={
            "id": album_id(detail_client), "window": "2023",
        }).json()
        assert body["total"] == 2
        assert [t["plays"] for t in body["tracks"]] == [2, 0, 0]
        assert body["spread"] == 0.0
        assert body["monthly"] == [["2023-12", 2]]
        assert body["yearly"] == {"2023": 2}

    def test_empty_window(self, detail_client):
        response = detail_client.get("/api/album-history", params={
            "id": album_id(detail_client), "window": "1999",
        })
        assert response.status_code == 200
        body = response.json()
        assert body["total"] == 0 and body["spread"] == 0.0
        assert body["first"] is body["last"] is body["days_since_last"] is None
        assert body["monthly"] == [] and body["yearly"] == {}
        assert len(body["tracks"]) == 3


@pytest.mark.parametrize("endpoint", ["track-history", "album-history"])
@pytest.mark.parametrize("id", ["missing", "", "not/base64!?", "old credit"])
def test_unknown_ids_are_404(detail_client, endpoint, id):
    assert detail_client.get(f"/api/{endpoint}", params={"id": id}).status_code == 404
