"""Tests for pipeline.update_tracks merge logic."""

from __future__ import annotations

import json
import tempfile
from pathlib import Path

import pytest

from pipeline.config import MOOD_SOURCE_RANK
from pipeline.update_tracks import (
    _enrichment_sources,
    _merge_with_existing,
    TrackShrinkError,
    update,
)


class TestMergeWithExisting:
    def test_no_existing(self) -> None:
        new = {"artist": "x", "track": "y"}
        merged = _merge_with_existing(new, None)
        assert merged is new

    def test_preserves_curation_state(self) -> None:
        new = {"artist": "x", "track": "y", "curation_state": None}
        existing = {"artist": "x", "track": "y", "curation_state": "locked"}
        merged = _merge_with_existing(new, existing)
        assert merged["curation_state"] == "locked"

    def test_preserves_claude_batch_moods(self) -> None:
        new = {
            "artist": "x", "track": "y",
            "mood_tags": ["Slow"],
            "mood_source": "centroid",
            "mood_confidence": "medium",
        }
        existing = {
            "artist": "x", "track": "y",
            "mood_tags": ["Sad", "Slow", "Moody"],
            "mood_source": "claude_batch",
            "mood_confidence": "high",
        }
        merged = _merge_with_existing(new, existing)
        assert merged["mood_tags"] == ["Sad", "Slow", "Moody"]
        assert merged["mood_source"] == "claude_batch"
        assert merged["mood_confidence"] == "high"

    def test_centroid_overrides_centroid(self) -> None:
        # Two centroid runs — new wins (no human edit to preserve)
        new = {"mood_tags": ["Fast"], "mood_source": "centroid"}
        existing = {"mood_tags": ["Slow"], "mood_source": "centroid"}
        merged = _merge_with_existing(new, existing)
        assert merged["mood_tags"] == ["Fast"]

    def test_playlists_always_track_phase7_output(self) -> None:
        # Playlists are derived from taste_profile.md (Phase 7), not human-edited.
        # Even when curation_state is locked, new Phase 7 output wins — otherwise
        # tracks get stuck in playlist sections that no longer exist in markdown.
        new = {"artist": "x", "track": "y", "playlists": ["sad"], "curation_state": "locked"}
        existing = {"artist": "x", "track": "y",
                    "playlists": ["heavy_weather", "night_drive"],
                    "curation_state": "locked"}
        merged = _merge_with_existing(new, existing)
        assert merged["playlists"] == ["sad"]

    def test_playlists_clear_when_track_removed_from_markdown(self) -> None:
        # When Phase 7 emits no playlists for a track (removed from markdown),
        # tracks.jsonl reflects that — no stale memberships preserved.
        new = {"artist": "x", "track": "y", "playlists": [], "curation_state": None}
        existing = {"artist": "x", "track": "y",
                    "playlists": ["stale_playlist"],
                    "curation_state": None}
        merged = _merge_with_existing(new, existing)
        assert merged["playlists"] == []


