# Re-categorizing mood, genre and feel — problem statement and proposal

**Status:** proposal for adversarial review. Nothing here has been built yet.
**Written:** 2026-12-03. Every number below was measured that day against the
committed `tracks.jsonl` (3,202 tracks) and `scrobbles.jsonl` (17,462 plays).
They are a snapshot; they will drift as the library grows.

---

## 0. For the reviewer

You are asked to judge this proposal adversarially. Specifically:

1. **Are the findings in §3–4 real?** Each states how it was measured. Look for
   wrong denominators, confounds, or conclusions the numbers don't support.
2. **Does the diagnosis in §5 follow from the findings,** or is there a simpler
   or different root cause?
3. **Will the proposal in §6 actually produce labels that are more accurate *and*
   feel more accurate to the owner?** Where will it fail?
4. **Is the execution plan in §7 feasible under the stated constraints** (no API
   access; all labelling done inside Claude Code sessions; state kept in local
   files)? What will go wrong in practice?
5. **Is the evaluation in §8 honest?** In particular: the labeller and the
   proposal's author are both Claude. Does the plan really prevent Claude from
   grading its own work?

§10 lists the weaknesses the author already knows about. Treat it as a starting
point, not the full list.

---

## 1. Context

**The product.** *Listening Atlas* is a personal dashboard over one person's
Last.fm scrobble history: a React front end over a FastAPI layer, fed by an
enrichment pipeline that annotates each track. Genre, mood and "vibe" are central
to the charts and to the stories the dashboard tells about how the owner's
listening has changed over time.

**History that matters here.** The project began as a music-discovery and
playlist-building tool. Earlier models (around the Claude 4.6 generation) gave
shallow or wrong song suggestions, so the owner enriched the metadata to give the
AI more to work with. That era produced the current labels:

- spreadsheets of hundreds of songs the owner ranked and categorized by hand;
- the owner signing off on, or correcting, Claude's decisions;
- a 14-mood vocabulary designed as **playlist buckets**.

The playlist goal has since been dropped. The project is now the dashboard, and
the owner wants mood, genre and feel to be categorized **so that the graphs and
stories are accurate and feel accurate**.

**Constraints on any solution:**
- No Anthropic API access. Any LLM labelling runs inside interactive Claude Code
  sessions; results must be saved to local, version-controlled files.
- The owner's time is limited, but they will label and review when it pays off.
- Project invariants: JSONL files are the source of truth (no database); human
  judgement lives in hand-edited files that the pipeline never writes; every
  record carries per-field provenance (`source`, `retrieved_at`,
  `pipeline_phase`, `confidence`).

**How the dashboard uses the tags.** Shares are play-weighted. Each play counts
1.0, **split evenly across the track's tags** (`app/metrics.py: tag_mass`). A
track tagged `[Hip-Hop, Pop, R&B, Experimental]` gives 0.25 of each play to each
of the four. The same rule applies to `mood_tags`. The front end also counts tags
per time slice for the trend charts.

---

## 2. The current system, tag by tag

### 2.1 Genre (`genres`: a list drawn from 10 canonical labels)

The labels: Hip-Hop / Rap, R&B / Soul, Electronic, Indie / Alternative, Rock,
Pop, Jazz, Country / Folk, Metal, Experimental.

| Step | Source | Granularity | Coverage |
|---|---|---|---|
| Phase A | iTunes library XML `itunes_genre` | track | 125 tracks |
| Phase 4b | Discogs `database/search` → `style` of the first result that has styles | **release (album)** | 2,214 tracks |
| Phase 4 | Last.fm `track.getInfo` top tags (`lastfm_tags`), noise-filtered | track (crowd-sourced folksonomy) | 1,038 tracks |
| Phase 4c | `derive_genres`: every source run through a hand-written `GENRE_TAG_MAP` (~200 keys); results **unioned** | — | — |
| Phase 4d | Only for tracks still empty: Last.fm `artist.getTopTags` (up to 12 tags), then MusicBrainz artist genres, then copying from another track by the same artist | **artist** | 807 tracks |

`GENRE_TAG_MAP` maps one tag to **one or more** canonical genres: `pop rap` →
[Hip-Hop, Pop]; `jazz rap` → [Hip-Hop, Jazz]; `disco` → [Electronic, R&B];
`indie rock` → [Indie, Rock]. The order of the list follows the order of the
sources and carries no meaning; nothing marks a "main" genre.

