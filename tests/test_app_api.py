"""Self-contained API tests for the FastAPI music dashboard.

Uses a tiny temp-JSONL fixture via ``app.data.use_paths()`` so no real
tracks.jsonl / scrobbles.jsonl is needed. No network or secrets required.
"""

from __future__ import annotations

import json
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import app.data as data
from app.main import DASHBOARD_TOKEN, app
from app.query import project_min_track

# Mutating endpoints (reload/refresh/sync) require this header; the SPA reads the
# token from GET /api/config. Tests send it directly.
AUTH = {"X-Dashboard-Token": DASHBOARD_TOKEN}

# ── Fixture data ──

_TRACK = {
    "artist": "Portishead",
    "track": "Roads",
    "album": "Dummy",
    "artwork_url": "https://cdn-images.dzcdn.net/images/cover/abc/1000x1000-000000-80-0-0.jpg",
    "play_count": 10,
    "release_year": 1994,
    "genres": ["trip-hop", "electronic"],
    "mood_tags": ["Moody", "Dark"],
    "mood_source": "claude_batch",
    "mood_confidence": "high",
    "audio_features": {
        "energy": 0.4,
        "valence": 0.2,
        "danceability": 0.5,
        "tempo": 85.0,
        "loudness": -8.0,
        "acousticness": 0.6,
        "speechiness": 0.05,
        "instrumentalness": 0.1,
        "liveness": 0.1,
    },
    "discogs_styles": ["Trip Hop", "Downtempo"],
    "saturation_tier": 1,
    "playlists": [],
    "curation_state": None,
    "enriched_at": "2026-01-01T00:00:00Z",
    "first_scrobbled": "2020-06-15",
    "last_scrobbled": "2020-06-15",
}

_SCROBBLE = {
    "artist": "Portishead",
    "track": "Roads",
    "album": "Dummy",
    "scrobbled_at": "2020-06-15T22:30:00Z",
    "year": 2020,
    "month": 6,
    "day_of_week": 0,
    "hour": 22,
    "season": "summer",
}


@pytest.fixture(scope="module")
def client():
    with tempfile.TemporaryDirectory() as tmp:
        tp = Path(tmp) / "tracks.jsonl"
        sp = Path(tmp) / "scrobbles.jsonl"
        tp.write_text(json.dumps(_TRACK) + "\n", encoding="utf-8")
        sp.write_text(json.dumps(_SCROBBLE) + "\n", encoding="utf-8")
        with data.use_paths(tp, sp):
            yield TestClient(app)


# ── Tests ──

class TestOverview:
    def test_status(self, client):
        r = client.get("/api/overview")
        assert r.status_code == 200

    def test_counts(self, client):
        body = client.get("/api/overview").json()
        assert body["track_count"] == 1
        assert body["scrobble_count"] == 1

    def test_scrobble_range(self, client):
        body = client.get("/api/overview").json()
        rng = body["scrobble_range"]
        assert rng["first"] == 2020
        assert rng["last"] == 2020

    def test_coverage_keys(self, client):
        body = client.get("/api/overview").json()
        cov = body["coverage"]
        assert isinstance(cov, dict)
        for v in cov.values():
            assert "n" in v and "pct" in v


class TestGenres:
    def test_status(self, client):
        assert client.get("/api/genres").status_code == 200

    def test_structure(self, client):
        body = client.get("/api/genres").json()
        assert isinstance(body["items"], list)
        assert len(body["items"]) >= 1
        for item in body["items"]:
            assert "genre" in item
            assert "plays" in item and "share" in item

    def test_contains_trip_hop(self, client):
        body = client.get("/api/genres").json()
        genres = {item["genre"] for item in body["items"]}
        assert "trip-hop" in genres

    def test_top_param(self, client):
        body = client.get("/api/genres?top=1").json()
        assert len(body["items"]) <= 1


