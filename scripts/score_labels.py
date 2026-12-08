"""Compare labellers with the owner's answers on a fixed track set.

Bootstrap intervals resample tracks uniformly with replacement, carrying each
track's original weight into the draw. The same seeded draws are used for both
weightings. Confusion matrices are shown as sparse joint shares.
"""

from __future__ import annotations

import argparse
import math
import random
import sys
from collections import Counter
from itertools import combinations
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.metrics import _lookup, _name_key  # noqa: E402
from pipeline.config import SCROBBLES_PATH, TRACKS_PATH  # noqa: E402
from scripts.build_baselines import read_csv, read_jsonl  # noqa: E402
from scripts.label_vocab import ABSTAIN, CELLS, FAMILIES, GRID, TEMPO_FEEL  # noqa: E402

PERIODS = ("≤2022", "2023–24", "2025–26")
LAYER_FIELDS = {"Genre": "genre_primary", "Mood": "mood_primary", "Tempo": "tempo_feel"}
GRID_INDEX = {cell: divmod(i, 3) for i, cell in enumerate(CELLS)}
RESAMPLES = 1_000
SEED = 20261207
UNKNOWN = "unknown"
SHARE_RULES = (("primary", 1), ("⅔ primary", 2 / 3), ("equal split", 0.5))


def _ratio(numerator: float, denominator: float) -> float | None:
    return numerator / denominator if denominator else None


def adjacent(a: str, b: str) -> bool:
    if a not in GRID_INDEX or b not in GRID_INDEX:
        return False
    row_a, col_a = GRID_INDEX[a]
    row_b, col_b = GRID_INDEX[b]
    return abs(row_a - row_b) + abs(col_a - col_b) <= 1


def genre_agreement(a: str, b: str) -> float:
    if a == b and a != UNKNOWN:
        return 1.0
    return 0.5 if ((a == "mixed" and b in FAMILIES)
                   or (b == "mixed" and a in FAMILIES)) else 0.0


def _marginals(matrix: Counter) -> tuple[Counter, Counter]:
    owner, labeller = Counter(), Counter()
    for (actual, predicted), weight in matrix.items():
        owner[actual] += weight
        labeller[predicted] += weight
    return owner, labeller


def _expected(owner: Counter, labeller: Counter, total: float) -> float | None:
    return _ratio(sum(weight * labeller[label] for label, weight in owner.items()), total ** 2)


def kappa(matrix: Counter) -> float | None:
    owner, labeller = _marginals(matrix)
    total = owner.total()
    expected = _expected(owner, labeller, total)
    if expected is None or math.isclose(expected, 1, rel_tol=0, abs_tol=1e-14):
        return None
    observed = sum(weight for (a, b), weight in matrix.items() if a == b) / total
    return (observed - expected) / (1 - expected)


def mcnemar_exact(a_only: int, b_only: int) -> float:
    discordant = a_only + b_only
    tail = sum(math.comb(discordant, i) for i in range(min(a_only, b_only) + 1))
    return min(1.0, (2 * tail) / (2 ** discordant))


def share_error(owner: Counter, labeller: Counter, label: str, total: float) -> float | None:
    return _ratio(abs(owner[label] - labeller[label]), total)


def _play_period(scrobble: dict) -> str | None:
    raw = scrobble.get("year") or (scrobble.get("scrobbled_at") or "")[:4]
    if not str(raw).isdigit():
        return None
    year = int(raw)
    if year <= 2022:
        return PERIODS[0]
    if year <= 2024:
        return PERIODS[1]
    return PERIODS[2] if year <= 2026 else None


def period_plays(tracks: list[dict], scrobbles: list[dict]) -> Counter:
    # Match the dashboard's primary-key precedence and first-wins aliases.
    index = {}
    for track in tracks:
        index[_name_key(track)] = track
        if cid := track.get("canonical_track_id"):
            index["cid", cid] = track
        for alias in track.get("identity_aliases") or []:
            if isinstance(alias, (list, tuple)) and len(alias) == 2:
                key = tuple(str(value or "").lower().strip() for value in alias)
                index.setdefault(key, track)
    plays = Counter()
    for scrobble in scrobbles:
        track = _lookup(index, scrobble)
        period = _play_period(scrobble)
        if track is not None and period:
            plays[track["canonical_track_id"], period] += 1
    return plays


