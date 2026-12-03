"""Dashboard aggregations over the in-memory JSONL cache.

Public functions read through ``app.data.get_tracks()`` / ``get_scrobbles()``
(or ``get_snapshot()`` when a computation needs both together — see
``app.data.Snapshot``), so they pick up fixtures injected by
``data.use_paths()``.
"""

from __future__ import annotations

import math
import re
import unicodedata
from base64 import urlsafe_b64encode
from bisect import bisect_right
from collections import Counter, defaultdict
from datetime import date as calendar_date, datetime, timezone
from statistics import median
from typing import Any, Callable, NamedTuple, Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.data import Snapshot, get_scrobbles, get_snapshot
from pipeline.config import SEASON_BY_MONTH
from pipeline.schema import TAG_TIERS, tag_tier

_COVERAGE_FIELDS: list[tuple[str, str]] = [
    ("genres", "genres"),
    ("mood_tags", "mood_tags"),
    ("audio_features", "audio_features"),
    ("lastfm_tags", "lastfm_tags"),
    ("musicbrainz_id", "musicbrainz_id"),
    ("spotify_id", "spotify_id"),
    ("apple_music_checked", "apple_music_checked_at"),
    ("apple_music_available", "apple_music_available"),
    ("itunes_match", "itunes_persistent_id"),
    # saturation_tier deliberately absent — a curation choice, not an enrichment.
    # Counting it reported low "coverage" for an untiered majority that was never
    # missing anything.
]

_HISTOGRAM_FEATURES: list[str] = [
    "energy", "valence", "danceability", "acousticness",
    "speechiness", "tempo", "loudness",
]


_YEAR_RE = re.compile(r"^\d{4}$")
_MONTH_RE = re.compile(r"^\d{4}-\d{2}$")
_SEASON_RE = re.compile(r"^(\d{4})-(winter|spring|summer|fall)$")
_RANGE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}:\d{4}-\d{2}-\d{2}$")

def _name_key(row: dict) -> tuple[str, str]:
    """Normalized artist/track pair — the join both files always share."""
    return (
        (row.get("artist_normalized") or row.get("artist") or "").lower().strip(),
        (row.get("track_normalized") or row.get("track") or "").lower().strip(),
    )


_index_cache: tuple[int, dict[tuple[str, str], dict]] | None = None


def _track_index(snapshot: Snapshot) -> dict[tuple[str, str], dict]:
    """Track lookup keyed by every identity a scrobble might arrive under.

    Indexes both the name pair and ``canonical_track_id``, not one or the other:
    tracks.jsonl carries canonical IDs and scrobbles.jsonl does not, so keying
    solely on the canonical ID would match nothing.

    ``snapshot`` must come from ``get_snapshot()`` — passing it explicitly
    (rather than calling ``get_tracks()`` internally) is what lets callers that
    also read ``snapshot.scrobbles`` be sure both collections are the same
    generation (F-05). The built index is cached by ``snapshot.generation``:
    every request within one generation reuses it instead of rebuilding it per
    call (F-08a), and a ``reload()`` invalidates it automatically by advancing
    the generation rather than needing an explicit cache-clear.
    """
    global _index_cache
    if _index_cache is not None and _index_cache[0] == snapshot.generation:
        return _index_cache[1]

    index: dict[tuple[str, str], dict] = {}
    for t in snapshot.tracks:
        index[_name_key(t)] = t
        cid = t.get("canonical_track_id")
        if cid:
            index[("cid", cid)] = t
        # Credit variants folded by Phase 4e. The scrobble log is never rewritten,
        # so a play logged under "Clipse" must still find the full-credit row.
        # Normalized defensively rather than trusting every producer already
        # lowercased/trimmed the pair before writing it.
        for alias in t.get("identity_aliases") or []:
            if isinstance(alias, (list, tuple)) and len(alias) == 2:
                key = (str(alias[0] or "").lower().strip(), str(alias[1] or "").lower().strip())
                index.setdefault(key, t)

    _index_cache = (snapshot.generation, index)
    return index


def _lookup(index: dict[tuple[str, str], dict], scrobble: dict) -> Optional[dict]:
    cid = scrobble.get("canonical_track_id")
    if cid:
        hit = index.get(("cid", cid))
        if hit is not None:
            return hit
    return index.get(_name_key(scrobble))


# Identity-checked by _window_tracks(): all time keeps the stored play counts.
def _all_time(scrobble: dict) -> bool:
    return True


def _season_year(year: Optional[int], month: Optional[int]) -> Optional[int]:
    """Name winter for the year containing its January and February."""
    return year + (month == 12) if year is not None else None


def window_predicate(window: Optional[str]) -> Callable[[dict], bool]:
    """Compile a listening window once, rather than parsing it per scrobble.

    Forms: ``None``/``"all"``, ``"2025"``, ``"2025-03"``, ``"2025-summer"``,
    ``"2025-03-01:2025-06-30"``. Anything unrecognized matches everything, so a
    bad query degrades to "all time" rather than an empty dashboard that reads as
    "you listened to nothing". Compiled once because callers walk every scrobble.
    """
    if not window or window == "all":
        return _all_time

    if _RANGE_RE.match(window):
        start, _, end = window.partition(":")

        def _range(s: dict) -> bool:
            stamp = s.get("scrobbled_at") or ""
            return bool(stamp) and start <= stamp[:10] <= end
        return _range

    season = _SEASON_RE.match(window)
    if season:
        year, name = season.group(1), season.group(2)

        def _season(s: dict) -> bool:
            month = s.get("month")
            return (
                str(_season_year(s.get("year"), month)) == year
                and month is not None
                and SEASON_BY_MONTH.get(month) == name
            )
        return _season

    if _MONTH_RE.match(window):
        return lambda s: (s.get("scrobbled_at") or "")[:7] == window
    if _YEAR_RE.match(window):
        return lambda s: str(s.get("year")) == window
    return _all_time   # unrecognized ⇒ all time; see docstring


def in_window(scrobble: dict, window: Optional[str]) -> bool:
    """One-shot form of ``window_predicate``. Fine for a single check; use the
    predicate directly when testing many scrobbles against one window."""
    return window_predicate(window)(scrobble)


def _window_tracks(
    snapshot: Snapshot, matches: Callable[[dict], bool], *, keep_unplayed: bool = False,
) -> list[dict]:
    """Project window play counts without mutating the shared library rows.

    All-time requests keep stored counts. Bounded windows resolve aliases so
    historical credits count toward the same library track.
    """
    if matches is _all_time:
        return snapshot.tracks
    index = _track_index(snapshot)
    counts: Counter = Counter()
    for scrobble in snapshot.scrobbles:
        if matches(scrobble):
            track = _lookup(index, scrobble)
            if track is not None:
                counts[_name_key(track)] += 1
    return [
        dict(track, play_count=counts[_name_key(track)])
        for track in snapshot.tracks
        if keep_unplayed or counts[_name_key(track)]
    ]


def tag_mass(
    field: str,
    window: Optional[str] = None,
    *,
    normalized: bool = True,
) -> tuple[Counter, dict[str, int]]:
    """Play-weighted tag totals for ``field``, plus coverage for the window.

    Every play contributes exactly 1.0, split evenly across the tags on the
    track. Two distortions this removes: a track heard 200 times no longer
    counts the same as one heard once, and a track carrying 4 tags no longer
    outvotes one carrying 2. The totals therefore sum to the number of *tagged*
    plays in the window, which makes the shares directly comparable.

    Returns ``(mass, {"plays", "tagged_plays"})``. Coverage matters because it
    is uneven — moods the audio features cannot predict are left blank, so the
    denominator differs between windows and must be shown alongside the shares.
    """
    snap = get_snapshot()
    index = _track_index(snap)
    matches = window_predicate(window)
    mass: Counter = Counter()
    plays = 0
    tagged = 0
    for s in snap.scrobbles:
        if not matches(s):
            continue
        plays += 1
        track = _lookup(index, s)
        tags = (track.get(field) or []) if track else []
        tags = [t for t in dict.fromkeys(tags) if t]
        if not tags:
            continue
        tagged += 1
        share = 1.0 / len(tags) if normalized else 1.0
        for tag in tags:
            mass[tag] += share
    return mass, {"plays": plays, "tagged_plays": tagged}


