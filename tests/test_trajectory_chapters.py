import json

import pytest
from fastapi.testclient import TestClient

from app import data, metrics
from app.main import app


def track(artist, moods=None, energy=None, valence=None, **extra):
    row = {"artist": artist, "track": "Song", "mood_tags": moods, **extra}
    if energy is not None:
        row["audio_features"] = {"energy": energy, "valence": valence}
    return row


def plays(artist, period, count):
    year, month = map(int, period.split("-"))
    return [{"artist": artist, "track": "Song", "year": year, "month": month,
             "scrobbled_at": f"{period}-15T12:00:00Z"} for _ in range(count)]


@pytest.fixture
def request_chapters(tmp_path):
    def request(tracks, scrobbles, **params):
        tp, sp = tmp_path / "tracks.jsonl", tmp_path / "scrobbles.jsonl"
        tp.write_text("".join(json.dumps(t) + "\n" for t in tracks), encoding="utf-8")
        sp.write_text("".join(json.dumps(s) + "\n" for s in scrobbles), encoding="utf-8")
        with data.use_paths(tp, sp):
            return TestClient(app).get("/api/trajectory-chapters", params=params)
    return request


def test_year_fields_aliases_artwork_and_dropped_chapters(request_chapters):
    rows = [track("Canonical", ["Calm", "Calm", "Warm", ""], 0.4, 0.2,
                  album="Album", identity_aliases=[["alias", "song"]]),
            {"artist": "Canonical", "track": "Cover", "album": "Album", "artwork_url": "cover"}]
    history = (plays("Alias", "2023-07", 10) + plays("Canonical", "2023-01", 10)
               + plays("Orphan", "2024-02", 19) + plays("Unknown", "2025-03", 20))
    body = request_chapters(rows, history).json()
    assert set(body) == {"by", "baseline", "months", "chapters"}
    assert body["by"] == "year"
    assert body["baseline"] == {"plays": 59, "moods": {"Calm": 0.5, "Warm": 0.5},
                                "energy": 0.4, "valence": 0.2}
    assert [m["period"] for m in body["months"]] == ["2023-01", "2023-07", "2024-02", "2025-03"]
    first, second = body["chapters"]
    assert first == {
        "id": "2023", "label": "2023", "start": "2023-01", "end": "2023-07",
        "anchor": "2023-01", "plays": 20, "prev_plays": None,
        "top_artist": {"name": "Canonical", "plays": 20, "share": 1.0},
        "top_track": {"artist": "Canonical", "track": "Song", "plays": 20, "artwork_url": "cover"},
        "moods": [{"mood": "Calm", "share": 0.5, "lift": 1.0}],
        "energy": 0.4, "valence": 0.2, "vibe": "your usual energy",
        "newcomer": None,
    }
    assert second["prev_plays"] == 20
    assert second["top_artist"] == {"name": "Unknown", "plays": 20, "share": 1.0}
    assert second["top_track"]["artwork_url"] is None
    assert second["moods"] == []
    assert second["energy"] is second["valence"] is second["vibe"] is None


def test_season_rollover_order_and_reusable_window(request_chapters):
    history = (plays("A", "2024-06", 20) + plays("A", "2024-03", 20)
               + plays("A", "2023-12", 12) + plays("A", "2024-01", 8)
               + plays("A", "2024-09", 20))
    rows = [track("A")]
    body = request_chapters(rows, history, by="season").json()
    assert [c["id"] for c in body["chapters"]] == [
        "2024-winter", "2024-spring", "2024-summer", "2024-fall"]
    winter = body["chapters"][0]
    assert (winter["label"], winter["start"], winter["end"], winter["anchor"]) == (
        "Winter 2024", "2023-12", "2024-01", "2023-12")
    filtered = request_chapters(rows, history, by="season", window=winter["id"]).json()
    assert filtered["baseline"]["plays"] == 20
    assert filtered["chapters"] == [winter]


def test_mood_lift_ranking_and_split_mass(request_chapters):
    rows = [track("A", ["Bright", "Warm"]), track("B", ["Dark"])]
    history = plays("A", "2023-01", 20) + plays("B", "2024-01", 60)
    body = request_chapters(rows, history).json()
    assert body["baseline"]["moods"] == {"Bright": 0.125, "Warm": 0.125, "Dark": 0.75}
    assert body["chapters"][0]["moods"] == [
        {"mood": "Bright", "share": 0.5, "lift": 4.0},
        {"mood": "Warm", "share": 0.5, "lift": 4.0}]
    assert body["chapters"][1]["moods"] == [{"mood": "Dark", "share": 1.0, "lift": 1.333}]


def test_mood_selection_caps_at_three_and_excludes_small_shares(request_chapters):
    rows = [track("A", ["One", "Two", "Three", "Four"]),
            track("B", ["Rare"]), track("C", ["Other"])]
    history = (plays("A", "2023-01", 20) + plays("B", "2023-01", 1)
               + plays("C", "2024-01", 100))
    moods = request_chapters(rows, history).json()["chapters"][0]["moods"]
    assert [m["mood"] for m in moods] == ["One", "Two", "Three"]
    assert all(m["share"] == 0.238 and m["lift"] == 5.762 for m in moods)


