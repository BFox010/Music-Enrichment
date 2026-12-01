"""Discovery (#151): artists and tracks similar to what you play, that you never have.

An on-demand endpoint, not a pipeline phase: the seeds follow the dashboard's
timeframe (a season window gives "more like your summers"), and only Last.fm's
similarity lists are cached. They live in their own cache file, so a pipeline
run rewriting lastfm.json can't race the server's writes.
"""

from __future__ import annotations

import math
import os
import re
import threading
from collections import Counter, defaultdict
from typing import Any, Optional
from urllib.parse import quote

from app.data import get_snapshot
from app.metrics import _lookup, _track_index, window_predicate
from pipeline._http import RateLimitedClient, classify_lastfm
from pipeline.config import CACHE_DIR, LASTFM_API_ROOT, LASTFM_RATE_LIMIT
from pipeline.normalize import normalize_artist, normalize_track

SIMILAR_CACHE = CACHE_DIR / "lastfm_similar.json"
SEED_ARTISTS = 25
SEED_TRACKS = 40
SIMILAR_LIMIT = 50
# Track suggestions per artist; more and one prolific artist fills the list.
PER_ARTIST = 2

# One client per process; RateLimitedClient isn't thread-safe and FastAPI runs
# sync endpoints on a thread pool.
_lock = threading.Lock()
_client: Optional[RateLimitedClient] = None


def _get_client() -> RateLimitedClient:
    global _client
    if _client is None:
        _client = RateLimitedClient(SIMILAR_CACHE, rate_per_second=LASTFM_RATE_LIMIT, flush_every=10)
    return _client


def _items(response: Any, *path: str) -> list[dict]:
    node = response
    for key in path:
        node = node.get(key) if isinstance(node, dict) else None
    if isinstance(node, dict):  # a single result can arrive as a dict
        node = [node]
    return [x for x in node or [] if isinstance(x, dict) and x.get("name")]


def _match(item: dict) -> float:
    try:
        return max(float(item.get("match") or 0), 0.0)
    except (TypeError, ValueError):
        return 0.0


def _apple_url(*terms: str) -> str:
    return "https://music.apple.com/us/search?term=" + quote(" ".join(terms))


_DECORATION = re.compile(r"\s*[\(\[][^\)\]]*[\)\]]|\s+-\s+.*$")


def _base(title: str) -> str:
    """Title without brackets or a " - Remastered"-style tail, so "Swimming
    Pools (Drank) [Bonus Track]" in the library hides "Swimming Pools (Drank)"."""
    return normalize_track(_DECORATION.sub("", title)) or normalize_track(title)


def _library_keys(snap) -> tuple[set[str], set[tuple[str, str]]]:
    """Every artist and artist|track the library or the scrobble log knows."""
    artists: set[str] = set()
    pairs: set[tuple[str, str]] = set()
    rows = [*snap.tracks, *snap.scrobbles]
    for row in rows:
        a = normalize_artist(row.get("artist") or "")
        artists.add(a)
        pairs.add((a, _base(row.get("track") or "")))
    for t in snap.tracks:
        for alias in t.get("identity_aliases") or []:
            if isinstance(alias, (list, tuple)) and len(alias) == 2:
                a = normalize_artist(str(alias[0] or ""))
                artists.add(a)
                pairs.add((a, _base(str(alias[1] or ""))))
    artists.discard("")
    return artists, pairs


def _ranked(scores: Counter, because: dict, top: int,
            group=None, per_group: int = 0) -> list[tuple[Any, float, list[str]]]:
    best = max(scores.values(), default=0) or 1
    out = []
    taken: Counter = Counter()
    for key, score in scores.most_common():
        if len(out) == top:
            break
        if group is not None:
            if taken[group(key)] >= per_group:
                continue
            taken[group(key)] += 1
        seeds = sorted(because[key].items(), key=lambda kv: -kv[1])
        out.append((key, round(score / best * 100), [name for name, _ in seeds[:2]]))
    return out