def play_count_integrity() -> dict[str, Any]:
    """Check each track's declared ``play_count`` against the scrobble log.

    ``tracks.jsonl`` caches a per-track play count that Phase 2 derives by
    counting scrobbles. The two files can drift apart — most obviously when a
    fresh export adds plays but the track rows are not rebuilt — and every
    play-weighted chart silently inherits the error.

    Returns the totals plus the worst offenders. ``in_sync`` is the one-line
    answer: True when every track's count matches and no scrobble is orphaned.
    """
    snap = get_snapshot()
    index = _track_index(snap)
    actual: Counter = Counter()
    unmatched = 0
    for s in snap.scrobbles:
        track = _lookup(index, s)
        if track is None:
            unmatched += 1
            continue
        actual[_name_key(track)] += 1

    mismatches: list[dict] = []
    declared_total = 0
    for t in snap.tracks:
        declared = int(t.get("play_count") or 0)
        declared_total += declared
        counted = actual.get(_name_key(t), 0)
        if declared != counted:
            mismatches.append({
                "artist": t.get("artist") or "",
                "track": t.get("track") or "",
                "declared": declared,
                "actual": counted,
                "delta": counted - declared,
            })

    mismatches.sort(key=lambda m: -abs(m["delta"]))
    return {
        "tracks_checked": len(snap.tracks),
        "scrobbles": len(snap.scrobbles),
        "declared_total": declared_total,
        "actual_total": sum(actual.values()),
        "unmatched_scrobbles": unmatched,
        "mismatched_tracks": len(mismatches),
        "in_sync": not mismatches and unmatched == 0,
        "worst": mismatches[:20],
    }


def _histogram(values: list[float], n_bins: int = 10) -> list[dict]:
    if not values:
        return []
    lo, hi = min(values), max(values)
    if lo == hi:
        return [{"bin_start": lo, "bin_end": hi, "count": len(values)}]
    w = (hi - lo) / n_bins
    counts: list[int] = [0] * n_bins
    for v in values:
        i = min(int((v - lo) / w), n_bins - 1)
        counts[i] += 1
    return [
        {
            "bin_start": round(lo + i * w, 4),
            "bin_end": round(lo + (i + 1) * w, 4),
            "count": c,
        }
        for i, c in enumerate(counts)
    ]


def overview(window: Optional[str] = None) -> dict[str, Any]:
    snap = get_snapshot()
    matches = window_predicate(window)
    tracks = _window_tracks(snap, matches)
    scrobbles = [s for s in snap.scrobbles if matches(s)]
    n = len(tracks)

    cov: dict[str, dict] = {}
    for label, field in _COVERAGE_FIELDS:
        count = sum(1 for t in tracks if t.get(field))
        cov[label] = {"n": count, "pct": round(count / n * 100, 1) if n else 0.0}
    tiers = Counter(tag_tier(t) for t in tracks)

    scrobble_range: dict[str, Any] = {}
    years = [s["year"] for s in scrobbles if s.get("year") is not None]
    if years:
        scrobble_range = {"first": min(years), "last": max(years)}

    return {
        "track_count": n,
        "scrobble_count": len(scrobbles),
        "scrobble_range": scrobble_range,
        "coverage": cov,
        # Tracks per lastfm_tags tier; they sum to coverage["lastfm_tags"]["n"].
        "tag_tiers": {tier: tiers[tier] for tier in TAG_TIERS},
    }


def genres(top: int = 50, window: Optional[str] = None) -> dict[str, Any]:
    """Genre share of listening in ``window`` — play-weighted, not per-track."""
    mass, cov = tag_mass("genres", window)
    return {
        "window": window or "all",
        "coverage": cov,
        "items": [
            {
                "genre": g,
                "plays": round(m, 2),
                "share": round(m / cov["tagged_plays"], 4) if cov["tagged_plays"] else 0.0,
            }
            for g, m in mass.most_common(top)
        ],
    }


def moods(window: Optional[str] = None) -> dict[str, Any]:
    """Mood share of listening in ``window`` — play-weighted, not per-track.

    Previously this counted one vote per track in the library, which described
    the catalog rather than the listening: a song played once weighed the same
    as one played 200 times.
    """
    mass, cov = tag_mass("mood_tags", window)
    return {
        "window": window or "all",
        "coverage": cov,
        "items": [
            {
                "mood": m,
                "plays": round(v, 2),
                "share": round(v / cov["tagged_plays"], 4) if cov["tagged_plays"] else 0.0,
            }
            for m, v in mass.most_common()
        ],
    }


def timeline(by: str = "year", window: Optional[str] = None) -> list[dict]:
    matches = window_predicate(window)
    counts: Counter[str] = Counter()
    for s in get_scrobbles():
        if not matches(s):
            continue
        year = s.get("year")
        if year is None:
            continue
        if by == "month":
            month = s.get("month")
            if month is None:
                continue
            key = f"{year}-{month:02d}"
        else:
            key = str(year)
        counts[key] += 1
    return [{"period": p, "plays": c} for p, c in sorted(counts.items())]


def _zone(tz):
    try:
        return ZoneInfo(tz) if tz else timezone.utc
    except (ZoneInfoNotFoundError, ValueError, OSError):
        return timezone.utc


def _local_time(scrobble, zone):
    stamp = datetime.fromisoformat(scrobble["scrobbled_at"])
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    return stamp.astimezone(zone)


def time_of_day(year: Optional[int] = None, window: Optional[str] = None,
                tz: Optional[str] = None) -> dict[str, Any]:
    """Calendar + hour/weekday heatmaps within ``window``.

    ``year`` further filters only the calendar. Density and the year picker
    cover the whole selected window, so the calendar can show one year at a time.
    """
    matches = window_predicate(window)
    hw: Counter[tuple[int, int]] = Counter()
    cal: Counter[str] = Counter()
    years: set[int] = set()
    zone = _zone(tz)
    for s in get_scrobbles():
        if not matches(s):
            continue
        if tz and s.get("scrobbled_at"):
            local = _local_time(s, zone)
            play_year, date = local.year, local.date().isoformat()
            hour, dow = local.hour, local.weekday()
        else:
            play_year, date = s.get("year"), (s.get("scrobbled_at") or "")[:10]
            hour, dow = s.get("hour"), s.get("day_of_week")
        if play_year is not None:
            years.add(play_year)
        if hour is not None and dow is not None:
            hw[(hour, dow)] += 1
        if date and (year is None or play_year == year):
            cal[date] += 1
    return {
        "hour_weekday": [[h, dow, n] for (h, dow), n in hw.items()],
        "calendar": [[date, n] for date, n in sorted(cal.items())],
        "years": sorted(years),
    }


def _album_spread(plays: list[int]) -> float:
    """Normalize entropy over library tracks, including those with zero plays."""
    total = sum(plays)
    if total <= 0 or len(plays) <= 1:
        return 0.0
    shares = [p / total for p in plays if p > 0]
    entropy = -sum(s * math.log(s) for s in shares)
    return round(entropy / math.log(len(plays)), 3)