class TestMoodSourceRankPrecedence:
    """F-02: mood provenance must follow MOOD_SOURCE_RANK exactly — the single
    trust order documented in pipeline/config.py and consulted by classify_moods
    and resolve_identity too. Every ordered pair of sources is exercised so a
    reintroduced ad hoc rule (e.g. "keep existing if it's in {audit,
    claude_batch, manual}") fails loudly instead of only on the pairs it happens
    to get wrong.
    """

    SOURCES = ["manual", "audit", "claude_batch", "centroid", "inherited", None]
    # Spelled out rather than derived from MOOD_CURATED_MIN_RANK so that moving
    # the threshold has to be a deliberate edit here too.
    CURATED_SOURCES = frozenset({"manual", "audit", "claude_batch"})

    def _row(self, source, tags, confidence="high", distance=0.1):
        return {
            "artist": "x", "track": "y",
            "mood_tags": tags,
            "mood_source": source,
            "mood_confidence": confidence,
            "mood_distance": distance,
        }

    @pytest.mark.parametrize("existing_source", SOURCES)
    @pytest.mark.parametrize("new_source", SOURCES)
    def test_higher_ranked_source_wins(self, existing_source, new_source) -> None:
        existing = self._row(existing_source, ["Existing"], confidence="existing-conf",
                              distance=0.9)
        new = self._row(new_source, ["New"], confidence="new-conf", distance=0.1)

        merged = _merge_with_existing(new, existing)

        existing_rank = MOOD_SOURCE_RANK.get(existing_source, 0)
        new_rank = MOOD_SOURCE_RANK.get(new_source, 0)

        if new_source is None:
            # A row arriving with no source is Phase 6 declining to label it.
            # Rank alone would hand the row back to any ranked existing source;
            # only a curated one may override a decline. See
            # TestNullMoodVerdict for the case that matters in practice.
            existing_wins = existing_source in self.CURATED_SOURCES
        else:
            existing_wins = existing_rank > new_rank

        if existing_wins:
            winner, tags = existing, ["Existing"]
        else:
            # Ties and new-wins both resolve to the fresh row — ties are
            # deliberately not preserved-by-default (see _merge_with_existing).
            winner, tags = new, ["New"]

        assert merged["mood_source"] == winner["mood_source"]
        assert merged["mood_tags"] == tags
        assert merged["mood_confidence"] == winner["mood_confidence"]
        assert merged["mood_distance"] == winner["mood_distance"]

    def test_provenance_fields_are_never_mixed_across_sources(self) -> None:
        """A regression the old ad hoc rule was prone to: keeping existing
        mood_tags while new's mood_confidence/mood_distance leaked through."""
        existing = self._row("audit", ["Sad", "Slow"], confidence="high", distance=0.05)
        new = self._row("centroid", ["Fast"], confidence="low", distance=0.8)

        merged = _merge_with_existing(new, existing)

        assert merged["mood_source"] == "audit"
        assert merged["mood_tags"] == ["Sad", "Slow"]
        assert merged["mood_confidence"] == "high"
        assert merged["mood_distance"] == 0.05

    def test_unrelated_fields_still_use_the_general_merge_rule(self) -> None:
        """Confirms the mood-specific block doesn't leak into fields outside
        the provenance bundle — genres still follow the ordinary new-wins rule."""
        existing = {
            "artist": "x", "track": "y", "genres": ["rock"],
            "mood_tags": ["Sad"], "mood_source": "audit", "mood_confidence": "high",
        }
        new = {
            "artist": "x", "track": "y", "genres": ["jazz"],
            "mood_tags": ["Fast"], "mood_source": "centroid", "mood_confidence": "low",
        }
        merged = _merge_with_existing(new, existing)
        assert merged["genres"] == ["jazz"]
        assert merged["mood_source"] == "audit"


class TestPerTagMoodProvenance:
    def test_manual_bundle_survives_lower_ranked_moods(self) -> None:
        existing = {
            "mood_source": "manual", "mood_tags": ["Sad"],
            "mood_tag_sources": {"Sad": "claude_batch"},
            "mood_tag_removed": ["Heavy Bass"],
        }
        new = {
            "mood_source": "claude_batch", "mood_tags": ["Heavy Bass"],
            "mood_tag_sources": None, "mood_tag_removed": None,
        }
        merged = _merge_with_existing(new, existing)
        assert merged["mood_tags"] == ["Sad"]
        assert merged["mood_tag_sources"] == {"Sad": "claude_batch"}
        assert merged["mood_tag_removed"] == ["Heavy Bass"]

    def test_phase_6_recovery_preserves_provenance_for_same_manual_tags(self) -> None:
        from pipeline.classify_moods import _apply_label, _recover_owner_labels
        existing = {
            "artist_normalized": "a", "track_normalized": "t",
            "mood_source": "manual", "mood_tags": ["Sad"],
            "mood_confidence": "high", "mood_distance": None,
            "mood_tag_sources": {"Sad": "claude_batch"},
            "mood_tag_removed": ["Heavy Bass"],
        }
        new = {"artist_normalized": "a", "track_normalized": "t"}
        _apply_label(new, _recover_owner_labels([existing])[("a", "t")])
        assert _merge_with_existing(new, existing) == existing

    def test_phase_6_recovers_a_manual_row_emptied_by_a_removal(self) -> None:
        from pipeline.classify_moods import _recover_owner_labels
        row = {
            "artist_normalized": "a", "track_normalized": "t",
            "mood_source": "manual", "mood_tags": [],
            "mood_tag_sources": {}, "mood_tag_removed": ["Heavy Bass"],
        }
        label = _recover_owner_labels([row])[("a", "t")]
        assert label["mood_tags"] == [] and label["mood_tag_removed"] == ["Heavy Bass"]

    @pytest.mark.parametrize("provenance", [{}, {"mood_tag_sources": None, "mood_tag_removed": None}])
    def test_new_mood_verdict_clears_stale_provenance(self, provenance) -> None:
        existing = {
            "mood_source": "centroid", "mood_tags": ["Sad"],
            "mood_tag_sources": {"Sad": "centroid"}, "mood_tag_removed": ["Heavy Bass"],
        }
        new = {
            "mood_source": None, "mood_tags": None,
            "mood_confidence": None, "mood_distance": None, **provenance,
        }
        merged = _merge_with_existing(new, existing)
        assert merged["mood_tags"] is None
        assert merged["mood_tag_sources"] is None
        assert merged["mood_tag_removed"] is None

    def test_fresh_removal_replaces_the_whole_bundle_when_no_tags_remain(self) -> None:
        existing = {
            "mood_source": "manual", "mood_tags": ["Heavy Bass"],
            "mood_tag_sources": {"Heavy Bass": "manual"},
        }
        new = {
            "mood_source": "manual", "mood_tags": [],
            "mood_tag_sources": {}, "mood_tag_removed": ["Heavy Bass"],
        }
        assert _merge_with_existing(new, existing) == new


