# Labelling rubric — v0 (draft)

**Status:** draft for the owner's review. Not frozen. Mood-cell names were chosen
by the owner (Q4, 2026-12-14). The Hip-Hop split waits for Q3.
**Plan:** `docs/recategorization_plan_v2_2026-12-04.md` (§4 schema, §6 scoring).
**Who uses it:** the owner (on the development and test forms) and Claude (in
labelling sessions). The same rules apply to both; only the inputs differ.
The owner listens. Claude reads the evidence packet and what it knows about the
song.

---

## 1. What a label answers

**"What is this track, mostly?"** Not "which playlist could it go in", not "how
does it make me feel", not "what does it remind me of".

Every field may be answered `unknown`. A confident wrong answer costs more than
an honest `unknown`: abstentions are counted and reported, never hidden.

---

## 2. Genre

### 2.1 Fields

| Field | Values |
|---|---|
| `genre_primary` | one family from §2.2, `mixed` or `unknown` |
| `genre_secondary` | at most one further family, or empty |
| `genre_sub` | 0–3 free subgenre tags, lower case (e.g. `cloud rap`, `shoegaze`) |

### 2.2 Families *(strawman; owner may rename, merge or split, Q4)*

| Family | Covers | Boundary rules |
|---|---|---|
| *Hip-Hop* | rap, trap, boom-bap, cloud rap, drill, phonk, jazz rap, pop rap | Rapping is the main vocal → Hip-Hop, whatever the beat. Sung hooks don't change it. Split into sub-families only if Q3 says so. |
| *R&B / Soul* | contemporary and alternative R&B, neo-soul, soul, funk | Mostly sung, groove-led, R&B vocal style. A rapper on a sung R&B track: still R&B. |
| *Pop* | mainstream and dance pop, synth-pop with chart-pop writing | Hook-first, polished, mainstream production. "Indie pop" is usually Indie / Alternative, not Pop. |
| *Electronic / Dance* | house, techno, electronica, ambient, IDM, drum & bass, dubstep, synthwave | The production is the point; vocals optional or secondary. |
| *Indie / Alternative* | indie rock and pop, dream pop, bedroom pop, neo-psychedelia, art pop | Guitar or synth music from the indie / alternative scene. Indie rock goes here; Rock / Punk / Emo is for rock outside that scene. |
| *Rock / Punk / Emo* | rock, classic rock, pop punk, emo, post-hardcore, math rock | Band rock. Post-hardcore with screaming but no metal riffing stays here. |
| *Metal / Hardcore* | metal, metalcore, hardcore, deathcore | Metal riffing or hardcore punk as the core. |
| *Folk / Country / Singer-songwriter* | folk, country, Americana, acoustic singer-songwriter | |
| *Jazz* | jazz in any form, except jazz *rap* (→ Hip-Hop) | |
| *Other* | classical, soundtrack, spoken word, comedy, anything else | |

### 2.3 Rules

1. **The head of a compound tag decides.** `pop rap` → Hip-Hop. `jazz rap` →
   Hip-Hop. `indie pop` → Indie / Alternative. `dance-punk` → Rock / Punk / Emo.
   The modifier goes to `genre_sub`, never to `genre_secondary`.
2. **Evidence ranks by how close it is to this track:**
   1. what you know about *this recording*;
   2. track-level Last.fm tags, iTunes genre;
   3. Discogs styles and genres (the album or release);
   4. album-level Last.fm tags;
   5. artist-level tags, MusicBrainz genres (the artist as a whole).

   A lower level can't overrule a higher one. Artist-level evidence on its own
   supports `genre_primary` at low confidence only.
3. **A secondary family needs evidence about this track.** Album or artist
   evidence alone never adds a secondary. Most tracks have none.
4. **`mixed`** only when two families are genuinely equal in the track itself
   (a rap verse over a full rock band, half the song each). Not for "the album
   is varied".
5. **`unknown`** when the evidence is only artist-level *and* conflicting, or
   when there is none.
