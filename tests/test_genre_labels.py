"""Genre labels survive Phase 8, follow their track, and never pass as tags."""

import json

import pytest

from pipeline.config import TRACKS_PATH
from pipeline.derive_genres import GENRE_TAG_MAP
from pipeline.genre_labels import DERIVED_TO_FAMILY, GENRE_LABELS_PATH, load_labels, relabel
from pipeline.schema import read_jsonl, write_jsonl
from pipeline.update_tracks import update
from scripts.label_vocab import ABSTAIN, FAMILIES


def _row(track="song", **fields):
    return {"artist": "A", "track": track, "artist_normalized": "a", "track_normalized": track,
            "canonical_track_id": f"norm:a|{track}", "play_count": 1, **fields}


def _label(track="song", genre="Hip-Hop", **fields):
    return {"id": f"norm:a|{track}", "artist_normalized": "a", "track_normalized": track,
            "genre_primary": genre, "genre_secondary": None, "genre_sub": [], "holiday": None, **fields}


@pytest.fixture
def run(tmp_path):
    source, out, labels = (tmp_path / n for n in ("in.jsonl", "tracks.jsonl", "labels.jsonl"))

    def _run(rows, label_rows):
        write_jsonl(rows, source)
        labels.write_text("".join(json.dumps(r) + "\n" for r in label_rows), encoding="utf-8")
        update(input_path=source, output_path=out, genre_labels_path=labels)
        return {r["track"]: r for r in read_jsonl(out)}

    _run.out, _run.labels = out, labels
    return _run


def test_label_replaces_the_derived_list_and_keeps_it(run):
    got = run([_row(genres=["Rock", "Pop"])],
              [_label(genre_secondary="Pop", genre_sub=["pop rap"], holiday="christmas")])["song"]
    assert got["genres"] == ["Hip-Hop"]
    assert got["genres_derived"] == ["Rock", "Pop"]
    assert (got["genre_secondary"], got["genre_sub"]) == ("Pop", ["pop rap"])
    assert (got["genre_source"], got["holiday"]) == ("label", "christmas")


def test_rerun_is_stable_even_when_the_source_has_no_genres(run):
    run([_row(genres=["Rock", "Pop"])], [_label()])
    got = run([_row(genres=[])], [_label()])["song"]
    assert got["genres"] == ["Hip-Hop"]
    assert got["genres_derived"] == ["Rock", "Pop"], "the label was read back as a tag"


def test_unlabelled_track_gets_one_family_from_its_tags(run):
    got = run([_row(genres=["Country / Folk", "Rock"]), _row("bare", genres=[])], [])
    assert got["song"]["genres"] == ["Folk / Country / Singer-songwriter"]
    assert got["song"]["genre_source"] == "tags"
    assert (got["bare"]["genres"], got["bare"]["genre_source"]) == ([], None)


@pytest.mark.parametrize("answer", ABSTAIN)
def test_an_abstention_is_not_filled_from_tags(run, answer):
    got = run([_row(genres=["Rock"])], [_label(genre=answer)])["song"]
    assert (got["genres"], got["genre_source"]) == ([], "label")


def test_label_follows_a_promoted_id_and_an_alias(run):
    promoted = _row(canonical_track_id="isrc:X", genres=["Rock"])
    renamed = _row("new name", genres=["Rock"], identity_aliases=[["a", "old name"]])
    got = run([promoted, renamed], [_label(), _label("old name", "Jazz")])
    assert got["song"]["genres"] == ["Hip-Hop"]
    assert got["new name"]["genres"] == ["Jazz"]


def test_removing_a_label_falls_back_to_tags(run):
    run([_row(genres=["Rock"])], [_label()])
    assert run([_row(genres=["Rock"])], [])["song"]["genres"] == ["Rock / Punk / Emo"]


def test_relabel_matches_phase_8_and_is_idempotent(run):
    run([_row(genres=["Rock", "Pop"])], [_label()])
    run.labels.write_text(json.dumps(_label(genre="Jazz")) + "\n", encoding="utf-8")
    assert relabel(run.out, run.labels)["labelled"] == 1
    first = run.out.read_bytes()
    relabel(run.out, run.labels)
    row = read_jsonl(run.out)[0]
    assert run.out.read_bytes() == first
    assert (row["genres"], row["genres_derived"]) == (["Jazz"], ["Rock", "Pop"])


def test_every_derived_genre_has_a_family():
    derived = {g for genres in GENRE_TAG_MAP.values() for g in genres}
    assert derived <= set(DERIVED_TO_FAMILY)
    assert set(DERIVED_TO_FAMILY.values()) <= set(FAMILIES)


def test_committed_labels_are_valid_and_reach_the_library():
    labels = read_jsonl(GENRE_LABELS_PATH)
    assert len({r["id"] for r in labels}) == len(labels)
    for r in labels:
        assert r["genre_primary"] in FAMILIES + ABSTAIN, r["id"]
        assert r["genre_secondary"] in [None, *FAMILIES], r["id"]
        assert r["genre_secondary"] != r["genre_primary"], r["id"]
        assert r["holiday"] in (None, "christmas", "halloween"), r["id"]
        assert r["labeller_models"] and r["rubric_version"], r["id"]
    index = load_labels()
    stale = [t["canonical_track_id"] for t in read_jsonl(TRACKS_PATH)
             if (lab := index.get(("id", t["canonical_track_id"])))
             and t["genres"] != ([] if lab["genre_primary"] in ABSTAIN else [lab["genre_primary"]])]
    assert not stale, f"{len(stale)} tracks don't carry their label, e.g. {stale[:3]}"