def test_track_artwork_takes_precedence_and_five_features_are_enough(request_chapters):
    rows = [track("A", energy=0.0, valence=0.0, album="Album", artwork_url="own"),
            {"artist": "A", "track": "Cover", "album": "Album", "artwork_url": "other"}]
    history = plays("A", "2023-01", 5) + plays("Unknown", "2023-01", 15)
    body = request_chapters(rows, history).json()
    assert body["months"][0]["energy"] == 0.0
    assert body["chapters"][0]["energy"] == 0.0
    assert body["chapters"][0]["top_track"]["artwork_url"] is None
    body = request_chapters(rows, plays("A", "2023-01", 20)).json()
    assert body["chapters"][0]["top_track"]["artwork_url"] == "own"


@pytest.mark.parametrize("energy,valence,expected", [
    (0.8, 0.5, "more intense than usual"), (0.2, 0.5, "calmer than usual"),
    (0.0, 0.5, "calmer than usual"), (0.5, 0.5, "your usual energy"),
    (0.5, 0.9, "your usual energy"), (0.5, 0.1, "your usual energy"),
])
def test_vibe_wording(request_chapters, energy, valence, expected):
    rows = [track("A", energy=energy, valence=valence), track("B", energy=0.5, valence=0.5)]
    history = plays("A", "2023-01", 20) + plays("B", "2024-01", 20)
    assert request_chapters(rows, history).json()["chapters"][0]["vibe"] == expected


def test_feature_threshold_and_play_weighted_baseline(request_chapters):
    rows = [track("A", energy=0.9, valence=0.3), track("B", energy=0.3, valence=0.9)]
    history = (plays("A", "2023-01", 4) + plays("B", "2024-01", 8)
               + plays("Unknown", "2023-02", 20))
    body = request_chapters(rows, history).json()
    assert body["baseline"]["energy"] == 0.5
    assert body["baseline"]["valence"] == 0.7
    assert body["months"][0] == {"period": "2023-01", "plays": 4, "feature_plays": 4,
                                  "energy": None, "valence": None}
    assert body["months"][2]["energy"] == 0.3
    assert body["chapters"][0]["energy"] is None
    assert body["chapters"][0]["vibe"] is None
    sparse = request_chapters(rows, plays("A", "2023-01", 4)).json()
    assert sparse["baseline"]["energy"] == 0.9


def test_newcomer_uses_unsorted_whole_history_under_window(request_chapters):
    rows = [track("Old", identity_aliases=[["alias", "song"]]), track("New")]
    history = (plays("Old", "2024-04", 30) + plays("New", "2024-05", 20)
               + plays("Alias", "2023-01", 20))
    body = request_chapters(rows, history, window="2024").json()
    assert body["chapters"][0]["top_artist"]["name"] == "Old"
    assert body["chapters"][0]["newcomer"] == {"name": "New", "plays": 20}
    assert request_chapters(rows, history, window="2024-04").json()["chapters"][0]["newcomer"] is None


@pytest.mark.parametrize("window,total", [
    ("2023", 20), ("2024-04", 21), ("2024-spring", 21),
    ("2024-04-15:2024-04-15", 21), ("all", 41), ("2025", 0),
])
def test_window_filter(request_chapters, window, total):
    body = request_chapters([], plays("A", "2023-01", 20) + plays("A", "2024-04", 21),
                            window=window).json()
    assert body["baseline"]["plays"] == total
    assert sum(m["plays"] for m in body["months"]) == total
    assert sum(c["plays"] for c in body["chapters"]) == total


def test_validation_and_empty_response(request_chapters):
    assert request_chapters([], [], by="month").status_code == 422
    assert request_chapters([], []).json() == {
        "by": "year", "baseline": {"plays": 0, "moods": {}, "energy": None, "valence": None},
        "months": [], "chapters": []}


def test_scrobbles_are_walked_once(monkeypatch):
    class OnePass(list):
        def __iter__(self):
            assert not getattr(self, "walked", False)
            self.walked = True
            return super().__iter__()

    snapshot = data.Snapshot([], OnePass(plays("A", "2023-01", 20)), 0, 0, -1)
    monkeypatch.setattr(metrics, "get_snapshot", lambda: snapshot)
    assert metrics.trajectory_chapters()["chapters"][0]["plays"] == 20


def test_no_newcomer_after_a_silence(request_chapters):
    """Every artist debuts in the first chapter after a gap, so none is called new there."""
    rows = [track("A"), track("B"), track("C")]
    history = (plays("A", "2020-03", 20) + plays("B", "2022-03", 20)
               + plays("C", "2023-03", 20) + plays("A", "2023-04", 5))
    chapters = request_chapters(rows, history).json()["chapters"]
    assert [(c["id"], c["newcomer"]) for c in chapters] == [
        ("2020", None), ("2022", None), ("2023", {"name": "C", "plays": 20})]
    seasons = request_chapters(rows, plays("A", "2023-11", 20) + plays("B", "2024-01", 20),
                               by="season").json()["chapters"]
    assert seasons[1]["id"] == "2024-winter" and seasons[1]["newcomer"] == {"name": "B", "plays": 20}


def test_each_feature_needs_its_own_five_plays(request_chapters):
    """Energy-only plays don't vouch for a valence average drawn from one play."""
    rows = [{"artist": "E", "track": "Song", "audio_features": {"energy": 0.5}},
            {"artist": "V", "track": "Song", "audio_features": {"valence": 0.9}}]
    body = request_chapters(rows, plays("E", "2024-03", 19) + plays("V", "2024-03", 1)).json()
    month, chapter = body["months"][0], body["chapters"][0]
    assert (month["energy"], month["valence"]) == (0.5, None)
    assert (chapter["energy"], chapter["valence"], chapter["vibe"]) == (0.5, None, "your usual energy")