class TestMoods:
    def test_status(self, client):
        assert client.get("/api/moods").status_code == 200

    def test_structure(self, client):
        body = client.get("/api/moods").json()
        assert isinstance(body["items"], list)
        for item in body["items"]:
            assert "mood" in item and "plays" in item

    def test_contains_moody(self, client):
        body = client.get("/api/moods").json()
        moods = {item["mood"] for item in body["items"]}
        assert "Moody" in moods
        assert "Dark" in moods

    def test_mass_sums_to_tagged_plays(self, client):
        """The core invariant: one play contributes exactly 1.0 in total.

        The fixture track carries two moods and has one scrobble, so each mood
        gets 0.5 and the total is 1.0 — not 2.0.
        """
        body = client.get("/api/moods").json()
        total = sum(item["plays"] for item in body["items"])
        assert total == pytest.approx(body["coverage"]["tagged_plays"])
        assert body["coverage"]["tagged_plays"] == 1

    def test_window_filters(self, client):
        """A window with no plays returns zero mass, not the all-time figures."""
        inside = client.get("/api/moods?window=2020").json()
        assert inside["coverage"]["plays"] == 1
        outside = client.get("/api/moods?window=1999").json()
        assert outside["coverage"]["plays"] == 0
        assert outside["items"] == []

    def test_season_window(self, client):
        """The fixture scrobble is summer 2020."""
        assert client.get("/api/moods?window=2020-summer").json()["coverage"]["plays"] == 1
        assert client.get("/api/moods?window=2020-winter").json()["coverage"]["plays"] == 0

    def test_month_and_range_windows(self, client):
        assert client.get("/api/moods?window=2020-06").json()["coverage"]["plays"] == 1
        assert client.get("/api/moods?window=2020-07").json()["coverage"]["plays"] == 0
        ranged = "/api/moods?window=2020-01-01:2020-12-31"
        assert client.get(ranged).json()["coverage"]["plays"] == 1

    def test_unknown_window_degrades_to_all(self, client):
        """A malformed window must not silently produce an empty dashboard."""
        body = client.get("/api/moods?window=nonsense").json()
        assert body["coverage"]["plays"] == 1


class TestTimeline:
    def test_by_year(self, client):
        body = client.get("/api/timeline?by=year").json()
        assert isinstance(body, list)
        assert len(body) == 1
        assert body[0]["period"] == "2020"
        assert body[0]["plays"] == 1

    def test_by_month(self, client):
        body = client.get("/api/timeline?by=month").json()
        assert isinstance(body, list)
        assert len(body) == 1
        assert body[0]["period"] == "2020-06"
        assert body[0]["plays"] == 1

    def test_default_is_year(self, client):
        r = client.get("/api/timeline")
        assert r.status_code == 200
        body = r.json()
        assert body[0]["period"] == "2020"


class TestTimeOfDay:
    def test_status(self, client):
        assert client.get("/api/time-of-day").status_code == 200

    def test_structure(self, client):
        body = client.get("/api/time-of-day").json()
        assert "hour_weekday" in body
        assert "calendar" in body
        assert isinstance(body["hour_weekday"], list)
        assert isinstance(body["calendar"], list)

    def test_hour_weekday_entry(self, client):
        body = client.get("/api/time-of-day").json()
        # sample scrobble: hour=22, day_of_week=0
        entries = {(row[0], row[1]): row[2] for row in body["hour_weekday"]}
        assert entries.get((22, 0)) == 1

    def test_calendar_entry(self, client):
        body = client.get("/api/time-of-day").json()
        cal = {row[0]: row[1] for row in body["calendar"]}
        assert cal.get("2020-06-15") == 1


class TestArtistTrajectory:
    def test_status(self, client):
        assert client.get("/api/artist-trajectory").status_code == 200

    def test_structure(self, client):
        body = client.get("/api/artist-trajectory").json()
        assert "data" in body
        assert isinstance(body["data"], list)

    def test_portishead_present(self, client):
        body = client.get("/api/artist-trajectory?top=1").json()
        assert len(body["data"]) >= 1
        # each entry: [period, count, artist]
        entry = body["data"][0]
        assert len(entry) == 3
        assert entry[2] == "Portishead"
        assert entry[1] == 1
        assert entry[0] == "2020-06-01"

    def test_top_ceiling_reaches_the_tail(self, client):
        """The picker on the Trajectory page needs the long tail, not a top-20
        slice (#30). Guard the widened bound so a future tidy-up cannot quietly
        shrink the page back to the same heavy-rotation handful."""
        assert client.get("/api/artist-trajectory?top=500").status_code == 200
        assert client.get("/api/artist-trajectory?top=501").status_code == 422


class TestTop:
    def test_artists(self, client):
        body = client.get("/api/top?dim=artists&n=5").json()
        assert isinstance(body, list)
        assert body[0]["name"] == "Portishead"
        assert body[0]["plays"] == 10

    def test_tracks(self, client):
        body = client.get("/api/top?dim=tracks&n=5").json()
        assert isinstance(body, list)
        assert body[0]["track"] == "Roads"
        assert body[0]["plays"] == 10

    def test_status_both_dims(self, client):
        assert client.get("/api/top?dim=artists").status_code == 200
        assert client.get("/api/top?dim=tracks").status_code == 200