def load_labellers(paths: list[Path]) -> dict:
    groups = {}
    for path in paths:
        for row in read_jsonl(path):
            name = row.get("baseline", row.get("labeller_model"))
            if not name:
                raise ValueError(f"{path.name}: verdict must identify its baseline or labeller_model")
            group = groups.setdefault(name, {})
            if row["id"] in group:
                raise ValueError(f"{path.name}: duplicate verdict for {name} on {row['id']}")
            group[row["id"]] = row
    return groups


def prepare_rows(owner: list[dict], sample: list[dict], tracks: list[dict], plays: Counter) -> list[dict]:
    owners = {row["canonical_track_id"]: row for row in owner}
    by_id = {row["canonical_track_id"]: row for row in tracks}
    rows, seen = [], set()
    for row in sample:
        cid = row["canonical_track_id"]
        if cid in seen:
            raise ValueError(f"duplicate ID in set: {cid}")
        seen.add(cid)
        if cid not in by_id:
            raise ValueError(f"set ID missing from tracks: {cid}")
        probability = float(row["selection_prob"])
        if not 0 < probability <= 1:
            raise ValueError(f"invalid selection_prob for {cid}: {row['selection_prob']}")
        weights = {period: plays[cid, period] / probability for period in PERIODS}
        weights["play"] = (by_id[cid].get("play_count") or 0) / probability
        weights["track"] = 1
        rows.append({**row, "owner": owners.get(cid, {}), "weights": weights})
    return rows


def _available(verdicts: dict, layer: str) -> bool:
    return any(LAYER_FIELDS[layer] in row for row in verdicts.values())


def _layer_rows(rows: list[dict], verdicts: dict, layer: str) -> list[dict]:
    field = LAYER_FIELDS[layer]
    selected = []
    for row in rows:
        owner = row["owner"]
        # An owner "unknown" is no answer to score against; it's counted, not judged.
        if not owner.get(field) or owner[field] == UNKNOWN:
            continue
        verdict = verdicts.get(row["canonical_track_id"], {})
        pair = (owner[field], verdict.get(field) or UNKNOWN)
        if layer == "Genre":
            secondary = (owner.get("genre_secondary"), verdict.get("genre_secondary"))
        else:
            secondary = (None, verdict.get("double_time_candidate", False))
        selected.append({**row, "pair": pair, "detail": (*pair, *secondary)})
    return selected


def _confusion(rows: list[dict], weight: str) -> Counter:
    matrix = Counter()
    for row in rows:
        matrix[row["pair"]] += row["weights"][weight]
    return matrix


def _details(rows: list[dict], weight: str) -> Counter:
    counts = Counter()
    for row in rows:
        counts[row["detail"]] += row["weights"][weight]
    return counts


def _agreement(rows: list[dict], weight: str, layer: str,
               candidate_flag: bool = False) -> dict:
    matrix = _confusion(rows, weight)
    total = matrix.total()
    answered, correct, adjusted = 0, 0, 0
    for (actual, predicted), count in matrix.items():
        credit = (genre_agreement(actual, predicted) if layer == "Genre"
                  else int(actual == predicted and predicted != UNKNOWN))
        correct += count * credit
        if predicted not in ABSTAIN:
            answered += count
            adjusted += count * credit
    stats = {"Abstention": _ratio(total - answered, total),
             "Accuracy on answered": _ratio(adjusted, answered),
             "Coverage-adjusted accuracy": _ratio(adjusted, total)}
    if layer == "Genre":
        full = sum(count for (a, b, a2, b2), count in _details(rows, weight).items()
                   if a not in ABSTAIN and {a, a2 or a} == {b, b2 or b})
        stats.update({"Family agreement": _ratio(correct, total),
                      "Genre chance": _expected(*_marginals(matrix), total),
                      "Genre κ": kappa(matrix), "Full genre list": _ratio(full, total)})
    elif layer == "Mood":
        edge = sum(count for (a, b), count in matrix.items() if adjacent(a, b))
        axes_total = sum(count for (a, _), count in matrix.items() if a in GRID)
        stats.update({"Exact cell": _ratio(correct, total), "Edge-adjacent": _ratio(edge, total),
                      "Mood κ": kappa(matrix)})
        for axis, name in enumerate(("Energy row", "Brightness column")):
            matches = sum(count for (a, b), count in matrix.items()
                          if a in GRID and b in GRID and GRID[a][axis] == GRID[b][axis])
            stats[name] = _ratio(matches, axes_total)
    else:
        actual, _ = _marginals(matrix)
        recalls = [matrix[label, label] / actual[label] for label in TEMPO_FEEL
                   if label != "double_time" and actual[label]]
        stats.update({"Tempo agreement": _ratio(correct, total),
                      "Tempo balanced accuracy": _ratio(sum(recalls), len(recalls))})
        if candidate_flag:
            flagged = _details(rows, weight)
            hits = sum(count for (a, _, _, flag), count in flagged.items()
                       if flag and a == "double_time")
            nominations = sum(count for (_, _, _, flag), count in flagged.items() if flag)
            stats["Double-time flag precision"] = _ratio(hits, nominations)
            stats["Double-time flag recall"] = _ratio(hits, actual["double_time"])
    return stats


