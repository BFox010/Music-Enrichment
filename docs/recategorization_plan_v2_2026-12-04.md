# Re-categorizing mood, genre and feel — plan (v2, final draft)

**Status:** final draft; §10 answers pending. Stage 0 is merged (#183–#187) and applied to the
data by #190 (open); Stage 1 is in progress.
**Supersedes:** `recategorization_proposal_2026-12-03.md` (v1), after two
adversarial reviews: GPT-6.2 Astra (medium) and Claude Fable 5.2. How each review
point was handled is in Appendix A.
**Pinned data:** every number in this document was measured on `main` at commit
**`fe98b8b`** (3,831 tracks, 17,173 plays, all of which join to a track). v1's
numbers came from an uncommitted working copy and could not be reproduced; they
are void. Re-measure from a newer commit before acting on any threshold.
**Revised 2026-12-04 by Appendix C** (published research on music perception,
fact-checked source by source): §4.1, §4.3, §5, §6.1, §6.3 and §6.4 now carry
those changes.
**Revised 2026-12-07 by Appendix D** (where the original playlists came from):
§2.2, §2.4, §4.1, §4.3, §6.4, C.3 and §10. Q1 is settled by the record; Q2,
Q5–Q7 carry proposed answers awaiting the owner's yes. Q8 was answered by the
owner on 2026-12-07, against the proposal.
**Re-checked 2026-12-07** after those revisions (Claude, plus GPT-6.2 Astra on
medium; each claim re-measured before acceptance): nothing ships unless it
beats today's labels (§6.4); the test sample now covers every play band and
year; the `double_time` precision bar is defined correctly; model stamps must
match the model that passed the gate; stale numbers corrected.

---

## 1. Goal

Mood, genre and feel labels that make the dashboard's charts **accurate and
feel accurate** to the owner, across all years, without the owner labelling the
whole library by hand.

"Accurate" is measured three ways (detail in §6):

1. **Per track:** agreement with the owner's blind labels on a held-out test set.
2. **Per chart:** play-weighted share error, overall and per period. This is what
   the dashboard actually shows.
3. **Felt:** blind preference. The owner sees old and new labels for the same
   track, without knowing which is which, and picks the better one. Separately,
   the owner judges the old and new charts.

Constraint: no API access. Labelling runs inside Claude Code sessions; every
input and output is a local, version-controlled file. (Exception if a lyrics
source is added: lyrics are copyrighted, so they would live only in the
gitignored cache, with a hash in the packet.)

---

## 2. What is wrong today (corrected findings)

### 2.1 The labels come from different labellers in different years — the core problem

Share of each year's plays, by who labelled the track's mood:

| Year | Plays | Owner (`audit`) | Claude batch | Centroid | Bass overlay | None |
|---|---|---|---|---|---|---|
| 2020 | 1,152 | 45% | 35% | 9% | 10% | 1% |
| 2021 | 1,566 | 46% | 37% | 9% | 7% | 2% |
| 2022 | 1,013 | 58% | 31% | 4% | 5% | 1% |
| 2023 | 1,883 | 59% | 32% | 5% | 5% | 0% |
| 2024 | 746 | 60% | 33% | 4% | 3% | 0% |
| 2025 | 4,656 | 64% | 26% | 6% | 4% | 0% |
| 2026 | 6,114 | 47% | 26% | 7% | 5% | **15%** |

The sources label differently. Claude gave exactly 3 moods to 1,378 of 1,516
tracks; the owner's labels range from 1 to 7. So **the mood-over-time charts
partly chart who labelled each year's tracks**, not how the listening changed.

Genre has the same problem. The share of plays whose genre came from
artist-level backfill rises from 10% (2020) to 29% (2026), while Discogs (album
level) coverage falls from 88% to 67%.

This is the strongest argument for the plan's core move: **one labeller, one
rubric, the whole library.**

### 2.2 The owner's mood labels are playlist memberships

Both owner label files were converted from the owner's original mood playlists
(`scripts/archive/flatten_audit.py`):

- the legacy file came from 14 playlists ("Fastlist", "Slowlist"…);
- the committed `mood_audit.csv` came from 7 playlists, with fixed label pairs
  (Happy always with Sunny, Dark always with Moody, Heavy Bass with Hype on all
  but one row). It has no Slow, Groove or Uplifting, and one Fast row (an explicit
  owner correction).

Membership answers "could this go in that playlist?", not "what is this,
mostly?". A missing label is not a "no".

**Fast + Slow is probably a real perception, not an inconsistency.** 111 of the
1,065 owner-labelled tracks carry both. Their detected tempo:

| Owner labels | n | Tempo p10 / median / p90 | At ≥ 140 BPM |
|---|---|---|---|
| Fast only | 259 | 110 / 152 / 172 | 85% |
| Slow only | 169 | 75 / 95 / 106 | 1% |
| Fast and Slow | 111 | 76 / 166 / 188 | 73% |
| Neither | 514 | 95 / 122 / 153 | 15% |

Most "both" tracks are detected at double time: fast hi-hats over a half-time
feel. 29% of Hip-Hop tracks with features sit at ≥ 140 BPM, so this is common,
not an edge case.

*But the owner's own record reads it differently (Appendix D).* The April 2026
taste profile described this pairing as "fast tempo / slow emotional weight
(post-hardcore, dark trap)": slow in feeling, not a half-time beat. So these
rows are evidence for the mood grid at least as much as for `double_time`, and
they are no longer the `double_time` test set (§6.4). Proposed answer to Q2.

### 2.3 Genre: false labels dilute true ones

The dashboard splits each play evenly across a track's genres, so shares already
add to 100%. The problem is precision: a wrong extra genre takes part of every
play.

- `pop rap` maps to both Hip-Hop and Pop, so a Discogs "Pop Rap" album style
  hands 25–50% of a rap track's plays to Pop. The same happens with `jazz rap` →
  Jazz and `disco` → Electronic + R&B.
- Four genres each appear on more than 40% of plays.

| Genre | Dashboard share (split) | Share of plays where present |
|---|---|---|
| Hip-Hop / Rap | 23.5% | 42.4% |
| Rock | 17.1% | 43.5% |
| Indie / Alternative | 16.1% | 44.9% |
| Pop | 14.2% | 43.2% |
| Electronic | 11.4% | 30.2% |
| R&B / Soul | 7.9% | 20.9% |

**Evidence is mostly not track-level.** 68% of tracks have no track-level genre
evidence: no iTunes genre and no Last.fm tags fetched for the track itself.
`lastfm_tags_source` is `album` on 1,671 tracks, `artist` on 848 and `track` on
only 1,162.

**Album labels are copied to every track,** but not uniformly: per Fable's
count, 54% of multi-track albums have identical genre lists across their tracks.

### 2.4 The audio features are strong; the classifier built on them is not

The Phase 6 centroid trains on 268 rows of `mood_audit.csv`, is gated by a stale
report built from 838 different rows, and emits almost only Moody and Dance.

The features themselves carry real signal against the owner's labels.
Single-feature AUC on owner-labelled tracks (0.5 = chance, 1.0 = perfect):

| Owner label | Feature | AUC | Labelled tracks |
|---|---|---|---|
| Fast-only vs Slow-only | tempo | 0.93 | 259 vs 169 |
| Dance | danceability | 0.89 | 220 |
| Sad | valence (low) | 0.89 | 57 |
| Uplifting | valence | 0.88 | 68 |
| Hype | energy | 0.86 | 96 |
| Groove | danceability | 0.86 | 125 |
| Dark | valence (low) | 0.82 | 147 |
| Happy / Sunny | valence | 0.69 | 159 / 143 |
| Love / Heartbreak | valence | 0.65 | 130 / 103 |
| Moody | valence (low) | 0.60 | 417 |
| Heavy Bass | energy | 0.57 | 220 |

The features predict energy and brightness well, and themes (Love, Heartbreak)
and bass poorly, as expected. They are **not circular** (Q1, Appendix D): no
original playlist shows a sort cutoff, and 136 tracks sat in both Fast and
Slow. The exception is **Dance** (0.89): the old Dancelist looks
danceability-driven, and most of the 220 Dance rows here descend from it, so
treat that row as circular. #10 replaced it with the owner's own Dance
playlist, which is what `mood_audit.csv` carries (48 of its 56 Dance rows).
These AUCs are also an
**upper estimate** (C.4): playlist members are clear-cut examples, while a
stratified test set is full of mid-range tracks where tertile cuts are close
calls. Expect M1's exact-cell agreement to sit well below what they suggest,
mostly in the middle cells and on the brightness axis.

**So a feature-based mood map is a strong, free baseline that any labeller must
beat.** v1 treated it only as a fallback. Features are missing for 13% of tracks
(7.7% of plays).

### 2.5 Claude's labelling quality is unmeasured

- **The only direct test is weak.** On the owner's Heavy Bass review, Claude was
  right 90% of the time it said "Heavy Bass" and found 55% of the owner's
  keeps. But the owner kept 77% of that pre-filtered candidate set, so the 90%
  is only a 1.18× improvement on labelling everything Heavy Bass.
- **v1's "Claude reads the library darker than the owner" is withdrawn.** The
  two populations differ too much to compare: owner-labelled tracks have a
  median of 6 plays and 352k Last.fm listeners; Claude-labelled tracks have a
  median of 1 play and 104k listeners.
- **Familiarity is the binding constraint.** For most tracks the only evidence
  is album- or artist-level, so Claude can improve on it only by actually
  knowing the song. 15% of tracks (13% of plays) have under 10k Last.fm
  listeners; 30% (26% of plays) have under 50k.

### 2.6 Bugs to fix regardless of this plan

1. `web/dashboard.jsx:15` — `OWNER_MOOD_SOURCES` includes `claude_batch`, so the
   dashboard presents Claude's labels as the owner's.
2. **The bass overlay applies only "keep".** 8 tracks the owner marked "remove"
   still carry Heavy Bass. It also promotes the whole row to `manual`, hiding
   where the other moods came from.
3. **The mood gate (`mood_eval.json`) is stale** and scores a different
   training set from the one the classifier uses.
4. **Discogs:** the top-level genre is discarded, and the extractor takes a
   later search result when the top one has no styles.
5. **Charts don't say how they count.** The API splits each scrobble across
   tags; the SPA's all-time view splits `play_count`; drill-downs give each tag
   a full vote.
6. **642 tracks (5.8% of plays, 15% of 2026 plays) have no mood at all,** and
   the charts don't show that gap.

---

## 3. Diagnosis

1. **Mixed labellers over time** (§2.1) make trend charts partly an artefact.
2. **Labels answer a playlist question** (§2.2), not a description question.
3. **Rules that merge everything** take in every signal at every granularity, so
   wrong extra labels dilute right ones (§2.3).
4. **The mood vocabulary mixes axes:** tempo, texture, energy, tone and lyrical
   theme sit in one flat list.
5. **There is no yardstick:** nothing has been scored against a stable owner
   target, and Claude's quality is unknown (§2.5).

The fix is therefore: one labeller and one rubric (1), with a description-shaped
schema (2, 4) and evidence weighed per track rather than merged (3), proven
against owner judgement *and* against cheap baselines (5). If a baseline wins on
a layer, the baseline ships for that layer.

---

## 4. Target schema

All fields are **additive**; no schema-version bump. Every field carries its own
provenance using the project's existing names: `source`, `retrieved_at`,
`pipeline_phase`, `confidence`. When the owner overrides one field, only that
field changes source.

Labelled fields also record `labeller_model`, the exact model ID that produced
them (for example `claude-opus-5-5`), and `rubric_version`. Both are back-end
only: stored and queryable, not shown on the dashboard. Models change, so this
keeps a later model change detectable and limits a re-label to the tracks it
affects (owner decision, 2026-12-07). Owner overrides and baselines leave
`labeller_model` empty.

### 4.1 Sound — computed, not labelled

| Field | Definition |
|---|---|
| `energy`, `valence`, `danceability`, `acousticness` | Copied from `audio_features`, marked as vendor estimates |
| `tempo_feel` | `fast` / `mid` / `slow` / `double_time`: a fast surface layer (hi-hats **or** rap flow) over a half-time beat (C.3). A rule on tempo plus energy and danceability, fitted on the development set and **validated against the owner's own `tempo_feel` labels** there before use; Fast-only and Slow-only playlist rows are a secondary check, and Fast-and-Slow rows are not `double_time` truth (Appendix D). The research predicts the rule will separate fast from slow but **not** `double_time` from true fast (Spotify-lineage tempo lands on the double level on ~30% of tracks, and onset density, the missing cue, isn't in the features), so the texture fallback (§4.4) is the expected outcome, not the exception. |
| `perceived_bpm` | `tempo / 2` when `tempo_feel = double_time`, else `tempo`. Charts that plot BPM use this. |