class TestAudioFeatures:
    def test_status(self, client):
        assert client.get("/api/audio-features").status_code == 200

    def test_structure(self, client):
        body = client.get("/api/audio-features").json()
        assert "histograms" in body
        assert "scatter" in body
        assert isinstance(body["histograms"], dict)
        assert isinstance(body["scatter"], list)

    def test_scatter_entry(self, client):
        body = client.get("/api/audio-features").json()
        assert len(body["scatter"]) == 1
        pt = body["scatter"][0]
        assert pt["artist"] == "Portishead"
        assert abs(pt["energy"] - 0.4) < 0.001
        assert abs(pt["valence"] - 0.2) < 0.001

    def test_scatter_row_carries_every_offered_feature(self, client):
        """#93: the client picks the pair, so the row holds all seven."""
        pt = client.get("/api/audio-features").json()["scatter"][0]
        assert pt["tempo"] == 85.0
        assert pt["loudness"] == -8.0
        for key in ("energy", "valence", "danceability", "acousticness", "speechiness"):
            assert key in pt
        # Not offered on an axis: categorical, or no histogram to pair with.
        assert "instrumentalness" not in pt and "liveness" not in pt

    def test_histogram_keys(self, client):
        body = client.get("/api/audio-features").json()
        for key in ("energy", "valence", "danceability"):
            assert key in body["histograms"]
            assert isinstance(body["histograms"][key], list)


class TestSaturation:
    def test_status(self, client):
        assert client.get("/api/saturation").status_code == 200

    def test_structure(self, client):
        body = client.get("/api/saturation").json()
        assert isinstance(body, list)
        for item in body:
            assert "tier" in item and "count" in item

    def test_tier1_present(self, client):
        body = client.get("/api/saturation").json()
        tiers = {item["tier"]: item["count"] for item in body}
        assert tiers.get("1") == 1


class TestTracks:
    def test_no_filter(self, client):
        body = client.get("/api/tracks").json()
        assert body["total"] == 1
        assert body["page"] == 1
        assert len(body["tracks"]) == 1

    def test_genre_filter_match(self, client):
        body = client.get("/api/tracks?genre=trip-hop").json()
        assert body["total"] == 1

    def test_genre_filter_no_match(self, client):
        body = client.get("/api/tracks?genre=jazz").json()
        assert body["total"] == 0

    def test_genre_filter_case_insensitive(self, client):
        body = client.get("/api/tracks?genre=TRIP-HOP").json()
        assert body["total"] == 1

    def test_mood_filter_match(self, client):
        body = client.get("/api/tracks?mood=moody").json()
        assert body["total"] == 1

    def test_mood_filter_no_match(self, client):
        body = client.get("/api/tracks?mood=happy").json()
        assert body["total"] == 0

    def test_artist_filter_match(self, client):
        body = client.get("/api/tracks?artist=portis").json()
        assert body["total"] == 1

    def test_artist_filter_no_match(self, client):
        body = client.get("/api/tracks?artist=radiohead").json()
        assert body["total"] == 0

    def test_year_filter_match(self, client):
        body = client.get("/api/tracks?year=1994").json()
        assert body["total"] == 1

    def test_year_filter_no_match(self, client):
        body = client.get("/api/tracks?year=2000").json()
        assert body["total"] == 0

    def test_energy_filter(self, client):
        body = client.get("/api/tracks?min_energy=0.3&max_energy=0.5").json()
        assert body["total"] == 1

    def test_energy_filter_excludes(self, client):
        body = client.get("/api/tracks?min_energy=0.8").json()
        assert body["total"] == 0

    def test_pagination_beyond_results(self, client):
        body = client.get("/api/tracks?page=2&per_page=1").json()
        assert body["total"] == 1
        assert body["page"] == 2
        assert body["tracks"] == []

    def test_track_fields(self, client):
        body = client.get("/api/tracks").json()
        t = body["tracks"][0]
        assert t["artist"] == "Portishead"
        assert t["track"] == "Roads"
        assert t["play_count"] == 10
        assert t["artwork_url"] == _TRACK["artwork_url"]