6. **Rap verses in an alternative act's song** don't move it to Hip-Hop on their
   own. Hip-Hop needs rapping to lead the track (most of the Gorillaz features
   that do are Hip-Hop; "Dirty Harry" and "Heavydirtysoul" stay Indie /
   Alternative).
7. **Nu metal** counts as Metal / Hardcore. **Reggae and dancehall** are Other.
   **Skits and spoken interludes** are Other.

### 2.4 Holiday tag *(owner, 2026-12-21)*

`holiday` is `christmas` or `halloween` when the song is predominantly one of
those, else empty. It sits on top of the real genre: a Dean Martin Christmas
song is Jazz *and* tagged `christmas`.

---

## 3. Mood — the energy × brightness grid

### 3.1 Fields

| Field | Values |
|---|---|
| `mood_primary` | one cell from §3.2, `mixed` or `unknown` |
| `mood_secondary` | at most one other cell, or empty |
| `energy` | `high` / `mid` / `low` (must match the row of `mood_primary`) |
| `brightness` | `dark` / `neutral` / `bright` (must match its column) |

### 3.2 The grid *(names chosen by the owner, Q4)*

The cell **Dark** is only the high-energy dark box, and the cell **Energy** is only
the high-energy neutral box. Quiet or mid-energy dark tracks are Moody or Sad,
whatever the old "Dark" tag said.

| | Dark | Neutral | Bright |
|---|---|---|---|
| **High energy** | *Dark*: loud and menacing, harsh, confrontational | *Energy*: forceful, propulsive, pumped without being hostile or joyful | *Uplifting*: elated, triumphant, celebratory |
| **Mid energy** | *Moody*: tense, ominous, heavy, unresolved | *Smooth*: steady, unhurried, unbothered | *Happy*: cheerful, playful, sunny |
| **Low energy** | *Sad*: sorrowful, mournful, aching | *Chill*: calm, sparse, unhurried | *Vibe*: tender, gentle, comforting |

### 3.3 How to judge each axis

**Energy** is how intense, loud and busy the track *sounds*: dynamics, density,
drive, vocal intensity.
- Energy is **not tempo**. A half-time trap beat can be high energy; a fast
  folk strum can be low.
- Rate the bulk of the track, not the intro or one drop.

**Brightness** is whether the *sound and the voice* come across as dark or
bright: harmony (minor, tense or major), timbre (murky or clear), and delivery
(menacing, mournful, flat, playful or joyous).
- **The words never move the cell** (Q8, owner, 2026-12-07). "Hey Ya!" is
  Uplifting; "Pumped Up Kicks" is Happy or Smooth. Sad or violent lyrics go
  to `themes` (§4).
- **Perceived, not felt.** Rate the mood the music expresses. A sad song that
  comforts you is still Sad. Nostalgia never moves the cell.

### 3.4 Close calls

| Between | Decide by |
|---|---|
| Moody vs Sad | Moody has tension or menace and holds mid energy; Sad is sorrow at low energy. Ask: threat, or sadness? |
| Dark vs Energy | Dark sounds hostile (distortion, snarled or shouted delivery, menacing minor riffs). Energy is just forceful. |
| Uplifting vs Happy | Uplifting peaks: big, lifting, celebratory. Happy is relaxed happiness. |
| Chill vs Vibe | Vibe has affection or tenderness in it; Chill is neutral calm. |
| Chill vs Sad | Sad-sounding or just calm? Music-mood models confuse these most; when the voice carries sorrow, Sad. |
| Smooth vs anything | Smooth is a real answer, not a default. Use it when the track is genuinely neither dark nor bright at mid energy. |

### 3.5 Secondary, mixed and unknown

- `mood_secondary` only for a real second character: a beat switch, a bright
  chorus over dark verses. Usually empty.
- `mixed` only when no section dominates.
- Claude: `unknown` when there are no audio features **and** you don't know
  the song. Don't infer mood from genre alone.

### 3.6 Using the audio features (Claude)

The features are vendor estimates in the Spotify style.
- `energy` is fairly reliable.
- `valence` (≈ brightness) is only moderately reliable, and reads tense or angry
  music as bright. Rap with high valence and a menacing delivery is not
  Uplifting.
