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
