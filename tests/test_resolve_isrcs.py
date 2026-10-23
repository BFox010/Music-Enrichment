"""Tests for Phase 5a — ISRC resolution (MusicBrainz -> Deezer).

Mirrors the structure of test_enrich_spotify_ids.py: exercise the pure
response-parsing logic, then the resolution cascade with a stubbed HTTP
client (no network — the sandbox this was built in has no outbound access to
musicbrainz.org or api.deezer.com either).
"""

from __future__ import annotations

import json

from pipeline._http import KIND_NOT_FOUND, KIND_TRANSIENT
from pipeline import resolve_isrcs as ri
from pipeline.resolve_isrcs import (
    _artwork_from_deezer,
    _classify_deezer,
    _best_deezer_match,
    _isrc_from_deezer_track,
    _isrc_from_musicbrainz_response,
    _resolve_deezer,
    _resolve_musicbrainz,
)


# ── MusicBrainz response parsing ──


class TestIsrcFromMusicbrainzResponse:
    def test_extracts_first_isrc(self) -> None:
        resp = {"isrcs": ["usabc1234567", "GBXYZ9876543"]}
        assert _isrc_from_musicbrainz_response(resp) == "USABC1234567"

    def test_empty_isrcs_list_is_none(self) -> None:
        assert _isrc_from_musicbrainz_response({"isrcs": []}) is None

    def test_missing_isrcs_key_is_none(self) -> None:
        assert _isrc_from_musicbrainz_response({"id": "abc"}) is None

    def test_error_response_is_none(self) -> None:
        assert _isrc_from_musicbrainz_response({"_error": "not_found"}) is None

    def test_non_dict_response_is_none(self) -> None:
        assert _isrc_from_musicbrainz_response(None) is None  # type: ignore[arg-type]

    def test_skips_non_string_entries(self) -> None:
        resp = {"isrcs": [123, "", "usabc1234567"]}
        assert _isrc_from_musicbrainz_response(resp) == "USABC1234567"


class _StubMBClient:
    def __init__(self, by_mbid: dict[str, dict]) -> None:
        self._by_mbid = by_mbid
        self.requests: list[tuple[str, dict]] = []

    def get(self, url, params, cache_key):
        self.requests.append((url, params))
        mbid = url.rsplit("/", 1)[-1]
        return self._by_mbid.get(mbid, {"_error": "not_found"})


class TestResolveMusicbrainz:
    def test_resolves_isrc(self) -> None:
        client = _StubMBClient({"mb-1": {"isrcs": ["USABC1234567"]}})
        assert _resolve_musicbrainz(client, "mb-1") == "USABC1234567"

    def test_unmatched_returns_none(self) -> None:
        client = _StubMBClient({})
        assert _resolve_musicbrainz(client, "mb-unknown") is None

    def test_requests_the_isrcs_include(self) -> None:
        client = _StubMBClient({"mb-1": {"isrcs": ["USABC1234567"]}})
        _resolve_musicbrainz(client, "mb-1")
        _, params = client.requests[0]
        assert params["inc"] == "isrcs"
        assert params["fmt"] == "json"


# ── Deezer response parsing ──


def _deezer_search(*items: dict) -> dict:
    return {"data": list(items)}


def _deezer_item(track_id: int, title: str, artist: str) -> dict:
    return {"id": track_id, "title": title, "artist": {"name": artist}}


class TestBestDeezerMatch:
    def test_exact_match_found(self) -> None:
        resp = _deezer_search(_deezer_item(1, "Roads", "Portishead"))
        match = _best_deezer_match(resp, "portishead", "roads")
        assert match is not None and match["id"] == 1

    def test_no_match_returns_none(self) -> None:
        resp = _deezer_search(_deezer_item(1, "Glory Box", "Portishead"))
        assert _best_deezer_match(resp, "portishead", "roads") is None

    def test_wrong_artist_returns_none(self) -> None:
        resp = _deezer_search(_deezer_item(1, "Roads", "Cover Band"))
        assert _best_deezer_match(resp, "portishead", "roads") is None

    def test_empty_data(self) -> None:
        assert _best_deezer_match(_deezer_search(), "x", "y") is None

    def test_error_response(self) -> None:
        assert _best_deezer_match({"_error": "not_found"}, "x", "y") is None

    def test_non_dict_response(self) -> None:
        assert _best_deezer_match(None, "x", "y") is None  # type: ignore[arg-type]

    def test_skips_non_dict_items(self) -> None:
        resp = {"data": ["junk", _deezer_item(2, "Roads", "Portishead")]}
        match = _best_deezer_match(resp, "portishead", "roads")
        assert match is not None and match["id"] == 2