### 4.2 Genre

| Field | Definition |
|---|---|
| `genre_primary` | One family, or `mixed` (genuinely two) or `unknown` (insufficient evidence). Abstaining is allowed and scored (§6). |
| `genre_secondary` | 0–1 further family, only when evidence supports it for *this track*. |
| `genre_sub` | 0–3 subgenre tags for drill-down, free of the family list |

**Families** (strawman for the owner to edit): Hip-Hop, R&B / Soul, Pop,
Electronic / Dance, Indie / Alternative, Rock / Punk / Emo, Metal / Hardcore,
Folk / Country / Singer-songwriter, Jazz, Other. Jazz and Other are separate.

**Hip-Hop subdivision** is decided by Q3, not assumed. If the owner can sort ten
favourites into splits along **one** axis (sound) without hesitating, the splits
become families. Otherwise Hip-Hop stays one family and the detail lives in
`genre_sub`.

**How the dashboard counts genre is decided in the pilot (§7, stage 5)**, from
three options shown side by side:

- (a) primary only;
- (b) primary ⅔, secondary ⅓;
- (c) an even split of 1–2 labels.

### 4.3 Mood — one axis-pure grid

`mood_primary` is one cell of a 3 × 3 grid of **perceived** energy × brightness.
`mood_secondary` is 0–1 adjacent or contrasting cell. `mixed` and `unknown` are
allowed.

