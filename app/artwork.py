"""Cover art for anything the library has no artwork_url for (Discover, gaps).

Deezer's search needs no key. A track gets its own album's cover; an artist
gets the album of their top Deezer track
(search/album ignores the artist: filter). Responses live in their own
cache file, so the server never writes the pipeline's deezer.json.
"""

from __future__ import annotations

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


def _search(query: str, key: str) -> Any:
    with _lock:
        return _get_client().get(f"{DEEZER_API_ROOT}search", {"q": query}, key,
                                 classify=_classify_deezer_search)


def artwork(artist: str, track: Optional[str] = None) -> Optional[str]:
    """A cover URL, or None. Only results by the same artist count; with a
    track, an exact title beats the artist's first hit."""
    artist_norm = normalize_artist(artist)
    if not artist_norm:
        return None
    track_norm = normalize_track(track) if track else ""
    key = f"track|{artist_norm}|{track_norm}" if track else f"artist|{artist_norm}"
    fielded = f'artist:"{artist}"' + (f' track:"{track}"' if track else "")
    # The artist: filter sometimes returns a stranger's tracks (MGMT gave
    # Carminho), so a plain-text search backs it up.
    for query, cache_key in ((fielded, key), (f"{artist} {track or ''}".strip(), key + "#plain")):
        same_artist = [x for x in _results(_search(query, cache_key)) if _artist_of(x) == artist_norm]
        if track:
            exact = [x for x in same_artist if normalize_track(x.get("title") or "") == track_norm]
            same_artist = exact + same_artist
        cover = next((c for c in (_cover(x.get("album")) for x in same_artist) if c), None)
        if cover:
            return cover
    return None
