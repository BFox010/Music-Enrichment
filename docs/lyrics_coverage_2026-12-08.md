# Lyrics coverage check — LRCLIB (2026-12-08)

**Question:** could a lyrics source support the `themes` field and a "sad words,
upbeat sound" flag (owner request, 2026-12-07)? Not decided; this measures
coverage first.

**Method.** 210 library tracks outside the test and development sets, 70 per
Last.fm listener band, picked by a seeded hash. Each was looked up on
lrclib.net (`/api/get` with artist, title, album and duration, then
`/api/search`). Only artist and title were sent. **No lyrics were stored:** the
results keep flags only (found, instrumental, name match, duration within 5 s).

| Listener band | Found | Has lyrics | Instrumental | Name and duration match |
|---|---|---|---|---|
| < 10k | 47 / 70 (67%) | 43 (61%) | 4 | 35 (50%) |
| 10k–50k | 67 / 70 (96%) | 59 (84%) | 8 | 51 (73%) |
| > 50k | 70 / 70 (100%) | 70 (100%) | 0 | 64 (91%) |

**Reading.**
- Coverage is near-complete for popular tracks and weakest for obscure ones,
  the band where Claude's memory of the words is also weakest.
- "Name and duration match" is a lower bound on correct matches: a found track
  with a different edit length may still be the right song. Wrong-song matches
  weren't measured by hand.
- LRCLIB also marks instrumentals, which lets `themes` be empty on purpose
  rather than unknown.

**If adopted:** lyrics live only in the gitignored `.cache/` (they are
copyrighted); packets carry an availability flag and a hash; `themes_basis`
records `lyrics`. The mood cell never uses them (Q8).