class TestTagGraph:
    def test_status(self, client):
        assert client.get("/api/tag-graph").status_code == 200

    def test_structure(self, client):
        body = client.get("/api/tag-graph?field=discogs_styles&min_count=1").json()
        assert "nodes" in body and "edges" in body
        assert isinstance(body["nodes"], list)
        assert isinstance(body["edges"], list)

    def test_nodes_have_required_fields(self, client):
        body = client.get("/api/tag-graph?field=discogs_styles&min_count=1").json()
        assert len(body["nodes"]) >= 1
        for node in body["nodes"]:
            assert "tag" in node and "count" in node
            assert isinstance(node["count"], int)

    def test_edges_connect_known_tags(self, client):
        body = client.get("/api/tag-graph?field=discogs_styles&min_count=1").json()
        node_names = {n["tag"] for n in body["nodes"]}
        # sample track has ["Trip Hop", "Downtempo"] → edge between them
        assert len(body["edges"]) >= 1
        e = body["edges"][0]
        assert "source" in e and "target" in e and "weight" in e
        assert e["source"] in node_names
        assert e["target"] in node_names

    def test_min_count_cutoff(self, client):
        # min_count higher than any tag count in the 1-track fixture → empty
        body = client.get("/api/tag-graph?field=discogs_styles&min_count=500").json()
        assert body["nodes"] == []
        assert body["edges"] == []

    def test_mood_tags_field(self, client):
        body = client.get("/api/tag-graph?field=mood_tags&min_count=1").json()
        assert body["field"] == "mood_tags"
        node_names = {n["tag"] for n in body["nodes"]}
        assert "Moody" in node_names


class TestReload:
    def test_status(self, client):
        r = client.post("/api/reload", headers=AUTH)
        assert r.status_code == 200

    def test_returns_counts(self, client):
        body = client.post("/api/reload", headers=AUTH).json()
        assert body["tracks"] == 1
        assert body["scrobbles"] == 1

    def test_reports_skipped_counts(self, client):
        body = client.post("/api/reload", headers=AUTH).json()
        assert body["skipped"] == {"tracks": 0, "scrobbles": 0}


class TestAuthGate:
    def test_reload_without_token_is_403(self, client):
        assert client.post("/api/reload").status_code == 403

    def test_reload_with_wrong_token_is_403(self, client):
        r = client.post("/api/reload", headers={"X-Dashboard-Token": "nope"})
        assert r.status_code == 403

    def test_config_exposes_token(self, client):
        body = client.get("/api/config").json()
        assert body["token"] == DASHBOARD_TOKEN

    def test_no_cors_headers(self, client):
        # CORS middleware was removed — no access-control-* headers should appear.
        r = client.get("/api/overview", headers={"Origin": "https://evil.example"})
        assert "access-control-allow-origin" not in {k.lower() for k in r.headers}


class TestTracksMinJsonl:
    def test_only_ships_ui_fields(self, client):
        r = client.get("/tracks.min.jsonl")
        assert r.status_code == 200
        assert r.headers["content-type"].startswith("application/x-ndjson")
        row = json.loads(r.text.strip().splitlines()[0])
        # kept fields
        assert row["artist"] == "Portishead"
        assert row["audio_features"] == {
            "energy": 0.4, "valence": 0.2, "danceability": 0.5, "acousticness": 0.6,
            "tempo": 85.0, "loudness": -8.0,
        }
        # id-presence flags collapsed to booleans
        assert row["musicbrainz_id"] is False and row["spotify_id"] is False
        # trimmed fields must be absent
        for gone in ("enriched_at", "curation_state"):
            assert gone not in row

    def test_explainer_inputs_survive_projection(self):
        af = {"source": "reccobeats", "tempo": 124.0, "loudness": -5.0, "mode": 0}
        assert project_min_track({"audio_features": af})["audio_features"] == af
        assert project_min_track({"audio_features": {}})["audio_features"] == {}

    def test_conditional_304(self, client):
        etag = client.get("/tracks.min.jsonl").headers["etag"]
        r = client.get("/tracks.min.jsonl", headers={"If-None-Match": etag})
        assert r.status_code == 304


