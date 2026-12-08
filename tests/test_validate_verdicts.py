import json

from scripts.validate_verdicts import validate


def _good(i):
    return {
        "id": f"id{i}", "genre_primary": "Hip-Hop", "genre_secondary": None,
        "genre_sub": ["trap"], "genre_confidence": "high", "mood_primary": "Brooding",
        "mood_secondary": None, "energy": "mid", "brightness": "dark",
        "mood_confidence": "medium", "themes": ["struggle"], "themes_basis": "memory",
        "texture": ["heavy bass"], "content_sha256": f"h{i}",
        "labeller_model": "claude-opus-5-5", "rubric_version": "v0",
    }


def _write(tmp_path, verdicts, n=3):
    packets = tmp_path / "p.jsonl"
    packets.write_text("".join(json.dumps({"id": f"id{i}", "content_sha256": f"h{i}"}) + "\n"
                               for i in range(n)), encoding="utf-8")
    out = tmp_path / "v.jsonl"
    out.write_text("".join(json.dumps(v) + "\n" for v in verdicts), encoding="utf-8")
    return out, packets


def test_clean_chunk_passes(tmp_path):
    v, p = _write(tmp_path, [_good(i) for i in range(3)])
    assert validate(v, p, "claude-opus-5-5", "v0") == []


def test_each_defect_is_caught(tmp_path):
    bad = [_good(i) for i in range(3)]
    bad[0]["energy"] = "high"                      # contradicts Brooding
    bad[1]["genre_primary"] = "Trap"               # not a family
    bad[2]["content_sha256"] = "stale"
    v, p = _write(tmp_path, bad)
    errors = validate(v, p, None, None)
    assert any("contradict" in e for e in errors)
    assert any("genre_primary" in e for e in errors)
    assert any("content_sha256" in e for e in errors)


def test_ids_models_and_abstention(tmp_path):
    rows = [_good(0), _good(0), _good(7)]
    rows[1]["labeller_model"] = "claude-sonnet-4-6"
    v, p = _write(tmp_path, rows)
    errors = validate(v, p, None, None)
    assert any("duplicate" in e for e in errors)
    assert any("not in this chunk" in e for e in errors)
    assert any("no verdict for id1" in e for e in errors)
    assert any("labeller_model" in e for e in errors)

    abstain = _good(0) | {"mood_primary": "unknown", "energy": None, "brightness": None,
                          "themes": [], "themes_basis": "none"}
    v, p = _write(tmp_path, [abstain], n=1)
    assert validate(v, p, "claude-opus-5-5", "v0") == []
    v, p = _write(tmp_path, [_good(0)], n=1)
    assert any("expected" in e for e in validate(v, p, "claude-opus-6", None))