class TestIsrcFromDeezerTrack:
    def test_extracts_and_normalises(self) -> None:
        assert _isrc_from_deezer_track({"isrc": " gbaaa9400013 "}) == "GBAAA9400013"

    def test_missing_isrc_is_none(self) -> None:
        assert _isrc_from_deezer_track({"id": 1}) is None

    def test_blank_isrc_is_none(self) -> None:
        assert _isrc_from_deezer_track({"isrc": "   "}) is None

    def test_error_response_is_none(self) -> None:
        assert _isrc_from_deezer_track({"_error": "not_found"}) is None


def _apply(classify, body):
    """What RateLimitedClient.get does with a `classify` verdict."""
    kind = classify(body) if classify is not None else None
    return body if kind is None else {"_error": kind}


class _StubDeezerClient:
    """Canned responses keyed by URL suffix (search query or track id)."""

    def __init__(self, search_by_query: dict[str, dict], track_by_id: dict[str, dict]) -> None:
        self._search_by_query = search_by_query
        self._track_by_id = track_by_id
        self.queries: list[str] = []

    def get(self, url, params, cache_key, *, classify=None):
        # Mirrors RateLimitedClient.get: an in-band error body is stored
        # as a failure, not handed back as a success.
        return _apply(classify, self._get(url, params))

    def _get(self, url, params):
        if url.endswith("/search"):
            q = params["q"]
            self.queries.append(q)
            return self._search_by_query.get(q, _deezer_search())
        track_id = url.rsplit("/", 1)[-1]
        return self._track_by_id.get(track_id, {"_error": "not_found"})


class TestResolveDeezer:
    def test_name_search_resolves(self) -> None:
        query = 'artist:"Portishead" track:"Roads"'
        client = _StubDeezerClient(
            {query: _deezer_search(_deezer_item(1, "Roads", "Portishead"))},
            {"1": {"isrc": "GBAAA9400013"}},
        )
        assert _resolve_deezer(client, "Portishead", "Roads") == ("GBAAA9400013", None)

    def test_variation_retry_strips_feat(self) -> None:
        client = _StubDeezerClient(
            {
                'artist:"Drake" track:"1 Train (feat. Kendrick Lamar)"': _deezer_search(),
                'artist:"Drake" track:"1 Train"':
                    _deezer_search(_deezer_item(2, "1 Train", "Drake")),
            },
            {"2": {"isrc": "USCM51300289"}},
        )
        result = _resolve_deezer(client, "Drake", "1 Train (feat. Kendrick Lamar)")
        assert result == ("USCM51300289", None)

    def test_unmatched_returns_none(self) -> None:
        client = _StubDeezerClient({}, {})
        assert _resolve_deezer(client, "Nobody", "Nothing") == (None, None)

    def test_match_without_isrc_keeps_trying_variations(self) -> None:
        """A matched Deezer track with no ISRC on file must not stop the
        cascade early — try the next name variation instead of giving up."""
        client = _StubDeezerClient(
            {
                'artist:"A" track:"B (feat. C)"':
                    _deezer_search(_deezer_item(1, "B (feat. C)", "A")),
                'artist:"A" track:"B"':
                    _deezer_search(_deezer_item(2, "B", "A")),
            },
            {"1": {"id": 1}, "2": {"isrc": "USXYZ0000001"}},
        )
        assert _resolve_deezer(client, "A", "B (feat. C)") == ("USXYZ0000001", None)


# ── enrich() end-to-end ──