def albums(top: int = 50, min_tracks: int = 2, window: Optional[str] = None) -> list[dict]:
    """Most-played albums with normalized play-count entropy as ``spread``.

    ``window`` limits plays; spread and ``min_tracks`` use the album's tracks
    in the library, including tracks with no plays in the selected window.
    """
    snap = get_snapshot()
    matches = window_predicate(window)
    by_album: dict[tuple[str, str], dict] = defaultdict(
        lambda: {"plays": [], "total": 0, "artist": "", "album": "", "years": set(), "id": "", "art": None}
    )
    for t in _window_tracks(snap, matches, keep_unplayed=True):
        album = (t.get("album") or "").strip()
        artist = (t.get("artist") or "").strip()
        if not album or not artist:
            continue
        # Both sides stripped: a stray trailing space on one row's artist split its album in two.
        key = (artist.lower(), album.lower())
        plays = int(t.get("play_count") or 0)
        rec = by_album[key]
        rec["plays"].append(plays)
        rec["total"] += plays
        rec["artist"] = artist
        rec["album"] = album
        rec["id"] = rec["id"] or _album_id(t)
        rec["art"] = rec["art"] or t.get("artwork_url") or None
        if t.get("release_year"):
            rec["years"].add(t["release_year"])

    result: list[dict] = []
    for rec in by_album.values():
        n = len(rec["plays"])
        if n < min_tracks:
            continue
        total = rec["total"]
        if matches is not _all_time and not total:
            continue
        spread = _album_spread(rec["plays"])
        result.append(
            {
                "id": rec["id"],
                "album": rec["album"],
                "artist": rec["artist"],
                "artwork_url": rec["art"],
                "track_count": n,
                "plays": total,
                "spread": spread,
                "year": min(rec["years"]) if rec["years"] else None,
            }
        )
    result.sort(key=lambda x: -x["plays"])
    return result[:top]


def _album_id(track: dict) -> str:
    artist = (track.get("artist") or "").strip().lower()
    album = (track.get("album") or "").strip().lower()
    if not artist or not album:
        return ""
    return urlsafe_b64encode(f"{artist}\x00{album}".encode("utf-8")).decode("ascii").rstrip("=")


def _cover(rows: list[dict]) -> Optional[str]:
    """First artwork_url among an album's rows; the client's computeAlbums picks the same way."""
    return next((t["artwork_url"] for t in rows if t.get("artwork_url")), None)


def _detail_catalog(snapshot: Snapshot) -> tuple[dict[str, dict], dict[str, list[dict]]]:
    tracks = {
        t["canonical_track_id"]: t for t in snapshot.tracks if t.get("canonical_track_id")
    }
    by_album: dict[str, list[dict]] = defaultdict(list)
    for track in tracks.values():
        album_id = _album_id(track)
        if album_id:
            by_album[album_id].append(track)
    return tracks, by_album


def _search_text(value: str) -> str:
    return "".join(
        c for c in unicodedata.normalize("NFKD", value.casefold())
        if not unicodedata.combining(c)
    )


def search(q: str = "", limit: int = 8) -> dict[str, list[dict]]:
    snap = get_snapshot()
    tracks, by_album = _detail_catalog(snap)
    index = _track_index(snap)
    plays: Counter[str] = Counter()
    for scrobble in snap.scrobbles:
        track = _lookup(index, scrobble)
        if track is not None and track.get("canonical_track_id"):
            plays[track["canonical_track_id"]] += 1

    needle = _search_text(q.strip())

    def matches(track: dict) -> bool:
        return any(needle in _search_text(track.get(f) or "") for f in ("track", "artist", "album"))

    track_results = [
        {
            "id": cid,
            "track": t.get("track") or "",
            "artist": t.get("artist") or "",
            "album": t.get("album") or "",
            "artwork_url": t.get("artwork_url") or _cover(by_album.get(_album_id(t), [])),
            "plays": plays[cid],
        }
        for cid, t in tracks.items() if matches(t)
    ]
    album_results = [
        {
            "id": aid,
            "album": rows[0]["album"].strip(),
            "artist": rows[0]["artist"].strip(),
            "artwork_url": _cover(rows),
            "plays": sum(plays[t["canonical_track_id"]] for t in rows),
            "track_count": len(rows),
        }
        for aid, rows in by_album.items() if any(matches(t) for t in rows)
    ]
    track_results.sort(key=lambda r: (-r["plays"], r["id"]))
    album_results.sort(key=lambda r: (-r["plays"], r["id"]))
    return {"tracks": track_results[:limit], "albums": album_results[:limit]}


def _history(snapshot: Snapshot, ids: set[str], window: Optional[str]) -> tuple[dict, Counter]:
    """Plays, monthly series and peak for ``ids``. Yearly peaks, so the detail agrees with Forgotten Favorites."""
    index = _track_index(snapshot)
    matches = window_predicate(window)
    plays: Counter[str] = Counter()
    monthly: Counter[str] = Counter()
    yearly: Counter[str] = Counter()
    dates: list[str] = []
    for scrobble in snapshot.scrobbles:
        if not matches(scrobble):
            continue
        track = _lookup(index, scrobble)
        if track is None or track.get("canonical_track_id") not in ids:
            continue
        plays[track["canonical_track_id"]] += 1
        stamp = scrobble.get("scrobbled_at") or ""
        try:
            date = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
        except ValueError:
            continue
        dates.append(stamp)
        monthly[date.strftime("%Y-%m")] += 1
        yearly[str(date.year)] += 1

    series: list[list] = []
    if monthly:
        year, month = map(int, min(monthly).split("-"))
        end = max(monthly)
        while f"{year:04d}-{month:02d}" <= end:
            period = f"{year:04d}-{month:02d}"
            series.append([period, monthly[period]])
            year, month = (year + 1, 1) if month == 12 else (year, month + 1)
    first, last = (min(dates), max(dates)) if dates else (None, None)
    last_day = datetime.fromisoformat(last.replace("Z", "+00:00")).date() if last else None
    peak = max(yearly, key=lambda y: (yearly[y], y)) if yearly else None  # later year on a tie, as Forgotten does
    return {
        "total": sum(plays.values()),
        "first": first,
        "last": last,
        "days_since_last": (datetime.now(timezone.utc).date() - last_day).days if last_day else None,
        "peak": {"period": peak, "plays": yearly[peak] if peak else 0},
        "monthly": series,
        "yearly": dict(sorted(yearly.items())),
    }, plays


def track_history(id: str, window: Optional[str] = None) -> Optional[dict]:
    snap = get_snapshot()
    tracks, by_album = _detail_catalog(snap)
    track = tracks.get(id)
    if track is None:
        return None
    history, _ = _history(snap, {id}, window)
    return {
        "track": track.get("track") or "",
        "artist": track.get("artist") or "",
        "album": track.get("album") or "",
        "artwork_url": track.get("artwork_url") or _cover(by_album.get(_album_id(track), [])),
        "listeners": track.get("lastfm_listeners"),
        **history,
    }


def album_history(id: str, window: Optional[str] = None) -> Optional[dict]:
    snap = get_snapshot()
    _, by_album = _detail_catalog(snap)
    rows = by_album.get(id)
    if rows is None:
        return None
    history, plays = _history(snap, {t["canonical_track_id"] for t in rows}, window)
    tracks = [
        {
            "id": t["canonical_track_id"],
            "track": t.get("track") or "",
            "plays": plays[t["canonical_track_id"]],
        }
        for t in rows
    ]
    tracks.sort(key=lambda t: (-t["plays"], t["id"]))
    return {
        "track": "",
        "artist": rows[0]["artist"].strip(),
        "album": rows[0]["album"].strip(),
        "artwork_url": _cover(rows),
        **history,
        "spread": _album_spread([t["plays"] for t in tracks]),
        "tracks": tracks,
    }


def artist_trajectory(top: int = 15, window: Optional[str] = None) -> dict[str, Any]:
    snap = get_snapshot()
    matches = window_predicate(window)
    tracks = _window_tracks(snap, matches)
    scrobbles = [s for s in snap.scrobbles if matches(s)]

    artist_plays: Counter[str] = Counter()
    artist_display: dict[str, str] = {}
    for t in tracks:
        artist = t.get("artist")
        if not artist:
            continue
        key = artist.lower()
        artist_plays[key] += int(t.get("play_count") or 0)
        artist_display[key] = artist

    top_set = {a for a, _ in artist_plays.most_common(top)}

    # Resolve every scrobble through the shared alias-aware index rather than
    # matching its raw artist string — a play logged under a historical credit
    # (Phase 4e's identity_aliases) must still count toward the track's
    # current display artist, the same way play_count_integrity() already does.
    index = _track_index(snap)
    traj: Counter[tuple[str, str]] = Counter()
    for s in scrobbles:
        year, month = s.get("year"), s.get("month")
        if year is None or month is None:
            continue
        track = _lookup(index, s)
        artist = (track.get("artist") if track else None) or s.get("artist")
        if not artist:
            continue
        key = artist.lower()
        if key in top_set:
            period = f"{year}-{month:02d}-01"
            name = artist_display.get(key, artist)
            traj[(period, name)] += 1

    data = [[period, count, name] for (period, name), count in traj.items()]
    data.sort(key=lambda x: x[0])
    return {"data": data}


