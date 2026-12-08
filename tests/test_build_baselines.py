import json
from itertools import combinations

import pytest

from scripts.build_baselines import (
    bucket, calibrate, fit_cuts, g1_genres, m0_axes, main, read_jsonl, tag_family, verdicts,
)


@pytest.mark.parametrize(("tag", "family"), [
    ("pop rap", "Hip-Hop"), ("jazz rap", "Hip-Hop"), ("Jazzy Hip-Hop", "Hip-Hop"),
    ("indie pop", "Indie / Alternative"), ("dream pop", "Indie / Alternative"),
    ("bedroom pop", "Indie / Alternative"), ("art pop", "Indie / Alternative"),
    ("synth-pop", "Pop"), ("dance-punk", "Rock / Punk / Emo"), ("pop punk", "Rock / Punk / Emo"),
    ("disco", "Electronic / Dance"), ("hardcore", "Metal / Hardcore"),
])
def test_g1_heads(tag, family):
    assert tag_family(tag) == family


def test_g1_weights_ties_and_secondary_evidence():
    assert g1_genres({"lastfm_tags_source": "track", "lastfm_tags": ["pop rap"],
                      "discogs_styles": ["disco"]}) == ("Hip-Hop", "Electronic / Dance")
    assert g1_genres({"lastfm_tags_source": "album", "lastfm_tags": ["rap", "trap"],
                      "itunes_genre": "Pop"}) == ("mixed", None)
    assert g1_genres({"lastfm_tags_source": "album", "lastfm_tags": ["pop"],
                      "musicbrainz_genres": ["pop"], "itunes_genre": "Hip-Hop/Rap"}) == ("Hip-Hop", None)
    assert g1_genres({"lastfm_tags": ["jazz rap"], "lastfm_artist_tags": ["jazz"]}) == ("Hip-Hop", None)
    assert g1_genres({"lastfm_tags": ["seen live"]}) == ("unknown", None)


@pytest.mark.parametrize(("tags", "axes"), [
    ([], (None, None)), (["Hype", "Happy"], ("high", "bright")),
    (["fast", "Moody"], ("high", "dark")), (["Heavy Bass", "Groove"], ("mid", "neutral")),
    (["Slow", "Love", "Heartbreak"], ("low", "neutral")), (["Sad"], ("low", "dark")),
    ([" Dance ", "Sad", "Sunny"], ("high", "dark")), (["Uplifting"], ("mid", "bright")),
    (["Dark"], ("mid", "dark")),
])
def test_m0_tables_and_priority(tags, axes):
    assert m0_axes(tags) == axes


def test_fit_maximizes_agreement_on_grid():
    samples = [(0.10, 0), (0.20, 0), (0.30, 1), (0.30, 0), (0.40, 1), (0.50, 2)]
    cuts = fit_cuts(samples, (0.33, 0.67), 0, 20)
    assert cuts == (0.35, 0.45)
    score = sum(bucket(value, cuts) == target for value, target in samples)
    assert score == max(sum(bucket(value, pair) == target for value, target in samples)
                        for pair in combinations((i / 20 for i in range(21)), 2))


def test_calibration_uses_dev_ids_outside_the_requested_ids(tmp_path, capsys):
    tracks = [
        {"canonical_track_id": cid, "itunes_genre": genre,
         "audio_features": {"energy": energy, "valence": valence, "tempo": tempo}}
        for cid, genre, energy, valence, tempo in [
            ("a", "Hip-Hop/Rap", 0.1, 0.4, 100), ("b", "Hip-Hop/Rap", 0.4, 0.5, 110),
            ("c", "Hip-Hop/Rap", 0.8, 0.6, 125), ("d", "Pop", 0.1, 0.1, 85),
            ("e", "Pop", 0.4, 0.2, 115), ("f", "Pop", 0.8, 0.3, 140),
            ("test", "Hip-Hop/Rap", 0.8, 0.4, 150),
        ]
    ]
    tracks_path = tmp_path / "tracks.jsonl"
    tracks_path.write_text("".join(json.dumps(row) + "\n" for row in tracks), encoding="utf-8")
    ids = tmp_path / "ids.csv"
    ids.write_text("canonical_track_id\ntest\n", encoding="utf-8")
    owner = tmp_path / "owner.csv"
    owner.write_text("canonical_track_id,mood_primary,tempo_feel\na,Melancholy,slow\n"
                     "b,Cruising,mid\nc,Euphoric,fast\nd,Melancholy,slow\n"
                     "e,Cruising,mid\nf,Euphoric,fast\n", encoding="utf-8")
    out = tmp_path / "verdicts.jsonl"
    assert main(["--ids", str(ids), "--tracks", str(tracks_path), "--fit-owner", str(owner),
                 "--out", str(out)]) == 0
    by_baseline = {row["baseline"]: row for row in read_jsonl(out)}
    assert len(by_baseline) == 7
    assert all(row["id"] == "test" for row in by_baseline.values())
    assert by_baseline["M1g"]["mood_primary"] == "Aggressive"
    assert by_baseline["M1g"]["cuts"]["valence"] == [0.45, 0.50]
    tempo_cuts = by_baseline["T0"]["cuts"]["tempo"]
    assert 100 < tempo_cuts[0] <= 110
    assert 115 <= tempo_cuts[1] < 125
    assert by_baseline["T1"]["double_time_candidate"] is True
    assert by_baseline["T1"]["tempo_feel"] == "fast"
    assert "Cuts:" in capsys.readouterr().out


def test_unfitted_library_cuts_and_missing_features():
    tracks = [{"audio_features": {"energy": v, "valence": v}} for v in (0, 0.3, 0.6, 0.9)]
    cuts = calibrate(tracks, None)
    assert cuts["energy"] == pytest.approx((0.3, 0.6))
    by_baseline = {row["baseline"]: row for row in verdicts({"canonical_track_id": "x"}, cuts)}
    assert "M1g" not in by_baseline
    assert by_baseline["M1"]["mood_primary"] == "unknown"
    assert by_baseline["M1"]["energy"] is by_baseline["M1"]["brightness"] is None
    assert by_baseline["T1"]["double_time_candidate"] is False
