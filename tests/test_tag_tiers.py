"""#152: lastfm_tags fall back track -> album -> artist, and say which.

No network: enrich() runs over a fake client that answers per Last.fm method.
"""

from __future__ import annotations

import json
from pathlib import Path

import pipeline.enrich_metadata as mod
from pipeline.derive_genres import derive_genres_for_track
from pipeline.resolve_identity import merge_cluster

NOT_FOUND = {"_error": "not_found"}


def _toptags(*pairs: tuple[str, int]) -> dict:
    return {"toptags": {"tag": [{"name": n, "count": c} for n, c in pairs]}}


class _MethodClient:
    """Answers by Last.fm method; records the cache keys asked for."""

    def __init__(self, by_method: dict[str, dict]) -> None:
        self.by_method = by_method
        self.keys: list[str] = []
        self.cache: dict = {}
        self.stats: dict = {}

    def get(self, _url, params, cache_key, **_kw):
        self.keys.append(cache_key)
        return self.by_method.get(params["method"], NOT_FOUND)

    def flush(self) -> None:
        pass

    def warn_if_forced(self, _n: int) -> None:
        pass

    def cache_summary(self) -> str:
        return "cache (fake)"


def _run(monkeypatch, tmp_path: Path, by_method: dict, **row) -> tuple[dict, _MethodClient]:
    track = {"artist": "Broken Bells", "track": "Holding On for Life",
             "artist_normalized": "broken bells", "track_normalized": "holding on for life",
             "album": "After the Disco", **row}
    client = _MethodClient(by_method)
    monkeypatch.setenv("LASTFM_API_KEY", "test-key")
    monkeypatch.setattr(mod, "RateLimitedClient", lambda *a, **kw: client)
    inp, out = tmp_path / "in.jsonl", tmp_path / "out.jsonl"
    inp.write_text(json.dumps(track) + "\n", encoding="utf-8")
    mod.enrich(input_path=inp, output_path=out)
    return json.loads(out.read_text(encoding="utf-8").splitlines()[0]), client


class TestPhase4Tiers:
    def test_own_tags_are_the_track_tier_and_skip_the_fallback(self, monkeypatch, tmp_path):
        info = {"track": {"mbid": "m", "toptags": {"tag": [{"name": "indie rock"}]}}}
        row, client = _run(monkeypatch, tmp_path, {"track.getInfo": info})
        assert (row["lastfm_tags"], row["lastfm_tags_source"]) == (["indie rock"], "track")
        assert not any(k.startswith(("albumtags|", "artisttags|")) for k in client.keys)

    def test_album_tags_fill_an_untagged_track(self, monkeypatch, tmp_path):
        row, _ = _run(monkeypatch, tmp_path, {
            "track.getInfo": {"track": {"mbid": "m"}},
            # weak tags and the album's own title are dropped
            "album.getTopTags": _toptags(("indie", 100), ("After the Disco", 60), ("seen live", 3)),
            "artist.getTopTags": _toptags(("electronic", 100)),
        })
        assert (row["lastfm_tags"], row["lastfm_tags_source"]) == (["indie"], "album")

    def test_artist_tags_are_the_last_tier(self, monkeypatch, tmp_path):
        row, client = _run(monkeypatch, tmp_path, {
            "album.getTopTags": _toptags(("indie", 5)),  # too weak to count
            "artist.getTopTags": _toptags(("electronic", 100), ("indie", 40)),
        })
        assert (row["lastfm_tags"], row["lastfm_tags_source"]) == (["electronic", "indie"], "artist")
        assert "artisttags|broken bells" in client.keys  # Phase 4d's key: one fetch per artist

    def test_no_album_goes_straight_to_the_artist(self, monkeypatch, tmp_path):
        row, client = _run(monkeypatch, tmp_path, {
            "artist.getTopTags": _toptags(("electronic", 100)),
        }, album=None)
        assert row["lastfm_tags_source"] == "artist"
        assert not any(k.startswith("albumtags|") for k in client.keys)

    def test_a_transient_error_does_not_fall_back(self, monkeypatch, tmp_path):
        row, client = _run(monkeypatch, tmp_path, {
            "track.getInfo": {"_error": "rate_limited"},
            "artist.getTopTags": _toptags(("electronic", 100)),
        })
        assert row["lastfm_tags"] == [] and row["lastfm_tags_source"] is None
        assert not any(k.startswith(("albumtags|", "artisttags|")) for k in client.keys)

    def test_nothing_anywhere_leaves_no_tier(self, monkeypatch, tmp_path):
        row, _ = _run(monkeypatch, tmp_path, {})
        assert row["lastfm_tags"] == [] and row["lastfm_tags_source"] is None


def _row(name: str, plays: int, tags: list[str], source: str | None) -> dict:
    return {"artist": "A", "track": name, "artist_normalized": "a",
            "track_normalized": name.lower(), "play_count": plays,
            "lastfm_tags": tags, "lastfm_tags_source": source}


class TestDownstream:
    def test_merge_keeps_only_the_best_tier(self):
        merged = merge_cluster([
            _row("Song", 9, ["electronic"], "artist"),
            _row("Song - Remastered", 3, ["synthpop"], "album"),
            _row("Song (Live)", 1, ["dream pop"], None),  # pre-tier row: getInfo's own
        ])
        assert (merged["lastfm_tags"], merged["lastfm_tags_source"]) == (["dream pop"], "track")

    def test_genres_use_only_the_track_tier(self):
        row = _row("Song", 1, ["hip hop"], "artist")
        assert derive_genres_for_track(row) == []
        row["lastfm_tags_source"] = "album"
        assert derive_genres_for_track(row) == []
        for source in ("track", None):  # None: tagged before tiers, by getInfo
            row["lastfm_tags_source"] = source
            assert derive_genres_for_track(row) != []