def discover(window: Optional[str] = None, top: int = 30) -> dict[str, Any]:
    """Similar artists and tracks absent from the library, best first.

    Each seed counts by log(1 + its plays in ``window``), so one heavily
    replayed track can't drown out the rest. ``score`` is 0-100
    relative to the best suggestion; ``because`` names the seeds that
    contributed most.
    """
    snap = get_snapshot()
    index = _track_index(snap)
    matches = window_predicate(window)
    artist_plays: Counter[str] = Counter()
    track_plays: Counter[tuple[str, str]] = Counter()
    for s in snap.scrobbles:
        if not matches(s):
            continue
        t = _lookup(index, s) or s
        artist, title = t.get("artist") or "", t.get("track") or ""
        if artist and title:
            artist_plays[artist] += 1
            track_plays[(artist, title)] += 1

    result: dict[str, Any] = {"window": window or "all", "artists": [], "tracks": [],
                              "seeds": {"artists": 0, "tracks": 0}}
    api_key = os.getenv("LASTFM_API_KEY")
    if not api_key or not artist_plays:
        result["error"] = None if api_key else "no_key"
        return result

    known_artists, known_pairs = _library_keys(snap)
    artist_seeds = artist_plays.most_common(SEED_ARTISTS)
    track_seeds = track_plays.most_common(SEED_TRACKS)
    result["seeds"] = {"artists": len(artist_seeds), "tracks": len(track_seeds)}

    a_score: Counter[str] = Counter()
    a_because: dict[str, Counter] = defaultdict(Counter)
    a_name: dict[str, str] = {}
    t_score: Counter[tuple[str, str]] = Counter()
    t_because: dict[tuple[str, str], Counter] = defaultdict(Counter)
    t_name: dict[tuple[str, str], tuple[str, str]] = {}

    with _lock:
        client = _get_client()
        try:
            for seed, plays in artist_seeds:
                response = client.get(LASTFM_API_ROOT, {
                    "method": "artist.getSimilar", "api_key": api_key, "artist": seed,
                    "limit": SIMILAR_LIMIT, "autocorrect": "1", "format": "json",
                }, f"similar-artist|{normalize_artist(seed)}", classify=classify_lastfm)
                for item in _items(response, "similarartists", "artist"):
                    key = normalize_artist(item["name"])
                    if key in known_artists:
                        continue
                    gain = _match(item) * math.log1p(plays)
                    a_score[key] += gain
                    a_because[key][seed] += gain
                    a_name.setdefault(key, item["name"])
            for (seed_artist, seed_track), plays in track_seeds:
                response = client.get(LASTFM_API_ROOT, {
                    "method": "track.getSimilar", "api_key": api_key, "artist": seed_artist,
                    "track": seed_track, "limit": SIMILAR_LIMIT, "autocorrect": "1", "format": "json",
                }, f"similar-track|{normalize_artist(seed_artist)}|{normalize_track(seed_track)}",
                    classify=classify_lastfm)
                for item in _items(response, "similartracks", "track"):
                    artist = item.get("artist")
                    artist = artist.get("name") if isinstance(artist, dict) else artist
                    if not isinstance(artist, str) or not artist:
                        continue
                    key = (normalize_artist(artist), _base(item["name"]))
                    if key in known_pairs:
                        continue
                    gain = _match(item) * math.log1p(plays)
                    t_score[key] += gain
                    t_because[key][seed_track] += gain
                    t_name.setdefault(key, (artist, item["name"]))
        finally:
            client.flush()

    result["artists"] = [
        {"artist": a_name[k], "score": score, "because": because, "url": _apple_url(a_name[k])}
        for k, score, because in _ranked(a_score, a_because, top)
    ]
    result["tracks"] = [
        {"artist": t_name[k][0], "track": t_name[k][1], "score": score, "because": because,
         "url": _apple_url(*t_name[k])}
        for k, score, because in _ranked(t_score, t_because, top, lambda k: k[0], PER_ARTIST)
    ]
    return result
