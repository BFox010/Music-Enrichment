import json
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from app import data, metrics
from app.main import app


CHICAGO = "America/Chicago"


@pytest.fixture
def library(tmp_path):
    tracks = [
        {"track": "Song", "artist": "Band", "album": "Record", "canonical_track_id": "song",
         "identity_aliases": [["Alias", "Demo"]]},
        {"track": "Other", "artist": "Band", "album": "Record", "artwork_url": "cover.jpg"},
    ]

    def load(plays):
        rows = []
        for stamp, artist, track in plays:
            dt = datetime.fromisoformat(stamp)
            rows.append({"scrobbled_at": stamp, "artist": artist, "track": track,
                         "year": dt.year, "month": dt.month, "hour": dt.hour, "day_of_week": dt.weekday()})
        tp, sp = tmp_path / "tracks.jsonl", tmp_path / "scrobbles.jsonl"
        for path, records in ((tp, tracks), (sp, rows)):
            path.write_text("".join(json.dumps(row) + "\n" for row in records), encoding="utf-8")
        return data.use_paths(tp, sp)

    return load


def test_local_calendar_and_utc_membership(library):
    client = TestClient(app)
    with library([("2024-01-01T03:00:00Z", "Alias", "Demo")]):
        params = {"window": "2024", "tz": CHICAGO}
        heat = client.get("/api/time-of-day", params={**params, "year": 2023}).json()
        assert heat == {"calendar": [["2023-12-31", 1]], "hour_weekday": [[21, 6, 1]], "years": [2023]}
        story = client.get("/api/listening-story", params=params).json()
        assert story["first_date"] == story["last_date"] == "2023-12-31"
        assert story["weekend_share"] == 1 and story["hours"][21] == 1
        assert story["dayparts"] == {"night": 0, "morning": 0, "afternoon": 0, "evening": 1}
        utc = metrics.seasonal("winter")
        local = client.get("/api/seasonal", params={"season": "winter", "tz": CHICAGO}).json()
        for key, bucket in (("hours", 21), ("baseline_hours", 21), ("dow", 6), ("baseline_dow", 6)):
            assert local.pop(key)[bucket] == 1
            utc.pop(key)
        assert local == json.loads(json.dumps(utc))
        for bad in ("", "Missing/Zone", "../invalid"):
            assert metrics.listening_story(tz=bad) == metrics.listening_story()
            assert metrics.time_of_day(tz=bad) == metrics.time_of_day()


def test_streaks_busiest_and_sessions(library):
    plays = [
        ("2025-02-01T12:00Z", "Other", "Missing"), ("2025-02-02T12:00Z", "Band", "Song"),
        ("2025-02-04T12:00Z", "Alias", "Demo"), ("2025-02-04T12:30Z", "Band", "Song"),
        ("2025-02-04T13:01Z", "Other", "Missing"), ("2025-02-05T12:00Z", "Band", "Song"),
    ]
    with library(reversed(plays)):
        story = metrics.listening_story()
        assert (story["plays"], story["days_active"], story["weekend_share"]) == (6, 4, 0.333)
        assert story["streaks"] == {
            "longest": {"days": 2, "start": "2025-02-04", "end": "2025-02-05"},
            "current": None,
        }
        shorter = metrics.listening_story(window="2025-02-01:2025-02-04")
        assert shorter["streaks"] == {
            "longest": {"days": 2, "start": "2025-02-01", "end": "2025-02-02"},
            "current": None,
        }
        assert story["busiest_day"] == {
            "date": "2025-02-04", "plays": 3, "top_artist": "Band",
            "top_track": {"track": "Song", "artist": "Band", "artwork_url": "cover.jpg"},
        }
        sessions = story["sessions"]
        assert (sessions["count"], sessions["median_minutes"], sessions["median_plays"]) == (5, 3.0, 1.0)
        assert [b["count"] for b in sessions["buckets"]] == [4, 0, 1, 0, 0, 0]
        assert sessions["longest"] == {
            "start": "2025-02-04T12:00:00+00:00", "end": "2025-02-04T12:30:00+00:00",
            "minutes": 33, "plays": 2, "artists": [{"name": "Band", "plays": 2}], "artwork_url": "cover.jpg",
        }
        empty = metrics.listening_story("1999")
        assert empty["plays"] == empty["days_active"] == empty["sessions"]["count"] == 0
        assert empty["first_date"] is empty["last_date"] is empty["busiest_day"] is empty["sessions"]["longest"] is None
        assert empty["streaks"] == {"longest": None, "current": None}