class TestProjectedIdentityAliases:
    """``identity_aliases`` is in the slim payload so the browser can resolve a
    scrobble logged under a historical credit the way the server does (F-03).
    Phase 4e writes a self-alias on every row, though, so shipping the field
    verbatim put a second copy of each track's own identity into the payload
    every client downloads on first paint — for no resolution difference, since
    ``buildTrackIndex()`` registers the primary key itself and at higher
    precedence than any alias.
    """

    def test_alias_equal_to_the_rows_own_key_is_dropped(self) -> None:
        row = {
            "artist_normalized": "portishead", "track_normalized": "roads",
            "identity_aliases": [["portishead", "roads"]],
        }
        assert "identity_aliases" not in project_min_track(row)

    def test_a_real_alias_still_ships(self) -> None:
        row = {
            "artist_normalized": "clipse, pharrell williams",
            "track_normalized": "so far ahead",
            "identity_aliases": [
                ["clipse, pharrell williams", "so far ahead"],
                ["clipse", "so far ahead"],
            ],
        }
        assert project_min_track(row)["identity_aliases"] == [["clipse", "so far ahead"]]

    def test_repeats_and_malformed_entries_are_dropped(self) -> None:
        row = {
            "artist_normalized": "a", "track_normalized": "song",
            "identity_aliases": [
                ["b", "song"], ["b", "song"], ["only-one"], "not-a-list", None,
            ],
        }
        assert project_min_track(row)["identity_aliases"] == [["b", "song"]]

    def test_aliases_are_normalized_the_way_the_client_keys_them(self) -> None:
        """The browser lowercases and trims before keying, so shipping the
        pre-normalized pair keeps both sides looking at the same string."""
        row = {
            "artist_normalized": "a", "track_normalized": "song",
            "identity_aliases": [["  Clipse ", "So Far Ahead"]],
        }
        assert project_min_track(row)["identity_aliases"] == [["clipse", "so far ahead"]]

    def test_missing_field_stays_missing(self) -> None:
        row = {"artist_normalized": "a", "track_normalized": "song"}
        assert "identity_aliases" not in project_min_track(row)


class TestStaticCaching:
    def test_unstamped_files_revalidate(self, client):
        # index.html and the worker must never outlive a rebuild in a cache.
        for path in ("/index.html", "/data-worker.js"):
            r = client.get(path)
            assert r.status_code == 200
            assert r.headers["cache-control"] == "no-cache"

    def test_stamped_assets_cache_for_good(self, client):
        r = client.get("/themes.css?v=0123456789")
        assert r.status_code == 200
        assert "immutable" in r.headers["cache-control"]

    def test_index_stamps_every_local_asset(self):
        import re
        from pathlib import Path
        html = (Path(__file__).resolve().parent.parent / "web" / "index.html").read_text(encoding="utf-8")
        local = re.findall(r'(?:src|href)="(?!https?:|//|data:|#)([^"]+)"', html)
        assert local and all(re.search(r"\?v=[0-9a-f]{10}$", u) for u in local), local


class TestMalformedRows:
    """B1 — a row missing hot fields must degrade, not 500."""

    def test_aggregations_survive_missing_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            tp = Path(tmp) / "tracks.jsonl"
            sp = Path(tmp) / "scrobbles.jsonl"
            # tracks row with no artist; scrobble row with no year/hour/day_of_week
            tp.write_text(json.dumps({"track": "Orphan", "play_count": 3}) + "\n", encoding="utf-8")
            sp.write_text(json.dumps({"scrobbled_at": "2021-01-01T00:00:00Z"}) + "\n", encoding="utf-8")
            with data.use_paths(tp, sp):
                c = TestClient(app)
                for path in ("/api/overview", "/api/timeline", "/api/time-of-day",
                             "/api/artist-trajectory", "/api/albums", "/api/top"):
                    assert c.get(path).status_code == 200, path

    def test_audio_features_survives_missing_artist(self):
        """A row with audio_features but no artist/track must not 500."""
        with tempfile.TemporaryDirectory() as tmp:
            tp = Path(tmp) / "tracks.jsonl"
            sp = Path(tmp) / "scrobbles.jsonl"
            tp.write_text(
                json.dumps({"audio_features": {"energy": 0.5, "valence": 0.5}}) + "\n",
                encoding="utf-8",
            )
            sp.write_text("", encoding="utf-8")
            with data.use_paths(tp, sp):
                c = TestClient(app)
                r = c.get("/api/audio-features")
                assert r.status_code == 200
                scatter = r.json()["scatter"]
                assert scatter and scatter[0]["artist"] == ""

    def test_audio_features_scatter_keeps_rows_without_the_default_pair(self):
        """#93: a row lacking energy can still plot tempo × loudness; only a row
        with no offered feature at all is dropped, and values stay rounded."""
        rows = [
            {"artist": "A", "track": "no-energy",
             "audio_features": {"tempo": 120.123456, "loudness": -5.55555}},
            {"artist": "A", "track": "uncharted", "audio_features": {"liveness": 0.3}},
        ]
        with tempfile.TemporaryDirectory() as tmp:
            tp = Path(tmp) / "tracks.jsonl"
            sp = Path(tmp) / "scrobbles.jsonl"
            tp.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
            sp.write_text("", encoding="utf-8")
            with data.use_paths(tp, sp):
                scatter = TestClient(app).get("/api/audio-features").json()["scatter"]
        assert [p["track"] for p in scatter] == ["no-energy"]
        pt = scatter[0]
        assert pt["tempo"] == 120.1235 and pt["loudness"] == -5.5556
        assert "energy" not in pt and "valence" not in pt


