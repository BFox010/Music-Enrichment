"""Check a chunk of Claude's verdicts against its packets and the rubric (plan §7 Stage 6).

Refuses a chunk when a verdict is malformed, uses a word outside the rubric's
vocabulary, contradicts its own grid cell, names an ID the chunk doesn't hold,
repeats or misses an ID, carries a stale packet hash, or mixes models or rubric
versions. `--expect-model` pins the model that passed the gate, so a later
session can't slip in an unevaluated one.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.label_vocab import (  # noqa: E402
    ABSTAIN, CELLS, FAMILIES, GRID, THEMES, TEXTURES,
)

KEYS = {
    "id", "genre_primary", "genre_secondary", "genre_sub", "genre_confidence",
    "mood_primary", "mood_secondary", "energy", "brightness", "mood_confidence",
    "themes", "themes_basis", "texture", "content_sha256", "labeller_model",
    "rubric_version",
}
CONFIDENCE = {"high", "medium", "low"}
BASIS = {"lyrics", "memory", "none"}


def _read_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def check_verdict(v: dict, packet_hash: str | None) -> list[str]:
    errs = []
    missing, extra = KEYS - v.keys(), v.keys() - KEYS
    if missing:
        errs.append(f"missing keys {sorted(missing)}")
    if extra:
        errs.append(f"unknown keys {sorted(extra)}")
    if errs:
        return errs

    if v["genre_primary"] not in FAMILIES + ABSTAIN:
        errs.append(f"genre_primary {v['genre_primary']!r}")
    if v["genre_secondary"] not in [None, *FAMILIES] or (
            v["genre_secondary"] and v["genre_secondary"] == v["genre_primary"]):
        errs.append(f"genre_secondary {v['genre_secondary']!r}")
    if not isinstance(v["genre_sub"], list) or len(v["genre_sub"]) > 3:
        errs.append("genre_sub must be a list of at most 3")
    if v["mood_primary"] not in CELLS + ABSTAIN:
        errs.append(f"mood_primary {v['mood_primary']!r}")
    elif v["mood_primary"] in GRID:
        if (v["energy"], v["brightness"]) != GRID[v["mood_primary"]]:
            errs.append(f"energy/brightness {v['energy']}/{v['brightness']} contradict {v['mood_primary']}")
    elif v["energy"] is not None or v["brightness"] is not None:
        errs.append("energy/brightness must be null when mood_primary abstains")
    if v["mood_secondary"] not in [None, *CELLS] or (
            v["mood_secondary"] and v["mood_secondary"] == v["mood_primary"]):
        errs.append(f"mood_secondary {v['mood_secondary']!r}")
    for field in ("genre_confidence", "mood_confidence"):
        if v[field] not in CONFIDENCE:
            errs.append(f"{field} {v[field]!r}")
    themes = v["themes"]
    if not isinstance(themes, list) or len(themes) > 2 or any(t not in THEMES for t in themes):
        errs.append(f"themes {themes!r}")
    elif v["themes_basis"] not in BASIS or (v["themes_basis"] == "none") != (not themes):
        errs.append(f"themes_basis {v['themes_basis']!r} for themes {themes!r}")
    texture = v["texture"]
    if not isinstance(texture, list) or len(texture) > 3 or any(t not in TEXTURES for t in texture):
        errs.append(f"texture {texture!r}")
    if v["content_sha256"] != packet_hash:
        errs.append("content_sha256 does not match the packet")
    return errs


def validate(verdict_path: Path, packet_path: Path, expect_model: str | None,
             expect_rubric: str | None) -> list[str]:
    packets = {p["id"]: p["content_sha256"] for p in _read_jsonl(packet_path)}
    verdicts = _read_jsonl(verdict_path)
    errors = []
    seen = set()
    for i, v in enumerate(verdicts, start=1):
        vid = v.get("id")
        if vid in seen:
            errors.append(f"line {i}: duplicate id {vid}")
        seen.add(vid)
        if vid not in packets:
            errors.append(f"line {i}: id {vid} is not in this chunk")
            continue
        errors += [f"line {i} ({vid}): {e}" for e in check_verdict(v, packets[vid])]
    for vid in sorted(packets.keys() - seen):
        errors.append(f"no verdict for {vid}")
    models = {v.get("labeller_model") for v in verdicts}
    rubrics = {v.get("rubric_version") for v in verdicts}
    if len(models) != 1 or None in models or "" in models:
        errors.append(f"labeller_model must be one non-empty value, got {sorted(map(str, models))}")
    elif expect_model and models != {expect_model}:
        errors.append(f"labeller_model {models.pop()!r} is not the expected {expect_model!r}")
    if len(rubrics) != 1 or None in rubrics:
        errors.append(f"rubric_version must be one value, got {sorted(map(str, rubrics))}")
    elif expect_rubric and rubrics != {expect_rubric}:
        errors.append(f"rubric_version {rubrics.pop()!r} is not the expected {expect_rubric!r}")
    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("verdicts", type=Path)
    parser.add_argument("packets", type=Path)
    parser.add_argument("--expect-model")
    parser.add_argument("--expect-rubric")
    args = parser.parse_args(argv)
    errors = validate(args.verdicts, args.packets, args.expect_model, args.expect_rubric)
    for e in errors:
        print(e, file=sys.stderr)
    print(f"{args.verdicts.name}: {'FAILED, ' + str(len(errors)) + ' problems' if errors else 'OK'}")
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