| | Dark | Neutral | Bright |
|---|---|---|---|
| **High energy** | Intense | Hype | Uplifting |
| **Mid energy** | Moody | Easy | Upbeat |
| **Low energy** | Somber | Mellow | Cozy |

The owner chose the names on 2026-12-09 (Q4). Why a grid:

- every label means one thing on two named axes;
- it gives meaningful partial credit: an adjacent cell is a near miss, not a
  miss;
- it lines up directly with the feature baseline, so the comparison asks
  exactly whether a judging labeller beats measurement.

**Rubric rules (C.2).** The same text goes into the owner's form and Claude's
prompt:

- Rate the mood the music **expresses** (perceived), not what you feel or what
  it reminds you of. A sad song that comforts you is still Somber or
  Moody; nostalgia never moves the cell.
- **Brightness is judged from the sound and the vocal delivery; the words
  never move the cell** (owner, Q8). "Pumped Up Kicks" and "Hey Ya!" are
  upbeat despite their lyrics. The words go to `themes`. This reverses the
  April 2026 rule that let the words win (Appendix D), so old Dark / Sad
  labels on bright-sounding tracks are expected disagreements, not errors.
- Energy is not tempo. A half-time trap track can be high energy with a slow
  feel.
- "Adjacent" means a cell **sharing an edge** (Easy's four neighbours), not
  a diagonal. Under diagonal adjacency every cell touches Easy, and random
  guessing already scores 60%; with edges only it's 41%.
- The old **Moody** label maps to the dark column with low confidence, not one
  cell; its features span the brightness axis (valence AUC 0.60).

The grid stays two-dimensional. Two dimensions explain ~90% of variance in
listeners' emotion ratings, and a third (tension) adds no significant fit
(C.2). Music-specific nuances the grid merges (tender, bittersweet, triumphant)
are a **candidate** optional field, added only if development labelling shows
the owner reaching for them.

Everything the old vocabulary had that is *not* energy × brightness moves out of
mood, so nothing is lost:

- **Texture:** Heavy Bass, Groovy, Dreamy / atmospheric, Acoustic, and
  double-time feel if §4.1 can't compute it.
- **Theme:** Love / romantic, Heartbreak, and the rest of §4.4.

### 4.4 Theme and texture

| Field | Definition | Gate |
|---|---|---|
| `themes` | 0–2 of: love, heartbreak, flex, party, introspection, struggle, storytelling, empowerment | Shown on the dashboard only for listener bands where test agreement clears the bar (§6.4) |
| `texture` | 0–3 of: heavy bass, groovy, dreamy, acoustic, (double-time) | Heavy Bass keeps the owner's review decisions, both keep **and remove**, as overrides |

The theme list is a strawman for the rubric. Q8 sends the words here, so it
must cover what they say: nothing in it fits "Pumped Up Kicks" (candidate:
violence / death). Themes rest on Claude's memory of the song unless a lyrics
source is added (under evaluation, 2026-12-07).

---

## 5. Baselines (built first, scored on the same test set)

| ID | Layer | Rule |
|---|---|---|
| **G0** | Genre | Today's `genres`, collapsed to a primary by fixed source priority: iTunes → track-level Last.fm → Discogs → album-level Last.fm → artist-level |
| **G1** | Genre | Rule-repaired map: compound tags map to their head genre only (`pop rap` → Hip-Hop); track-level evidence outranks album-level, which outranks artist-level; the family with the most weighted support wins; ties become `mixed` |
| **M0** | Mood | Today's `mood_tags` mapped onto the grid by a fixed table, then collapsed to one cell by a fixed priority |
| **M1** | Mood | Feature map: energy and valence cut into thirds, with cut points fitted on the development set only. Tracks without features (7.7% of plays) get `unknown`, scored as an abstention |
| **M1g** | Mood | Variant of M1 with valence cut points fitted separately for Hip-Hop and the rest; kept only if it beats M1 on the development set (valence transfers poorly across genres, C.4); if kept, it stands in for M1 everywhere in §6.4 |
| **T0** | Tempo feel | Tempo thresholds alone, seeded from the literature (slow < ~95, fast > ~130 BPM, C.3), then fitted on the development set |
| **T1** | Tempo feel | T0 plus an octave flag: detected tempo ≥ 140 **and** family Hip-Hop or R&B nominates `double_time` for the labeller; it never assigns it |

If a baseline is within the margin in §6.4 of Claude's result, **the baseline
ships for that layer**: it is free, deterministic and doesn't drift.

---

## 6. Evaluation

### 6.1 Owner label sets

| Set | Size | When | Purpose |
|---|---|---|---|
| Hip-Hop test | 10 favourites | First | Decides the Hip-Hop split (Q3) |
| **Development** | ~100 | After rubric draft v0 | Rubric tuning, M1 cut points, tempo-feel rule, confidence check |
| **Test** | ~150 | **After the rubric is frozen** | Scored once; the go/no-go gate |
| Re-label | **80–100** from the development set, **≥ 2 weeks** later, shuffled, earlier answers hidden, with a one-line "mood today" note | Before the test reveal | Owner self-consistency on genre family, **each mood axis**, the joint cell, themes and `tempo_feel`. It is the ceiling the mood bars are set against (§6.4). At n = 60, a 50% rate carries ±13 points; that is too wide to anchor a bar. |

**Sampling.** A script with a fixed seed draws the test IDs, stratified by:

- play band (top 440 / 441–1,327 / the rest played more than once / played
  once). The third band is 763 tracks and 9.9% of plays;
- G0 family;
- Last.fm listener band (< 10k / 10k–50k / > 50k);
- period (≤ 2022, which takes the 43 plays from 2010 / 2023–24 / 2025–26).

Share estimates weight each test track by its plays **and** by the inverse of
its selection probability, so an over-sampled stratum doesn't skew a chart.

The test IDs (IDs only) are committed **before** the owner labels them. Test
tracks are excluded from rubric anchors, from the review queue and from
development.

**Labelling form.** A spreadsheet, the owner's familiar format. The owner sees
artist, title, album, year and a link to listen, and **no** existing labels.

### 6.2 Making the test blind in fact, not by discipline

- The owner keeps the test answer file **outside the repo** (for example
  `Documents/atlas-gold/`) until scoring.
- A Claude Code permission **deny rule** on that path, so a session cannot read
  it even by accident.
- Claude's verdicts for the test IDs are **committed before the owner reveals
  answers**; git records the order.
- The scorer, baselines, family mapping and thresholds are frozen and committed
  before the reveal. **The owner runs `score_labels.py`.**

### 6.3 Metrics

Each measure is reported **track-weighted and play-weighted, with 95% intervals**,
and per listener band and per play band.

- **Agreement** on primary genre family, full genre list, primary mood (exact
  cell), and primary mood within one edge-adjacent cell, **each beside its
  chance rate** (exact 11%, edge-adjacent 41%). Cohen's kappa alongside raw
  agreement.
- **Per axis:** energy row and brightness column, each 3-way, scored
  separately. Pre-registered expectation: M1 is weaker on brightness (Spotify
  valence r ≈ .54 with listener ratings vs energy r ≈ .80, C.4).
- **Sure / unsure:** the owner's forms carry a per-track sure/unsure column;
  agreement is reported for both, and unsure tracks stay in the headline.
- **Abstention:**
  - share of `mixed` / `unknown` answers;
  - accuracy on the tracks that were answered;
  - coverage-adjusted accuracy, where an abstention counts as wrong.
- **Play-weighted share error:** the difference between the shares the owner's
  test labels would produce and the shares each labeller produces, per family /
  cell, overall and per period. Random errors cancel in a share; systematic ones
  move charts, and this is what catches them.
- **Confusion directionality:** errors that always go one way (Easy read as
  Mellow every time). Two are pre-registered for M1 from the literature:
  Intense read as Hype/Uplifting (tense, loud music gets high valence:
  Spotify put 75 of 167 tense songs in the happy quadrant), and confusion along
  the Somber / Mellow / Cozy row (audio models confuse sad and calm 33–38%
  of the time).
- **Confidence calibration:** does Claude's per-field confidence predict its
  errors on the development set? If not, confidence is ignored downstream.
- **Position effect:** agreement against position within a chunk, on the
  development set.

### 6.4 Pre-registered bars

These are proposed. The owner may change them, but **only before the test
reveal**. With ~150 test tracks, a 70% agreement rate has a ±8 point 95%
interval, so per-class claims are not supported; the bars are on aggregates.

**Revised by Appendix C.** The v2 mood bars (exact ≥ 55%, adjacent ≥ 85%) were
unreachable by construction: at the agreement people reach with each other
(r ≈ .3–.55 per axis), a second labeller's exact-cell ceiling is about 18–26%.
Mood bars are now set **relative to the owner's own re-label agreement** (`S_*`
below). One margin rule applies everywhere a labeller must beat a baseline:
**a paired test on the same test tracks (McNemar), p < .05, and a lead of at
least 5 points**.

