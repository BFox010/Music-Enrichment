"""Validate the owner's Labels sheet and export its answers as CSV."""

from __future__ import annotations

import argparse
import csv
import re
import sys
from pathlib import Path
from zipfile import BadZipFile

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from openpyxl import load_workbook  # noqa: E402
from openpyxl.utils.exceptions import InvalidFileException  # noqa: E402

from scripts.build_owner_form import ANSWERS, LISTS  # noqa: E402
from scripts.label_vocab import TEXTURES  # noqa: E402

FIELDS = ["canonical_track_id", "genre_primary", "genre_secondary", "mood_primary",
          "mood_secondary", "themes", "texture", "tempo_feel", "sure", "notes"]
VOCAB = {column: {value.casefold(): value for value in values}
         for column, values in LISTS.items()}
TEXTURE_VOCAB = {value.casefold() for value in TEXTURES}


def read_form(path: Path) -> tuple[list[dict], list[str]]:
    workbook = load_workbook(path, read_only=True)
    try:
        if "Labels" not in workbook:
            raise ValueError("Missing Labels sheet")
        sheet = workbook["Labels"].values
        header = next(sheet, ())
        missing = [column for column in ["id", *ANSWERS] if column not in header]
        if missing:
            raise ValueError(f"Labels sheet missing columns: {', '.join(missing)}")

        rows, errors = [], []
        for number, cells in enumerate(sheet, start=2):
            raw = dict(zip(header, cells))
            values = {
                column: str(raw[column]).strip() if raw.get(column) is not None else ""
                for column in ["id", *ANSWERS]
            }
            if not any(values.values()):
                continue
            if not values["id"]:
                errors.append(f"row {number}, id: missing track ID")
            for column, vocabulary in VOCAB.items():
                value = values[column]
                if not value:
                    continue
                if value.casefold() in vocabulary:
                    values[column] = vocabulary[value.casefold()]
                else:
                    errors.append(f"row {number}, {column}: invalid answer {value!r}")
            if values["texture"]:
                textures = re.split(r"[,;|]", values["texture"])
                if len(textures) > 3 or any(
                    tag.strip().casefold() not in TEXTURE_VOCAB for tag in textures
                ):
                    errors.append(f"row {number}, texture: invalid answer {values['texture']!r}")
            values["canonical_track_id"] = values["id"]
            values["themes"] = "|".join(values[col] for col in ("theme_1", "theme_2") if values[col])
            values["notes"] = raw.get("notes") if raw.get("notes") is not None else ""
            rows.append({column: values[column] for column in FIELDS})
        return rows, errors
    finally:
        workbook.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--form", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        rows, errors = read_form(args.form)
        if errors:
            for error in errors:
                print(error, file=sys.stderr)
            return 1
        args.out.parent.mkdir(parents=True, exist_ok=True)
        with args.out.open("w", encoding="utf-8", newline="") as fh:
            writer = csv.DictWriter(fh, fieldnames=FIELDS)
            writer.writeheader()
            writer.writerows(rows)
    except (OSError, ValueError, BadZipFile, InvalidFileException) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    complete = sum(bool(row["genre_primary"] and row["mood_primary"]) for row in rows)
    print(f"Wrote {len(rows)} rows to {args.out} ({complete} complete)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