class TestEnrichPersistsIsrc:
    @staticmethod
    def _run(monkeypatch, tmp_path, tracks, mb_by_mbid=None, deezer_isrc_by_track=None,
             deezer_artwork_by_track=None):
        src = tmp_path / "in.jsonl"
        src.write_text("".join(json.dumps(t) + "\n" for t in tracks), encoding="utf-8")
        out = tmp_path / "out.jsonl"

        monkeypatch.setattr(
            ri, "RateLimitedClient",
            lambda *a, **k: type("C", (), {
                "flush": lambda self: None,
                "warn_if_forced": lambda self, n: None,
                "cache_summary": lambda self: "stub",
                "cache": {},
            })(),
        )
        monkeypatch.setattr(
            ri, "_resolve_musicbrainz",
            lambda client, mbid: (mb_by_mbid or {}).get(mbid),
        )
        monkeypatch.setattr(
            ri, "_resolve_deezer",
            lambda client, artist, track: (
                (deezer_isrc_by_track or {}).get(track),
                (deezer_artwork_by_track or {}).get(track),
            ),
        )
        stats = ri.enrich(input_path=src, output_path=out)
        rows = [json.loads(l) for l in out.read_text(encoding="utf-8").splitlines() if l]
        return stats, {r["track"]: r for r in rows}

    def test_musicbrainz_resolves_first(self, monkeypatch, tmp_path) -> None:
        stats, rows = self._run(
            monkeypatch, tmp_path,
            [{"artist": "A", "track": "B", "musicbrainz_id": "mb-1"}],
            mb_by_mbid={"mb-1": "USABC1234567"},
        )
        assert rows["B"]["isrc"] == "USABC1234567"
        assert rows["B"]["isrc_source"] == "musicbrainz"
        assert "isrc_retrieved_at" in rows["B"]
        assert stats["resolved_musicbrainz"] == 1
        assert stats["resolved_deezer"] == 0

    def test_falls_back_to_deezer_when_musicbrainz_misses(self, monkeypatch, tmp_path) -> None:
        stats, rows = self._run(
            monkeypatch, tmp_path,
            [{"artist": "A", "track": "B", "musicbrainz_id": "mb-1"}],
            mb_by_mbid={},  # miss
            deezer_isrc_by_track={"B": "GBAAA9400013"},
        )
        assert rows["B"]["isrc"] == "GBAAA9400013"
        assert rows["B"]["isrc_source"] == "deezer"
        assert stats["resolved_deezer"] == 1

    def test_no_mbid_goes_straight_to_deezer(self, monkeypatch, tmp_path) -> None:
        stats, rows = self._run(
            monkeypatch, tmp_path,
            [{"artist": "A", "track": "B"}],
            deezer_isrc_by_track={"B": "GBAAA9400013"},
        )
        assert rows["B"]["isrc_source"] == "deezer"

    def test_never_overwrites_an_existing_isrc(self, monkeypatch, tmp_path) -> None:
        """An Exportify-sourced ISRC was matched by another route; leave it —
        and never spend a MusicBrainz/Deezer request on it."""
        stats, rows = self._run(
            monkeypatch, tmp_path,
            [{"artist": "A", "track": "B", "isrc": "USORIGINAL01",
              "musicbrainz_id": "mb-1"}],
            mb_by_mbid={"mb-1": "USDIFFERENT9"},
        )
        assert rows["B"]["isrc"] == "USORIGINAL01"
        assert "isrc_source" not in rows["B"]
        assert stats["already_had"] == 1
        assert stats["resolved_musicbrainz"] == 0

    def test_unresolved_track_gains_nothing(self, monkeypatch, tmp_path) -> None:
        stats, rows = self._run(monkeypatch, tmp_path, [{"artist": "A", "track": "B"}])
        assert not rows["B"].get("isrc")
        assert stats["unresolved"] == 1

    def test_does_not_touch_canonical_track_id(self, monkeypatch, tmp_path) -> None:
        """canonical_track_id is owned by Phase 4e, which runs after this phase
        and computes it from the ISRC resolved here. This phase must not set or
        re-key an id already on the row — CLAUDE.md invariant 4."""
        stats, rows = self._run(
            monkeypatch, tmp_path,
            [{"artist": "A", "track": "B", "musicbrainz_id": "mb-1",
              "canonical_track_id": "norm:a|b"}],
            mb_by_mbid={"mb-1": "USABC1234567"},
        )
        assert rows["B"]["isrc"] == "USABC1234567"
        assert rows["B"]["canonical_track_id"] == "norm:a|b"


