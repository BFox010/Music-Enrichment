from scripts.draw_label_sets import DEV_QUOTA, TEST_QUOTA, annotate, draw, g0_family


def _rows(n=3000):
    rows = []
    for i in range(n):
        rows.append({
            "canonical_track_id": f"id{i:05d}",
            "artist_normalized": f"artist {i % 300}",
            "track_normalized": f"track {i}",
            "play_count": max(1, 400 - i // 5) if i < 2000 else 1,
            "first_scrobbled": f"{2020 + i % 7}-01-01",
            "lastfm_listeners": (i * 7919) % 200_000,
            "itunes_genre": None,
            "discogs_styles": ["Trap"] if i % 3 == 0 else ["Indie Rock"],
        })
    return rows


def test_draw_is_deterministic_and_meets_quotas():
    tracks = annotate(_rows())
    first, second = draw(tracks, TEST_QUOTA, set()), draw(tracks, TEST_QUOTA, set())
    assert first == second
    assert len(first) == sum(TEST_QUOTA.values())
    for band, n in TEST_QUOTA.items():
        assert sum(r["play_band"] == band for r in first) == n


def test_dev_and_test_are_disjoint_and_exclusions_hold():
    tracks = annotate(_rows())
    excluded = {"id00000", "id00001"}
    test = draw(tracks, TEST_QUOTA, excluded)
    test_ids = {r["canonical_track_id"] for r in test}
    dev = draw(tracks, DEV_QUOTA, excluded | test_ids)
    dev_ids = {r["canonical_track_id"] for r in dev}
    assert not test_ids & dev_ids
    assert not (test_ids | dev_ids) & excluded


def test_selection_probability_is_quota_over_band_size():
    tracks = annotate(_rows())
    top = [r for r in draw(tracks, TEST_QUOTA, set()) if r["play_band"] == "top"]
    assert {r["selection_prob"] for r in top} == {f"{50 / 440:.6f}"}


def test_g0_family_follows_source_priority():
    row = {"itunes_genre": None, "lastfm_tags_source": "album", "lastfm_tags": ["rock"],
           "discogs_styles": ["Trap"], "lastfm_artist_tags": ["pop"], "genres": ["Jazz"]}
    # Discogs outranks album-level Last.fm tags.
    assert g0_family(row) == "Hip-Hop / Rap"
    row["lastfm_tags_source"] = "track"
    assert g0_family(row) == "Rock"
    assert g0_family({"genres": []}) == "unknown"
