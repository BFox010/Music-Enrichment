import pytest

openpyxl = pytest.importorskip("openpyxl")

from scripts.build_owner_form import ANSWERS, INFO, build  # noqa: E402
from scripts.label_vocab import CELLS, GRID  # noqa: E402


def _rows():
    return [{
        "canonical_track_id": f"id{i}", "artist": f"Artist {i}", "track": f"Song {i}",
        "album": "LP", "release_year": 2020, "spotify_id": "abc" if i % 2 else None,
        "mood_tags": ["Dark"], "genres": ["Pop"], "play_count": 99,
    } for i in range(12)]


def test_form_is_blind_and_deterministic(tmp_path):
    ids = [f"id{i}" for i in range(12)]
    a, b = tmp_path / "a.xlsx", tmp_path / "b.xlsx"
    build(_rows(), ids, a, "t")
    build(_rows(), list(reversed(ids)), b, "t")
    wa, wb = openpyxl.load_workbook(a)["Labels"], openpyxl.load_workbook(b)["Labels"]
    rows_a = list(wa.iter_rows(values_only=True))
    assert rows_a == list(wb.iter_rows(values_only=True))
    assert list(rows_a[0]) == INFO + ANSWERS
    values = {str(v) for row in rows_a for v in row}
    assert not values & {"Dark", "Pop", "99"}
    assert len(rows_a) == 13 and all(row[len(INFO)] in (None, "") for row in rows_a[1:])


def test_unknown_id_is_refused(tmp_path):
    with pytest.raises(ValueError):
        build(_rows(), ["nope"], tmp_path / "x.xlsx", "t")


def test_grid_has_one_cell_per_energy_and_brightness():
    assert sorted(GRID.values()) == sorted(
        (e, b) for e in ("high", "mid", "low") for b in ("dark", "neutral", "bright"))
    assert len(CELLS) == 9