class TestDeezerInBandErrors:
    """Deezer answers a rate-limited request with HTTP 200 and
    ``{"error": {"code": 4, "message": "Quota limit exceeded"}}``. Without a
    classifier that body was cached as a *success* — and successes never expire
    — so a quota burst during Phase 5a marked every affected track "no ISRC"
    permanently, while ``_best_deezer_match`` (seeing no ``data`` list) reported
    it as a clean miss rather than a failure.
    """

    def test_quota_error_is_transient_so_the_next_run_retries(self) -> None:
        assert _classify_deezer({"error": {"code": 4, "message": "Quota limit exceeded"}}) == KIND_TRANSIENT

    def test_throttle_error_is_transient(self) -> None:
        assert _classify_deezer({"error": {"code": 700}}) == KIND_TRANSIENT

    def test_no_such_record_is_a_stable_negative(self) -> None:
        assert _classify_deezer({"error": {"code": 800, "message": "no data"}}) == KIND_NOT_FOUND

    def test_a_real_response_is_not_an_error(self) -> None:
        assert _classify_deezer(_deezer_search(_deezer_item(1, "Roads", "Portishead"))) is None
        assert _classify_deezer({"isrc": "GBAAA9400013"}) is None
        assert _classify_deezer("not a dict") is None

    def test_the_resolver_treats_a_quota_body_as_a_miss_not_a_match(self) -> None:
        """End to end through the stub client, which applies `classify` the way
        RateLimitedClient does."""
        query = 'artist:"Portishead" track:"Roads"'
        client = _StubDeezerClient({query: {"error": {"code": 4}}}, {})
        assert _resolve_deezer(client, "Portishead", "Roads") == (None, None)

    def test_an_empty_search_is_an_expiring_miss(self) -> None:
        """#109: ``{"data": []}`` was a success that never expired."""
        assert ri._classify_deezer_search(_deezer_search()) == KIND_NOT_FOUND
        assert ri._classify_deezer_search({"error": {"code": 4}}) == KIND_TRANSIENT
        assert ri._classify_deezer_search(_deezer_search(_deezer_item(1, "Roads", "Portishead"))) is None
        assert _best_deezer_match({"_error": KIND_NOT_FOUND}, "portishead", "roads") is None


class TestLimitCapsWorkNotOutput:
    """#99: scripts/backfill_audio_features.py runs 5a in place on tracks.jsonl,
    so a `limit` that sliced the output deleted every row past it."""

    def test_in_place_limited_run_keeps_every_row(self, monkeypatch, tmp_path) -> None:
        path = tmp_path / "tracks.jsonl"
        tracks = [{"artist": "A", "track": f"T{i}"} for i in range(5)]
        path.write_text("".join(json.dumps(t) + "\n" for t in tracks), encoding="utf-8")

        monkeypatch.setattr(
            ri, "RateLimitedClient",
            lambda *a, **k: type("C", (), {
                "flush": lambda self: None,
                "warn_if_forced": lambda self, n: None,
                "cache_summary": lambda self: "stub",
                "cache": {},
            })(),
        )
        monkeypatch.setattr(ri, "_resolve_musicbrainz", lambda client, mbid: None)
        monkeypatch.setattr(
            ri, "_resolve_deezer", lambda client, artist, track: ("GBAAA9400013", None),
        )
        stats = ri.enrich(input_path=path, output_path=path, limit=2)

        rows = [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l]
        assert [r["track"] for r in rows] == [f"T{i}" for i in range(5)]
        assert [bool(r.get("isrc")) for r in rows] == [True, True, False, False, False]
        assert stats["total"] == 2


# ── Album artwork (Deezer cover_medium) ──


_XL = "https://cdn-images.dzcdn.net/images/cover/3e479561a56e0e2be01ff775cc0d9dcc/1000x1000-000000-80-0-0.jpg"
_XL_OTHER = "https://cdn-images.dzcdn.net/images/cover/aaaabbbbccccddddeeeeffff00001111/1000x1000-000000-80-0-0.jpg"


def _album(cover_xl: str) -> dict:
    # Shape as cached: every cover size sits on the album object.
    return {"id": 1, "cover_medium": _med(cover_xl), "cover_xl": cover_xl}


def _med(cover_xl: str) -> str:
    return cover_xl.replace("1000x1000", "250x250")


class TestArtworkFromDeezer:
    def test_reads_the_250px_cover_not_cover_xl(self) -> None:
        assert _artwork_from_deezer({"isrc": "X", "album": _album(_XL)}) == _med(_XL)

    def test_first_response_with_a_cover_wins(self) -> None:
        track = {"album": _album(_XL)}
        search_item = {"album": _album(_XL_OTHER)}
        assert _artwork_from_deezer(track, search_item) == _med(_XL)

    def test_falls_back_to_later_response(self) -> None:
        assert _artwork_from_deezer({"album": {}}, {"album": _album(_XL)}) == _med(_XL)

    def test_empty_image_hash_is_no_artwork(self) -> None:
        """Deezer's coverless-album placeholder has an empty hash segment."""
        placeholder = "https://cdn-images.dzcdn.net/images/cover//250x250-000000-80-0-0.jpg"
        assert _artwork_from_deezer({"album": {"cover_medium": placeholder}}) is None

    def test_error_and_malformed_responses_are_none(self) -> None:
        assert _artwork_from_deezer({"_error": "not_found"}) is None
        assert _artwork_from_deezer(None, "x", {"album": "not-a-dict"}) is None
        assert _artwork_from_deezer() is None