class TestNullMoodVerdict:
    """A null mood from Phase 6 is a verdict, not a gap (CLAUDE.md): the
    classifier declines where audio features can't support a label, and that
    blank must survive the Phase 8 merge.

    Ranking the sources alone reopened the hole `_AUTHORITATIVE_NULL_FIELDS`
    exists to close — every ranked source outranks a rank-0 ``None``, so a
    stale ``centroid`` guess was written straight back over the withdrawal.
    A decline has to clear machine guesses while still losing to the owner's
    own labelling.
    """

    def _declined(self) -> dict:
        """What classify_moods emits for a row it won't label: the whole
        bundle explicitly nulled."""
        return {
            "artist": "x", "track": "y",
            "mood_tags": None, "mood_source": None,
            "mood_confidence": None, "mood_distance": None,
        }

    def _labelled(self, source: str) -> dict:
        return {
            "artist": "x", "track": "y",
            "mood_tags": ["Sad", "Slow"], "mood_source": source,
            "mood_confidence": "high", "mood_distance": 0.05,
        }

    @pytest.mark.parametrize("existing_source", ["centroid", "inherited"])
    def test_decline_clears_a_machine_guess(self, existing_source: str) -> None:
        merged = _merge_with_existing(self._declined(), self._labelled(existing_source))

        assert merged["mood_tags"] is None
        assert merged["mood_source"] is None
        assert merged["mood_confidence"] is None
        assert merged["mood_distance"] is None

    @pytest.mark.parametrize("existing_source", ["manual", "audit", "claude_batch"])
    def test_decline_never_erases_a_curated_label(self, existing_source: str) -> None:
        merged = _merge_with_existing(self._declined(), self._labelled(existing_source))

        assert merged["mood_tags"] == ["Sad", "Slow"]
        assert merged["mood_source"] == existing_source
        assert merged["mood_confidence"] == "high"
        assert merged["mood_distance"] == 0.05

    def test_decline_over_a_decline_stays_null(self) -> None:
        merged = _merge_with_existing(self._declined(), self._declined())
        assert merged["mood_tags"] is None
        assert merged["mood_source"] is None

    @pytest.mark.parametrize("existing_source", ["audit", "centroid"])
    def test_intermediate_without_the_bundle_leaves_mood_alone(
        self, existing_source: str
    ) -> None:
        """An intermediate that never ran through Phase 6 omits the mood keys
        entirely. Absence is not a decline — it says nothing about mood, so the
        existing bundle must survive untouched whatever produced it."""
        new = {"artist": "x", "track": "y", "genres": ["jazz"]}

        merged = _merge_with_existing(new, self._labelled(existing_source))

        assert merged["mood_tags"] == ["Sad", "Slow"]
        assert merged["mood_source"] == existing_source
        assert merged["mood_confidence"] == "high"
        assert merged["mood_distance"] == 0.05
        assert merged["genres"] == ["jazz"]


class TestEnrichmentSources:
    def test_lastfm_only(self) -> None:
        row = {"lastfm_tags": ["rock"]}
        assert _enrichment_sources(row) == ["lastfm_tags"]

    def test_multiple_sources(self) -> None:
        row = {
            "lastfm_tags": ["rock"],
            "musicbrainz_id": "abc",
            "itunes_persistent_id": "xyz",
        }
        sources = _enrichment_sources(row)
        assert "lastfm_tags" in sources
        assert "musicbrainz" in sources
        assert "itunes_xml" in sources

    def test_empty_row(self) -> None:
        assert _enrichment_sources({}) == []

    def test_empty_list_does_not_count(self) -> None:
        # lastfm_tags=[] should NOT add the source
        assert _enrichment_sources({"lastfm_tags": []}) == []