def _chapter_stats() -> dict:
    return {"plays": 0, "moods": Counter(), "tagged_plays": 0,
            "feature_plays": 0, "feature_sums": Counter(), "feature_counts": Counter()}


def _chapter_means(stats: dict, minimum: int = 5) -> dict:
    return {
        field: round(stats["feature_sums"][field] / stats["feature_counts"][field], 3)
        if stats["feature_counts"][field] >= max(minimum, 1) else None
        for field in ("energy", "valence")
    }


_SEASON_ORDER = ("winter", "spring", "summer", "fall")


def _previous_chapter(cid: str, by: str) -> str:
    if by == "year":
        return str(int(cid) - 1)
    year, season = cid.split("-")
    i = _SEASON_ORDER.index(season)
    return f"{year}-{_SEASON_ORDER[i - 1]}" if i else f"{int(year) - 1}-fall"


def trajectory_chapters(by: str = "year", window: Optional[str] = None) -> dict:
    """Listening chapters relative to the window, with whole-history artist debuts."""
    snap = get_snapshot()
    index = _track_index(snap)
    covers = _album_covers(snap)
    matches = window_predicate(window)
    baseline = _chapter_stats()
    months: dict[str, dict] = {}
    buckets: dict[str, dict] = {}
    first: dict[str, tuple[str, str]] = {}
    history: Counter = Counter()  # chapter id -> plays over the whole history, window or not
    artist_names: dict[str, str] = {}
    tracks: dict[tuple[str, str], dict] = {}

    for s in snap.scrobbles:
        track = _lookup(index, s)
        row = track if track is not None else s
        artist = (row.get("artist") or s.get("artist") or "").strip()
        who = artist.lower()
        year, month = s.get("year"), s.get("month")
        period = chapter_id = None
        if year is not None and month in SEASON_BY_MONTH:
            period = f"{year}-{month:02d}"
            season = SEASON_BY_MONTH[month]
            season_year = _season_year(year, month)
            chapter_id = str(year) if by == "year" else f"{season_year}-{season}"
            history[chapter_id] += 1
            stamp = s.get("scrobbled_at") or period
            if who and (who not in first or stamp < first[who][0]):
                first[who] = (stamp, chapter_id)
        if who:
            artist_names[who] = artist
        if not matches(s):
            continue

        targets = [baseline]
        if period is not None:
            if period not in months:
                months[period] = _chapter_stats()
            if chapter_id not in buckets:
                label = str(year) if by == "year" else f"{season.title()} {season_year}"
                buckets[chapter_id] = dict(_chapter_stats(), label=label, months=Counter(),
                                           artists=Counter(), tracks=Counter())
            bucket = buckets[chapter_id]
            bucket["months"][period] += 1
            if who:
                bucket["artists"][who] += 1
            if row.get("track"):
                key = _name_key(row)
                tracks[key] = row
                bucket["tracks"][key] += 1
            targets.extend((months[period], bucket))

        tags = list(dict.fromkeys(t for t in ((track or {}).get("mood_tags") or []) if t))
        features = (track or {}).get("audio_features") or {}
        for stats in targets:
            stats["plays"] += 1
            if tags:
                stats["tagged_plays"] += 1
                for tag in tags:
                    stats["moods"][tag] += 1 / len(tags)
            if features:
                stats["feature_plays"] += 1
                for field in ("energy", "valence"):
                    if features.get(field) is not None:
                        stats["feature_sums"][field] += features[field]
                        stats["feature_counts"][field] += 1

    base_moods = {m: mass / baseline["tagged_plays"]
                  for m, mass in baseline["moods"].items()}
    base_means = _chapter_means(baseline, minimum=1)
    chapters = []
    for cid, stats in sorted(buckets.items(), key=lambda item: min(item[1]["months"])):
        if stats["plays"] < 20:
            continue
        chapter_months = stats["months"]
        means = _chapter_means(stats)
        mood_rows = []
        for mood, mass in stats["moods"].most_common():
            share = mass / stats["tagged_plays"]
            mood_rows.append({"mood": mood, "share": share, "lift": share / base_moods[mood]})
        selected = sorted((m for m in mood_rows if m["share"] >= 0.08 and m["lift"] >= 1.15),
                          key=lambda m: -m["lift"])[:3] or mood_rows[:1]
        vibe = None
        if all(means[f] is not None and base_means[f] is not None for f in means):
            words = []
            for field, high, low in (("valence", "brighter", "darker"),
                                     ("energy", "more driving", "softer")):
                delta = (stats["feature_sums"][field] / stats["feature_counts"][field]
                         - baseline["feature_sums"][field] / baseline["feature_counts"][field])
                if delta > 0.03:
                    words.append(high)
                elif delta < -0.03:
                    words.append(low)
            vibe = " & ".join(words) or "your usual wavelength"
        top_artist = None
        if stats["artists"]:
            who, plays = stats["artists"].most_common(1)[0]
            top_artist = {"name": artist_names[who], "plays": plays,
                          "share": round(plays / stats["plays"], 3)}
        top_track = None
        if stats["tracks"]:
            key, plays = stats["tracks"].most_common(1)[0]
            row = tracks[key]
            top_track = {"artist": row.get("artist") or "", "track": row["track"],
                         "plays": plays,
                         "artwork_url": row.get("artwork_url") or covers.get(_album_id(row))}
        # After a silence every artist debuts, so "new" needs listening in the chapter just before.
        newcomer = None
        if history[_previous_chapter(cid, by)] >= 20:
            newcomer = next(({"name": artist_names[who], "plays": plays}
                             for who, plays in stats["artists"].most_common()
                             if who in first and first[who][1] == cid), None)
        chapters.append({
            "id": cid, "label": stats["label"], "start": min(chapter_months),
            "end": max(chapter_months),
            "anchor": min(chapter_months, key=lambda p: (-chapter_months[p], p)),
            "plays": stats["plays"], "prev_plays": chapters[-1]["plays"] if chapters else None,
            "top_artist": top_artist, "top_track": top_track,
            "moods": [{"mood": m["mood"], "share": round(m["share"], 3),
                       "lift": round(m["lift"], 3)} for m in selected],
            **means, "vibe": vibe, "newcomer": newcomer,
        })
    return {
        "by": by,
        "baseline": {"plays": baseline["plays"],
                     "moods": {m: round(share, 3) for m, share in base_moods.items()}, **base_means},
        "months": [{"period": p, "plays": stats["plays"], **_chapter_means(stats),
                    "feature_plays": stats["feature_plays"]} for p, stats in sorted(months.items())],
        "chapters": chapters,
    }


def top_items(
    dim: str = "artists", n: int = 20, window: Optional[str] = None,
) -> list[dict]:
    tracks = _window_tracks(get_snapshot(), window_predicate(window))
    if dim == "artists":
        plays: Counter[str] = Counter()
        for t in tracks:
            artist = t.get("artist")
            if not artist:
                continue
            plays[artist] += int(t.get("play_count") or 0)
        return [{"name": a, "plays": c} for a, c in plays.most_common(n)]
    # dim == "tracks"
    by_plays = sorted(tracks, key=lambda t: -int(t.get("play_count") or 0))[:n]
    return [
        {
            "name": f"{t.get('artist') or ''} — {t.get('track') or ''}",
            "artist": t.get("artist") or "",
            "track": t.get("track") or "",
            "plays": int(t.get("play_count") or 0),
        }
        for t in by_plays
    ]