Genres per track: 0 → 55, 1 → 865, 2 → 1,064, 3 → 736, 4 → 357, 5 → 108,
6 → 17.

### 2.2 Mood (`mood_tags`: a list drawn from 14 labels)

The labels: Fast, Moody, Slow, Heavy Bass, Dance, Sad, Groove, Heartbreak, Dark,
Love, Hype, Uplifting, Happy, Sunny.

The vocabulary mixes several different kinds of thing:

| Kind | Labels |
|---|---|
| tempo | Fast, Slow |
| sound texture | Heavy Bass, Groove |
| energy / function | Dance, Hype |
| emotional tone | Happy, Sunny, Uplifting, Sad, Dark, Moody |
| lyrical theme | Love, Heartbreak |

| `mood_source` | Tracks | Share of plays | How it is produced |
|---|---|---|---|
| `audit` | 1,058 | 56.5% | Owner's hand labels from spreadsheets (see §3.1 — two files that disagree) |
| `claude_batch` | 1,517 | 29.4% | Claude labelled tracks the classifier couldn't (2026-08-25, 1,220 verdicts, plus an earlier 501). Input: audio features, Last.fm tags, Discogs styles, iTunes genre, year. |
| `centroid` | 343 | 6.0% | Phase 6: nearest-centroid on 9 Spotify-style audio features, gated by an allowlist derived from cross-validated precision ≥ 0.45 |
| `manual` | 208 | 5.1% | Owner's Heavy Bass review (`docs/bass_review_2026-06-05.csv`), layered on last; the whole row is promoted to `manual` |
| none | 76 | 3.0% | Unlabelable (skits, noise tracks, no data) |

Trust order when sources conflict: manual > audit > claude_batch > centroid >
inherited > none.

### 2.3 Audio features (`audio_features`)

Danceability, energy, valence, speechiness, acousticness, instrumentalness,
liveness, tempo and loudness, from Exportify (2,235 tracks) or ReccoBeats (727);
240 tracks have none. None of them describes bass.

---

## 3. Findings: mood

### 3.1 The owner's "ground truth" contradicts itself

Two files claim to be the owner's labels:

- **`mood_audit.csv`**: committed, 377 rows, the file Phase 6 trains on.
- **`inputs/existing_audit.csv`**: gitignored and not committed, 1,324 rows. Most
  of the library's `audit` rows came from it (936 of 1,058 match it; 283 match
  the committed file).

On the 193 tracks the two files share, **they agree on 5.**

`mood_audit.csv` has the shape of playlist membership turned into fixed label
pairs. In the 268 rows used for training, Happy always appears with Sunny (98 of
98), Dark with Moody (51 of 51), and Heavy Bass with Hype (27 of 27). The file
contains no Fast, Slow, Groove or Uplifting labels at all. It effectively has
about 7 categories, not 14.

In `existing_audit.csv`, **10.5% of the owner-labelled rows are tagged both Fast
and Slow.** This could be an inconsistency, or Fast and Slow may have meant
different things in different labelling sessions (tempo vs. feel). Either way the
definitions are unstable.

*Method:* artist and track names normalized with the pipeline's own
`normalize_artist` / `normalize_track`; label sets compared as sets.

### 3.2 The audio-feature classifier performs at about chance, and its quality gate measures a different model

- **What runs:** Phase 6 trains on `mood_audit.csv` ∩ tracks that have features
  — 268 rows. With no Fast labels there is no Fast centroid, so in practice the
  centroid emits only Moody (on 76% of its 343 tracks) and Dance (34%).
- **What gets checked:** the allowlist comes from `mood_eval.json`, built
  2026-08-16 from 838 *different* rows (tracks marked `mood_source: audit` in
  `tracks.jsonl`). The gate is measuring a different classifier from the one
  that runs.
- **Re-measured (5-fold cross-validation, the project's own code) on the 268
  rows the pipeline trains on:** Moody precision 0.28 against a base rate of
  0.19; Dance 0.37 against 0.12. Neither clears the 0.45 bar.
- **Re-measured on the evaluation set as it is today (1,050 rows):** Fast 0.58
  (base 0.35), Dance 0.41 (0.21), Moody 0.44 (0.40), Heavy Bass 0.22 (0.21),
  Slow 0.20 (0.27 — worse than chance).
- **The gate ignores how common each mood is.** Moody at 0.44 precision appears
  on 40% of tracks anyway, so it is barely better than guessing.

*Caveat for the reviewer:* precision here is scored against the audit labels,
which come from playlist membership. A track missing a label is not a confirmed
"no". So measured precision is a lower bound, and the *relative* comparison with
the base rate is the meaningful part.

### 3.3 Claude-batch labels were never checked against the owner

- 1,379 of 1,517 (91%) got **exactly 3 moods**. The batch instructions asked for
  three. The owner's own labels range from 1 to 7 (mean 2.42 against Claude's
  2.94 on comparable artists).