**Nothing ships unless it beats today's labels.** Whatever wins a layer
(Claude, a baseline or a per-axis hybrid) must also beat G0 (genre) or M0
(mood) on the test set by the margin rule, with play-weighted share error no
worse than theirs under each of the three genre counting rules (§4.2). If
nothing does, today's labels stay for that layer.

| Layer | Claude ships for the layer if… | Otherwise |
|---|---|---|
| Genre family | ≥ 80% agreement (or ≥ 0.9 × `S_genre` if the owner's own re-label agreement is below 88%) **and** beats the best of G0/G1 by the margin rule **and** play-weighted share error ≤ 5 pts per family. `mixed` against a single family scores 0.5 | Ship the best baseline |
| Primary mood | exact cell ≥ 0.85 × `S_exact` **and** edge-adjacent ≥ 0.9 × `S_adjacent` **and** beats M1 by the margin rule; absolute floor 35% exact | Per-axis ship (next row), else M1, labelled as measured, not perceived |
| Mood, per axis | If the joint bar fails: an axis on which Claude beats M1 by the margin rule uses Claude, the other uses M1. Expected outcome: energy from M1, brightness from Claude | M1 for both |
| Themes | Gated **per theme** on precision and recall, only where the test set has ≥ 15 owner positives (realistically love and heartbreak); ≥ 70% is provisional until `S_themes` is known. Recall is reported over all eligible tracks, hidden bands included. Comparator: the old Love / Heartbreak tags | Theme hidden |
| Heavy Bass | precision ≥ 80% **and** ≥ 1.5× the base rate | Owner review only |
| Tempo feel | balanced accuracy ≥ 85% over fast / mid / slow **and**, for `double_time`, precision ≥ 70% over all test rows the labeller calls `double_time` and recall ≥ 60% over the rows the owner does (with fewer than 15 owner `double_time` rows, reported but not gated) | `double_time` becomes a labelled texture, gated like other labels |
| Listener band | Claude's mood/theme agreement in the < 10k band within 10 pts of the > 50k band | Claude's mood and themes hidden for that band (M1 shown) |
| Abstention | genre unanswered on ≤ 10% of plays | Report and review |

---

## 7. Execution plan

### Stage 0 — honesty fixes (separate PRs, worthwhile on their own)

Fix the six items in §2.6:

1. Correct `OWNER_MOOD_SOURCES`.
2. Apply owner bass "remove" decisions; keep provenance per mood.
3. Regenerate the mood gate from the classifier's real training input.
4. Persist Discogs top-level genres; use only the top result; flag title
   mismatches.
5. Name the counting rule on every chart.
6. Show unlabelled plays as their own band.

Each gets a GitHub issue labelled `back end` or `front end`.

**Built and merged 2026-12-04:** #183 (attribution, issue #178), #185 (bass removals and
per-tag provenance, #179), #186 (mood gate, #180), #184 (Discogs, #181), #187
(chart captions and unlabelled share, #182). Two results feed later stages:

- On the classifier's real 270-row training set **no mood clears the
  precision bar** (best: Happy/Sunny 0.44 at a 0.36 base rate), so the next
  Phase 6 run withdraws every centroid guess (401 tracks, 6.6% of plays).
- The owner audit used **fixed playlist pairs**, not independent moods
  (`Happy,Sunny` ×99, `Dark,Moody` ×62, `Heavy Bass,Hype` ×40), and the co-moods
  on "manual" rows were mostly centroid guesses (165 of 189 recovered). Both
  confirm §2.2: the old labels are seeds, not descriptions.

### Stage 1 — data readiness

- Pin the snapshot commit in `docs/labels/SNAPSHOT`.
- `build_label_packets.py` produces one packet per track, **with no existing
  mood or genre labels, no labels of the artist's other tracks, and no
  centroid output.** Packet contents:
  - artist, title, album, year, duration, Last.fm listeners;
  - audio features (marked as vendor estimates);
  - Discogs styles and top-level genres (marked album-level, with the match's
    title for checking);
  - Last.fm tags with `lastfm_tags_source`;
  - Last.fm artist tags (marked artist-level);
  - MusicBrainz genres and iTunes genre.
- Last.fm tag *counts* are not stored and are dropped from the plan.
- Discogs styles and top-level genres are re-read from the cache where a
  lookup succeeded, so they reflect Stage 0's top-result fix; a missing or
  failed lookup falls back to the row's stored values, marked `from: "row"`.
  Built in #192.
- Packets are grouped **by artist and album**, so related tracks are decided
  together in one pass, about 50 tracks per chunk. Each packet records the
  snapshot commit and a content hash.

### Stage 2 — rubric and development set

1. The owner answers Q2–Q4 (Q1 is settled, Appendix D) and does the Hip-Hop test.
2. Claude drafts `rubric_v0.md`:
   - families and grid with definitions;
   - decision rules (what makes a track Moody vs Somber, when to use
     `mixed`);
   - how to weigh track-, album- and artist-level evidence;
   - when to abstain.
3. Anchor tracks come from the development set only, chosen by the owner.
4. The owner labels the development set. Claude labels it, the scorer compares,
   the rubric is revised (v1, v2…).
5. M1 cut points and the tempo-feel rule are fitted on the development set.
6. The rubric is frozen.

### Stage 3 — test gate

1. Claude labels the test IDs with the frozen rubric, and the verdicts are
   committed.
2. The owner labels the test set (from §6.1).
3. The owner does the 80–100 re-labels (§6.1).
4. The owner runs the scorer.
5. The bars in §6.4 decide, layer by layer, what ships: Claude, a baseline, or
   nothing.

### Stage 4 — pilot labelling

The top 440 tracks (50% of plays) plus a random 200 from the rest, labelled with
the frozen rubric.

### Stage 5 — pilot review (owner)

- **Charts.** Old vs new vs baseline, on the **same track IDs**, all-time and per
  period, with excluded plays shown. The rule-change effect and the label-change
  effect are shown separately: old labels under the new counting rule, then new
  labels. The owner picks the genre counting rule (§4.2) and confirms primary
  mood.
- **Blind label preference.** 40 random pilot tracks, each showing the old and
  new label in random order. The owner picks the better one or "neither". This
  measures "feels correct" per track.

### Stage 6 — full run

1. Label the remaining ~3,200 tracks: ~65 chunks.
2. Seed 3–5 unmarked development-set tracks into every chunk. If a chunk's
   agreement on them falls more than 15 points below the development mean, pause
   and investigate drift.
3. A blind 5% re-label in a later session measures Claude's self-consistency.
4. `validate_verdicts.py` checks every chunk:
   - schema and vocabulary;
   - exactly one primary or an explicit abstention;
   - IDs belong to the chunk, with no duplicates or foreign IDs;
   - the packet hash matches;
   - `labeller_model` and `rubric_version` are present and the same on every
     verdict in the chunk, and match the model and rubric that passed Gate C.
     A different model's verdicts are refused until it passes the development
     set check; what then happens to older labels is deferred (§7 stage 8).
5. Progress is rebuilt from validated verdict files, not a separate counter.
6. *Option needing the owner's OK (Q7):* run each chunk in a fresh subagent that
   gets only the rubric and the packet. This removes cross-chunk contamination
   and long-session drift. Subagents can run on a different model from the
   session, so the labelling model is pinned explicitly and every chunk of a
   run must carry the same `labeller_model`.

### Stage 7 — review queue

Ordered by plays, or by plays × (1 − confidence) only if confidence proved
calibrated. The top 440 tracks are half of all plays. Owner corrections go to
`docs/labels/overrides.jsonl`, per field, with explicit `remove` and `abstain`
values; they always win.

### Stage 8 — pipeline integration and switch-over

- `pipeline/apply_labels.py` merges verdicts, baselines (for layers a baseline
  won) and overrides into the new fields with per-field provenance.
- **Phase 8's input chain is extended to read its output.** Today Phase 8 reads
  a fixed list of inputs and would never see it.
- **Merge semantics:**
  - a new blank or abstain verdict clears a stale machine label but never an
    owner override;
  - removals are explicit;
  - when a track's ID changes, its labels and overrides follow it.
- **Tests:** full rerun, partial rerun, withdrawn verdict, abstention, ID
  promotion, owner override, orphaned override.
- **New tracks:** each pipeline run queues new or re-identified tracks into a
  new chunk. Until they're labelled, they show as **unlabelled** on the charts,
  never silently missing.
- **Versioning:** every label records its `rubric_version` and
  `labeller_model` (§4); a rubric change re-labels only what it affects. What
  to do when the model changes (keep old labels, or re-label everything with
  the new one) is deferred; the stamp keeps either option open.
- **Dashboard:**
  - shares by the chosen counting rule;
  - subgenres and secondary mood as drill-downs;
  - the energy × brightness map;
  - coverage and source shown per chart;
  - provenance per field in track detail (source only; `labeller_model` stays
    back-end).
- **Retire:** the centroid classifier; the genre map as decider (it lives on
  inside G1); and old `mood_tags` / `genres` as chart inputs. They are kept in
  the data for one release so the switch can be undone.

### Files

```
docs/labels/
  SNAPSHOT                       # pinned commit
  rubric_vN.md                   # owner-approved rubric versions
  gold/dev_ids.csv, dev_owner.csv, relabel_owner.csv
  gold/test_ids.csv              # IDs only; answers live outside the repo
  packets/chunk_NNN.jsonl        # generated, hashed
  verdicts/chunk_NNN.jsonl       # Claude output, validated
  overrides.jsonl                # owner, per field; never written by the pipeline
scripts/
  build_label_packets.py, validate_verdicts.py, score_labels.py,
  build_baselines.py, build_review_queue.py, render_pilot_charts.py
pipeline/apply_labels.py         # + Phase 8 wiring + tests
```

---

## 8. Decision gates

| Gate | After | Decides |
|---|---|---|
| A | Q1–Q4 and the Hip-Hop test | Families, grid names, tempo-feel approach |
| B | Development scoring | Whether Claude clearly beats baselines on dev. If not, skip the labelling run; G1 and M1 still pass the Stage 3 test gate against G0 / M0 before anything ships. |
| C | Test scoring | Per layer: Claude, a baseline, or nothing (§6.4) |
| D | Pilot review | Counting rule; primary mood kept or not; go / no-go on the full run |
| E | During the full run | Pause on drift (seeded tracks) |

Gate B is the cheap exit. If the rule-repaired genre map and the feature mood
map are nearly as good, the owner gets most of the improvement for a fraction
of the effort.

---

## 9. Cost

**Owner time (estimate):**

| Task | Time |
|---|---|
| Questions and Hip-Hop test | 0.5 h |
| Rubric review | 1 h |
| Development labels | ~2.5 h |
| Test labels | ~3.5 h |
| Re-labels (80–100 tracks, C.1) | ~1.5 h |
| Pilot review | ~1.5 h |
| Review queue (optional, can be staged) | up to ~6 h |
| **Total to Gate C** | **~9 h** |

**Claude Code:** ~80 chunks of up to 50 tracks for the full library (#192's
real run), plus the
development, test and pilot passes. Roughly 15–20 sessions, or fewer with
per-chunk subagents.

---

## 10. Questions for the owner

Updated 2026-12-07. "Proposed" answers come from the record (Appendix D) or from
the plan's own constraints. Each needs the owner's yes or correction; nothing
downstream treats a proposal as settled.

| # | Question | Status | Answer |
|---|---|---|---|
| 1 | Were the original mood playlists built by sorting on Exportify features? | **Settled by the record** | No. They came from a Claude-assisted April 2026 audit with hand edits; no playlist shows a sort cutoff. Only the old Dancelist looks feature-driven (replaced in #10), so §2.4's Dance row is circular; the others are not. |
| 2 | Tracks in both Fast and Slow: did you mean "fast hats, slow feel"? | Proposed | "Fast tempo, slow **emotional** weight", the April profile's own words. They count as mood-grid evidence, not `double_time` truth (§2.2, §6.4). |
| 3 | Can you place ten Hip-Hop favourites into sound-based splits without hesitating? | **Open: owner task** (~5 min) | — |
| 4 | Rename or edit the 3 × 3 mood grid and the genre family list. | **Grid names settled 2026-12-09** (Intense · Hype · Uplifting / Moody · Easy · Upbeat / Somber · Mellow · Cozy); family list still open | — |
| 5 | Are the pre-registered bars in §6.4 right? (Change them now, not after the test.) | Proposed | Keep as written, with the §6.4 tempo row now scored on owner `double_time` labels. |
| 6 | Owner-time budget (§9), or the smaller minimum of 60 development / 100 test? | Proposed | Keep ~100 development / ~150 test (~9 h). The smaller minimum doesn't work: the 80–100 re-label (§6.1) is drawn from the development set. |
| 7 | May labelling run in per-chunk subagents? | Proposed | Yes, as Stage 6 step 6 describes: rubric and packet only, with seeded development tracks catching drift. |
| 8 | Brightness: the sound and the voice, or the overall feel including the words? | **Settled (owner, 2026-12-07)** | The sound and the voice. Sad words over an upbeat sound ("Pumped Up Kicks", "Hey Ya!") stay upbeat; the words go to `themes`. This overrides the April rule ("lyrical context wins"), which put 123 of 314 tracks with valence > 0.6 in Dark, Sad or Moody (only 7 in Dark or Sad). Proposal withdrawn. |

---

## 11. Remaining risks

- **Familiarity limits.** For obscure tracks, a judging labeller may not beat
  album-level evidence. The listener-band reporting will show this; it can't fix
  it.
- **Owner perception drifts over time.** The re-label measures it; a low
  self-consistency makes every bar harder to read.
- **Vendor audio features are unverified.** The sound layer and M1 inherit their
  error.
- **Session behaviour differs from a fixed API model.** Seeding and the 5%
  re-label detect drift but can't make sessions identical.
- **The pilot cohort is the most-played tracks,** where the owner has the
  strongest opinions. The random-200 sample and per-band reporting partly offset
  this.

---

## Appendix A — how each review point was handled

A = accepted; P = accepted in part; W = withdrawn from v1.

| Review point | Source | Disposition |
|---|---|---|
| Numbers from an unreproducible working copy; pin a commit | Astra 1, Fable 1.1 | A — pinned `fe98b8b`, all numbers re-measured |
| Test set labelled before rubric freeze; answers reachable; no baselines | Astra 2, Fable 5.3/5.6 | A — §5, §6.1–6.2 |
| Shares already sum to 100%; the issue is which category gets the play | Astra 3, Fable 2.1 | A — §2.3 reworded; counting rule decided in the pilot |
| Previews compared different cohorts | Astra 4, Fable 3.6 | A, W — preview withdrawn. First Discogs genre is not a ranking (only 42% of multi-genre lists are alphabetical). |
| Pilot cohort ≠ year-representative | Astra 4 | A — same-ID comparison per period, plus a random-200 sample |
| Audit files are playlist conversions; Fast is present; Fast+Slow rate | Astra 5, Fable 1.5–1.6 | A — §2.2; double-time reading later superseded by Q2's proposed answer (Appendix D) |
| "Centroid at about chance" too broad; features are strong | Astra 6, Fable 1.4 | A — §2.4; feature map became baseline M1 |
| Bass 90% ignores base rate (1.18× lift); owner removes not applied | Astra 6, Fable 1.2 | A — §2.5, §2.6 |
| Claude-vs-owner table confounded | Fable 1.3 | W — withdrawn |
| "Model quality not the main problem" unsupported | Astra 6, Fable 2.2 | W — replaced by "unmeasured" (§2.5) |
| Genre findings show broad evidence, not measured errors | Astra 7 | A — errors are measured on the test set; G1 baseline |
| "Every track on an album identical" overstated | Astra 7, Fable 1.7 | A — 54% of albums (Fable's count) |
| Phase 8 wiring; merge keeps stale values; row-level provenance | Astra 8, Fable 4.2 | A — §4, §7 stage 8 |
| Packet promises missing data (tag counts, Discogs genres); sibling labels cause feedback | Astra 9, Fable 4.1/4.3 | A — counts dropped; Discogs genres via cache + re-fetch; no prior labels; chunk by artist/album |
| Old labels in packets leak owner answers (72–77% of top tracks) | Fable 5.1 | A — packets carry no prior labels |
| Acceptance rules reward guessing; need abstention scoring, absolute floors, baselines | Astra 10, Fable 5.2–5.4 | A — §6.3–6.4 |
| Groovy / Romantic / Dreamy are off-axis | Astra 10, Fable 3.3 | A — mood is an axis-pure grid; others moved to texture / theme |
| Hip-Hop splits mix axes; Jazz / Other merged | Astra 10, Fable 3.5 | A — splits gated on Q3, one axis only; Jazz separate |
| Computed tempo band would discard double-time perception | Fable 3.1 | A — `double_time` value, validated against owner rows |
| Self-reported familiarity is no control | Fable 5.5 | A — listener-band stratification; themes gated per band |
| Drift detected too late; position effects; uncalibrated confidence | Fable 4.4/4.5/5.7 | A — seeded tracks, position check, calibration check |
| Label-source mix by year | Fable 2.3 | A — now the lead finding (§2.1) |
| Dashboard credits Claude as the owner | Astra §6 | A — Stage 0 |
| Ongoing policy for new tracks; show gaps | Astra §6 | A — §7 stage 8 |
| "None of the causes requires a full relabel" | Astra §3 Q2 | P — the Stage 0 fixes need no relabel and come first. A description-shaped mood layer can't be recovered from playlist memberships, so it needs labelling — unless Gate B shows the baselines suffice, in which case none happens. |
| Replay claim, Discogs "27 mismatches" | Astra 11 | A — dropped; Stage 0 flags mismatches for review |

## Appendix B — snapshot facts (`fe98b8b`)

- 3,831 tracks; 17,173 plays, all joined.
- Mood source by tracks (share of plays): audit 1,065 (53.9%), Claude batch
  1,516 (28.9%), centroid 401 (6.6%), bass overlay 207 (4.9%), none 642 (5.8%).
- No audio features: 504 tracks (13.2%; 7.7% of plays).
- Genres per track: 0 → 88, 1 → 1,062, 2 → 1,242, 3 → 843, 4 → 436, 5 → 136,
  6 → 24.
- Play concentration: top 440 tracks = 50% of plays, top 890 = 70%, top 1,327 =
  80%; 1,741 tracks were played once.
- Share of top tracks carrying the owner's labels: top 150 → 77%; top 440 → 71%.

---

## Appendix C — what published research changes (2026-12-04)

Four questions were researched independently, and a fifth pass then re-opened
every source whose numbers move a decision. Result: about 50 decision-relevant
numbers checked, 40 found verbatim, 7 partly supported (mostly over-read),
1 unsupported inference and 1 figure not locatable; none dropped below. No
source was fabricated. Every number here is from a source read in full, unless
marked *(abstract)*.

**The general caveat.** Almost no study measures what this plan does: **one
person** labelling **their own familiar library**. The research mostly averages
strangers rating unfamiliar clips, and almost none of it uses hip-hop or trap.
So it sets *expectations and bar shapes*; the owner's own re-label sets the
numbers.

### C.1 How much people agree

| Finding | Numbers | Source |
|---|---|---|
| Strangers agree only "fairly" on a clip's energy and positivity | α valence .32 / arousal .35 (1,000 songs, ≥ 10 raters each) | Soleymani et al. 2013, *1000 Songs* (CrowdMM) |
| Same on the largest multi-rater set; valence lower | α valence .31 / arousal .46 (1,608 clips, 15–32 raters) | AMG1608, in Wang, Yang & Wang 2015, arXiv:1502.05131 |
| A model of the crowd average predicts **individuals** worse than it predicts the average | stated, figures only | same |
| Categorical mood (5 MIREX clusters) between trained assessors | 67.8% of clips had ≥ 2 agreeing; 57.6–79.9% by cluster | Hu et al. 2008, *MIREX 2007 Mood Task: Lessons Learned* (ISMIR) |
| Same listener re-rating music **6–12 months** later | r = .74 (14 people) | Schubert 1999, *Aust. J. Psychology* |
| Retest ceiling for audio models | R² upper bound: arousal 80.5%, valence 58.6% | Yang et al. 2008, *A Regression Approach to MER* (IEEE TASLP) |
| Human genre agreement on coarse categories | 72% (10 genres); 76% (6 incl. "Other") | Perrott & Gjerdingen 1999 and Lippens et al. 2004, via McKay & Fujinaga 2006 (ISMIR) |
| An LLM labelling quadrants from web text agreed with experts about as well as they agreed with each other; accuracy fell from 71% to 57% given only title and composer | κ .556 vs human–human .561 | Yang et al. 2025, arXiv:2508.12626 (classical piano only) |

**What it changes.**
- **Mood bars, §6.4.** If two judgements correlate at r per axis and each axis
  is cut into thirds, exact 9-cell agreement is about 18% at r = .3, 26% at
  .55, 42% at .8 and 55% at .9 (simulation, re-checked by the fact-checker). The
  v2 bar of 55% exact needed near-perfect agreement. Bars are now relative to
  the owner's re-label, with a 35% floor.
- **Re-label, §6.1:** 80–100 tracks, ≥ 2 weeks apart. At n = 60, ±13 points is
  too wide to set a bar from.
- **Genre, §6.4:** the 80% bar stays. Published 72–76% is between strangers on
  short clips; the owner judging their own library should do better. If the
  owner's own self-agreement is under 88%, the bar falls to 0.9 × it. (A
  circulating "90% on filtered tracks" figure could not be found in its source
  and is not used.)
- **Themes:** no published agreement data for song-level themes exists, so
  70% is provisional and gated per theme.

### C.2 Is a 3 × 3 energy × brightness grid the right model?

| Finding | Numbers | Source |
|---|---|---|
| Two dimensions describe both discrete and dimensional ratings; a third (tension) adds no significant fit; discrete categories handle ambiguous music worse | 110 excerpts, 116 listeners | Eerola & Vuoskoski 2011, *Psychology of Music* *(abstract)* |
| For felt emotion, the dimensional model is the most consistent of three, and two components explain ~90% of variance in mean ratings | 89.9% | Vuoskoski & Eerola 2011, *Musicae Scientiae* |
| Music-specific felt emotions (GEMS: wonder, transcendence, tenderness, nostalgia, peacefulness, power, joyful activation, tension, sadness) fit music better than generic models | n = 801 confirmatory | Zentner, Grandjean & Scherer 2008, *Emotion* |
| Nostalgia, not sadness, is the emotion most reported for sad music | nostalgia 76%, sadness 44.9% (n = 772) | Taruffi & Koelsch 2014, *PLOS ONE* |
| Felt emotion is usually the same as or weaker than perceived, and diverges systematically; the gap is smaller for loved music | 45 of 178 comparisons felt > perceived | Schubert 2013, *Frontiers in Psychology* (review) |
| Familiarity and understanding the lyrics shift agreement between quadrants | α per emotion .07–.40 | Gómez-Cañón et al. 2020 (ISMIR) |

**What it changes.**
- **The grid stays** (§4.3). Nothing supports adding a tension axis or
  swapping to GEMS or MIREX clusters.
- **The rubric says "perceived", explicitly, with examples.** Claude cannot
  know what the owner *feels*. A felt-emotion target would make the comparison
  unfair in a way the test can't detect, and it drifts brighter on sad music
  (nostalgia).
- **A nuance field is deferred, not added.** Tender, bittersweet and triumphant
  are what the grid loses, but the evidence for them is felt emotion; the
  owner's development labelling decides.

### C.3 What makes music feel fast or slow

| Finding | Numbers | Source |
|---|---|---|
| The Echo Nest tempo (Spotify's lineage) matched crowd-tapped tempo on 41% of tracks and was **double** on 31% | 40.7% / 30.5% | Levy 2011, *Improving Perceptual Tempo Estimation* (ISMIR) |
| Listeners often tap at different levels but **rarely disagree on slow vs fast** | conflict .062 vs .058, n.s. | same |
| Hip-hop is the documented exception: fast flow over slow drums; Last.fm users tag it fast or slow by which layer they hear | Rap hardest class; beat tracker at its best cut (93 BPM): 61.85% | Hockman & Fujinaga 2010, *Fast vs Slow* (ISMIR) |
| Perceived speed ≈ tempo **plus onset density per layer** and spectral flux | R² .91 | Elowsson, Friberg et al. 2013 (ISMIR) |
| Speed is one of the most agreed-on perceptual qualities; listener-rated energy is predicted mainly by speed and dynamics | inter-listener r .71 | Friberg et al. 2014, arXiv:1403.7923 |
| Even modern estimators are right only up to an octave on a large share | Acc1 74.2% vs Acc2 92.1% | Schreiber & Müller 2018 (ISMIR); octave errors concentrate above 150 BPM (Schreiber, Urbano & Müller 2020, TISMIR) |
| Listeners' preferred beat rate is near 120 BPM | resonance ≈ 2 Hz | van Noorden & Moelants 1999, *JNMR* |

**What it changes.**
- **`double_time` widened** to fast hi-hats *or* fast flow over a half-time
  beat, plus a derived `perceived_bpm` (§4.1).
- **The texture fallback is the expected outcome.** The cue that separates
  double-time from fast (onset density) isn't in Spotify-style features.
- **The tempo bar is per class** (§6.4). An aggregate bar can pass with
  `double_time` recall barely above half, because clear fast and slow tracks
  are the easy majority.
- **T0 cut points are seeded** at ~95 and ~130 BPM and **T1** flags octave
  candidates (§5).
- Q1 (were playlists sorted by vendor BPM?) is settled by the record, not by
  the 2010 comparison the fact-checker rejected: Fast and Slow were not BPM
  sorts (Appendix D), so the 0.93 tempo AUC is not circular.

### C.4 How valid are Spotify-style features?

| Finding | Numbers | Source |
|---|---|---|
| Against mean listener ratings: **energy strong, valence moderate, danceability weak** | r = .80 / .54 / .43; danceability n.s. in mixed models; human ICC for danceability .33 | Vidas et al. 2025, *Validating Spotify's Valence, Energy and Danceability* (OSF preprint) |
| Energy + valence sort songs into the four quadrants poorly; **tense/angry songs read as happy** | quadrant F1 47.8%; 75 of 167 tense songs placed in the happy quadrant | Panda et al. 2021 (SMC) |
| Audio-only valence is the hard axis | best R² valence .16–.28 vs arousal .58–.67 | Yang et al. 2008; AMG1608 |
| Valence models transfer poorly across genres | ~16% across vs ~43% within genre | Eerola 2011, *JNMR* *(abstract)* |
| Audio models confuse **sad and calm** most; lyrics reduce it | 33–38% cross-confusion | Louro et al. 2024, *MERGE* (arXiv:2407.06060) |
| **In this library, ReccoBeats mirrors Spotify** rather than re-estimating | r .98–.99; 75–82% of values identical; 96% same grid cell (n = 415) | local measurement, `.cache/reccobeats.json` vs Exportify |

**What it changes.**
- **Per-axis scoring and a pre-registered per-axis ship** (§6.3, §6.4). The
  most likely result is energy from M1 and brightness from Claude. Without
  pre-registering it, an all-or-nothing gate would either throw away a valid
  energy measure or ship a weak brightness one.
- **Two directional checks on M1** are pre-registered: Intense read as
  bright, and the low-energy row.
- **Danceability is not used** for the Groovy texture or any mood decision
  unless the development set validates it.
- **ReccoBeats is not a second opinion.** One set of M1 cut points serves both
  sources.
- **Brightness needs a definition** (Q8, settled: sound and voice). Spotify
  valence ignores lyrics, so the settled target suits M1 better than the
  proposal would have. Claude can't hear the track, so its brightness edge
  over M1 rests on knowing the song; expect it mostly in the > 50k listener
  band. The lyrics finding (sad vs calm) now bears on themes, not the cell.

### C.5 Conflicts between the reports, and how they were settled

| Conflict | Decision |
|---|---|
| Margin over M1: fixed +10 pts vs paired test | One rule everywhere: paired test (McNemar) plus a ≥ 5-pt lead. A fixed 10 points could eat most of the headroom when the ceiling is ~40%. |
| Adjacent bar: 85% vs 75–80% | Edge adjacency, bar = 0.9 × owner's own edge-adjacent agreement. At r ≈ .55, edge adjacency is ~68%, so a fixed 85% would be unreachable. |
| Owner exact-cell ceiling "near 70%" | Dropped. At r = .74 the arithmetic gives ~37%. |
| Tempo bar: keep 85% aggregate vs per class | Per class, with `double_time` precision and recall. |
| Gómez-Cañón "same-sign quadrants agree more" | Not used. Across all participants there is no such advantage; it appears only after filtering by familiarity. |
| A perceived-emotion nuance field justified by felt-emotion results | Deferred to development labelling. |

### C.6 Gaps nobody has filled

- **One person re-labelling their own library** on a categorical grid. The
  owner's re-label will be the first measurement of this.
- **Mood perception in hip-hop and trap.** Every evidence base is film,
  classical, production music or pop/rock.
- **An LLM labelling popular-music genre or mood from metadata**, scored
  against people. The only study found is classical piano.
- **Independent validation of ReccoBeats.**
- **Human agreement on song-level lyric themes.**

---

## Appendix D — where the original playlists came from (2026-12-07)

The owner didn't remember how the mood playlists were made ("I think Claude
helped me sort them"), so the record was searched.

**Provenance.**
- The v4 taste profile header (`git show 1612ba6:taste_profile.md`, dated
  2026-05-05) describes an "Apr 2026 library audit": 1,332 tracks in 14 mood
  categories, 958 with Spotify audio features attached, "38 tracks reclassified
  during AI review".
- Those became the "-list" playlists (Fastlist, Sunlist… plus a dropped
  Weirdlist), exported from Spotify via TuneMyMusic and flattened on 2026-05-10
  (`5634d56`). The lost Sadlist was rebuilt from a text dump.
- Hand edits followed: Sad was re-curated from a review sheet plus the Soaklist
  (#5). Dance, Love and Slow were replaced by the owner's long-standing
  playlists (#10). The current `mood_audit.csv` descends from those.
- The April conversations aren't on disk; they were most likely in the Claude
  app.

**Sort test.** `inputs/existing_audit.csv` (the flattened playlists, 1,324
tracks) was joined to `inputs/exportify.csv`; 957 tracks have Spotify features.
A playlist made by sorting on a feature fills the top-N tracks by that feature
almost entirely (N = the playlist's size). Script:
`scripts/archive/playlist_sort_test.py`.

| Playlist | n | Closest feature (AUC) | Top-N filled by members | Reading |
|---|---|---|---|---|
| Dance | 249 | danceability (0.95) | 88% | Feature-driven; mostly hip-hop. Replaced in #10 |
| Fast | 448 | tempo (0.86) | 83% | Tempo-related, not a sort |
| Dark | 115 | valence, low (0.91) | 67% | Hand-picked |
| Slow | 338 | tempo, low (0.69) | 67% | Not a tempo sort |
| Hype | 72 | energy (0.94) | 57% | Hand-picked |
| Sad | 50 | energy, low (0.95) | 42% | Hand-picked |
| Sunny | 50 | valence (0.88) | 18% | Hand-picked |

- **Fast and Slow overlap: 136 tracks.** Their median Spotify tempo is 166 BPM,
  and 104 Slow tracks sit above 130 BPM. No BPM sort puts a track in both.
- **Valence was overridden, mostly via Moody.** 123 of the 314 tracks with
  valence > 0.6 sat in Dark, Sad or Moody, but only 7 in Dark or Sad
  (Heartbreak, a theme, is left out). The April profile states the rule:
  "When valence and lyrical/genre context disagree, lyrical context wins".
  This rules out a pure feature cutoff, not feature-assisted curation.