class TestLastFmStatus:
    def test_status_ok(self, client):
        r = client.get("/api/lastfm/status")
        assert r.status_code == 200

    def test_response_shape(self, client):
        body = client.get("/api/lastfm/status").json()
        assert "scrobble_count" in body
        assert "last_scrobbled_at" in body
        assert "first_scrobbled_at" in body
        assert isinstance(body["configured"], bool)

    def test_scrobble_count_matches_fixture(self, client):
        body = client.get("/api/lastfm/status").json()
        assert body["scrobble_count"] == 1

    def test_last_scrobbled_at_is_iso(self, client):
        body = client.get("/api/lastfm/status").json()
        assert body["last_scrobbled_at"] == "2020-06-15T22:30:00Z"

    def test_not_configured_without_env(self, client, monkeypatch):
        monkeypatch.delenv("LASTFM_USERNAME", raising=False)
        monkeypatch.delenv("LASTFM_API_KEY", raising=False)
        body = client.get("/api/lastfm/status").json()
        assert body["configured"] is False

    def test_last_sync_is_null_before_any_sync(self, client):
        assert client.get("/api/lastfm/status").json()["last_sync"] is None

    def test_last_sync_returns_the_recorded_stamp(self, client):
        import app.lastfm_sync as ls
        stamp = ls.record_sync(4)
        r = client.get("/api/lastfm/status")
        assert r.status_code == 200
        assert r.json()["last_sync"] == stamp
        assert r.json()["scrobble_count"] == 1

    def test_a_corrupt_stamp_reads_as_null_not_a_500(self, client):
        import app.lastfm_sync as ls
        ls.LAST_SYNC_PATH.write_text("{truncated", encoding="utf-8")
        r = client.get("/api/lastfm/status")
        assert r.status_code == 200
        assert r.json()["last_sync"] is None

    def test_a_failed_sync_route_leaves_the_stamp(self, client, monkeypatch):
        import app.lastfm_sync as ls
        stamp = ls.record_sync(4)

        async def failing_fetch(*_a):
            raise RuntimeError("HTTP 503 from Last.fm")

        monkeypatch.setenv("LASTFM_USERNAME", "u")
        monkeypatch.setenv("LASTFM_API_KEY", "k")
        monkeypatch.setattr(ls, "fetch_recent_scrobbles", failing_fetch)
        r = client.post("/api/lastfm/sync", headers=AUTH)
        assert r.status_code == 400
        assert client.get("/api/lastfm/status").json()["last_sync"] == stamp


class TestDotenvLoadedAtImport:
    """The server process must read .env itself.

    Every pipeline phase calls load_dotenv() for itself, but nothing under app/
    did — so `uvicorn app.main:app` never saw .env. LASTFM_USERNAME /
    LASTFM_API_KEY were invisible to the live sync (which then reported itself
    unconfigured), and DASHBOARD_TOKEN was ignored, regenerating every restart.
    """

    SENTINEL = "MUSIC_ENRICHMENT_DOTENV_SENTINEL"

    def test_env_file_reaches_the_process(self, tmp_path, monkeypatch):
        import importlib
        import os

        import pipeline.config as config
        import app.main

        (tmp_path / ".env").write_text(
            f"{self.SENTINEL}=loaded\n", encoding="utf-8"
        )
        monkeypatch.delenv(self.SENTINEL, raising=False)
        monkeypatch.setattr(config, "REPO_ROOT", tmp_path)

        try:
            importlib.reload(app.main)
            assert os.environ.get(self.SENTINEL) == "loaded"
        finally:
            monkeypatch.undo()
            importlib.reload(app.main)

    def test_dashboard_token_honours_the_environment(self, monkeypatch):
        """DASHBOARD_TOKEN is read at import; .env feeding it is the whole point
        of pinning a token that survives a restart."""
        import importlib

        import app.main

        monkeypatch.setenv("DASHBOARD_TOKEN", "pinned-token-for-test")
        try:
            importlib.reload(app.main)
            assert app.main.DASHBOARD_TOKEN == "pinned-token-for-test"
        finally:
            monkeypatch.undo()
            importlib.reload(app.main)