def _shares(counts: Counter, layer: str) -> dict:
    total = counts.total()
    errors = {}
    rules = SHARE_RULES if layer == "Genre" else SHARE_RULES[:1]
    labels = FAMILIES if layer == "Genre" else CELLS
    for rule, primary_share in rules:
        owner, labeller = Counter(), Counter()
        for (a, b, a2, b2), weight in counts.items():
            for marginal, primary, secondary in ((owner, a, a2), (labeller, b, b2)):
                if layer == "Genre" and secondary in FAMILIES and secondary != primary:
                    marginal[primary] += weight * primary_share
                    marginal[secondary] += weight * (1 - primary_share)
                else:
                    marginal[primary] += weight
        errors.update({(rule, label): share_error(owner, labeller, label, total) for label in labels})
    return errors


def _bootstrap(rows: list[dict], weights: tuple[str, ...], measure) -> dict:
    rng = random.Random(SEED)
    points = {weight: measure(rows, weight) for weight in weights}
    if not rows:
        return {weight: {key: (value, None, None) for key, value in stats.items()}
                for weight, stats in points.items()}
    draws = {weight: {key: [] for key in stats} for weight, stats in points.items()}
    for _ in range(RESAMPLES):
        sample = rng.choices(rows, k=len(rows))
        for weight in weights:
            for key, value in measure(sample, weight).items():
                if value is not None:
                    draws[weight][key].append(value)
    result = {}
    for weight, stats in points.items():
        result[weight] = {}
        for key, value in stats.items():
            values = sorted(draws[weight][key])
            lo = hi = None
            if value is not None and values:
                last = len(values) - 1
                lo, hi = values[round(0.025 * last)], values[round(0.975 * last)]
            result[weight][key] = (value, lo, hi)
    return result


def _format(interval: tuple, percent: bool = True) -> str:
    point, low, high = interval
    if point is None:
        return "—"
    spec = ".1%" if percent else ".2f"
    text = format(point, spec)
    if low is not None:
        text += f" [{format(low, spec)}, {format(high, spec)}]"
    return text


def _table(headers: tuple[str, ...], rows: list[tuple]) -> list[str]:
    def line(values: tuple) -> str:
        return "| " + " | ".join(str(value).replace("|", r"\|") for value in values) + " |"

    return ["", line(headers), line(("---",) * len(headers)), *(line(row) for row in rows), ""]


def _agreement_report(evaluations: dict) -> list[str]:
    output = []
    for layer, groups in evaluations.items():
        if not groups:
            continue
        output += [f"## {layer} agreement", ""]
        if layer == "Mood":
            output += ["Uniform chance is 11% exact and 41% within one edge.", ""]
        for metric in dict.fromkeys(key for _, stats in groups.values() for key in stats["track"]):
            output.append(f"### {metric}")
            table = []
            for name, (rows, stats) in groups.items():
                if metric not in stats["track"]:
                    continue
                count = sum(row["pair"][0] in GRID for row in rows) if metric in (
                    "Energy row", "Brightness column") else len(rows)
                table.append((name, count, *(_format(stats[weight][metric], not metric.endswith("κ"))
                                            for weight in ("track", "play"))))
            output += _table(("Labeller", "n", "Track", "Play"), table)
    return output


