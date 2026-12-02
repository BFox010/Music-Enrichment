"""Cover art for anything the library has no artwork_url for (Discover, gaps).

Deezer's search needs no key. A track gets its own album's cover; an artist
gets the album of their top Deezer track
(search/album ignores the artist: filter). Responses live in their own
cache file, so the server never writes the pipeline's deezer.json.
"""

from __future__ import annotations

import re
import threading
from typing import Any, Optional

from pipeline._http import RateLimitedClient
from pipeline.config import CACHE_DIR, DEEZER_API_ROOT, DEEZER_RATE_LIMIT
from pipeline.normalize import normalize_artist, normalize_track
from pipeline.resolve_isrcs import _DEEZER_COVER_KEY, _classify_deezer_search

ART_CACHE = CACHE_DIR / "deezer_art.json"

# RateLimitedClient isn't thread-safe; the browser asks for covers in parallel.
_lock = threading.Lock()
_client: Optional[RateLimitedClient] = None


def _get_client() -> RateLimitedClient:
    global _client
    if _client is None:
        _client = RateLimitedClient(ART_CACHE, rate_per_second=DEEZER_RATE_LIMIT, flush_every=10)
    return _client


def _cover(album: Any) -> Optional[str]:
    url = album.get(_DEEZER_COVER_KEY) if isinstance(album, dict) else None
    # A coverless album has an empty image hash: ".../cover//250x250...".
    return url if isinstance(url, str) and url and "/cover//" not in url else None


def _results(response: Any) -> list[dict]:
    data = response.get("data") if isinstance(response, dict) else None
    return [x for x in data or [] if isinstance(x, dict)]


def _artist_of(item: dict) -> str:
    artist = item.get("artist")
    return normalize_artist(artist.get("name") or "") if isinstance(artist, dict) else ""


# "Mach-Hommy, KAYTRANADA & 03 Greedo" is Mach-Hommy to Deezer.
_CREDIT_SPLIT = re.compile(r",|\s&\s|\s(?:feat|ft)\.?\s|\sx\s|\swith\s", re.I)
_DECORATION = re.compile(r"\s*[\(\[][^\)\]]*[\)\]]|\s+-\s+.*$")


def _lead(artist: str) -> str:
    return _CREDIT_SPLIT.split(artist)[0].strip() or artist


def _bare(title: str) -> str:
    # Censored words ("N***a") match nothing on Deezer; the rest of the title does.
    bare = re.sub(r"\s*\S*\*\S*", "", _DECORATION.sub("", title)).strip()
    return bare or title


def _search(query: str, key: str) -> Any:
    with _lock:
        return _get_client().get(f"{DEEZER_API_ROOT}search", {"q": query}, key,
                                 classify=_classify_deezer_search)


def artwork(artist: str, track: Optional[str] = None) -> Optional[str]:
    """A cover URL, or None. Only results by the same (or lead) artist count;
    with a track, an exact title beats the artist's first hit."""
    artist_norm = normalize_artist(artist)
    if not artist_norm:
        return None
    lead = _lead(artist)
    names = {artist_norm, normalize_artist(lead)}
    bare = _bare(track) if track else ""
    titles = {normalize_track(track), normalize_track(bare)} if track else set()
    key = f"track|{artist_norm}|{normalize_track(track)}" if track else f"artist|{artist_norm}"
    fielded = f'artist:"{artist}"' + (f' track:"{track}"' if track else "")
    # The artist: filter sometimes returns a stranger's tracks (MGMT gave
    # Carminho), so plain-text searches back it up; the last drops credits
    # and "(feat. ...)" tails Deezer files differently.
    queries = [(fielded, key), (f"{artist} {track or ''}".strip(), key + "#plain")]
    if lead != artist or bare != (track or ""):
        queries.append((f"{lead} {bare}".strip(), key + "#lead"))
    for query, cache_key in queries:
        same_artist = [x for x in _results(_search(query, cache_key)) if _artist_of(x) in names]
        if track:
            title_of = [normalize_track(x.get("title") or "") for x in same_artist]
            exact = [x for x, t in zip(same_artist, title_of) if t == normalize_track(track)]
            close = [x for x in same_artist if normalize_track(_bare(x.get("title") or "")) in titles]
            same_artist = exact + close + same_artist
        cover = next((c for c in (_cover(x.get("album")) for x in same_artist) if c), None)
        if cover:
            return cover
    return None
