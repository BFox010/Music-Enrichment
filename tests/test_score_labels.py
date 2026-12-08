import json
from collections import Counter

import pytest

from scripts.score_labels import (
    PERIODS, _agreement, _layer_rows, _shares, adjacent, genre_agreement, kappa, main,
    mcnemar_exact, period_plays, prepare_rows,
)


def test_exact_mcnemar_known_discordances():
    assert mcnemar_exact(8, 1) == pytest.approx(20 / 512)
    assert mcnemar_exact(1, 8) == pytest.approx(20 / 512)
    assert mcnemar_exact(0, 0) == 1
    assert mcnemar_exact(1000, 1000) == 1


def test_adjacency_counts_same_and_edge_but_skips_diagonals():
    assert adjacent("Cruising", "Cruising")
    assert adjacent("Cruising", "Brooding")
    assert adjacent("Cruising", "Driving")
    assert not adjacent("Cruising", "Aggressive")
    assert not adjacent("Aggressive", "Melancholy")
    assert not adjacent("unknown", "unknown")


def test_kappa_known_matrix():
    matrix = Counter({("Pop", "Pop"): 40, ("Rock", "Rock"): 35,
                      ("Pop", "Rock"): 15, ("Rock", "Pop"): 10})
    assert kappa(matrix) == pytest.approx(0.5)
    assert kappa(Counter({("Pop", "Pop"): 10})) is None


def test_weighted_share_error_and_abstention_denominator():
    counts = Counter({("Pop", "Rock / Punk / Emo", None, None): 6,
                      ("Rock / Punk / Emo", "unknown", None, None): 2,
                      ("Pop", "Pop", "Rock / Punk / Emo", None): 2})
    errors = _shares(counts, "Genre")
    assert errors["primary", "Pop"] == pytest.approx(0.6)
    assert errors["primary", "Rock / Punk / Emo"] == pytest.approx(0.4)
    assert errors["equal split", "Pop"] == pytest.approx(0.5)
    assert errors["equal split", "Rock / Punk / Emo"] == pytest.approx(0.3)


def test_per_period_weight_and_half_credit():
    tracks = [{"canonical_track_id": "a", "artist_normalized": "artist", "track_normalized": "song",
               "identity_aliases": [[" Alias ", "SONG"]], "play_count": 3}]
    scrobbles = [
        {"artist_normalized": "alias", "track_normalized": "song", "year": 2022},
        {"artist": " ARTIST ", "track": "Song", "scrobbled_at": "2023-01-01"},
        {"artist_normalized": "artist", "track_normalized": "song", "year": 2026},
        {"artist_normalized": "wrong", "track_normalized": "song", "year": 2026},
    ]
    plays = period_plays(tracks, scrobbles)
    assert plays == Counter({("a", period): 1 for period in PERIODS})
    rows = prepare_rows([{"canonical_track_id": "a", "genre_primary": "Pop"}],
                        [{"canonical_track_id": "a", "selection_prob": "0.25"}], tracks, plays)
    assert rows[0]["weights"] == {"track": 1, "play": 12, **dict.fromkeys(PERIODS, 4)}
    genres = _layer_rows(rows, {"a": {"genre_primary": "mixed"}}, "Genre")
    stats = _agreement(genres, "play", "Genre")
    assert stats["Family agreement"] == genre_agreement("mixed", "Pop") == 0.5
    assert stats["Abstention"] == 1
    assert stats["Coverage-adjusted accuracy"] == 0
    assert stats["Accuracy on answered"] is None
    assert _layer_rows(rows, {}, "Mood") == []


def test_cli_compares_multiple_files_and_flags_exact_paired_lead(tmp_path):
    def jsonl(name, rows):
        path = tmp_path / name
        path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
        return path

    ids = [str(i) for i in range(7)]
    tracks = jsonl("tracks.jsonl", [
        {"canonical_track_id": cid, "artist_normalized": "artist", "track_normalized": cid,
         "play_count": 2 if cid == "0" else 1} for cid in ids
    ])
    scrobbles = jsonl("scrobbles.jsonl", [
        {"artist_normalized": "artist", "track_normalized": cid, "year": 2024} for cid in ids
    ])
    sample = tmp_path / "set.csv"
    sample.write_text("canonical_track_id,play_band,period,listener_band,selection_prob\n"
                      + "".join(f"{cid},top,2023-24,<10k,0.5\n" for cid in ids), encoding="utf-8")
    owner = tmp_path / "owner.csv"
    owner.write_text("canonical_track_id,genre_primary,mood_primary,sure\n"
                     + "".join(f"{cid},Pop,Cruising,sure\n" for cid in ids[:-1])
                     + "6,,,unsure\n", encoding="utf-8")
    first = jsonl("claude.jsonl", [{"id": cid, "labeller_model": "test-model", "genre_primary": "Pop",
                                  "mood_primary": "Cruising"} for cid in ids])
    second = jsonl("baselines.jsonl", [
        {"id": cid, "baseline": "G0", "genre_primary": "Hip-Hop"} for cid in ids
    ] + [{"id": cid, "baseline": "M0", "mood_primary": "Driving"} for cid in ids])
    out = tmp_path / "report.md"
    assert main(["--owner", str(owner), "--set", str(sample), "--labels", str(first), str(second),
                 "--tracks", str(tracks), "--scrobbles", str(scrobbles), "--out", str(out)]) == 0
    text = out.read_text(encoding="utf-8")
    assert "Genre owner labels · answered 6 · unknown 0 · blank 1" in text
    assert "Uniform chance is 11% exact and 41% within one edge." in text
    assert "| M0 | 6 | 100.0% [100.0%, 100.0%]" in text
    assert text.count("0.03125 · test-model beats by the margin rule") == 2
    for heading in ("Share error", "2023–24", "Confusion matrices", "Listener band", "Owner certainty"):
        assert heading in text


def test_owner_unknown_is_excluded_and_mixed_matches():
    from scripts.score_labels import _agreement, _layer_rows

    rows = [{"canonical_track_id": cid, "owner": {"mood_primary": answer},
             "weights": {"track": 1, "play": 1}}
            for cid, answer in (("a", "unknown"), ("b", "mixed"), ("c", "Chill"))]
    verdicts = {"a": {"mood_primary": "Chill"}, "b": {"mood_primary": "mixed"},
                "c": {"mood_primary": "Chill"}}
    selected = _layer_rows(rows, verdicts, "Mood")
    assert [r["canonical_track_id"] for r in selected] == ["b", "c"]
    assert _agreement(selected, "track", "Mood")["Exact cell"] == 1.0
