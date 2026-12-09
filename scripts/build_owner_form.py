"""Build the owner's blind labelling spreadsheet for a set of track IDs (plan §6.1).

The form shows only what's needed to find and hear the track, never an existing
label. Rows are shuffled with a fixed seed so the sample's strata don't show in
the order. Answer columns use drop-down lists from scripts/label_vocab.py.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import sys
import urllib.parse
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from openpyxl import Workbook  # noqa: E402
from openpyxl.styles import Alignment, Font, PatternFill  # noqa: E402
from openpyxl.worksheet.datavalidation import DataValidation  # noqa: E402

from pipeline.config import REPO_ROOT  # noqa: E402
from scripts.label_vocab import (  # noqa: E402
    ABSTAIN, CELLS, FAMILIES, GRID, RUBRIC_VERSION, SURE, TEMPO_FEEL, TEXTURES, THEMES,
)

INFO = ["n", "id", "artist", "title", "album", "year", "listen"]
ANSWERS = ["genre_primary", "genre_secondary", "mood_primary", "mood_secondary",
           "theme_1", "theme_2", "texture", "tempo_feel", "sure", "notes"]
LISTS = {
    "genre_primary": FAMILIES + ABSTAIN, "genre_secondary": FAMILIES,
    "mood_primary": CELLS + ABSTAIN, "mood_secondary": CELLS,
    "theme_1": THEMES, "theme_2": THEMES, "tempo_feel": TEMPO_FEEL, "sure": SURE,
}
WIDTHS = {"n": 5, "id": 4, "artist": 22, "title": 28, "album": 20, "year": 6, "listen": 9,
          "notes": 30}
RULES = [
    "Answer: what is this track, mostly? Not which playlist it fits, not how it makes you feel.",
    "Mood = the sound and the voice. The words never move the mood (Hey Ya! is Uplifting). Words go to themes.",
    "Energy is not tempo: a slow trap beat can be high energy.",
    "Genre: one main family. Add a second only if this track is genuinely both. 'pop rap' is Hip-Hop.",
    "mixed = two equal halves; unknown = you can't tell. Both are fine answers.",
    "Themes: up to 2, about the words. Texture: free text from " + ", ".join(TEXTURES) + ".",
    "tempo_feel: double_time = fast hi-hats or flow over a slow beat.",
    "sure / unsure: one per row, your gut. Unsure rows still count.",
    "Full rubric: docs/labels/rubric_v0.md",
]


def _order(track_id: str) -> str:
    return hashlib.sha256(f"form-order:{track_id}".encode("utf-8")).hexdigest()


def _listen_url(row: dict) -> str:
    if row.get("spotify_id"):
        return f"https://open.spotify.com/track/{row['spotify_id']}"
    return "https://open.spotify.com/search/" + urllib.parse.quote(f"{row['artist']} {row['track']}")


def build(rows: list[dict], ids: list[str], out: Path, title: str) -> None:
    by_id = {r["canonical_track_id"]: r for r in rows}
    missing = [i for i in ids if i not in by_id]
    if missing:
        raise ValueError(f"{len(missing)} IDs not in tracks.jsonl, e.g. {missing[0]}")

    wb = Workbook()
    ws = wb.active
    ws.title = "Labels"
    lists = wb.create_sheet("Lists")
    rules = wb.create_sheet("Rules")

    header = INFO + ANSWERS
    ws.append(header)
    for cell in ws[1]:
        cell.font = Font(bold=True)
    answer_fill = PatternFill("solid", fgColor="FFF4D6")
    for n, track_id in enumerate(sorted(ids, key=_order), start=1):
        r = by_id[track_id]
        ws.append([n, track_id, r["artist"], r["track"], r.get("album") or "",
                   r.get("release_year") or "", "▶ play"] + [""] * len(ANSWERS))
        link = ws.cell(row=n + 1, column=INFO.index("listen") + 1)
        link.hyperlink = _listen_url(r)
        link.font = Font(color="0563C1", underline="single")
        for col in range(len(INFO) + 1, len(header) + 1):
            ws.cell(row=n + 1, column=col).fill = answer_fill

    last = len(ids) + 1
    for col_i, name in enumerate(header, start=1):
        letter = ws.cell(row=1, column=col_i).column_letter
        ws.column_dimensions[letter].width = WIDTHS.get(name, 16)
        if name in LISTS:
            values = LISTS[name]
            lcol = list(LISTS).index(name) + 1
            lists.cell(row=1, column=lcol, value=name).font = Font(bold=True)
            for j, v in enumerate(values, start=2):
                lists.cell(row=j, column=lcol, value=v)
            ll = lists.cell(row=1, column=lcol).column_letter
            dv = DataValidation(type="list", formula1=f"=Lists!${ll}$2:${ll}${len(values) + 1}",
                                allow_blank=True)
            dv.add(f"{letter}2:{letter}{last}")
            ws.add_data_validation(dv)
    ws.column_dimensions["B"].hidden = True
    ws.freeze_panes = "E2"

    rules.column_dimensions["A"].width = 100
    rules.append([title]); rules["A1"].font = Font(bold=True, size=13)
    rules.append([f"Rubric {RUBRIC_VERSION}"])
    rules.append([])
    for line in RULES:
        rules.append([line])
    rules.append([])
    rules.append(["Mood grid (energy rows × dark → bright columns)"])
    for energy in ("high", "mid", "low"):
        cells = [c for c, (e, _) in GRID.items() if e == energy]
        rules.append([f"{energy:>4}: " + "  |  ".join(cells)])
    for row in rules.iter_rows():
        for cell in row:
            cell.alignment = Alignment(wrap_text=True, vertical="top")

    out.parent.mkdir(parents=True, exist_ok=True)
    wb.save(out)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--ids", type=Path, required=True, help="CSV with a canonical_track_id column")
    parser.add_argument("--out", type=Path, required=True, help="Where to write the .xlsx")
    parser.add_argument("--tracks", type=Path, default=REPO_ROOT / "tracks.jsonl")
    parser.add_argument("--title", default="Blind labels")
    args = parser.parse_args(argv)

    rows = [json.loads(line) for line in args.tracks.read_text(encoding="utf-8").splitlines() if line.strip()]
    with args.ids.open(encoding="utf-8-sig", newline="") as fh:
        ids = [r["canonical_track_id"] for r in csv.DictReader(fh)]
    try:
        build(rows, ids, args.out, args.title)
    except (OSError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    print(f"Wrote {len(ids)} rows to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
