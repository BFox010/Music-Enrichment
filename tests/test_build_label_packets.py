import hashlib
import json

import pytest

from scripts import build_label_packets as builder

COMMIT = "fe98b8b"
FORBIDDEN_KEYS = {
    "mood_tags", "mood_source", "mood_confidence", "mood_distance",
    "mood_tag_sources", "mood_tag_removed", "genres", "genre_backfill",
    "playlists", "curation_state", "saturation_tier", "play_count",
    "itunes_play_count", "itunes_skip_count", "peak_year", "first_scrobbled",
    "last_scrobbled",
}


@pytest.fixture
def repo(tmp_path, monkeypatch):
    monkeypatch.setattr(builder, "REPO_ROOT", tmp_path)
    return tmp_path


def _row(id_, artist="Beyoncé", track="Déjà Vu", album=None, **evidence):
    return {
        "canonical_track_id": id_,
        "artist": artist,
        "artist_normalized": artist.casefold(),
        "track": track,
        "track_normalized": track.casefold(),
        "album": album,
        **evidence,
    }


def _write_tracks(repo, *rows):
    data = "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows).encode("utf-8")
    (repo / "tracks.jsonl").write_bytes(data)
    return data


def _pin(repo, *rows):
    _write_tracks(repo, *rows)
    assert builder.main(["--pin", COMMIT]) == 0


def _output(repo):
    return repo / "docs" / "labels" / "packets"


def _manifest(out):
    return json.loads((out / "MANIFEST.json").read_bytes())


def _packets(out):
    return [
        json.loads(line)
        for chunk in _manifest(out)["chunks"]
        for line in (out / chunk["file"]).read_bytes().splitlines()
    ]


def _key_paths(value, path=()):
    if isinstance(value, dict):
        for key, child in value.items():
            child_path = (*path, key)
            yield child_path
            yield from _key_paths(child, child_path)
    elif isinstance(value, list):
        for i, child in enumerate(value):
            yield from _key_paths(child, (*path, i))


def test_pin_hash_normalizes_crlf(repo):
    data = _write_tracks(repo, _row("one"), _row("two"))
    tracks = repo / "tracks.jsonl"
    snapshot = repo / "docs" / "labels" / "SNAPSHOT"
    expected = f"commit={COMMIT}\ntracks_sha256={hashlib.sha256(data).hexdigest()}\n".encode()

    assert builder.main(["--pin", COMMIT]) == 0
    assert snapshot.read_bytes() == expected
    tracks.write_bytes(data.replace(b"\n", b"\r\n"))
    assert builder.main(["--all"]) == 0
    assert builder.main(["--pin", COMMIT]) == 0
    assert snapshot.read_bytes() == expected


def test_drift_requires_override(repo, capsys):
    _pin(repo, _row("one"))
    snapshot = repo / "docs" / "labels" / "SNAPSHOT"
    pin = snapshot.read_bytes()
    data = _write_tracks(repo, _row("two"))

    assert builder.main(["--all"]) != 0
    assert "does not match SNAPSHOT" in capsys.readouterr().err
    assert not _output(repo).exists()
    assert builder.main(["--all", "--allow-drift"]) == 0
    assert snapshot.read_bytes() == pin
    manifest = _manifest(_output(repo))
    assert manifest["snapshot"] == COMMIT
    assert manifest["tracks_sha256"] == hashlib.sha256(data).hexdigest()
    assert [packet["id"] for packet in _packets(_output(repo))] == ["two"]


def test_missing_snapshot_refuses_even_with_allow_drift(repo, capsys):
    _write_tracks(repo, _row("one"))
    assert builder.main(["--all", "--allow-drift"]) != 0
    assert "run --pin first" in capsys.readouterr().err.lower()
    assert not _output(repo).exists()


