"""/api/art: Deezer cover lookup for rows without artwork, over a fake client."""

import pytest
from fastapi.testclient import TestClient

import app.artwork as artwork
from app.main import app

COVER = "https://cdn-images.dzcdn.net/images/cover/{}/250x250-000000-80-0-0.jpg"


def _hit(artist, title="Song", cover="x"):
    return {"title": title, "artist": {"name": artist}, "album": {"cover_medium": COVER.format(cover)}}


class _Fake:
    def __init__(self, answers):
        self.answers, self.keys = answers, []

    def get(self, _url, params, cache_key, **_kw):
        self.keys.append(cache_key)
        return self.answers.get(cache_key, {"_error": "not_found"})


@pytest.fixture
def fake(monkeypatch):
    f = _Fake({
        "track|new a|one": {"data": [_hit("Someone Else", "One", "wrong"),
                                     _hit("New A", "One (Live)", "live"),
                                     _hit("New A", "One", "studio")]},
        "artist|new b": {"data": [_hit("Cover Band"), _hit("New B", cover="top")]},
        "artist|blank": {"data": [_hit("Blank", cover="")]},
        "artist|mgmt": {"data": [_hit("Carminho")]},
        "artist|mgmt#plain": {"data": [_hit("MGMT", cover="plain")]},
        "track|mach hommy kaytranada and 03 greedo|richaxxhaitian#lead": {"data": [_hit("Mach-Hommy", "#RICHAXXHAITIAN", "lead")]},
    })
    monkeypatch.setattr(artwork, "_get_client", lambda: f)
    return f


def test_track_prefers_the_exact_title_by_the_same_artist(fake):
    assert artwork.artwork("New A", "One") == COVER.format("studio")


def test_artist_takes_their_top_tracks_album(fake):
    assert artwork.artwork("New B") == COVER.format("top")


def test_a_stranger_falls_back_to_a_plain_search(fake):
    assert artwork.artwork("MGMT") == COVER.format("plain")


def test_a_credit_list_falls_back_to_the_lead_artist(fake):
    assert artwork.artwork("Mach-Hommy, KAYTRANADA & 03 Greedo", "#RICHAXXHAITIAN") == COVER.format("lead")
    assert fake.keys[-1].endswith("#lead")


def test_misses_and_coverless_albums_are_none(fake):
    assert artwork.artwork("Nobody", "Nothing") is None
    assert artwork.artwork("Blank") is None


def test_route_redirects_or_404s(fake):
    c = TestClient(app)
    r = c.get("/api/art", params={"artist": "New B"}, follow_redirects=False)
    assert r.status_code == 302 and r.headers["location"] == COVER.format("top")
    assert c.get("/api/art", params={"artist": "Nobody"}).status_code == 404
