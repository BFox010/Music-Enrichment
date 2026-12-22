import json

import pytest

from app import data
from app.main import api_seasonal, api_tag_graph


@pytest.fixture
def listening_history(tmp_path):
    tracks = [
        {"artist": "A", "track": "Tagged", "genres": ["Rock", "Pop"],
         "mood_tags": ["Calm", "Dark"], "lastfm_tags": ["Rock", "Pop"]},
        {"artist": "A", "track": "Artist tags", "genres": ["Rock"],
         "mood_tags": [], "lastfm_tags": ["Rock"], "lastfm_tags_source": "artist"},
    ]
    scrobbles = [
        {"artist": "A", "track": track, "year": year, "month": month,
         "scrobbled_at": f"{year}-{month:02d}-01T12:00:00Z"}
        for track, year, month in [
            ("Tagged", 2025, 1), ("Artist tags", 2025, 1), ("Unmatched", 2025, 1),
            ("Tagged", 2024, 7), ("Unmatched", 2024, 7),
        ]
    ]
    tp, sp = tmp_path / "tracks.jsonl", tmp_path / "scrobbles.jsonl"
    for path, rows in ((tp, tracks), (sp, scrobbles)):
        path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
    with data.use_paths(tp, sp):
        yield


def test_seasonal_reports_coverage_on_both_sides(listening_history):
    body = api_seasonal("winter", tz=None)
    assert body["coverage"] == {
        "moods": {"season": {"plays": 3, "tagged_plays": 1},
                  "rest": {"plays": 2, "tagged_plays": 1}},
        "genres": {"season": {"plays": 3, "tagged_plays": 2},
                   "rest": {"plays": 2, "tagged_plays": 1}},
    }
    assert all(row["share"] == row["rest_share"] == 0.5 for row in body["mood_profile"])


def test_graph_reports_coverage_before_display_cutoffs(listening_history):
    graph = api_tag_graph(field="lastfm_tags", min_count=2, window="2025")
    assert graph["coverage"] == {"plays": 3, "tagged_plays": 2}
    assert graph["nodes"] == []

    graph = api_tag_graph(field="mood_tags", min_count=1, window="2025")
    assert graph["coverage"] == {"plays": 3, "tagged_plays": 1}
    assert {row["tag"]: row["count"] for row in graph["nodes"]} == {"Calm": 1, "Dark": 1}


def _graph(tmp_path, tracks, field="lastfm_tags"):
    """tag_graph over (tags, genre, plays) triples."""
    rows = [{"artist": "A", "track": str(i), "genres": [genre] if genre else [], field: tags}
            for i, (tags, genre, _) in enumerate(tracks)]
    plays = [{"artist": "A", "track": str(i), "year": 2025, "month": 1,
              "scrobbled_at": "2025-01-01T12:00:00Z"}
             for i, (_, _, n) in enumerate(tracks) for _ in range(n)]
    tp, sp = tmp_path / "t.jsonl", tmp_path / "s.jsonl"
    for path, items in ((tp, rows), (sp, plays)):
        path.write_text("".join(json.dumps(row) + "\n" for row in items), encoding="utf-8")
    with data.use_paths(tp, sp):
        return api_tag_graph(field=field, min_count=1, window=None)


def test_a_tag_takes_the_genre_of_most_of_its_plays(tmp_path):
    graph = _graph(tmp_path, [
        (["dreamy", "split"], "Pop", 1), (["dreamy", "split"], "Rock", 1),
        (["dreamy"], "Rock", 3), (["split"], "Jazz", 1), (["bare"], None, 2),
    ])
    genres = {row["tag"]: row["genre"] for row in graph["nodes"]}
    assert genres == {"dreamy": "Rock", "split": None, "bare": None}


def test_year_and_list_tags_stay_out_of_the_graph(tmp_path):
    listy = ["90s", "2010s", "3-5", "best of 2012", "favourite albums", "love at first listen"]
    graph = _graph(tmp_path, [(["rap", "trap", *listy], "Hip-Hop", 2)])
    assert [row["tag"] for row in graph["nodes"]] == ["rap", "trap"]
    assert [(e["source"], e["target"], e["weight"]) for e in graph["edges"]] == [("rap", "trap", 2)]
    # Styles and moods come from fixed lists, so nothing is dropped there.
    styles = _graph(tmp_path, [(["Best of Breed", "House"], "Pop", 1)], field="discogs_styles")
    assert len(styles["nodes"]) == 2