# ── Regressions from the 2026-09-02 backend audit ──

def _auth() -> dict:
    """Current token, read live.

    Not the module-level ``AUTH``: ``TestDotenvLoadedAtImport`` above reloads
    app.main, which re-runs ``secrets.token_urlsafe`` and leaves that constant
    pointing at a token the app no longer accepts. Every test declared after
    that one has to ask for the token rather than remember it.
    """
    import app.main
    return {"X-Dashboard-Token": app.main.DASHBOARD_TOKEN}



class TestTokenGateRejectsMalformedHeaders:
    """``secrets.compare_digest`` raises TypeError on a str with any non-ASCII
    character, so a mangled paste or a scanner probing the tunnel turned a wrong
    token into a 500 traceback rather than a 403."""

    # Raw bytes, because that is what actually arrives: httpx will not encode a
    # non-ASCII str into a header at all, and Starlette decodes the bytes it
    # receives as latin-1 — which is how a str carrying a codepoint above 0x7f
    # reached compare_digest in the first place.
    @pytest.mark.parametrize("bad", [b"t\xf6k\xe9n", b"\xff" * 8, b"caf\xe9", b"nope"])
    def test_non_ascii_token_is_403_not_500(self, client, bad):
        r = client.post("/api/reload", headers={"X-Dashboard-Token": bad})
        assert r.status_code == 403

    def test_correct_token_still_passes(self, client):
        assert client.post("/api/reload", headers=_auth()).status_code == 200


class TestConfigIsNotCached:
    def test_no_store(self, client):
        assert "no-store" in client.get("/api/config").headers["cache-control"]


class TestListeningHistoryIsPrivatelyCached:
    """``public`` would entitle any shared cache to store one person's full
    listening history; nothing in the chain does today, but ``private`` is the
    correct directive and costs nothing."""

    @pytest.mark.parametrize("path", ["/tracks.jsonl", "/scrobbles.jsonl", "/tracks.min.jsonl"])
    def test_private(self, client, path):
        cc = client.get(path).headers["cache-control"]
        assert cc.startswith("private"), cc


class TestTracksMinEtagTracksTheServedBody:
    """The ETag used to come from tracks.jsonl's mtime+size while the body came
    from the in-memory snapshot. A pipeline run with the server up moved the
    file but not the snapshot, so a client got a *new* ETag with the *old* body
    and cached it — and the reload that finally refreshed the snapshot left the
    file untouched, so the revalidation 304'd and the stale body stuck."""

    def test_etag_changes_when_the_snapshot_changes(self, client):
        first = client.get("/tracks.min.jsonl")
        original = data._tracks_path.read_text(encoding="utf-8")
        changed = dict(_TRACK, artist="Changed Artist")
        data._tracks_path.write_text(json.dumps(changed) + "\n", encoding="utf-8")
        try:
            # The file moved, but nothing is served from it until the reload.
            assert client.get("/tracks.min.jsonl").headers["etag"] == first.headers["etag"]
            assert client.post("/api/reload", headers=_auth()).status_code == 200
            r = client.get("/tracks.min.jsonl", headers={"If-None-Match": first.headers["etag"]})
            assert r.status_code == 200
            assert r.headers["etag"] != first.headers["etag"]
            assert "Changed Artist" in r.text
        finally:
            data._tracks_path.write_text(original, encoding="utf-8")
            client.post("/api/reload", headers=_auth())

    def test_etag_differs_across_a_restart_over_changed_data(self, monkeypatch, tmp_path):
        """#103: the generation counter restarts at 1 in every process, so an
        ETag built from it repeated across a restart over different data with
        the same row count, and the browser 304'd onto its stale body. Each
        "boot" here resets the per-process state a real restart would."""
        import app.main as main

        def boot(track: dict) -> tuple[str, TestClient]:
            d = tmp_path / track["artist"]
            d.mkdir()
            (d / "tracks.jsonl").write_text(json.dumps(track) + "\n", encoding="utf-8")
            (d / "scrobbles.jsonl").write_text(json.dumps(_SCROBBLE) + "\n", encoding="utf-8")
            monkeypatch.setattr(data, "_generation_counter", 0)
            monkeypatch.setattr(main, "_min_body_cache", None)
            return d, TestClient(app)

        d1, c1 = boot(dict(_TRACK, artist="Before"))
        with data.use_paths(d1 / "tracks.jsonl", d1 / "scrobbles.jsonl"):
            old_etag = c1.get("/tracks.min.jsonl").headers["etag"]

        d2, c2 = boot(dict(_TRACK, artist="After"))
        with data.use_paths(d2 / "tracks.jsonl", d2 / "scrobbles.jsonl"):
            r = c2.get("/tracks.min.jsonl", headers={"If-None-Match": old_etag})
        assert r.status_code == 200
        assert r.headers["etag"] != old_etag
        assert "After" in r.text

    def test_etag_does_not_move_when_only_the_file_does(self, client):
        """The complement: touching the file must NOT hand out a fresh ETag for
        a body that is still the old snapshot's."""
        from pipeline.config import TRACKS_PATH  # noqa: F401  (documents intent)
        first = client.get("/tracks.min.jsonl")
        body_before = first.text
        etag = first.headers["etag"]
        data._tracks_path.touch()
        again = client.get("/tracks.min.jsonl")
        assert again.headers["etag"] == etag
        assert again.text == body_before

    def test_body_is_reused_within_a_generation(self, client):
        """Second request for the same generation must not re-project 3k rows."""
        import app.main as main
        client.get("/tracks.min.jsonl")
        cached = main._min_body_cache
        assert cached is not None
        client.get("/tracks.min.jsonl", headers={"If-None-Match": "stale"})
        assert main._min_body_cache is cached