def audio_features(window: Optional[str] = None) -> dict[str, Any]:
    """Feature distributions for library tracks played in ``window``, once each."""
    tracks = _window_tracks(get_snapshot(), window_predicate(window))
    af_tracks = [t for t in tracks if t.get("audio_features")]

    feat_values: dict[str, list[float]] = defaultdict(list)
    scatter: list[dict] = []

    for t in af_tracks:
        af = t["audio_features"]
        # The client picks the plotted pair, so a row carries every feature it
        # has and omits the rest. Don't drop rows missing energy or valence
        # here; that empties other pairs the row could still plot.
        point: dict[str, Any] = {}
        for feat in _HISTOGRAM_FEATURES:
            v = af.get(feat)
            if v is not None:
                feat_values[feat].append(float(v))
                point[feat] = round(float(v), 4)
        if point:
            point["artist"] = t.get("artist") or ""
            point["track"] = t.get("track") or ""
            point["play_count"] = int(t.get("play_count") or 0)
            scatter.append(point)

    return {
        "histograms": {feat: _histogram(vals) for feat, vals in feat_values.items()},
        "scatter": scatter,
    }


def saturation(window: Optional[str] = None) -> list[dict]:
    """Stored curation tiers for library tracks played in ``window``."""
    tracks = _window_tracks(get_snapshot(), window_predicate(window))
    counts: Counter[str] = Counter()
    for t in tracks:
        tier = t.get("saturation_tier")
        key = str(tier) if tier is not None else "unranked"
        counts[key] += 1
    order = ["1", "2", "3", "unranked"]
    result = [{"tier": k, "count": counts[k]} for k in order if counts[k]]
    # add any unexpected tiers not in the standard order
    for k, c in counts.items():
        if k not in order:
            result.append({"tier": k, "count": c})
    return result


_TAG_GRAPH_FIELDS: frozenset[str] = frozenset(
    ["discogs_styles", "mood_tags", "lastfm_tags"]
)


FF_PRESETS = {
    # key: (label, min_peak, recent_years, focus)
    "drifted": ("Recently drifted", 5, 1, 0.0),
    "forgotten": ("Forgotten", 5, 2, 0.0),
    "gone": ("Long gone", 10, 3, 0.0),
    "obsessions": ("One-year obsessions", 5, 2, 0.7),
}
FF_PEAK_OPTS = (3, 5, 10, 20)
FF_WINDOW_OPTS = (1, 2, 3, 5)


def _ff_collect(window: Optional[str]) -> Optional[dict[str, Any]]:
    """Per-track yearly plays and labels for ``window``; None with no dated plays."""
    from datetime import date

    snap = get_snapshot()
    scrobbles = snap.scrobbles
    matches = window_predicate(window)
    if not scrobbles:
        return None

    def _key(obj: dict) -> str:
        a = (obj.get("artist_normalized") or obj.get("artist") or "").lower().strip()
        t = (obj.get("track_normalized") or obj.get("track") or "").lower().strip()
        return f"{a}\x00{t}"

    def _day(stamp: str) -> Optional[date]:
        try:
            return date.fromisoformat(stamp[:10]) if stamp else None
        except ValueError:
            return None

    # Historical credits must join the current track or their yearly peaks split.
    index = _track_index(snap)
    covers = _album_covers(snap)
    yearly: dict[str, Counter] = defaultdict(Counter)
    last_stamp: dict[str, str] = {}
    scrobble_labels: dict[str, dict] = {}
    track_info: dict[str, dict] = {}
    for s in scrobbles:
        if not matches(s):
            continue
        yr = s.get("year")
        if yr is None:
            continue
        track = _lookup(index, s)
        k = _key(track) if track is not None else _key(s)
        if track is not None:
            track_info.setdefault(k, track)
        yearly[k][int(yr)] += 1
        stamp = s.get("scrobbled_at") or ""
        if stamp > last_stamp.get(k, ""):
            last_stamp[k] = stamp
        # Fallback label for keys with no tracks.jsonl row, so nothing renders blank.
        scrobble_labels.setdefault(
            k, {"artist": s.get("artist") or "", "track": s.get("track") or ""}
        )

    if not any(yearly.values()):
        return None
    max_year = max(int(s["year"]) for s in scrobbles if s.get("year") is not None)
    as_of = _day(max((s.get("scrobbled_at") or "" for s in scrobbles
                      if s.get("year") is not None), default=""))
    return {"yearly": yearly, "last_stamp": last_stamp, "labels": scrobble_labels,
            "info": track_info, "covers": covers, "max_year": max_year, "as_of": as_of,
            "day": _day}


def _ff_match(by_year: Counter, min_peak: int, recent_start: int, max_year: int,
              focus: float) -> Optional[tuple[int, int, int, float]]:
    """(peak_year, peak_plays, recent_plays, ratio) if the track qualifies."""
    # Break ties on the year: bare dict order follows the scrobble file's order.
    peak_year = max(by_year, key=lambda y: (by_year[y], y))
    peak_plays = by_year[peak_year]
    if peak_plays < min_peak or peak_year >= recent_start:
        return None  # too few plays, or peaked in the recent window
    if focus and peak_plays < focus * sum(by_year.values()):
        return None
    recent_plays = sum(by_year.get(y, 0) for y in range(recent_start, max_year + 1))
    ratio = peak_plays / max(recent_plays, 1)
    if ratio < 2.0:
        return None  # unrounded: round() would let 1.995 through
    return peak_year, peak_plays, recent_plays, ratio


def forgotten_favorites(
    top: int = 30, min_peak: int = 5, recent_years: int = 2,
    window: Optional[str] = None, focus: float = 0.0,
) -> list[dict]:
    """Tracks whose best calendar year (later on a tie) has ``>= min_peak`` plays,
    falls before the recent window, and is at least twice the window's plays.

    The recent period ends at the full history's latest scrobble year.
    ``window`` restricts counted plays without moving that anchor. ``focus``
    (0-1) also requires the peak year to hold that share of the track's plays.
    Score is ``peak_plays / max(recent_plays, 1)``, sorted by score then peak
    plays. ``silence_days`` runs to ``as_of``; keep the page's stated rule in sync.
    """
    c = _ff_collect(window)
    if c is None:
        return []
    max_year, as_of, _day = c["max_year"], c["as_of"], c["day"]
    recent_start = max_year - recent_years + 1

    result: list[dict] = []
    for key, by_year in c["yearly"].items():
        hit = _ff_match(by_year, min_peak, recent_start, max_year, focus)
        if hit is None:
            continue
        peak_year, peak_plays, recent_plays, ratio = hit
        last_heard = max(y for y in by_year if by_year[y] > 0)
        last_day = _day(c["last_stamp"].get(key, ""))
        info = c["info"].get(key, {})
        label = c["labels"].get(key, {})
        artist = (info.get("artist") or label.get("artist") or "").strip()
        track = (info.get("track") or label.get("track") or "").strip()
        if not artist and not track:
            continue  # no usable label in tracks or scrobbles — skip blank row
        result.append(
            {
                "id": info.get("canonical_track_id"),  # opens the detail view (#140)
                "artist": artist,
                "track": track,
                "artwork_url": info.get("artwork_url") or c["covers"].get(_album_id(info)),
                "release_year": info.get("release_year"),
                "genres": (info.get("genres") or [])[:2],
                "moods": (info.get("mood_tags") or [])[:2],
                "peak_year": peak_year,
                "peak_plays": peak_plays,
                "recent_plays": recent_plays,
                "total_plays": sum(by_year.values()),
                "score": round(ratio, 2),
                "last_heard": last_heard,
                "last_played": last_day.isoformat() if last_day else None,
                "silence_days": (as_of - last_day).days if as_of and last_day else None,
                "recent_start": recent_start,
                "recent_end": max_year,
                "as_of": as_of.isoformat() if as_of else None,
                "sparkline": [[y, n] for y, n in sorted(by_year.items())],
            }
        )

    result.sort(key=lambda x: (-x["score"], -x["peak_plays"]))
    return result[:top]