class TestUpdate:
    def _write_jsonl(self, path: Path, rows: list[dict]) -> None:
        with open(path, "w", encoding="utf-8") as fh:
            for row in rows:
                fh.write(json.dumps(row) + "\n")

    def _load_jsonl(self, path: Path) -> list[dict]:
        return [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l.strip()]

    def test_first_run_creates_tracks_jsonl(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            inp = Path(tmp) / "input.jsonl"
            out = Path(tmp) / "tracks.jsonl"
            self._write_jsonl(inp, [
                {"artist": "Portishead", "track": "Roads",
                 "artist_normalized": "portishead", "track_normalized": "roads",
                 "play_count": 47, "lastfm_tags": ["trip-hop"]},
            ])
            stats = update(input_path=inp, output_path=out)
            assert stats["total"] == 1
            assert stats["new"] == 1
            assert stats["updated"] == 0
            rows = self._load_jsonl(out)
            assert rows[0]["artist"] == "Portishead"
            assert "lastfm_tags" in rows[0]["enrichment_sources"]

    def test_second_run_preserves_curation_state(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            inp = Path(tmp) / "input.jsonl"
            out = Path(tmp) / "tracks.jsonl"
            # First run
            self._write_jsonl(inp, [
                {"artist": "Portishead", "track": "Roads",
                 "artist_normalized": "portishead", "track_normalized": "roads",
                 "play_count": 47, "lastfm_tags": ["trip-hop"]},
            ])
            update(input_path=inp, output_path=out)

            # Manually edit curation_state on disk (simulates user edit)
            rows = self._load_jsonl(out)
            rows[0]["curation_state"] = "locked"
            self._write_jsonl(out, rows)

            # Second run: same input
            stats = update(input_path=inp, output_path=out)
            assert stats["updated"] == 1
            rows = self._load_jsonl(out)
            assert rows[0]["curation_state"] == "locked"

    def test_enriched_at_preserved_when_row_unchanged(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            inp = Path(tmp) / "input.jsonl"
            out = Path(tmp) / "tracks.jsonl"
            self._write_jsonl(inp, [
                {"artist": "Portishead", "track": "Roads",
                 "artist_normalized": "portishead", "track_normalized": "roads",
                 "play_count": 47, "lastfm_tags": ["trip-hop"]},
            ])
            update(input_path=inp, output_path=out)
            # Backdate the stamp on disk to simulate a prior-day run.
            rows = self._load_jsonl(out)
            rows[0]["enriched_at"] = "2000-01-01"
            self._write_jsonl(out, rows)
            # Re-run with identical input: stamp preserved → no line churn.
            update(input_path=inp, output_path=out)
            assert self._load_jsonl(out)[0]["enriched_at"] == "2000-01-01"

    def test_enriched_at_bumped_when_row_changes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            inp = Path(tmp) / "input.jsonl"
            out = Path(tmp) / "tracks.jsonl"
            self._write_jsonl(inp, [
                {"artist": "Portishead", "track": "Roads",
                 "artist_normalized": "portishead", "track_normalized": "roads",
                 "play_count": 47, "lastfm_tags": ["trip-hop"]},
            ])
            update(input_path=inp, output_path=out)
            rows = self._load_jsonl(out)
            rows[0]["enriched_at"] = "2000-01-01"
            self._write_jsonl(out, rows)
            # Re-run with CHANGED data → stamp refreshes off the backdated value.
            self._write_jsonl(inp, [
                {"artist": "Portishead", "track": "Roads",
                 "artist_normalized": "portishead", "track_normalized": "roads",
                 "play_count": 99, "lastfm_tags": ["trip-hop"]},
            ])
            update(input_path=inp, output_path=out)
            assert self._load_jsonl(out)[0]["enriched_at"] != "2000-01-01"

    def test_duplicate_source_key_aborts_before_write(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            inp = Path(tmp) / "input.jsonl"
            out = Path(tmp) / "tracks.jsonl"
            self._write_jsonl(inp, [
                {"artist": "A", "track": "T",
                 "artist_normalized": "a", "track_normalized": "t"},
                {"artist": "A", "track": "T",
                 "artist_normalized": "a", "track_normalized": "t"},
            ])
            with pytest.raises(ValueError, match="duplicate source track key"):
                update(input_path=inp, output_path=out)
            assert not out.exists()

    def test_missing_source_key_fails_with_context(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            inp = Path(tmp) / "input.jsonl"
            out = Path(tmp) / "tracks.jsonl"
            self._write_jsonl(inp, [
                {"artist": "A", "track": "T", "artist_normalized": "a"},
            ])
            with pytest.raises(ValueError, match="source row 1 missing"):
                update(input_path=inp, output_path=out)


class TestMergeSurvivesRenormalization:
    """The merge keys on canonical_track_id first, not only the normalized name pair.

    Normalization is expected to improve, and each improvement rewrites
    artist_normalized/track_normalized. Keying the merge on those strings
    orphaned the existing row — the merge saw a brand-new track and dropped the
    human-edited fields that live only in tracks.jsonl. #27's feat-credit
    normalization did this to 183 rows, 54 of them losing curation_state.
    """

    def _write_jsonl(self, path: Path, rows: list[dict]) -> None:
        with open(path, "w", encoding="utf-8") as fh:
            for row in rows:
                fh.write(json.dumps(row) + "\n")

    def _load_jsonl(self, path: Path) -> list[dict]:
        return [
            json.loads(l)
            for l in path.read_text(encoding="utf-8").splitlines()
            if l.strip()
        ]

    def test_renormalized_row_keeps_owner_fields(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            inp = Path(tmp) / "input.jsonl"
            out = Path(tmp) / "tracks.jsonl"
            cid = "mbid:1f1c4d0b-1e99-4524-a46b-2f89a2511aea"

            self._write_jsonl(inp, [
                {"artist": "Angels & Airwaves", "track": "Heaven",
                 "canonical_track_id": cid,
                 "artist_normalized": "angels and airwaves",
                 "track_normalized": "heaven"},
            ])
            update(input_path=inp, output_path=out)

            rows = self._load_jsonl(out)
            rows[0].update(
                mood_tags=["Fast", "Moody"],
                mood_source="audit",
                curation_state="locked",
            )
            self._write_jsonl(out, rows)

            # Same recording, same canonical id — only normalization changed.
            self._write_jsonl(inp, [
                {"artist": "Angels & Airwaves", "track": "Heaven",
                 "canonical_track_id": cid,
                 "artist_normalized": "angels airwaves",
                 "track_normalized": "heaven",
                 "mood_tags": ["Fast"], "mood_source": "centroid"},
            ])
            stats = update(input_path=inp, output_path=out)

            assert stats["updated"] == 1, "re-keyed row must merge, not re-add"
            assert stats["new"] == 0
            merged = self._load_jsonl(out)
            assert len(merged) == 1
            assert merged[0]["mood_source"] == "audit"
            assert merged[0]["mood_tags"] == ["Fast", "Moody"]
            assert merged[0]["curation_state"] == "locked"
            assert merged[0]["artist_normalized"] == "angels airwaves"

    def test_promoted_identity_still_merges_by_name(self) -> None:
        """Phase 5a resolving an ISRC moves the id *computed* from a source row.

        A source row from before Phase 4e carries no canonical_track_id, so the
        merge computes one, and a freshly resolved ISRC
        makes that computed key jump from norm: to isrc:. The stored id is
        sticky (merge rule 3 keeps the existing value, and fill_defaults only
        computes when absent), so the two disagree and the name pair is what
        keeps the row from being orphaned.
        """
        with tempfile.TemporaryDirectory() as tmp:
            inp = Path(tmp) / "input.jsonl"
            out = Path(tmp) / "tracks.jsonl"
            self._write_jsonl(inp, [
                {"artist": "Portishead", "track": "Roads",
                 "artist_normalized": "portishead", "track_normalized": "roads"},
            ])
            update(input_path=inp, output_path=out)
            assert self._load_jsonl(out)[0]["canonical_track_id"] == "norm:portishead|roads"

            rows = self._load_jsonl(out)
            rows[0]["curation_state"] = "locked"
            self._write_jsonl(out, rows)

            # Same track, now carrying an ISRC — identity chain promotes the id.
            self._write_jsonl(inp, [
                {"artist": "Portishead", "track": "Roads",
                 "artist_normalized": "portishead", "track_normalized": "roads",
                 "isrc": "GBAAA0000001"},
            ])
            stats = update(input_path=inp, output_path=out)

            assert stats["updated"] == 1, "promoted id must not orphan the row"
            assert stats["new"] == 0
            merged = self._load_jsonl(out)
            assert len(merged) == 1
            # Sticky by design: a stable identity is the point of invariant 4,
            # so the row keeps the id it was first written with.
            assert merged[0]["canonical_track_id"] == "norm:portishead|roads"
            assert merged[0]["isrc"] == "GBAAA0000001"
            assert merged[0]["curation_state"] == "locked"

    def test_one_existing_row_is_claimed_only_once(self) -> None:
        """Two source rows must not both merge onto the same existing track."""
        with tempfile.TemporaryDirectory() as tmp:
            inp = Path(tmp) / "input.jsonl"
            out = Path(tmp) / "tracks.jsonl"
            self._write_jsonl(inp, [
                {"artist": "A", "track": "T", "canonical_track_id": "isrc:X",
                 "artist_normalized": "a", "track_normalized": "t"},
            ])
            update(input_path=inp, output_path=out)

            # Two distinct tracks that 5a mistakenly gave the same ISRC.
            self._write_jsonl(inp, [
                {"artist": "A", "track": "T", "isrc": "X",
                 "artist_normalized": "a", "track_normalized": "t"},
                {"artist": "B", "track": "U", "isrc": "X",
                 "artist_normalized": "b", "track_normalized": "u"},
            ])
            stats = update(input_path=inp, output_path=out)
            assert stats["total"] == 2
            assert stats["new"] == 1, "the second row must not re-claim the first"
            assert stats["updated"] == 1

    def test_legacy_row_without_canonical_id_still_merges_by_name(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            inp = Path(tmp) / "input.jsonl"
            out = Path(tmp) / "tracks.jsonl"
            row = {"artist": "Portishead", "track": "Roads",
                   "artist_normalized": "portishead", "track_normalized": "roads"}
            self._write_jsonl(inp, [row])
            update(input_path=inp, output_path=out)
            stats = update(input_path=inp, output_path=out)
            assert stats["updated"] == 1
            assert stats["new"] == 0


class TestPlaylistsAbsenceIsNotAVerdict:
    """Phase 7 is optional. When it is skipped, Phase 8 merges Phase 6's output,
    where ``playlists`` is simply absent — which says nothing about curation.
    Reading that absence as "no playlists" wiped every grouping label the
    dashboard shows out of tracks.jsonl.
    """

    def test_absent_playlists_key_preserves_existing(self) -> None:
        new = {"artist": "x", "track": "y", "mood_tags": ["Slow"]}
        existing = {"artist": "x", "track": "y", "playlists": ["night_drive"]}
        merged = _merge_with_existing(new, existing)
        assert merged["playlists"] == ["night_drive"]

    def test_present_but_empty_still_clears(self) -> None:
        """A row that *did* go through Phase 7 and matched no section clears."""
        new = {"artist": "x", "track": "y", "playlists": []}
        existing = {"artist": "x", "track": "y", "playlists": ["night_drive"]}
        merged = _merge_with_existing(new, existing)
        assert merged["playlists"] == []


class TestArtworkMerge:
    """A run that finds no cover — a lookup that failed, a match the name
    variations no longer reach — must not erase one an earlier run found. The
    URL and its provenance move as one: a mix would credit a Deezer cover to
    iTunes, or date it to a run that never fetched it."""

    _DEEZER = {
        "artwork_url": "https://cdn-images.dzcdn.net/images/cover/abc/1000x1000-000000-80-0-0.jpg",
        "artwork_source": "deezer",
        "artwork_retrieved_at": "2026-08-01",
    }
    _ITUNES = {
        "artwork_url": "https://is1-ssl.mzstatic.com/image/thumb/x/y.jpg/600x600bb.jpg",
        "artwork_source": "itunes_search",
        "artwork_retrieved_at": "2026-10-09",
    }

    def _row(self, **extra) -> dict:
        return {"artist": "x", "track": "y",
                "artist_normalized": "x", "track_normalized": "y", **extra}

    def test_fresh_null_keeps_existing_artwork(self) -> None:
        nulls = {k: None for k in self._DEEZER}
        merged = _merge_with_existing(self._row(**nulls), self._row(**self._DEEZER))
        for key, value in self._DEEZER.items():
            assert merged[key] == value

    def test_absent_artwork_keeps_existing(self) -> None:
        merged = _merge_with_existing(self._row(), self._row(**self._DEEZER))
        for key, value in self._DEEZER.items():
            assert merged[key] == value

    def test_new_artwork_replaces_url_and_provenance_together(self) -> None:
        merged = _merge_with_existing(self._row(**self._ITUNES), self._row(**self._DEEZER))
        for key, value in self._ITUNES.items():
            assert merged[key] == value

    def test_artwork_source_is_an_enrichment_source(self) -> None:
        assert "deezer" in _enrichment_sources(self._DEEZER)
        assert "itunes_search" in _enrichment_sources(self._ITUNES)

    def test_survives_a_rerun_that_found_nothing(self, tmp_path) -> None:
        inp = tmp_path / "input.jsonl"
        out = tmp_path / "tracks.jsonl"
        inp.write_text(json.dumps(self._row(play_count=1, **self._DEEZER)) + "\n",
                       encoding="utf-8")
        update(input_path=inp, output_path=out)

        inp.write_text(json.dumps(self._row(play_count=2)) + "\n", encoding="utf-8")
        update(input_path=inp, output_path=out)

        row = json.loads(out.read_text(encoding="utf-8").splitlines()[0])
        assert row["play_count"] == 2
        for key, value in self._DEEZER.items():
            assert row[key] == value

    def test_written_in_schema_order_beside_the_other_lookups(self, tmp_path) -> None:
        inp = tmp_path / "input.jsonl"
        out = tmp_path / "tracks.jsonl"
        inp.write_text(json.dumps(self._row(**self._DEEZER)) + "\n", encoding="utf-8")
        update(input_path=inp, output_path=out)
        keys = list(json.loads(out.read_text(encoding="utf-8").splitlines()[0]))
        at = keys.index("artwork_url")
        assert keys[at - 1] == "apple_music_checked_at"
        assert keys[at + 1:at + 3] == ["artwork_source", "artwork_retrieved_at"]


class TestPhase8ShrinkGuard:
    """Phase 8 iterates the *source* rows only, so an existing tracks.jsonl row
    with no counterpart is silently dropped along with everything human about
    it. Invariant 3 already refuses this for scrobbles.jsonl; tracks.jsonl holds
    the curated fields, so it has more to lose.
    """

    def _write(self, path: Path, rows: list[dict]) -> None:
        with open(path, "w", encoding="utf-8") as fh:
            for row in rows:
                fh.write(json.dumps(row) + "\n")

    def _rows(self, n: int) -> list[dict]:
        return [
            {"artist": f"Artist {i}", "track": f"Track {i}",
             "artist_normalized": f"artist {i}", "track_normalized": f"track {i}",
             "play_count": i}
            for i in range(n)
        ]

    def test_a_partial_source_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            inp, out = Path(tmp) / "in.jsonl", Path(tmp) / "tracks.jsonl"
            self._write(inp, self._rows(5))
            update(input_path=inp, output_path=out)

            # What `enrich_metadata(limit=2)` followed by update_tracks() does.
            self._write(inp, self._rows(2))
            with pytest.raises(TrackShrinkError):
                update(input_path=inp, output_path=out)

    def test_the_refusal_leaves_the_file_untouched(self) -> None:
        """A guard that raised *after* writing would be no guard at all."""
        with tempfile.TemporaryDirectory() as tmp:
            inp, out = Path(tmp) / "in.jsonl", Path(tmp) / "tracks.jsonl"
            self._write(inp, self._rows(5))
            update(input_path=inp, output_path=out)
            before = out.read_text(encoding="utf-8")

            self._write(inp, self._rows(2))
            with pytest.raises(TrackShrinkError):
                update(input_path=inp, output_path=out)
            assert out.read_text(encoding="utf-8") == before

    def test_curated_fields_survive_the_refusal(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            inp, out = Path(tmp) / "in.jsonl", Path(tmp) / "tracks.jsonl"
            self._write(inp, self._rows(5))
            update(input_path=inp, output_path=out)
            rows = [json.loads(l) for l in out.read_text().splitlines() if l.strip()]
            for row in rows:
                row["curation_state"] = "locked"
            self._write(out, rows)

            self._write(inp, self._rows(2))
            with pytest.raises(TrackShrinkError):
                update(input_path=inp, output_path=out)
            after = [json.loads(l) for l in out.read_text().splitlines() if l.strip()]
            assert len(after) == 5
            assert all(r["curation_state"] == "locked" for r in after)

    def test_allow_shrink_is_the_deliberate_escape_hatch(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            inp, out = Path(tmp) / "in.jsonl", Path(tmp) / "tracks.jsonl"
            self._write(inp, self._rows(5))
            update(input_path=inp, output_path=out)
            self._write(inp, self._rows(2))
            assert update(input_path=inp, output_path=out, allow_shrink=True)["total"] == 2

    def test_same_size_and_growth_are_unaffected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            inp, out = Path(tmp) / "in.jsonl", Path(tmp) / "tracks.jsonl"
            self._write(inp, self._rows(3))
            update(input_path=inp, output_path=out)
            assert update(input_path=inp, output_path=out)["total"] == 3
            self._write(inp, self._rows(6))
            assert update(input_path=inp, output_path=out)["total"] == 6


class TestAbsorbedRowsKeepTheirCuration:
    """#100: Phase 8 matched each source row to one existing row, so when 4e
    folded two existing rows into one, the other went unclaimed. With no new
    tracks the count fell and TrackShrinkError blocked every run; with one new
    track the count balanced and the absorbed row's curation vanished."""

    @staticmethod
    def _write(path: Path, rows: list[dict]) -> None:
        path.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")

    @staticmethod
    def _row(artist: str, track: str, **extra) -> dict:
        return {"artist": artist, "track": track,
                "artist_normalized": artist.lower(), "track_normalized": track.lower(),
                "play_count": 1, **extra}

    def _existing(self) -> list[dict]:
        # Two credits of one recording, held as separate rows before 4e merged them.
        # The survivor has a machine guess; the soon-absorbed row holds the owner's
        # Heavy Bass label and a lock.
        return [
            self._row("Chase and Status", "Blind Faith",
                      mood_tags=["Energetic"], mood_source="centroid", mood_confidence="low"),
            self._row("Chase & Status", "Blind Faith",
                      mood_tags=["Heavy Bass"], mood_source="manual", mood_confidence="high",
                      curation_state="locked"),
        ]

    def _merged_source(self) -> dict:
        # What 4e emits: one row, carrying both names as aliases. No mood bundle,
        # as from a run that skipped Phase 6.
        return self._row("Chase and Status", "Blind Faith",
                         identity_aliases=[["chase and status", "blind faith"],
                                           ["chase & status", "blind faith"]])

    def test_merging_two_existing_rows_with_no_new_tracks_succeeds(self, tmp_path) -> None:
        inp, out = tmp_path / "in.jsonl", tmp_path / "tracks.jsonl"
        self._write(out, self._existing())
        self._write(inp, [self._merged_source()])

        stats = update(input_path=inp, output_path=out)

        assert stats["total"] == 1
        assert stats["absorbed"] == 1
        (row,) = [json.loads(l) for l in out.read_text(encoding="utf-8").splitlines()]
        assert row["curation_state"] == "locked"
        assert row["mood_source"] == "manual"
        assert row["mood_tags"] == ["Heavy Bass"]

    def test_absorbed_curation_survives_when_a_new_track_balances_the_count(self, tmp_path) -> None:
        inp, out = tmp_path / "in.jsonl", tmp_path / "tracks.jsonl"
        self._write(out, self._existing())
        self._write(inp, [self._merged_source(), self._row("Burial", "Archangel")])

        stats = update(input_path=inp, output_path=out)

        rows = {r["track"]: r for r in (json.loads(l) for l in out.read_text(encoding="utf-8").splitlines())}
        assert stats["total"] == 2 and stats["new"] == 1
        assert rows["Blind Faith"]["curation_state"] == "locked"
        assert rows["Blind Faith"]["mood_tags"] == ["Heavy Bass"]

    def test_an_alias_never_steals_a_row_that_is_still_its_own_track(self, tmp_path) -> None:
        """A source row whose aliases name another *source* row's track must not
        claim that existing row out from under its direct match."""
        inp, out = tmp_path / "in.jsonl", tmp_path / "tracks.jsonl"
        existing = self._existing()
        self._write(out, existing)
        stray = self._row("Chase and Status", "Blind Faith",
                          identity_aliases=[["chase & status", "blind faith"]])
        self._write(inp, [stray, self._row("Chase & Status", "Blind Faith")])

        update(input_path=inp, output_path=out)

        rows = {r["artist"]: r for r in (json.loads(l) for l in out.read_text(encoding="utf-8").splitlines())}
        assert rows["Chase & Status"]["curation_state"] == "locked"
        assert rows["Chase and Status"].get("curation_state") is None

    def test_dropping_a_curated_row_is_refused_even_when_the_count_balances(self, tmp_path) -> None:
        inp, out = tmp_path / "in.jsonl", tmp_path / "tracks.jsonl"
        self._write(out, self._existing())
        before = out.read_text(encoding="utf-8")
        # The curated row is simply missing (no alias), and a new track hides it.
        self._write(inp, [self._row("Chase and Status", "Blind Faith"), self._row("Burial", "Archangel")])

        with pytest.raises(TrackShrinkError, match="carrying curation"):
            update(input_path=inp, output_path=out)
        assert out.read_text(encoding="utf-8") == before

    def test_allow_shrink_still_overrides_the_curation_guard(self, tmp_path) -> None:
        inp, out = tmp_path / "in.jsonl", tmp_path / "tracks.jsonl"
        self._write(out, self._existing())
        self._write(inp, [self._row("Chase and Status", "Blind Faith"), self._row("Burial", "Archangel")])
        assert update(input_path=inp, output_path=out, allow_shrink=True)["total"] == 2