- **Comparison on the same artists.** For 65 artists with at least 2
  owner-labelled and at least 2 Claude-labelled tracks, the share of tracks
  carrying each mood, as Claude's rate divided by the owner's:

  | Over-applied by Claude | Under-applied by Claude |
  |---|---|
  | Groove 3.2× | Sunny 0.3× |
  | Uplifting 2.5× | Happy 0.5× |
  | Hype 1.9× | Dance 0.6× |
  | Dark 1.6× | Heartbreak 0.6× |
  | Moody 1.4× | Love 0.7× |

  Claude reads the library as darker and less warm than the owner does.
  *Confound:* same artists, different tracks. The owner may have hand-labelled
  the sunnier songs.
- **The one direct test is favourable.** The owner's Heavy Bass review overlaps
  195 Claude verdicts. On rows the owner kept or removed, Claude's "Heavy Bass"
  was right 90% of the time (76 of 84), but it found only 55% of the owner's
  keeps (76 of 138).

### 3.4 Provenance is overwritten

The bass overlay promotes the whole row to `manual`, the top trust rank. On 103
of the 208 manual rows, the *other* moods came from Claude, the centroid or the
audit, and now nothing can override them.

### 3.5 The labels can't be regenerated from Phase 6

The last Phase 6 run (2026-10-22) produced centroid 578, audit 289, Claude 375,
unlabelled 1,960. The library shows audit 1,058, Claude 1,517, centroid 343 only
because Phase 8's merge keeps older, higher-ranked labels. The Claude results
file Phase 6 reads holds only the 501 verdicts from 2026-08-16; the 1,220 from
2026-08-25 were never replayed into it.

### 3.6 What the dashboard shows today (share of tagged plays)

Moody 19.0, Heavy Bass 11.7, Fast 10.4, Dance 9.5, Slow 6.8, Groove 6.8,
Happy 6.5, Sunny 6.5, Love 6.3, Dark 6.0, Heartbreak 3.1, Hype 3.0,
Uplifting 2.8, Sad 1.4.

---

## 4. Findings: genre

### 4.1 One tag mapping to several genres inflates everything

The table shows, for each tag, how many tracks get a genre **only** because of
that tag (no other evidence for it):

| Tag → genre | Tracks |
|---|---|
| `pop rap` → Pop | 312 |
| `experimental` → Experimental | 183 |
| `contemporary r&b` → R&B | 117 |
| `jazzy hip-hop` → Jazz | 87 |
| `jazz rap` → Jazz | 55 |

Of the 1,267 Hip-Hop tracks, 462 are also tagged Pop, 324 R&B, 261 Electronic,
164 Experimental, 163 Jazz, 146 Indie and 131 Rock.

| Genre | Dashboard share (split) | Share of plays where present |
|---|---|---|
| Hip-Hop / Rap | 26.4% | 45.4% |
| Rock | 16.5% | 42.0% |
| Indie / Alternative | 15.8% | 43.8% |
| Pop | 13.5% | 41.4% |
| Electronic | 10.8% | 28.5% |
| R&B / Soul | 7.6% | 19.7% |
| Experimental | 3.2% | 10.4% |
| Jazz | 2.7% | 6.8% |
| Country / Folk | 2.0% | 4.8% |
| Metal | 1.4% | 2.9% |

Four genres each sit on more than 40% of plays, and the dominant genre is
understated by the even split.

### 4.2 The main source is album-level

69% of tracks get their genre from Discogs styles for the *album*, so every track
on an album is identical. Every track on Kanye West's *Yeezus* is
`[Experimental, Hip-Hop, Pop, Electronic]`. Every track on Mac Miller's
*Swimming* is `[Hip-Hop, Jazz, Electronic, R&B]`, because the album carries
"Jazzy Hip-Hop", "Disco" and "Trap".

### 4.3 Discogs matching problems

- Discogs' top-level `genre` field (Hip Hop, Rock, Funk / Soul, …) is present in
  1,230 cached responses but discarded; only `style` is kept.
- When the top search result has no styles, the extractor takes the next result:
  103 times. In 27 of those the chosen release title doesn't match the album or
  track searched for (live albums, bootlegs, a different EP).