def forgotten_counts(window: Optional[str] = None) -> dict[str, Any]:
    """How many tracks each preset and each (min_peak, recent_years) pair finds.

    Counts skip the blank-label check forgotten_favorites applies, which only
    drops rows with neither artist nor track.
    """
    c = _ff_collect(window)

    def _count(min_peak: int, recent_years: int, focus: float = 0.0) -> int:
        if c is None:
            return 0
        start = c["max_year"] - recent_years + 1
        return sum(1 for by_year in c["yearly"].values()
                   if _ff_match(by_year, min_peak, start, c["max_year"], focus))

    return {
        "presets": [
            {"key": k, "label": label, "min_peak": p, "recent_years": r, "focus": f,
             "count": _count(p, r, f)}
            for k, (label, p, r, f) in FF_PRESETS.items()
        ],
        "grid": [{"min_peak": p, "recent_years": r, "count": _count(p, r)}
                 for p in FF_PEAK_OPTS for r in FF_WINDOW_OPTS],
    }


def _album_covers(snapshot: Snapshot) -> dict[str, str]:
    """Album id -> first cover among its tracks, for rows whose own track has none."""
    covers: dict[str, str] = {}
    for t in snapshot.tracks:
        aid = _album_id(t)
        if aid and t.get("artwork_url"):
            covers.setdefault(aid, t["artwork_url"])
    return covers


class _TimedPlay(NamedTuple):
    local: datetime
    instant: float
    scrobble: dict


def _play_detail(scrobble, index, covers):
    track = _lookup(index, scrobble) or {}
    return {
        "track": track.get("track") or scrobble.get("track", ""),
        "artist": track.get("artist") or scrobble.get("artist", ""),
        "artwork_url": track.get("artwork_url") or covers.get(_album_id(track or scrobble)),
        "id": track.get("canonical_track_id") or scrobble.get("canonical_track_id"),
    }


class InvalidDay(ValueError):
    """The requested date must be a calendar day in YYYY-MM-DD format."""


def day_plays(date: str, tz: Optional[str] = None, window: Optional[str] = None) -> dict:
    try:
        target = calendar_date.fromisoformat(date)
    except ValueError as exc:
        raise InvalidDay("expected a date in YYYY-MM-DD format") from exc
    if target.isoformat() != date:
        raise InvalidDay("expected a date in YYYY-MM-DD format")
    snap = get_snapshot()
    zone, index, covers = _zone(tz), _track_index(snap), _album_covers(snap)
    matches = window_predicate(window)
    rows = []
    for s in snap.scrobbles:
        if not matches(s):
            continue
        local = _local_time(s, zone)
        if local.date() == target:
            detail = _play_detail(s, index, covers)
            rows.append((local.timestamp(), {"time": local.strftime("%H:%M"), **detail}))
    rows.sort(key=lambda row: row[0])
    return {"date": date, "plays": [row for _, row in rows]}


def _streaks(dates, today):
    """Longest run of consecutive days, and the run still going: ending today or yesterday."""
    longest = current = previous = None
    for day in dates:
        if previous is None or (day - previous).days != 1:
            start = day
        length = (day - start).days + 1
        if longest is None or length >= longest["days"]:
            longest = {"days": length, "start": start.isoformat(), "end": day.isoformat()}
        current = {"days": length, "through": day.isoformat()}
        previous = day
    if current and (today - calendar_date.fromisoformat(current["through"])).days > 1:
        current = None
    return {"longest": longest, "current": current}


def _routine(year_hours):
    rows = []
    for year, hours in sorted(year_hours.items()):
        total = sum(hours)
        if total < 50:
            continue
        angles = [(h + 0.5) * math.tau / 24 for h in range(24)]
        sine = sum(n * math.sin(a) for n, a in zip(hours, angles))
        cosine = sum(n * math.cos(a) for n, a in zip(hours, angles))
        # Plays spread evenly round the clock have no usual hour: atan2 would return noise.
        if math.hypot(sine, cosine) < 0.1 * total:
            mean_hour = None
        else:
            mean_hour = round((math.atan2(sine, cosine) * 24 / math.tau) % 24, 1) % 24
        rows.append({"year": year, "plays": total, "peak_hour": hours.index(max(hours)),
                     "mean_hour": mean_hour,
                     "night_share": round(sum(hours[:6]) / total, 3)})
    return rows


def _sessions(plays, index, covers):
    labels = ("<15m", "15-30m", "30-60m", "1-2h", "2-4h", "4h+")
    buckets = [0] * len(labels)
    lengths, counts = [], []
    longest = None
    first = 0
    best_minutes = 0
    for last, play in enumerate(plays):
        if last + 1 < len(plays) and plays[last + 1].instant - play.instant <= SESSION_GAP:
            continue
        minutes = (play.instant - plays[first].instant) / 60 + 3
        if minutes > best_minutes:
            best_first, best_last, best_minutes = first, last, minutes
        lengths.append(minutes)
        counts.append(last - first + 1)
        buckets[bisect_right((15, 30, 60, 120, 240), minutes)] += 1
        first = last + 1
    if lengths:
        details = [_play_detail(p.scrobble, index, covers) for p in plays[best_first:best_last + 1]]
        artists = Counter(row["artist"] for row in details)
        longest = {
            "start": plays[best_first].local.isoformat(), "end": plays[best_last].local.isoformat(),
            "minutes": round(best_minutes), "plays": len(details),
            "artists": [{"name": name, "plays": n} for name, n in artists.most_common(3)],
            "artwork_url": next((r["artwork_url"] for r in details if r["artwork_url"]), None),
        }
    return {"count": len(lengths), "median_minutes": round(float(median(lengths)), 1) if lengths else 0.0,
            "median_plays": round(float(median(counts)), 1) if counts else 0.0,
            "buckets": [{"label": label, "count": n} for label, n in zip(labels, buckets)],
            "longest": longest}


def _busiest_day(day, plays, index, covers):
    artists, tracks = Counter(), Counter()
    details = {}
    for scrobble in plays:
        row = _play_detail(scrobble, index, covers)
        key = row.pop("id") or (row["artist"], row["track"])
        details[key] = row
        artists[row["artist"]] += 1
        tracks[key] += 1
    return {"date": day.isoformat(), "plays": artists.total(), "top_artist": artists.most_common(1)[0][0],
            "top_track": details[tracks.most_common(1)[0][0]]}


# A track played this many times in a row, with no gap over SESSION_GAP, is a loop left running.
LOOP_RUN = 5
SESSION_GAP = 30 * 60  # seconds


def _loop_scrobbles(scrobbles) -> set[int]:
    """id() of every repeat inside a loop run, over the whole history so a window can't split a run.

    The run's first play stays: it was chosen; the repeats weren't.
    """
    timed = []
    for s in scrobbles:
        stamp = s.get("scrobbled_at")
        if stamp:
            t = datetime.fromisoformat(stamp)
            t = t if t.tzinfo else t.replace(tzinfo=timezone.utc)
            timed.append((t.timestamp(), (s.get("artist") or "").lower(), (s.get("track") or "").lower(), s))
    timed.sort(key=lambda row: row[0])
    loops, start = set(), 0
    for i in range(1, len(timed) + 1):
        if (i < len(timed) and timed[i][1:3] == timed[start][1:3]
                and timed[i][0] - timed[i - 1][0] <= SESSION_GAP):
            continue
        if i - start >= LOOP_RUN:
            loops.update(id(row[3]) for row in timed[start + 1:i])
        start = i
    return loops