def test_packet_allowlist_mapping_and_content_hash(repo):
    _pin(
        repo,
        _row(
            "full", album="B’Day", release_year=2006, duration_ms=239_600,
            lastfm_listeners=123, audio_features={"tempo": 106.2, "energy": 0.8},
            lastfm_tags=["pop"], lastfm_tags_source="album", lastfm_artist_tags=["R&B"],
            discogs_styles=["Contemporary R&B"], discogs_genres=["Funk / Soul"],
            musicbrainz_genres=["pop"], itunes_genre="R&B/Soul",
            other_track_labels=["secret"],
            **dict.fromkeys(FORBIDDEN_KEYS, ["existing label"]),
        ),
        _row("minimal"),
    )
    assert builder.main(["--all"]) == 0
    minimal, full = _packets(_output(repo))
    expected = {
        "id": "full",
        "artist": "Beyoncé",
        "title": "Déjà Vu",
        "album": "B’Day",
        "year": 2006,
        "duration_s": 240,
        "lastfm_listeners": 123,
        "audio_features": {
            "source_note": "vendor estimate (Spotify-style); may be wrong, esp. tempo halving/doubling",
            "tempo": 106.2,
            "energy": 0.8,
        },
        "lastfm_tags": {"level": "album", "tags": ["pop"]},
        "lastfm_artist_tags": {"level": "artist", "tags": ["R&B"]},
        "discogs": {
            "level": "album/release", "styles": ["Contemporary R&B"],
            "genres": ["Funk / Soul"], "match_title": None, "from": "row",
        },
        "musicbrainz_genres": ["pop"],
        "itunes_genre": "R&B/Soul",
        "snapshot": COMMIT,
    }
    for packet in (full, minimal):
        assert {p for p in _key_paths(packet) if p[-1] in FORBIDDEN_KEYS} <= {("discogs", "genres")}
        assert list(packet) == [*expected, "content_sha256"]
        content_hash = packet.pop("content_sha256")
        canonical = json.dumps(packet, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
        assert content_hash == hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    assert full == expected
    assert minimal == dict.fromkeys(expected) | {
        "id": "minimal", "artist": "Beyoncé", "title": "Déjà Vu", "snapshot": COMMIT,
    }


def test_guard_rejects_nested_forbidden_keys_before_write(repo, capsys):
    _pin(repo, _row("bad", audio_features={"extra": [{"genres": ["label"]}]}))
    assert builder.main(["--all"]) != 0
    assert "Forbidden packet key: audio_features.extra.0.genres" in capsys.readouterr().err
    assert not _output(repo).exists()


def test_discogs_cache_keys_and_top_result(repo):
    _pin(
        repo,
        _row("album", album=" Straße ", discogs_styles=["Row style"]),
        _row("track", track="No Album"),
        _row("cached_miss", track="Cached Miss", discogs_styles=["Row style"]),
        _row("row", track="Uncached", discogs_styles=[], discogs_genres=["Jazz"],
             discogs_match_title="Artist - Release"),
        _row("none", track="No Evidence"),
        _row("failed", track="Failed Lookup", discogs_styles=["Kept style"]),
    )
    cache = repo / "local-discogs.json"
    cache.write_text(json.dumps({
        "beyoncé|album:straße": {"results": [
            {"style": [], "genre": ["Electronic", "Electronic"], "title": "Top match"},
            {"style": ["Later style"], "genre": ["Later genre"], "title": "Later match"},
        ]},
        "beyoncé|track:no album": {"results": [{"style": ["Soul"]}]},
        "beyoncé|track:cached miss": {"results": []},
        "beyoncé|track:failed lookup": {"_error": "max_retries"},
    }), encoding="utf-8")
    assert builder.main(["--all", "--discogs-cache", str(cache)]) == 0
    evidence = {p["id"]: p["discogs"] for p in _packets(_output(repo))}
    empty_match = {
        "level": "album/release", "styles": [], "genres": [], "match_title": None, "from": "cache",
    }
    assert evidence == {
        "album": empty_match | {"genres": ["Electronic"], "match_title": "Top match"},
        "track": empty_match | {"styles": ["Soul"]},
        "cached_miss": empty_match,
        "row": empty_match | {"genres": ["Jazz"], "match_title": "Artist - Release", "from": "row"},
        "none": None,
        "failed": empty_match | {"styles": ["Kept style"], "from": "row"},
    }


def test_whole_album_moves_to_next_chunk(repo):
    _pin(
        repo,
        _row("d", artist="Second", track="A", album="Straße"),
        _row("b", artist="First", track="Same", album="Second"),
        _row("c", artist="First", track="Same", album="second"),
        _row("a", artist="First", track="Z", album="First"),
        _row("e", artist="Second", track="Z", album="STRASSE"),
    )
    assert builder.main(["--all", "--chunk-size", "2"]) == 0
    assert [c["ids"] for c in _manifest(_output(repo))["chunks"]] == [
        ["a"], ["b", "c"], ["d", "e"],
    ]


def test_oversize_album_splits_in_track_order(repo):
    _pin(repo, *(_row(letter, track=letter, album="Release") for letter in "edcba"))
    assert builder.main(["--all", "--chunk-size", "2"]) == 0
    assert [c["ids"] for c in _manifest(_output(repo))["chunks"]] == [
        ["a", "b"], ["c", "d"], ["e"],
    ]


def test_selection_determinism_and_manifest_hashes(repo):
    _pin(repo, _row("first", track="A"), _row("skip", track="B"), _row("last", track="Z"))
    ids = repo / "selection.csv"
    ids.write_bytes(b"extra,canonical_track_id\r\nX,last\r\nY,first\r\n")
    first, second = repo / "first", repo / "second"
    args = ["--ids", str(ids), "--chunk-size", "1"]
    assert builder.main([*args, "--out", str(first)]) == 0
    assert builder.main([*args, "--out", str(second)]) == 0
    files = {f.name: f.read_bytes() for f in first.iterdir()}
    assert files == {f.name: f.read_bytes() for f in second.iterdir()}
    manifest = _manifest(first)
    assert manifest == {
        "snapshot": COMMIT,
        "tracks_sha256": hashlib.sha256((repo / "tracks.jsonl").read_bytes()).hexdigest(),
        "chunk_size": 1,
        "selection": "ids:selection.csv",
        "chunks": [
            {
                "file": filename, "sha256": hashlib.sha256(files[filename]).hexdigest(),
                "count": 1, "ids": [id_],
            }
            for filename, id_ in [("chunk_001.jsonl", "first"), ("chunk_002.jsonl", "last")]
        ],
    }
    for chunk in manifest["chunks"]:
        data = files[chunk["file"]]
        assert b"\r" not in data and data.endswith(b"\n")
        assert "Beyoncé".encode() in data


def test_unknown_ids_list_every_missing_id(repo, capsys):
    _pin(repo, _row("one"))
    ids = repo / "selection.csv"
    ids.write_text("canonical_track_id\nmissing-b\none\nmissing-a\n", encoding="utf-8")
    assert builder.main(["--ids", str(ids)]) != 0
    assert "Unknown canonical_track_id values: 'missing-a', 'missing-b'" in capsys.readouterr().err
    assert not _output(repo).exists()


def test_force_replaces_only_generated_files(repo, capsys):
    _pin(repo, _row("one"))
    out = _output(repo)
    out.mkdir()
    preserved = out / "notes.txt"
    preserved.write_bytes(b"keep")
    (out / "chunk_999.jsonl").write_bytes(b"old chunk")
    (out / "MANIFEST.json").write_bytes(b"old manifest")

    assert builder.main(["--all"]) != 0
    assert "non-empty" in capsys.readouterr().err
    assert (out / "chunk_999.jsonl").read_bytes() == b"old chunk"
    assert (out / "MANIFEST.json").read_bytes() == b"old manifest"

    assert builder.main(["--all", "--force"]) == 0
    assert {p.name for p in out.iterdir()} == {"notes.txt", "chunk_001.jsonl", "MANIFEST.json"}
    assert preserved.read_bytes() == b"keep"
    assert _manifest(out)["selection"] == "all"