- `tempo` is often double or half the felt tempo (§5).
- `danceability` says little about mood; don't use it for the cell.

When you know the song, your knowledge of how it sounds outranks the features.
When you don't, the features are your main evidence: say so with a lower
confidence.

---

## 4. Themes and texture

| Field | Values | Rules |
|---|---|---|
| `themes` | 0–2 of: love, heartbreak, flex, party, introspection, struggle, storytelling, empowerment, violence / death (the last is a candidate, for the owner to keep or drop) | What the words are about. Only from the lyrics or a confident memory of them. |
| `themes_basis` | `lyrics` / `memory` / `none` | Where the themes came from. `none` means `themes` is empty. |
| `texture` | 0–3 of: heavy bass, groovy, dreamy, acoustic, double-time | How it sounds, beyond the grid. |

`double-time` means a fast surface (hi-hats or rap flow) over a half-time beat.

---

## 5. Tempo feel *(owner forms only)*

The owner records `tempo_feel` as `fast` / `mid` / `slow` / `double_time`.
Claude doesn't; the sound layer computes it (plan §4.1), and the owner's answers
validate that rule.

---

## 6. Confidence

Each of `genre_primary` and `mood_primary` gets `high` / `medium` / `low`.
- **high:** you know the track, or the evidence agrees at track level.
- **medium:** album-level evidence, or features plus a general sense of the
  artist.
- **low:** artist-level only, or features alone.

The owner's forms have one sure / unsure column instead.

---

## 7. Claude's output

One JSON object per packet, one per line, in `docs/labels/verdicts/chunk_NNN.jsonl`:

```json
{"id": "...", "genre_primary": "Hip-Hop", "genre_secondary": null,
 "genre_sub": ["cloud rap"], "genre_confidence": "high",
 "mood_primary": "Moody", "mood_secondary": null, "energy": "mid",
 "brightness": "dark", "mood_confidence": "medium",
 "themes": ["struggle"], "themes_basis": "memory", "texture": ["heavy bass"],
 "content_sha256": "<from the packet>",
 "labeller_model": "claude-opus-5-5", "rubric_version": "v0"}
```

- `labeller_model` is the exact model ID, the same on every line of a chunk.
- Decide each track on its own evidence. Tracks are grouped by album only so
  related evidence is read together; a sibling's answer is not evidence.
- No notes or explanations in the output.

---

## 8. Anchors

Examples are picked by the owner from the **development set only**, one or two
per grid cell and per family, after the first development round. Test-set
tracks are never anchors.

*(empty in v0)*

---

## Changelog

- **v0, genre pass** (2026-12-21): the owner deferred genre to the labellers and
  added the holiday tag (§2.4). §2.3 rules 6 and 7 record how split calls were
  settled across the library.
- **v0** (2026-12-07): first draft from plan §4 and the owner's Q1/Q8 answers.
  Waiting on Q3 (Hip-Hop split), Q4 (names) and the first development round.
- **v0, wording fix** (2026-12-08): the candidate theme is spelled `violence /
  death` in the list. A labeller had copied "(candidate)" into a verdict; the
  validator caught it. No rule changed.
- **v0, names** (2026-12-09): the owner named the mood cells (Q4). Aggressive →
  Dark, Driving → Energy, Euphoric → Uplifting, Brooding → Moody, Cruising →
  Smooth, Feel-good → Happy, Melancholy → Sad, Chill → Chill, Warm → Vibe.
  Same cells, same rules; the dev verdicts were renamed one-for-one.
- **v0, names again** (2026-12-14): the owner reworked the names in a
  question-by-question session, reusing their old playlist mood words where they
  fit. Intense → Dark, Hype → Energy, Easy → Smooth, Upbeat → Happy, Somber →
  Sad, Mellow → Chill, Cozy → Vibe; Uplifting and Moody stay. Same cells and
  rules; descriptions for Dark, Smooth and Sad reworded; a note added that the
  Dark and Energy cells are single boxes, not the whole dark column or high row.