def listening_story(window: Optional[str] = None, tz: Optional[str] = None) -> dict:
    snap = get_snapshot()
    matches, zone = window_predicate(window), _zone(tz)
    plays = []
    days = defaultdict(list)
    hours = [0] * 24
    year_hours = defaultdict(lambda: [0] * 24)
    weekends = 0
    for s in snap.scrobbles:
        if matches(s):
            local = _local_time(s, zone)
            # Wall time repeats when daylight saving ends. Order and split sessions by instant.
            plays.append(_TimedPlay(local, local.timestamp(), s))
            days[local.date()].append(s)
            hours[local.hour] += 1
            year_hours[local.year][local.hour] += 1
            weekends += local.weekday() >= 5
    plays.sort(key=lambda p: p.instant)
    dates = sorted(days)
    # Records (streaks, busiest day, sessions) skip loops; the totals and charts above count them.
    loops = _loop_scrobbles(snap.scrobbles)
    kept = [p for p in plays if id(p.scrobble) not in loops]
    record_days = defaultdict(list)
    for p in kept:
        record_days[p.local.date()].append(p.scrobble)
    record_dates = sorted(record_days)
    busiest = max(record_dates, key=lambda day: (len(record_days[day]), day), default=None)
    index, covers = _track_index(snap), _album_covers(snap)
    parts = ("night", "morning", "afternoon", "evening")
    return {
        "plays": len(plays), "days_active": len(days),
        "first_date": dates[0].isoformat() if dates else None,
        "last_date": dates[-1].isoformat() if dates else None,
        "hours": hours, "dayparts": {part: sum(hours[i:i + 6]) for part, i in zip(parts, range(0, 24, 6))},
        "weekend_share": round(weekends / len(plays), 3) if plays else 0.0,
        "loop_plays": len(plays) - len(kept),
        "streaks": _streaks(record_dates, datetime.now(zone).date()),
        "busiest_day": _busiest_day(busiest, record_days[busiest], index, covers) if busiest else None,
        "routine": _routine(year_hours), "sessions": _sessions(kept, index, covers),
    }


def tag_graph(
    field: str = "discogs_styles",
    min_count: int = 15,
    window: Optional[str] = None,
) -> dict[str, Any]:
    """Co-occurrence graph for a tag field, weighted by plays.

    Nodes are tags whose play count >= min_count. Edges connect any two tags
    heard together on the same track; edge weight = shared plays.
    """
    if field not in _TAG_GRAPH_FIELDS:
        field = "discogs_styles"

    # Play-weighted: an edge is thick because the pairing was heard often, not
    # because it spans many tracks each heard once.
    snap = get_snapshot()
    index = _track_index(snap)
    matches = window_predicate(window)
    tag_counts: Counter[str] = Counter()
    co_occur: Counter[tuple[str, str]] = Counter()

    for s in snap.scrobbles:
        if not matches(s):
            continue
        track = _lookup(index, s)
        if not track:
            continue
        if field == "lastfm_tags" and tag_tier(track) == "artist":
            continue  # one artist's tags on all its tracks would form a clique
        tags = list(dict.fromkeys(v for v in (track.get(field) or []) if v))
        for tag in tags:
            tag_counts[tag] += 1
        for i in range(len(tags)):
            for j in range(i + 1, len(tags)):
                key = (tags[i], tags[j]) if tags[i] <= tags[j] else (tags[j], tags[i])
                co_occur[key] += 1

    kept = {tag for tag, n in tag_counts.items() if n >= min_count}
    nodes = sorted(
        [{"tag": t, "count": tag_counts[t]} for t in kept],
        key=lambda x: -x["count"],
    )
    edges = [
        {"source": a, "target": b, "weight": w}
        for (a, b), w in co_occur.items()
        if a in kept and b in kept
    ]
    return {"nodes": nodes, "edges": edges, "field": field, "min_count": min_count}


def seasonal(season: str, tz: Optional[str] = None) -> dict[str, Any]:
    """Seasonal habits and recurring favorites over the full scrobble history."""
    snap = get_snapshot()
    index = _track_index(snap)
    total = 0
    days, baseline_days = set(), set()
    hours, baseline_hours = [0] * 24, [0] * 24
    dow, baseline_dow = [0] * 7, [0] * 7
    counts: Counter = Counter()
    year_counts: Counter = Counter()
    year_artists = defaultdict(Counter)
    track_years = defaultdict(set)
    track_by_year = defaultdict(Counter)
    tracks = {}
    first = {}
    selected = {name: Counter() for name in ("genres", "moods", "artists")}
    baseline = {name: Counter() for name in selected}
    season_artists: set[str] = set()
    album_plays: Counter = Counter()
    albums_seen: dict[str, dict] = {}
    covers = _album_covers(snap)
    mood_mass = {True: Counter(), False: Counter()}
    tagged_plays: Counter = Counter()
    feature_sums = defaultdict(Counter)
    feature_counts = defaultdict(Counter)
    compass_plays: Counter = Counter()
    artist_totals: Counter = Counter()
    artist_plays: Counter = Counter()
    artist_names = {}
    artist_tracks = defaultdict(Counter)
    artist_track_rows = {}
    zone = _zone(tz)
    for s in snap.scrobbles:
        stamp = s.get("scrobbled_at") or ""
        if tz and stamp:
            local = _local_time(s, zone)
            month, play_year, hour, weekday = local.month, local.year, local.hour, local.weekday()
            day_key = local.date().isoformat()
        else:
            month, play_year = s.get("month"), s.get("year")
            hour, weekday, day_key = s.get("hour"), s.get("day_of_week"), stamp[:10]
        name = SEASON_BY_MONTH.get(month)
        in_season = name == season
        compass_plays[name] += 1
        if stamp:
            baseline_days.add(day_key)
        if hour is not None and 0 <= hour < 24:
            baseline_hours[hour] += 1
        if weekday is not None and 0 <= weekday < 7:
            baseline_dow[weekday] += 1
        if in_season:
            total += 1
            if stamp:
                days.add(day_key)
            if hour is not None and 0 <= hour < 24:
                hours[hour] += 1
            if weekday is not None and 0 <= weekday < 7:
                dow[weekday] += 1
            year = _season_year(play_year, month)
            if year is not None:
                year_counts[year] += 1
        track = _lookup(index, s)
        display_artist = ((track or {}).get("artist") or s.get("artist") or "").strip()
        who = display_artist.lower()
        if who:
            artist_totals[who] += 1
            if track is not None:
                artist_names[who] = display_artist
            else:
                artist_names.setdefault(who, display_artist)
            if in_season:
                season_artists.add(who)
                artist_plays[who] += 1
                artist_track_key = _name_key(track if track is not None else s)
                artist_tracks[who][artist_track_key] += 1
                artist_track_rows[artist_track_key] = track if track is not None else s
        if track is None:
            continue
        moods = set(tag for tag in (track.get("mood_tags") or []) if tag)
        if moods:
            tagged_plays[in_season] += 1
            for mood in moods:
                mood_mass[in_season][mood] += 1.0 / len(moods)
        features = track.get("audio_features") or {}
        for feature in ("energy", "valence"):
            value = features.get(feature)
            if value is not None:
                feature_sums[name][feature] += value
                feature_counts[name][feature] += 1
                if not in_season:
                    feature_sums["rest"][feature] += value
                    feature_counts["rest"][feature] += 1
        key = _name_key(track)
        tracks[key] = track
        if stamp and (key not in first or stamp < first[key][0]):
            first[key] = (stamp, name)
        artist = track.get("artist") or ""
        tags = {
            "genres": track.get("genres") or [],
            "moods": track.get("mood_tags") or [],
            "artists": [artist] if artist else [],
        }
        for field, names in tags.items():
            for tag in set(names):
                if tag:
                    baseline[field][tag] += 1
                    if in_season:
                        selected[field][tag] += 1
        if in_season:
            counts[key] += 1
            album_id = _album_id(track)
            if album_id:
                album_plays[album_id] += 1
                albums_seen.setdefault(album_id, {"rows": [], "album": track["album"].strip(),
                                                  "artist": track["artist"].strip()})["rows"].append(track)
            if year is not None:
                track_years[key].add(year)
                track_by_year[key][year] += 1
                if artist:
                    year_artists[year][artist] += 1

    all_plays = len(snap.scrobbles)
    scale = total / all_plays if all_plays else 0.0
    defining = {}
    rest_plays = all_plays - total
    for field, values in selected.items():
        # Against the rest of the year, not all of it: the season's own plays would dilute the lift.
        # 0.5 floor: a tag never heard outside the season gets a large finite lift, not a division by zero.
        rows = [
            {"name": name, "plays": plays,
             "lift": (plays / total) / (max(baseline[field][name] - plays, 0.5) / rest_plays)
             if rest_plays else 1.0}
            for name, plays in values.items() if plays >= 10
        ]
        rows.sort(key=lambda r: (-r["lift"], -r["plays"], r["name"]))
        defining[field] = rows[:6]

    def track_row(key):
        track = tracks[key]
        return {"id": track.get("canonical_track_id"), "track": track.get("track") or "",
                "artist": track.get("artist") or "", "plays": counts[key]}

    def artwork(track):
        return track.get("artwork_url") or covers.get(_album_id(track))

    def feature_mean(side, feature):
        n = feature_counts[side][feature]
        return round(feature_sums[side][feature] / n, 3) if n >= 20 else None

    mood_profile = [
        {"mood": mood,
         "share": round(mood_mass[True][mood] / tagged_plays[True], 4) if tagged_plays[True] else 0.0,
         "rest_share": round(mood_mass[False][mood] / tagged_plays[False], 4) if tagged_plays[False] else 0.0}
        for mood in mood_mass[True].keys() | mood_mass[False].keys()
    ]
    mood_profile.sort(key=lambda row: (-row["share"], row["mood"]))
    only_here = []
    candidates = [who for who, plays in artist_plays.items()
                  if plays >= 8 and plays / artist_totals[who] >= 0.7]
    candidates.sort(key=lambda who: (-artist_plays[who], artist_names[who]))
    for who in candidates[:8]:
        top_key = min(artist_tracks[who], key=lambda key: (-artist_tracks[who][key], key))
        top_track = artist_track_rows[top_key]
        only_here.append({
            "name": artist_names[who], "plays": artist_plays[who],
            "season_share": round(artist_plays[who] / artist_totals[who], 3),
            "top_track": {"track": top_track.get("track") or "", "plays": artist_tracks[who][top_key]},
            "artwork_url": artwork(top_track),
        })

    ranked = sorted(counts, key=lambda key: (-counts[key], key))
    top_albums = [
        {"id": aid, "album": albums_seen[aid]["album"], "artist": albums_seen[aid]["artist"],
         "plays": album_plays[aid], "artwork_url": _cover(albums_seen[aid]["rows"])}
        for aid in sorted(album_plays, key=lambda a: (-album_plays[a], a))[:10]
    ]
    staples = sorted(
        (key for key in counts if len(track_years[key]) >= 3),
        key=lambda key: (-len(track_years[key]), -counts[key], key),
    )
    years = []
    for year, plays in sorted(year_counts.items()):
        artists = year_artists[year]
        years.append({
            "label": f"{year - 1}\u2013{str(year)[-2:]}" if season == "winter" else str(year),
            "season_year": year, "plays": plays,
            "top_artist": min(artists, key=lambda a: (-artists[a], a)) if artists else None,
        })
    return {
        "season": season, "total": total, "share": scale,
        "active_days": len(days), "plays_per_day": total / len(days) if days else 0.0,
        "baseline_plays_per_day": all_plays / len(baseline_days) if baseline_days else 0.0,
        "artists": len(season_artists),
        "discoveries": sum(name == season for _, name in first.values()),
        "years": years, "hours": hours, "baseline_hours": [n * scale for n in baseline_hours],
        "dow": dow, "baseline_dow": [n * scale for n in baseline_dow],
        "defining": defining,
        "top_tracks": [dict(track_row(key), artwork_url=artwork(tracks[key])) for key in ranked[:20]],
        "top_albums": top_albums,
        "staples": [dict(track_row(key), years=sorted(track_years[key]),
                         by_year=dict(sorted(track_by_year[key].items()))) for key in staples[:12]],
        "season_years": sorted(year_counts),
        "mood_profile": mood_profile,
        "vibe": {"energy": feature_mean(season, "energy"), "valence": feature_mean(season, "valence"),
                 "rest_energy": feature_mean("rest", "energy"), "rest_valence": feature_mean("rest", "valence")},
        "compass": {name: {"energy": feature_mean(name, "energy"),
                           "valence": feature_mean(name, "valence"), "plays": compass_plays[name]}
                    for name in ("winter", "spring", "summer", "fall")},
        "only_here": only_here,
    }