### 4.4 Artist-level backfill

807 tracks (25%) inherit up to 12 of the artist's Last.fm tags. A Gorillaz track
with no data of its own ends up with 6 genres.

### 4.5 What works

- 98% of tracks have at least one genre.
- Hip-Hop as a family is identified reliably.
- Where Discogs and Last.fm both cover a track, they share at least one genre
  97% of the time (787 of 809). That is a weak positive: with 4-genre lists,
  sharing one is easy.

---

## 5. Diagnosis

1. **The labels answer the wrong question.** They were built to answer "could
   this go in playlist X?", where saying yes to many buckets is cheap and
   harmless. The dashboard asks "what is this, mostly?", and its answers must add
   up to a coherent whole. Multi-label membership with no primary label turns
   play shares into a measure of how many labels a track has, not of what was
   listened to.
2. **The mood vocabulary mixes axes.** Tempo, texture, energy, emotional tone and
   lyrical theme sit in one flat list. Labellers (human and model) then disagree
   on what a label means: Fast and Slow on the same track; Moody and Dark that
   can't be told apart.
3. **Rules that merge everything treat all evidence as equal.** The genre map
   unions every signal from three granularities (track, album, artist); nothing
   weighs which signal is right for *this* track.
4. **There is no trustworthy yardstick.** Both owner label files are
   playlist-derived and disagree with each other, so nothing (centroid or Claude)
   has been measured against a stable target.

Model quality is **not** the main problem. The one direct check (Heavy Bass) has
Claude at 90% precision.

---

## 6. Proposal

### 6.1 Split "feel" into layers, each from the source that's good at it

| Layer | Fields | Source | Rationale |
|---|---|---|---|
| **Sound** | `energy_band`, `tempo_band`, plus `valence`, `danceability`, `acousticness` kept as numbers | Computed from `audio_features`; no labelling | Measured properties should be measured. Fast/Slow become a function of tempo and energy, not a judgement, so they can't contradict. |
| **Genre** | `genre_primary` (exactly one), `genre_sub` (0–3, finer-grained) | Claude, deciding per track from an evidence packet (§7.2); owner overrides win | One primary per track makes shares add up to 100% honestly. The subgenres carry the detail. |
| **Mood** | `mood_primary` (exactly one), `mood_secondary` (0–2) | Claude with the owner's written definitions and examples; owner overrides win | One dominant feel per track; the secondaries capture nuance without spreading every play across many labels. **Conditional — see §6.4.** |
| **Theme** | `themes` (0–3: love, heartbreak, flex, party, introspection, struggle, storytelling, …) | Claude's knowledge of the song, only when it actually recognises the track | Lyrical theme is not a mood. "Love" and "Heartbreak" move here. |
| **Texture** | `texture` (e.g. Heavy Bass) | The owner's bass review (kept); Claude fills the rest (90% precision on Heavy Bass so far) | Bass is not in the audio features, so it must be judged. |
| **Provenance** | `label_source` (claude_code / owner / owner_override), `label_familiarity` (known / inferred), `confidence`, `rationale` (one line, citing evidence), `rubric_version`, `labelled_at` | — | Lets the dashboard show confidence, and lets a later rubric version re-run only what changed. |

All of these are **additive** fields. The old `genres` and `mood_tags` stay
untouched until the switch-over (§7.6).

### 6.2 Strawman taxonomies (the owner edits these first)

**Primary genre.** Built from where the listening actually is: more detail where
plays concentrate, coarser where they don't. Hip-Hop covers 45% of plays, so it
splits.

- Hip-Hop — mainstream / pop rap
- Hip-Hop — trap / Southern
- Hip-Hop — alternative / conscious / jazz rap
- Hip-Hop — underground / experimental (Memphis, phonk, horrorcore)
- R&B / Soul
- Pop
- Electronic / Dance
- Indie / Alternative
- Rock / Punk / Emo
- Metal / Hardcore
- Folk / Country / Singer-songwriter
- Jazz / Other

The final list must come from the library's actual subgenre counts and the
owner's sense of their own taste. These names are placeholders to argue with.

**Primary mood.** About 10, arranged on energy × brightness (valence) so that
each one means one thing:

| Mood | Meaning |
|---|---|
| Euphoric | high energy, bright, celebratory |
| Hype | high energy, aggressive or adrenalized |
| Feel-good | mid energy, bright, carefree (absorbs Happy and Sunny) |
| Groovy | rhythm-led, smooth, laid-back |
| Romantic | warm, intimate |
| Chill | low energy, calm, mellow |
| Dreamy | hazy, atmospheric, floating |
| Melancholy | sad, wistful, reflective |
| Angsty | loud, emotional catharsis |
| Dark | brooding, menacing, tense |

Each mood gets a one-paragraph definition plus 3–5 anchor tracks from the
owner's own library, chosen by the owner.

### 6.3 What "feels correct" means, operationally

1. **Agreement:** on a blind held-out set, Claude's primary genre and mood match
   the owner's (thresholds in §8).
2. **Plausibility of the totals:** the owner looks at all-time and per-year
   shares under the new labels and finds nothing that jars ("I was not 30%
   Rock in 2022").
3. **Spot checks:** the owner's 50 most-played tracks read correctly at a glance.

### 6.4 Owner's condition on primary mood

The owner wants to **see how a single primary mood changes the dashboard before
committing to it.** A genre preview shows why that matters. Taking Discogs'
first top-level genre as a stand-in primary genre (69% of plays covered):

| Genre | Today (split) | One primary per track (Discogs) |
|---|---|---|
| Hip-Hop / Rap | 26.4% | 34.4% |
| Rock (incl. Indie / Alt) | 32.3% | 33.2% |
| Electronic | 10.8% | 27.6% |
| Pop | 13.5% | 1.9% |
| R&B / Soul | 7.6% | 1.5% |

**Lesson:** choosing a primary is not neutral. A single-source rule swings the
story as far the other way as today's union does: Pop disappears, Electronic
nearly triples, and Discogs files indie under Rock. The primary has to be
*decided per track from all the evidence* and *validated against the owner*.
That is why §7 puts a pilot with before/after charts ahead of any full run.

---

## 7. Execution plan (no API; Claude Code plus local files)

### 7.1 Files

```
docs/labels/
  rubric_v1.md                    # taxonomies, definitions, anchor tracks, decision rules (owner-approved)
  gold/gold_set.csv               # tracks chosen for the gold set (ids only)
  gold/owner_labels_dev.csv       # owner's blind labels, development half
  gold/owner_labels_test.csv      # owner's blind labels, test half (Claude must not read this until scoring)
  gold/owner_relabel.csv          # owner re-labels 30 tracks a week later (owner's self-consistency)
  packets/chunk_NNN.jsonl         # evidence packets, generated by script, about 50 tracks each
  verdicts/chunk_NNN.jsonl        # Claude Code output, one line per track, schema-validated
  overrides.jsonl                 # owner corrections — human-edited, never written by the pipeline
  progress.json                   # which chunks are done, at which rubric_version
scripts/
  build_label_packets.py          # tracks.jsonl → packets
  validate_verdicts.py            # schema, vocabulary, one-primary rule
  score_labels.py                 # verdicts vs owner labels → per-field agreement and confusion
  build_review_queue.py           # play-weighted, low-confidence-first queue for the owner
pipeline/apply_labels.py          # new phase: verdicts + overrides → new fields on tracks
```

### 7.2 Evidence packet (per track, generated by a script, no network)

Artist, track, album and year; audio features plus the computed sound bands;
Discogs top-level genres and styles (marked *album-level*); Last.fm track tags
with counts; Last.fm artist tags (marked *artist-level*); MusicBrainz genres;
iTunes genre; and the primary labels already decided for that artist's other
tracks (to keep an artist consistent). Old `mood_tags` and their source are
included **only as weak evidence, clearly marked**, never as the answer.

### 7.3 Labelling inside Claude Code

- One chunk (about 50 tracks) per pass. Claude reads `rubric_vN.md` and one
  packet, then writes one verdict line per track: the fields of §6.1 plus a
  one-line rationale citing evidence. Claude must set
  `label_familiarity: inferred` and lower its confidence when it doesn't
  recognise the song, rather than invent a theme.
- `validate_verdicts.py` rejects invalid output, and the chunk is redone.
- About 3,200 tracks means about 64 chunks across several sessions;
  `progress.json` makes the work resumable and auditable.
- **Non-determinism:** a later session re-labels 5% of chunks blind, and
  agreement with the first pass is reported as Claude's own consistency.

### 7.4 Gold set and evaluation

1. The owner approves `rubric_v1.md`.
2. About 150 gold tracks, stratified by play-count band, current genre family and
   decade. The owner labels them blind in a spreadsheet (the format they already
   use), split into a development half and a test half.
3. Claude labels the development half; `score_labels.py` reports agreement and
   confusion. Claude may revise the rubric (to v2, v3, …) **only against the
   development half.**
4. Once the rubric is frozen, Claude labels the test half **once**, and the
   score is reported as is.
5. The owner re-labels 30 tracks a week later, which gives the human
   self-consistency ceiling.

### 7.5 Pilot (answers the owner's condition in §6.4)

Before the full run, label the 353 most-played tracks (50% of plays). Then
render the dashboard's genre and mood charts **old vs. new, side by side** for
all-time and three sample years. The owner decides go / no-go, including whether
to keep primary mood or go back to multi-label.

### 7.6 Full run, review, switch-over

- **Label the rest of the library.** Tracks played once (1,303) are labelled but
  never queued for review.
- **Owner review queue**, ordered by plays × (1 − confidence). Reviewing about
  350 tracks covers roughly half of all plays. Corrections go to
  `overrides.jsonl` and always win.
- **The new phase** (`apply_labels`) is added to `pipeline_manifest.yaml` after
  Phase 7.
- **The dashboard switches to:**
  - shares by primary genre and mood (adding to 100%);
  - subgenres and secondary moods as drill-down;
  - an energy × brightness map of listening;
  - coverage and confidence shown next to each chart.
- **Retire:** the centroid classifier; the genre map as decider (it stays as
  evidence); and the old `mood_tags` / `genres` as dashboard inputs, kept in the
  data for one release so the change can be undone.

---

## 8. Acceptance criteria (proposed; the reviewer should challenge them)

| Measure | Bar |
|---|---|
| Primary genre (top family) agreement, test half | ≥ 85% |
| Primary genre (full list incl. Hip-Hop splits) | ≥ 70% |
| Primary mood agreement, test half | within 10 points of the owner's own self-consistency |
| Secondary mood | overlap reported, no bar (expected noisy) |
| Claude's self-consistency between sessions | primary genre ≥ 90%, primary mood ≥ 75% |
| Pilot | owner finds no chart that jars; top 50 tracks read correctly |
| Coverage | ≥ 97% of plays with a primary genre and mood (abstentions allowed and counted) |

If primary mood misses its bar, the fallback is to keep the sound and genre
layers and present mood as the energy × brightness map only.

---

## 9. Decisions so far

- **Owner approved:** layered approach; one primary genre with subgenres;
  redesigning the mood vocabulary from a draft; splitting Hip-Hop.
- **Owner conditional:** primary mood, pending the pilot in §7.5.
- **Constraint:** no API; Claude Code sessions plus local files only.

---

## 10. Known weaknesses (author's own list)

1. **Self-grading.** Claude writes the rubric, labels the tracks and runs the
   scoring scripts. The mitigations — blind owner labels, a frozen test half, and
   deterministic scoring scripts — depend on discipline within the Claude Code
   session (not opening the test file early). A file-system check is not a real
   guarantee.
2. **Sample size.** 75 test tracks give wide confidence intervals: ±10 points at
   70% agreement. Per-mood conclusions on that sample are not reliable.
3. **Album- and artist-level evidence can still dominate** if most tracks have
   nothing at track level (about two-thirds have no Last.fm track tags). Claude
   may default to the album label, recreating §4.2 in a quieter form.
4. **Claude's familiarity with obscure tracks is uneven,** so theme and mood for
   deep cuts lean on metadata. The `label_familiarity` field discloses this but
   doesn't fix it.
5. **Primary labels lose real ambiguity.** Some songs are genuinely two things.
   Forcing one primary may feel wrong on exactly the tracks the owner cares
   about most.
6. **Mood is personal and unstable.** The owner's own labels contradict each
   other, so their self-consistency may be low. A low ceiling makes any
   agreement number hard to interpret.
7. **Cost in owner time:** about 150 gold labels + 30 re-labels + about 350
   reviews, plus the rubric. If the owner can't spend this, the plan degrades
   into an unvalidated LLM relabel — the same failure as the 2026-08 Claude batch.
8. **Sessions drift.** Over about 64 chunks across many sessions, how Claude
   reads the rubric may shift. The 5% re-label check detects this but doesn't
   prevent it.
9. **The genre preview in §6.4 uses Discogs as a stand-in;** it illustrates the
   sensitivity, not the proposal's actual output.
10. **The audio features themselves are unverified** (two vendors, Spotify-style
    estimates). The "Sound" layer inherits whatever error they carry.