class TestResolveDeezerArtwork:
    def test_artwork_comes_from_the_track_that_supplied_the_isrc(self) -> None:
        query = 'artist:"Portishead" track:"Roads"'
        item = {**_deezer_item(1, "Roads", "Portishead"), "album": _album(_XL_OTHER)}
        client = _StubDeezerClient(
            {query: _deezer_search(item)},
            {"1": {"isrc": "GBAAA9400013", "album": _album(_XL)}},
        )
        assert _resolve_deezer(client, "Portishead", "Roads") == ("GBAAA9400013", _med(_XL))

    def test_search_item_cover_used_when_track_response_lacks_one(self) -> None:
        query = 'artist:"Portishead" track:"Roads"'
        item = {**_deezer_item(1, "Roads", "Portishead"), "album": _album(_XL)}
        client = _StubDeezerClient(
            {query: _deezer_search(item)}, {"1": {"isrc": "GBAAA9400013"}},
        )
        assert _resolve_deezer(client, "Portishead", "Roads") == ("GBAAA9400013", _med(_XL))

    def test_no_artwork_from_a_match_without_an_isrc(self) -> None:
        """The cascade moves past an ISRC-less match; its cover must not ride
        along onto the recording the next variation resolves."""
        client = _StubDeezerClient(
            {
                'artist:"A" track:"B (feat. C)"': _deezer_search(
                    {**_deezer_item(1, "B (feat. C)", "A"), "album": _album(_XL_OTHER)}),
                'artist:"A" track:"B"': _deezer_search(_deezer_item(2, "B", "A")),
            },
            {"1": {"id": 1, "album": _album(_XL_OTHER)},
             "2": {"isrc": "USXYZ0000001", "album": _album(_XL)}},
        )
        assert _resolve_deezer(client, "A", "B (feat. C)") == ("USXYZ0000001", _med(_XL))


class TestEnrichPersistsArtwork:
    _run = staticmethod(TestEnrichPersistsIsrc._run)

    def test_deezer_resolution_records_artwork_with_provenance(self, monkeypatch, tmp_path) -> None:
        stats, rows = self._run(
            monkeypatch, tmp_path, [{"artist": "A", "track": "B"}],
            deezer_isrc_by_track={"B": "GBAAA9400013"},
            deezer_artwork_by_track={"B": _XL},
        )
        assert rows["B"]["artwork_url"] == _XL
        assert rows["B"]["artwork_source"] == "deezer"
        assert rows["B"]["artwork_retrieved_at"] == rows["B"]["isrc_retrieved_at"]
        assert stats["artwork"] == 1

    def test_musicbrainz_resolution_records_no_artwork(self, monkeypatch, tmp_path) -> None:
        """MusicBrainz carries no cover; Phase 5's iTunes fallback covers these."""
        stats, rows = self._run(
            monkeypatch, tmp_path, [{"artist": "A", "track": "B", "musicbrainz_id": "mb-1"}],
            mb_by_mbid={"mb-1": "USABC1234567"},
            deezer_artwork_by_track={"B": _XL},
        )
        assert "artwork_url" not in rows["B"]
        assert stats["artwork"] == 0

    def test_deezer_match_without_cover_leaves_field_absent(self, monkeypatch, tmp_path) -> None:
        stats, rows = self._run(
            monkeypatch, tmp_path, [{"artist": "A", "track": "B"}],
            deezer_isrc_by_track={"B": "GBAAA9400013"},
        )
        assert "artwork_url" not in rows["B"]
        assert "artwork_source" not in rows["B"]


class TestCachedDeezerArtwork:
    """Rows that already had an ISRC skip the resolver; their cover comes from the cache."""

    @staticmethod
    def _client(isrc: str) -> object:
        key = f"search:{ri.normalize_artist('Portishead')}|{ri.normalize_track('Roads')}"
        item = {**_deezer_item(1, "Roads", "Portishead"), "album": _album(_XL_OTHER)}
        cache = {key: _deezer_search(item), "track:1": {"isrc": isrc, "album": _album(_XL)}}
        return type("C", (), {"cache": cache})()

    def test_cover_when_the_cached_track_has_the_rows_isrc(self) -> None:
        client = self._client("GBAAA9400013")
        assert ri._cached_deezer_artwork(client, "Portishead", "Roads", "GBAAA9400013") == _med(_XL)

    def test_no_cover_from_a_different_recording(self) -> None:
        client = self._client("USOTHER00001")
        assert ri._cached_deezer_artwork(client, "Portishead", "Roads", "GBAAA9400013") is None

    def test_no_cover_without_a_cached_search(self) -> None:
        client = type("C", (), {"cache": {}})()
        assert ri._cached_deezer_artwork(client, "Portishead", "Roads", "GBAAA9400013") is None