# ── Mainstream meter (#150) ──
# Fixed log scale on Last.fm global listeners, so a score means the same thing
# in every window and year: 1k listeners scores 0, ~3.2M scores 100.
_MAINSTREAM_LOW, _MAINSTREAM_HIGH = 3.0, 6.5
# (key, lower bound in listeners); a band runs up to the next one's bound.
MAINSTREAM_BANDS: list[tuple[str, int]] = [
    ("deep", 0), ("niche", 10_000), ("known", 100_000), ("hit", 1_000_000),
]
# A year with fewer plays than this is left off by_year: a handful of plays
# isn't a score, and the chart's category axis would draw it next to a year
# a decade later.
MAINSTREAM_MIN_YEAR_PLAYS = 100


def _mainstream_score(log_listeners: list[float]) -> Optional[int]:
    """0-100 at the play-weighted median; the list holds one entry per play."""
    if not log_listeners:
        return None
    ordered = sorted(log_listeners)
    mid = ordered[len(ordered) // 2]
    span = _MAINSTREAM_HIGH - _MAINSTREAM_LOW
    return round(min(max((mid - _MAINSTREAM_LOW) / span, 0.0), 1.0) * 100)


def _band(listeners: int) -> str:
    key = MAINSTREAM_BANDS[0][0]
    for name, low in MAINSTREAM_BANDS:
        if listeners >= low:
            key = name
    return key


def mainstream(window: Optional[str] = None, top: int = 15) -> dict[str, Any]:
    """How mainstream the plays in ``window`` are, by each track's global listeners.

    Plays of tracks Last.fm has no listener count for are left out of every
    figure; ``covered`` says how many plays the figures rest on.
    """
    snap = get_snapshot()
    index = _track_index(snap)
    matches = window_predicate(window)
    _, by_album = _detail_catalog(snap)

    logs: list[float] = []
    by_year: dict[int, list[float]] = defaultdict(list)
    band_plays: Counter[str] = Counter()
    plays: Counter[str] = Counter()
    rows: dict[str, dict] = {}
    total = 0
    for s in snap.scrobbles:
        if not matches(s):
            continue
        total += 1
        track = _lookup(index, s)
        listeners = track.get("lastfm_listeners") if track else None
        if not listeners or listeners <= 0:
            continue
        x = math.log10(listeners)
        logs.append(x)
        if s.get("year") is not None:
            by_year[int(s["year"])].append(x)
        band_plays[_band(listeners)] += 1
        key = track.get("canonical_track_id") or "|".join(_name_key(track))
        plays[key] += 1
        rows[key] = track

    def _item(key: str) -> dict:
        t = rows[key]
        return {
            "id": t.get("canonical_track_id"),
            "track": t.get("track") or "",
            "artist": t.get("artist") or "",
            "album": t.get("album") or "",
            "artwork_url": t.get("artwork_url") or _cover(by_album.get(_album_id(t), [])),
            "plays": plays[key],
            "listeners": t["lastfm_listeners"],
        }

    def _top(band: str) -> list[dict]:
        keys = [k for k in plays if _band(rows[k]["lastfm_listeners"]) == band]
        keys.sort(key=lambda k: (-plays[k], rows[k]["lastfm_listeners"], k))
        return [_item(k) for k in keys[:top]]

    covered = len(logs)
    ordered = sorted(logs)
    return {
        "window": window or "all",
        "score": _mainstream_score(logs),
        "median_listeners": round(10 ** ordered[len(ordered) // 2]) if ordered else None,
        "plays": total,
        "covered": covered,
        "bands": [
            {"key": name, "min": low, "plays": band_plays[name],
             "pct": round(band_plays[name] / covered * 100, 1) if covered else 0.0}
            for name, low in MAINSTREAM_BANDS
        ],
        "by_year": [
            {"year": y, "score": _mainstream_score(xs), "plays": len(xs)}
            for y, xs in sorted(by_year.items()) if len(xs) >= MAINSTREAM_MIN_YEAR_PLAYS
        ],
        "deep_cuts": _top("deep"),
        "hits": _top("hit"),
    }