def _share_report(evaluations: dict, period: str | None) -> list[str]:
    label = period or "Overall"
    weights = ("track", period or "play")
    output = [f"### {label}", ""]
    for layer in ("Genre", "Mood"):
        for name, (rows, _) in evaluations[layer].items():
            subset = rows if period is None else [row for row in rows if row["weights"][period]]
            stats = _bootstrap(subset, weights, lambda draw, weight: _shares(_details(draw, weight), layer))
            output += [f"<details><summary>{name} · {layer} · n={len(subset)}</summary>", ""]
            for rule in dict.fromkeys(rule for rule, _ in stats["track"]):
                if layer == "Genre":
                    output += [f"**{rule}**", ""]
                table = [(category, _format(stats["track"][rule, category]),
                          _format(stats[weights[1]][rule, category]))
                         for method, category in stats["track"] if method == rule]
                output += _table(("Category", "Track error", "Play error"), table)
            output += ["</details>", ""]
    return output


def _confusion_report(evaluations: dict) -> list[str]:
    output = ["## Confusion matrices", "",
              "Each entry is a share of eligible tracks or weighted plays. "
              "Pairs with zero observations are omitted.", ""]
    for layer in ("Genre", "Mood"):
        for name, (rows, _) in evaluations[layer].items():
            pairs = sorted({row["pair"] for row in rows})
            if not pairs:
                continue

            def measure(draw: list[dict], weight: str) -> dict:
                counts = _confusion(draw, weight)
                total = counts.total()
                return {pair: _ratio(counts[pair], total) for pair in pairs}

            stats = _bootstrap(rows, ("track", "play"), measure)
            output += [f"<details><summary>{name} · {layer} · n={len(rows)}</summary>", ""]
            output += _table(("Owner", "Labeller", "Track", "Play"),
                             [(a, b, _format(stats["track"][a, b]), _format(stats["play"][a, b]))
                              for a, b in pairs])
            output += ["</details>", ""]
    return output


def _band_report(evaluations: dict, comparisons: dict) -> list[str]:
    output = ["## Breakdown by band and owner certainty", ""]
    for title, field in (("Listener band", "listener_band"), ("Play band", "play_band"),
                         ("Owner certainty", "sure")):
        output += [f"### {title}", ""]
        for layer, groups in evaluations.items():
            for name, (rows, _) in groups.items():
                bands = {}
                for row in rows:
                    group = row["owner"] if field == "sure" else row
                    bands.setdefault(group.get(field) or "Blank", []).append(row)
                for band, subset in sorted(bands.items()):
                    flag = any("double_time_candidate" in row for row in comparisons[name].values())
                    stats = _bootstrap(subset, ("track", "play"),
                                       lambda draw, weight: _agreement(draw, weight, layer, flag))
                    output += [f"<details><summary>{name} · {layer} · {band} · n={len(subset)}</summary>", ""]
                    output += _table(("Metric", "Track", "Play"),
                                     [(key, _format(value, not key.endswith("κ")),
                                       _format(stats["play"][key], not key.endswith("κ")))
                                      for key, value in stats["track"].items()])
                    if layer == "Mood":
                        n = sum(row["pair"][0] in GRID for row in subset)
                        output += [f"Energy and brightness use {n} owner grid cells.", ""]
                    output += ["</details>", ""]
    return output


