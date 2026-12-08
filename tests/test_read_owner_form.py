import csv

from openpyxl import load_workbook

from scripts.build_owner_form import build
from scripts.read_owner_form import FIELDS, main


def _form(tmp_path, answers):
    path = tmp_path / "owner.xlsx"
    tracks = [{"canonical_track_id": cid, "artist": "Artist", "track": "Track"}
              for cid in ("a", "b")]
    build(tracks, ["a", "b"], path, "Toy set")
    workbook = load_workbook(path)
    sheet = workbook["Labels"]
    columns = {cell.value: cell.column for cell in sheet[1]}
    number = next(number for number in (2, 3) if sheet.cell(number, columns["id"]).value == "a")
    for column, value in answers.items():
        sheet.cell(number, columns[column], value)
    workbook.save(path)
    workbook.close()
    return path, number


def test_normalizes_vocabulary_and_keeps_blank_rows(tmp_path, capsys):
    path, _ = _form(tmp_path, {
        "genre_primary": " HIP-HOP ", "genre_secondary": "r&b / SOUL",
        "mood_primary": "bRoOdInG", "mood_secondary": "FEEL-GOOD",
        "theme_1": "LOVE", "theme_2": "Storytelling", "texture": "  Dreamy, HEAVY BASS  ",
        "tempo_feel": "Double_Time", "sure": "UNSURE", "notes": "owner notes",
    })
    out = tmp_path / "owner.csv"
    assert main(["--form", str(path), "--out", str(out)]) == 0
    with out.open(encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        rows = {row["canonical_track_id"]: row for row in reader}
        assert reader.fieldnames == FIELDS
    assert rows["a"] == dict(zip(FIELDS, [
        "a", "Hip-Hop", "R&B / Soul", "Brooding", "Feel-good", "love|storytelling",
        "Dreamy, HEAVY BASS", "double_time", "unsure", "owner notes",
    ]))
    assert rows["b"] == {"canonical_track_id": "b", **dict.fromkeys(FIELDS[1:], "")}
    assert "1 complete" in capsys.readouterr().out


def test_reports_all_invalid_values_without_replacing_csv(tmp_path, capsys):
    path, number = _form(tmp_path, {"genre_primary": "trap", "mood_secondary": "unknown",
                                   "theme_2": "mystery", "texture": "very loud"})
    out = tmp_path / "owner.csv"
    out.write_text("existing", encoding="utf-8")
    assert main(["--form", str(path), "--out", str(out)]) == 1
    errors = capsys.readouterr().err
    for column in ("genre_primary", "mood_secondary", "theme_2", "texture"):
        assert f"row {number}, {column}" in errors
    assert out.read_text(encoding="utf-8") == "existing"