def test_routine_uses_local_year_and_circular_bucket_centres(library):
    with library([("2025-01-01T05:00Z", "A", "Late")] * 25
                 + [("2024-12-31T07:00Z", "B", "Early")] * 25
                 + [("2025-01-01T07:00Z", "B", "Early")] * 49):
        assert metrics.listening_story(tz=CHICAGO)["routine"] == [
            {"year": 2024, "plays": 50, "peak_hour": 1, "mean_hour": 0.5, "night_share": 0.5},
        ]


def test_day_order_and_session_elapsed_time_across_fall_back(library):
    with library([("2025-11-02T07:10Z", "Unknown", "Unmatched"), ("2025-11-02T06:50Z", "Alias", "Demo"),
                  ("2025-11-02T03:00Z", "Band", "Other")]):
        day = TestClient(app).get("/api/day", params={"date": "2025-11-02", "tz": CHICAGO})
        assert day.json() == {"date": "2025-11-02", "plays": [
            {"time": "01:50", "track": "Song", "artist": "Band", "artwork_url": "cover.jpg", "id": "song"},
            {"time": "01:10", "track": "Unmatched", "artist": "Unknown", "artwork_url": None, "id": None},
        ]}
        longest = metrics.listening_story(tz=CHICAGO)["sessions"]["longest"]
        assert longest["minutes"] == 23
        assert longest["start"].endswith("-05:00") and longest["end"].endswith("-06:00")


@pytest.mark.parametrize("date", ["", "yesterday", "2025-02-29", "20250201", "2025-W01-1"])
def test_malformed_day(date):
    assert TestClient(app).get("/api/day", params={"date": date}).status_code == 400


def test_loops_are_left_out_of_records_but_counted_in_totals(library):
    loop = [(f"2025-03-01T01:{m:02d}:00Z", "Band", "Song") for m in range(0, 32, 4)]
    plays = loop + [("2025-03-02T12:00Z", "Band", "Other"), ("2025-03-02T12:05Z", "Band", "Song")]
    with library(plays):
        story = metrics.listening_story()
        assert story["plays"] == 10 and story["loop_plays"] == len(loop) - 1
        assert story["busiest_day"]["date"] == "2025-03-02"
        assert story["streaks"]["longest"]["days"] == 2


def test_a_song_once_a_morning_is_not_a_loop(library):
    with library([(f"2025-03-0{d}T09:00Z", "Band", "Song") for d in range(1, 7)]):
        story = metrics.listening_story()
        assert story["loop_plays"] == 0 and story["streaks"]["longest"]["days"] == 6


def test_a_loop_split_by_the_window_stays_a_loop(library):
    loop = [(f"2020-11-23T23:{m:02d}:00Z", "Band", "Song") for m in range(36, 60, 4)]
    with library(loop + [("2020-11-24T00:00:00Z", "Band", "Song")]):
        story = metrics.listening_story(window="2020-11-24:2020-11-24")
        assert story["plays"] == 1 and story["loop_plays"] == 1 and story["busiest_day"] is None


def test_current_streak_needs_today_or_yesterday():
    from datetime import date
    days = [date(2025, 2, 4), date(2025, 2, 5)]
    assert metrics._streaks(days, date(2025, 2, 6))["current"] == {"days": 2, "through": "2025-02-05"}
    assert metrics._streaks(days, date(2025, 2, 7))["current"] is None


def test_even_hours_have_no_usual_hour():
    hours = [0] * 24
    hours[6] = hours[18] = 25
    assert metrics._routine({2024: hours})[0]["mean_hour"] is None


def test_day_detail_follows_the_window(library):
    client = TestClient(app)
    with library([("2025-10-31T20:00:00Z", "Band", "Song"), ("2025-11-01T02:00:00Z", "Band", "Other")]):
        params = {"date": "2025-10-31", "tz": CHICAGO}
        assert len(client.get("/api/day", params=params).json()["plays"]) == 2
        assert len(client.get("/api/day", params={**params, "window": "2025-10"}).json()["plays"]) == 1


def test_seasonal_season_follows_local_date(library):
    with library([("2025-03-01T02:00:00Z", "Band", "Song")]):
        winter = metrics.seasonal("winter", tz=CHICAGO)
        assert winter["total"] == 1 and winter["dow"][4] == 1 and winter["hours"][20] == 1
        assert metrics.seasonal("spring", tz=CHICAGO)["total"] == 0