def _paired_report(rows: list[dict], comparisons: dict) -> list[str]:
    output = ["## Paired comparisons", "",
              "McNemar uses binary exact correctness on shared verdict IDs and a two-sided p-value. "
              "Genre gets exact credit for a matching family or two mixed answers. "
              "The margin uses the track-weighted exact lead. Deltas are A minus B.", ""]
    for layer in ("Genre", "Mood"):
        field = LAYER_FIELDS[layer]
        output += [f"### {layer}", ""]
        results = []
        for (name_a, a), (name_b, b) in combinations(comparisons.items(), 2):
            if not (_available(a, layer) and _available(b, layer)):
                continue
            valid = (FAMILIES if layer == "Genre" else CELLS) + ["mixed"]
            matched = []
            for row in rows:
                cid = row["canonical_track_id"]
                actual = row["owner"].get(field)
                if not actual or actual == UNKNOWN or cid not in a or cid not in b:
                    continue
                lead = int(actual in valid and a[cid].get(field) == actual)
                lead -= int(actual in valid and b[cid].get(field) == actual)
                matched.append({**row, "lead": lead})
            if not matched:
                results.append((f"{name_a} / {name_b}", 0, "—", "—"))
                continue
            discordant = Counter(row["lead"] for row in matched)
            p = mcnemar_exact(discordant[1], discordant[-1])

            def measure(draw: list[dict], weight: str) -> dict:
                total = sum(row["weights"][weight] for row in draw)
                delta = sum(row["lead"] * row["weights"][weight] for row in draw)
                return {"delta": _ratio(delta, total)}

            stats = _bootstrap(matched, ("track", "play"), measure)
            delta = stats["track"]["delta"][0]
            margin = ""
            if p < 0.05 and abs(delta) >= 0.05:
                winner = name_a if delta > 0 else name_b
                margin = f" · {winner} beats by the margin rule"
            results.append((f"{name_a} / {name_b}", len(matched),
                            _format(stats["track"]["delta"]), f"{p:.4g}{margin}"))
            results.append(("Play-weighted lead", "", _format(stats["play"]["delta"]), ""))
        if results:
            output += _table(("A / B", "n", "Exact lead", "p"), results)
        else:
            output += ["No labeller pairs for this layer.", ""]
    return output


def report(rows: list[dict], comparisons: dict) -> str:
    output = [
        "# Label scoring", "",
        f"Set size is {len(rows)}. Brackets show 95% intervals from {RESAMPLES:,} seeded track "
        "bootstrap resamples. Track weights are equal. Play weights use plays divided by "
        "selection probability. Period weights use scrobble plays in each period.", "",
        "Missing verdicts count as unknown for supported layers. Owner blanks and owner "
        "\"unknown\" answers are excluded per layer; a matching \"mixed\" counts as agreement. Mood axes require an owner grid cell. Mixed and unknown count as abstentions. "
        "Coverage-adjusted accuracy gives abstentions zero credit. κ uses exact categories "
        "and their observed marginals.", "",
    ]
    evaluations = {layer: {} for layer in LAYER_FIELDS}
    for layer, field in LAYER_FIELDS.items():
        n = sum(bool(row["owner"].get(field)) for row in rows)
        unknown = sum(row["owner"].get(field) == UNKNOWN for row in rows)
        output.append(f"- {layer} owner labels · answered {n - unknown} · unknown {unknown} "
                      f"· blank {len(rows) - n}")
        for name, verdicts in comparisons.items():
            if _available(verdicts, layer):
                subset = _layer_rows(rows, verdicts, layer)
                flag = any("double_time_candidate" in row for row in verdicts.values())
                stats = _bootstrap(subset, ("track", "play"),
                                   lambda draw, weight: _agreement(draw, weight, layer, flag))
                evaluations[layer][name] = (subset, stats)
    output += [""]
    output += _agreement_report(evaluations)
    output += ["## Share error", "",
               "Absolute differences use all eligible weight, including abstentions. "
               "Period track shares include tracks played in that period.", ""]
    for period in (None, *PERIODS):
        output += _share_report(evaluations, period)
    output += _confusion_report(evaluations)
    output += _band_report(evaluations, comparisons)
    output += _paired_report(rows, comparisons)
    return "\n".join(output)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--owner", type=Path, required=True)
    parser.add_argument("--set", type=Path, required=True)
    parser.add_argument("--labels", type=Path, nargs="+", action="extend", required=True)
    parser.add_argument("--tracks", type=Path, default=TRACKS_PATH)
    parser.add_argument("--scrobbles", type=Path, default=SCROBBLES_PATH)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        tracks = read_jsonl(args.tracks)
        plays = period_plays(tracks, read_jsonl(args.scrobbles))
        rows = prepare_rows(read_csv(args.owner), read_csv(args.set), tracks, plays)
        comparisons = load_labellers(args.labels)
        markdown = report(rows, comparisons)
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(markdown, encoding="utf-8")
    except (OSError, ValueError, KeyError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    print(f"Scored {len(comparisons)} labellers on {len(rows)} set tracks to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