class TestLastfmStatusSpanCache:
    def test_span_is_cached_per_generation(self, client):
        import app.main as main
        first = client.get("/api/lastfm/status").json()
        cached = main._span_cache
        assert cached is not None
        assert client.get("/api/lastfm/status").json() == first
        assert main._span_cache is cached

    def test_reload_invalidates_it(self, client):
        import app.main as main
        client.get("/api/lastfm/status")
        before = main._span_cache
        client.post("/api/reload", headers=_auth())
        client.get("/api/lastfm/status")
        assert main._span_cache is not before


class TestEnergyFilterBoundary:
    """``(_energy(r) or -1.0) >= min`` swapped a real 0.0 for the sentinel, so a
    track at exactly zero energy failed *both* bounds — invisible under
    ``min_energy=0.0`` and under ``max_energy=0.1`` alike. ReccoBeats does emit
    0.0 for some features, so this was latent rather than theoretical.
    """

    def _rows(self):
        base = {
            "artist": "A", "track": "T", "artist_normalized": "a",
            "track_normalized": "t", "play_count": 1,
        }
        return [
            {**base, "track": "zero", "track_normalized": "zero",
             "audio_features": {"energy": 0.0}},
            {**base, "track": "half", "track_normalized": "half",
             "audio_features": {"energy": 0.5}},
            {**base, "track": "none", "track_normalized": "none"},
        ]

    @pytest.fixture
    def energy_client(self):
        with tempfile.TemporaryDirectory() as tmp:
            tp, sp = Path(tmp) / "t.jsonl", Path(tmp) / "s.jsonl"
            tp.write_text("".join(json.dumps(r) + "\n" for r in self._rows()), encoding="utf-8")
            sp.write_text("", encoding="utf-8")
            with data.use_paths(tp, sp):
                yield TestClient(app)

    def _names(self, client, qs):
        return {t["track"] for t in client.get(f"/api/tracks?{qs}").json()["tracks"]}

    def test_zero_energy_is_included_by_a_zero_floor(self, energy_client):
        assert self._names(energy_client, "min_energy=0.0") == {"zero", "half"}

    def test_zero_energy_is_included_by_a_low_ceiling(self, energy_client):
        assert self._names(energy_client, "max_energy=0.1") == {"zero"}

    def test_zero_energy_is_inside_a_band_containing_it(self, energy_client):
        assert self._names(energy_client, "min_energy=0.0&max_energy=0.2") == {"zero"}

    def test_a_missing_feature_is_still_excluded(self, energy_client):
        """Unchanged: no energy means the filter can say nothing about the row."""
        for qs in ("min_energy=0.0", "max_energy=1.0", "min_energy=0.0&max_energy=1.0"):
            assert "none" not in self._names(energy_client, qs)


class TestFramingIsRefused:
    """#114: the one-click Refresh could be clickjacked from a framing page."""

    @pytest.mark.parametrize("path", ["/", "/api/overview", "/tracks.min.jsonl", "/api/config"])
    def test_every_response_refuses_framing(self, client, path):
        r = client.get(path)
        assert r.headers["content-security-policy"] == "frame-ancestors 'none'"
        assert r.headers["x-frame-options"] == "DENY"
