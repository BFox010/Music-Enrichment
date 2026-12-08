"use strict";

// F-03: the browser must resolve a scrobble through every identity the track
// carries (its own name pair plus every alias Phase 4e folded into it), the
// same way app.metrics._track_index() already does server-side. Without
// this, a play logged under a historical artist credit passes the server's
// alias-aware integrity check but silently disappears from client-computed
// windows, drill-downs, and cross-filter totals.
//
// data-processing.js has no module system by design (it is loaded as a plain
// global via <script defer> on the main thread and importScripts() inside
// the worker, so a bundler/ESM step would defeat the point). vm.runInThisContext
// executes its source the same way a browser <script> tag would, attaching
// its top-level `function` declarations to the Node process's global object.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = fs.readFileSync(path.join(__dirname, "data-processing.js"), "utf8");
vm.runInThisContext(SRC, { filename: "data-processing.js" });

function track(artist, trackName, aliases) {
  return {
    artist,
    track: trackName,
    artist_normalized: artist.toLowerCase(),
    track_normalized: trackName.toLowerCase(),
    identity_aliases: aliases || [],
    genres: [],
    mood_tags: [],
  };
}

function scrobble(artist, trackName, stamp, extra) {
  const year = Number(stamp.slice(0, 4));
  const month = Number(stamp.slice(5, 7));
  return Object.assign(
    {
      artist,
      track: trackName,
      artist_normalized: artist.toLowerCase(),
      track_normalized: trackName.toLowerCase(),
      scrobbled_at: `${stamp}T12:00:00Z`,
      year,
      month,
    },
    extra
  );
}

test("aliasKeys returns every distinct alias key, normalized", () => {
  const t = track("Clipse, Pharrell Williams", "So Far Ahead", [
    ["Clipse", " So Far Ahead "],
    ["clipse", "so far ahead"], // same key once normalized
  ]);
  assert.deepEqual(aliasKeys(t), ["clipse\x00so far ahead"]);
});

test("aliasKeys ignores malformed alias entries", () => {
  const t = track("A", "song", [["only-one-element"], "not-an-array", null, [1, 2, 3]]);
  assert.deepEqual(aliasKeys(t), []);
});

test("aliasKeys is empty when the field is missing entirely", () => {
  // The slim payload omits identity_aliases for rows with nothing to say.
  const t = track("A", "song", []);
  delete t.identity_aliases;
  assert.deepEqual(aliasKeys(t), []);
});

test("buildTrackIndex resolves a scrobble that only matches through an alias", () => {
  const t = track("Clipse, Pharrell Williams", "So Far Ahead", [["clipse", "so far ahead"]]);
  const idx = buildTrackIndex([t]);
  const s = scrobble("Clipse", "So Far Ahead", "2025-01-01");
  assert.equal(idx.get(trackKey(s)), 0);
});

test("buildTrackIndex never lets an alias shadow a track that owns that name outright", () => {
  const real = track("A", "song", []);
  const merged = track("A B", "song", [["a", "song"], ["a b", "song"]]);
  const idx = buildTrackIndex([real, merged]);
  assert.equal(idx.get("a\x00song"), 0);
  assert.equal(idx.get("a b\x00song"), 1);
});

test("attachWindows sums plays logged under an alias into the same track", () => {
  const t = track("Clipse, Pharrell Williams", "So Far Ahead", [["clipse", "so far ahead"]]);
  const scrobbles = [
    scrobble("Clipse", "So Far Ahead", "2025-01-01"),
    scrobble("Clipse, Pharrell Williams", "So Far Ahead", "2025-01-02"),
  ];
  attachWindows([t], scrobbles);
  const totalPy = Object.values(t.py).reduce((a, b) => a + b, 0);
  assert.equal(totalPy, 2);
});

test("attachWindows leaves a track untouched when nothing scrobbled matches it", () => {
  const t = track("Nobody", "Nothing", []);
  const scrobbles = [scrobble("Somebody Else", "Something Else", "2025-01-01")];
  attachWindows([t], scrobbles);
  assert.equal(t.py, undefined);
});

test("buildCube resolves the track index for an alias-only scrobble", () => {
  const t = track("Clipse, Pharrell Williams", "So Far Ahead", [["clipse", "so far ahead"]]);
  const scrobbles = [scrobble("Clipse", "So Far Ahead", "2025-01-01", { hour: 5, day_of_week: 1 })];
  const cube = buildCube([t], scrobbles);
  assert.equal(cube.track[0], 0);
});

test("buildCube marks an unmatched scrobble with no track index", () => {
  const t = track("Somebody", "Something", []);
  const scrobbles = [scrobble("Nobody", "Nothing", "2025-01-01", { hour: 5, day_of_week: 1 })];
  const cube = buildCube([t], scrobbles);
  assert.equal(cube.track[0], -1);
});

// ── Server/client arbitration parity ──
//
// Being alias-aware is not enough: both sides must resolve a contested key to
// the *same* track. app.metrics._track_index() assigns primary keys
// unconditionally and only setdefaults aliases, so owning a name outright
// always beats another row claiming it as an alias. Mirroring that with
// first-writer-wins for both — as the first pass at F-03 did — makes the
// winner depend on row order, and the dashboard then contradicts the API it
// was built to agree with.

test("buildTrackIndex gives a name's owner precedence regardless of row order", () => {
  const real = track("A", "song", []);
  const merged = track("A B", "song", [["a", "song"], ["a b", "song"]]);

  for (const rows of [[real, merged], [merged, real]]) {
    const idx = buildTrackIndex(rows);
    assert.equal(rows[idx.get("a\x00song")], real, "owner must win either order");
    assert.equal(rows[idx.get("a b\x00song")], merged);
  }
});

test("buildTrackIndex keeps the first claimant of a key nobody owns", () => {
  const first = track("X", "one", [["ghost", "song"]]);
  const second = track("Y", "two", [["ghost", "song"]]);
  const rows = [first, second];
  const idx = buildTrackIndex(rows);
  assert.equal(rows[idx.get("ghost\x00song")], first);
});

// ── One scrobble counts once ──
//
// Summing every key a track claims credited a play on a contested key to both
// the row that owns the name and the row listing it as an alias, inflating
// totals rather than merely misattributing them. Each scrobble resolves
// through the index to exactly one track, as app.metrics._lookup() does.

test("attachWindows credits a contested key to one track only", () => {
  const real = track("A", "song", []);
  const merged = track("A B", "song", [["a", "song"]]);
  const scrobbles = [scrobble("A", "song", "2020-01-01")];

  attachWindows([real, merged], scrobbles);

  const plays = (t) => Object.values(t.py || {}).reduce((a, b) => a + b, 0);
  assert.equal(plays(real) + plays(merged), 1);
  assert.equal(plays(real), 1, "the row owning the name takes the play");
  assert.equal(merged.py, undefined);
});

test("attachWindows totals still match the scrobble count across alias splits", () => {
  const t = track("Clipse, Pharrell Williams", "So Far Ahead", [["clipse", "so far ahead"]]);
  const scrobbles = [
    scrobble("Clipse", "So Far Ahead", "2020-01-01"),
    scrobble("Clipse", "So Far Ahead", "2020-02-01"),
    scrobble("Clipse, Pharrell Williams", "So Far Ahead", "2020-03-01"),
  ];

  attachWindows([t], scrobbles);

  assert.equal(Object.values(t.py).reduce((a, b) => a + b, 0), scrobbles.length);
});

test("buildCube agrees with attachWindows on the same fixture", () => {
  const real = track("A", "song", []);
  const merged = track("A B", "song", [["a", "song"]]);
  const rows = [real, merged];
  const scrobbles = [
    scrobble("A", "song", "2020-01-01", { season: "winter", hour: 3, day_of_week: 1 }),
    scrobble("A B", "song", "2020-01-02", { season: "winter", hour: 3, day_of_week: 1 }),
  ];

  const cube = buildCube(rows, scrobbles);
  attachWindows(rows, scrobbles);

  assert.deepEqual(Array.from(cube.track), [0, 1]);
  const plays = (t) => Object.values(t.py || {}).reduce((a, b) => a + b, 0);
  assert.equal(plays(real) + plays(merged), scrobbles.length);
});

// #120: the app bar read meta.scrobbleRange, which only the sample library
// sets, so live data always showed "—".
test("scrobbleYearRange spans the years present", () => {
  assert.equal(scrobbleYearRange({ 2019: 4, 2016: 1, 2026: 9 }), "2016–2026");
  assert.equal(scrobbleYearRange({ 2024: 3 }), "2024");
  assert.equal(scrobbleYearRange({}), "");
  assert.equal(scrobbleYearRange(undefined), "");
});

test("a single-file load clears the cube", () => {
  const prev = {
    meta: { trackCount: 1, scrobbleCount: 1 },
    tracks: [{ artist: "Old" }],
    scrobbles: { total: 1 },
  };
  const tracksOnly = processLibrary([track("New", "Song")], null);
  assert.equal(tracksOnly.cube, null);

  const next = loadedState(prev, tracksOnly);
  assert.equal(next.cube, null);
  assert.equal(next.data.tracks[0].artist, "New");
  assert.equal(next.data.scrobbles, prev.scrobbles, "the side not loaded is kept");
  assert.equal(next.data.meta.isSample, false);
});

test("a full load carries its own cube", () => {
  const both = processLibrary(
    [track("A", "T")],
    [scrobble("A", "T", "2026-03-01")],
  );
  const next = loadedState({ meta: {} }, both);
  assert.ok(next.cube);
  assert.equal(next.data.meta.scrobbleCount, 1);
});

test("an empty load changes nothing", () => {
  assert.equal(loadedState({ meta: {} }, { nt: null, ns: null }), null);
  assert.equal(loadedState({ meta: {} }, null), null);
});

// #113: localStorage throws when site storage is blocked, and the prefs were
// read during first render, so a blocked browser got a blank page.
test("preferences survive blocked storage", () => {
  const saved = globalThis.localStorage;
  globalThis.localStorage = {
    getItem() { throw new Error("SecurityError"); },
    setItem() { throw new Error("SecurityError"); },
  };
  try {
    assert.equal(readPref("ml.density"), null);
    assert.doesNotThrow(() => writePref("ml.density", "compact"));
  } finally {
    globalThis.localStorage = saved;
  }
});

// #90: chip dot and chart line share a colour keyed to the artist, so a toggle
// must never repaint anyone else.
test("colour slots: new picks take the lowest free slot", () => {
  assert.deepEqual(assignColorSlots(null, ["A", "B", "C"], 8), { A: 0, B: 1, C: 2 });
});

test("colour slots: deselecting frees only that slot, survivors keep theirs", () => {
  const first = assignColorSlots(null, ["A", "B", "C", "D"], 8);
  const dropped = assignColorSlots(first, ["A", "C", "D"], 8);
  assert.deepEqual(dropped, { A: 0, C: 2, D: 3 });
  const added = assignColorSlots(dropped, ["E", "A", "C", "D"], 8);
  assert.deepEqual(added, { A: 0, C: 2, D: 3, E: 1 }, "E reuses B's freed slot");
});

test("colour slots: eight picks from eight colours never collide", () => {
  const s = assignColorSlots({ x: 5 }, ["a", "b", "c", "d", "e", "f", "g", "h"], 8);
  assert.equal(new Set(Object.values(s)).size, 8);
  assert.equal(s.x, undefined, "an unselected artist holds no slot");
});

test("colour slots: past the palette, extras share without moving anyone", () => {
  const eight = assignColorSlots(null, ["a", "b", "c", "d", "e", "f", "g", "h"], 8);
  const nine = assignColorSlots(eight, ["a", "b", "c", "d", "e", "f", "g", "h", "i"], 8);
  for (const k of Object.keys(eight)) assert.equal(nine[k], eight[k]);
  assert.equal(nine.i, 0);
});

test("picker chips: selected first by play count, then the filter's matches", () => {
  const ranked = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"].map((name, i) => ({ name, total: 50 - i }));
  const sel = new Set(["Epsilon", "Beta"]);
  const all = orderPickerChips(ranked, sel, "", 10);
  assert.deepEqual(all.chips.map((a) => a.name), ["Beta", "Epsilon", "Alpha", "Gamma", "Delta"]);
  assert.deepEqual(all.picked.map((a) => a.name), ["Beta", "Epsilon"]);

  const filtered = orderPickerChips(ranked, sel, "ta", 10);
  assert.deepEqual(filtered.chips.map((a) => a.name), ["Beta", "Epsilon", "Delta"],
    "a selected chip stays visible even when the filter excludes it");

  const capped = orderPickerChips(ranked, sel, "", 3);
  assert.deepEqual(capped.chips.map((a) => a.name), ["Beta", "Epsilon", "Alpha"]);
  assert.equal(capped.hidden, 2);

  const queued = orderPickerChips(ranked, sel, "", 10, true);
  assert.deepEqual(queued.chips.map((a) => a.name), ["Epsilon", "Beta", "Alpha", "Gamma", "Delta"],
    "bySelection keeps picks in the order they were made");
});

// #120: a season the new timeframe empties is inert on screen, so a selection
// on it could not be clicked off.
test("dropEmptySeason clears only a season the window has no plays in", () => {
  const sel = { hour: 9, dow: null, season: "summer" };
  assert.deepEqual(dropEmptySeason(sel, { summer: 0, fall: 4 }), { hour: 9, dow: null, season: null });
  assert.equal(dropEmptySeason(sel, { summer: 3 }), sel, "unchanged object, so React bails out");
  const none = { hour: null, dow: null, season: null };
  assert.equal(dropEmptySeason(none, { summer: 0 }), none);
});

// #120: a scrobble file not named "scrobble…" was loaded as tracks, and a
// malformed .json threw out of the drop handler with no message.
test("detectDropKind goes by row shape, not file name", () => {
  const sc = { artist: "A", track: "T", scrobbled_at: "2024-01-01T00:00:00Z", hour: 0, day_of_week: 0 };
  const tr = { canonical_track_id: "norm:a|t", artist: "A", track: "T", play_count: 3 };
  assert.equal(detectDropKind([sc, sc]), "scrobbles");
  assert.equal(detectDropKind([tr]), "tracks");
  assert.equal(detectDropKind([{ artist: "A", track: "T" }]), "tracks");
  assert.equal(detectDropKind([{ hour: 3, day_of_week: 2 }]), "scrobbles");
  assert.equal(detectDropKind([{ foo: 1 }, 7, null]), null);
  assert.equal(detectDropKind([]), null);
});

test("parseDropText reads JSONL or a JSON array and throws on a broken array", () => {
  assert.deepEqual(parseDropText('{"a":1}\n\n{"a":2}\n'), [{ a: 1 }, { a: 2 }]);
  assert.deepEqual(parseDropText(' [{"a":1}] '), [{ a: 1 }]);
  assert.throws(() => parseDropText('[{"a":1},'));
  assert.deepEqual(parseDropText(""), []);
});

// #142: the Albums page reads the cover off normalized tracks, so the field
// has to survive normalization (and /tracks.min.jsonl's projection).
test("normalizeTrack carries artwork_url through as art", () => {
  assert.equal(normalizeTrack({ artist: "A", track: "T", artwork_url: "https://x/c.jpg" }, 0).art, "https://x/c.jpg");
  assert.equal(normalizeTrack({ artist: "A", track: "T" }, 0).art, null);
});

// #59: the shared timeframe reaches the API as window_predicate's grammar.
test("windowParam maps each timeframe onto the server's window forms", () => {
  adoptAnchor({ curYear: 2026, lastYear: 2025, curMonthKey: "2026-10", lastMonthKey: "2026-09",
    curSeasonKey: "2026-fall", lastSeasonKey: "2026-summer", curWeekKey: "2026-W43", lastWeekKey: "2026-W01" });
  assert.equal(windowParam("all"), "");
  assert.equal(windowParam("year_this"), "2026");
  assert.equal(windowParam("month_last"), "2026-09");
  assert.equal(windowParam("season_this"), "2026-fall");
  assert.equal(windowParam("week_this"), "2026-10-19:2026-10-25");
  // 2026-W01 starts in the previous calendar year.
  assert.equal(windowParam("week_last"), "2025-12-29:2026-01-04");
});

// #140: album rows open /api/album-history by an id the server derives the
// same way (app/metrics.py::_album_id); these are its outputs.
test("albumId matches the server's album ids", () => {
  assert.equal(albumId("Tame Impala", "Currents"), "dGFtZSBpbXBhbGEAY3VycmVudHM");
  assert.equal(albumId(" Beyoncé ", "Été"), "YmV5b25jw6kAw6l0w6k");
  assert.equal(albumId("", "x"), "");
});

test("album spread includes zero-play library tracks and matches server defaults", () => {
  const tracks = [
    ...[5, 2, 0].map((play, i) => ({ artist: i === 0 ? " A " : "A", album: "Record", play, week: i < 2 ? 1 : 0 })),
    ...[0, 0].map((play) => ({ artist: "A", album: "Silent", play })),
    { artist: "A", album: "Single", play: 20, week: 1 },
    ...[1, 1].map((play) => normalizeTrack({ album: "Missing artist", play }, play)),
  ];
  const all = computeAlbums(tracks);
  assert.deepEqual(all.map(({ album, track_count, plays, spread }) => [album, track_count, plays, spread]), [
    ["Record", 3, 7, 0.545], ["Silent", 2, 0, 0],
  ]);
  const window = computeAlbums(tracks, { playOf: (t) => t.week, windowed: true });
  assert.deepEqual(window.map(({ album, track_count, plays, spread }) => [album, track_count, plays, spread]), [
    ["Record", 3, 2, 0.631],
  ]);
  tracks[1].week = 0;
  assert.equal(computeAlbums(tracks, { playOf: (t) => t.week, windowed: true })[0].track_count, 3);
});

test("genre percentiles use finite values and only the primary genre", () => {
  const tracks = Array.from({ length: 20 }, (_, i) => ({ genres: ["Rock", "Jazz"], af: { energy: i, valence: i < 19 ? i : null } }));
  tracks.push({ genres: ["Rock"], af: { energy: Infinity } });
  tracks.push({ genres: ["Jazz", "Rock"], af: { energy: 200 } });
  const ranges = audioGenreRanges(tracks, "energy");
  assert.deepEqual([...ranges.keys()], ["Rock"]);
  const [low, high] = ranges.get("Rock");
  assert.ok(Math.abs(low - 0.95) < 1e-9);
  assert.ok(Math.abs(high - 18.05) < 1e-9);
  assert.equal(audioGenreRanges(tracks, "valence").size, 0);
});

test("quadrant labels use observed classifier tags in count order", () => {
  const tracks = [
    { af: { energy: 0.9, valence: 0.6 }, moods: ["Moody", "Dance"], mood_source: "centroid" },
    { af: { energy: 0.7, valence: 0.7 }, moods: ["Moody"], mood_source: "centroid" },
    { af: { energy: 0.9, valence: 0.6 }, moods: ["Happy"], mood_source: "audit" },
    { af: { energy: 0.5 }, moods: ["Sad"], mood_source: "centroid" },
  ];
  assert.deepEqual([...audioQuadrantMoods(tracks).values()], [["Moody", "Dance"]]);
});

test("audio feature tails include ties and strips use equal midranks", () => {
  const tracks = [0.1, 0.5, 0.9, 0.9].map((energy, i) => normalizeTrack({ artist: "A", track: String(i), audio_features: { energy } }, i));
  const rated = audioFeatureDistribution(tracks, "energy");
  assert.deepEqual(rated.map((t) => t._topPercent), [100, 75, 50, 50]);
  assert.deepEqual(rated.map((t) => t._bottomPercent), [25, 50, 100, 100]);
  assert.deepEqual(rated.map((t) => t._percentile), [0.125, 0.375, 0.75, 0.75]);
  assert.equal(tracks[0]._percentile, undefined);
});

test("audio distributions handle empty, singleton, identical and invalid values", () => {
  assert.deepEqual(audioFeatureDistribution([], "energy"), []);
  const tracks = [0, 0, null, undefined, NaN, Infinity, "0.8"].map((energy, i) => normalizeTrack({ artist: "A", track: String(i), audio_features: { energy } }, i));
  const rated = audioFeatureDistribution(tracks, "energy");
  assert.equal(rated.length, 2);
  for (const t of rated) {
    assert.equal(t._percentile, 0.5);
    assert.equal(t._topPercent, 100);
    assert.equal(t._bottomPercent, 100);
  }
  assert.equal(audioFeatureDistribution(tracks.slice(0, 1), "energy")[0]._percentile, 0.5);
});

test("audio distributions sort exact ties alphabetically without merging nearby values", () => {
  const rows = [
    { i: 0, artist: "Z", track: "T", af: { energy: 0.99 } },
    { i: 1, artist: "A", track: "T", af: { energy: 0.99 } },
    { i: 2, artist: "A", track: "T", af: { energy: 0.991 } },
  ];
  const rated = audioFeatureDistribution(rows, "energy");
  assert.deepEqual(rated.map((t) => t.i), [1, 0, 2]);
  assert.equal(rated[0]._percentile, rated[1]._percentile);
  assert.ok(rated[2]._percentile > rated[1]._percentile);
});

test("energy and valence quadrants use the midpoint and decline missing inputs", () => {
  assert.equal(audioMoodQuadrant(0.8, 0.8), "Happy / upbeat");
  assert.equal(audioMoodQuadrant(0.8, 0.2), "Intense / angry");
  assert.equal(audioMoodQuadrant(0.2, 0.8), "Calm / content");
  assert.equal(audioMoodQuadrant(0.2, 0.2), "Sad / low");
  assert.equal(audioMoodQuadrant(0.5, 0.5), "Happy / upbeat");
  assert.equal(audioMoodQuadrant(null, 0.8), null);
  assert.equal(audioMoodQuadrant(0.8, NaN), null);
});

test("normalization retains audio provenance and available raw inputs including mode zero", () => {
  const af = { energy: 0.5, source: "exportify", tempo: 124, loudness: -5, mode: 0 };
  assert.deepEqual(normalizeTrack({ audio_features: af }, 0).af, af);
});

test("season keys name winter for its ending year", () => {
  for (const [date, expected] of [["2025-12-01", "2026-winter"], ["2026-02-28", "2026-winter"], ["2026-03-01", "2026-spring"]]) {
    assert.equal(seasonKeyOf(new Date(`${date}T12:00:00Z`)), expected);
  }
});

test("windows and cube keep December with January and February", () => {
  const rows = ["2025-12-01", "2026-01-01", "2026-02-28", "2026-03-01"].map((date) =>
    scrobble("A", "song", date, { season: date.endsWith("03-01") ? "spring" : "winter" }));
  const tracks = [track("A", "song")];
  const windows = buildPlayWindows(rows, buildTrackIndex(tracks));
  assert.equal(ANCHOR.curSeasonKey, "2026-spring");
  assert.equal(ANCHOR.lastSeasonKey, "2026-winter");
  assert.equal(windows.get(0).ts, 1);
  assert.equal(windows.get(0).ls, 3);
  assert.deepEqual(Array.from(buildCube(tracks, rows).tf, (bits) => bits & 12), [8, 8, 8, 4]);
  delete rows[0].month;
  assert.equal(buildPlayWindows(rows, buildTrackIndex(tracks)).get(0).ls, 3);
});

test("vibeColor spans indigo to amber across the range and refuses missing features", () => {
  const r = vibeRange([0.2, 0.3, 0.4, 0.5, 0.6]);
  assert.match(vibeColor(0.2, 0.2, r, r), /^hsl\(255 /);
  assert.match(vibeColor(0.6, 0.6, r, r), /^hsl\(40 /);
  assert.equal(vibeColor(null, 0.5, r, r), null);
  assert.equal(vibeRange([null, undefined]), null);
  assert.deepEqual(vibeRange([0.5, 0.5]), [0.45, 0.55]);
});

test("chapterMoodLine names the lifted moods, or falls back to the commonest", () => {
  assert.equal(chapterMoodLine({ moods: [{ mood: "Sad", share: 0.2, lift: 1.6 }, { mood: "Slow", share: 0.3, lift: 1.2 }] }),
    "More Sad & Slow than usual");
  assert.equal(chapterMoodLine({ moods: [{ mood: "Moody", share: 0.4, lift: 1.02 }] }), "Steady, mostly Moody");
  assert.equal(chapterMoodLine({ moods: [] }), null);
});

test("placePins gives the busiest flag first pick and stacks or drops the rest", () => {
  const c = (x, y, priority) => ({ x, y, w: 30, h: 30, priority });
  // Three flags at one spot: the busiest gets the short stem, then 44, then nothing fits.
  assert.deepEqual(placePins([c(100, 200, 1), c(100, 200, 9), c(100, 200, 5)], [14, 44]),
    [{ index: 1, stem: 14 }, { index: 2, stem: 44 }]);
  // Far apart: everyone keeps the short stem.
  assert.deepEqual(placePins([c(0, 200, 1), c(100, 200, 1)], [14, 44]).map((p) => p.stem), [14, 14]);
  // A head that would leave the top of the canvas is not placed.
  assert.deepEqual(placePins([c(50, 30, 1)], [14, 44]), []);
});

test("rollSelection drops the oldest pick and adds the next one down, wrapping at the end", () => {
  const ranked = ["A", "B", "C", "D", "E"];
  let s = ["A", "B", "C"];
  const seen = [];
  for (let i = 0; i < 4; i++) { s = rollSelection(ranked, new Set(s)); seen.push(s.join("")); }
  // After the wrap, A (just added from the top) stays and D, the oldest, goes.
  assert.deepEqual(seen, ["BCD", "CDE", "DEA", "EAB"]);
  // A manual pick is the newest: the next one comes from below it, skipping names already picked.
  assert.deepEqual(rollSelection(ranked, new Set(["A", "D", "B"])), ["D", "B", "C"]);
  // Nothing to roll into, or a name the list no longer has.
  assert.deepEqual(rollSelection(ranked, new Set(ranked)), ranked);
  assert.deepEqual(rollSelection(ranked, new Set(["Gone"])), []);
});

test("moodWheelOrder keeps the wheel and files unknown moods after it", () => {
  assert.deepEqual(moodWheelOrder(["Slow", "Zesty", "Happy", "Dark", "Calm"]), ["Happy", "Dark", "Slow", "Calm", "Zesty"]);
});

test("seasonHeadline names lifted moods and compares the vibe", () => {
  const data = {
    mood_profile: [
      { mood: "Moody", share: 0.25, rest_share: 0.2 },   // x1.25
      { mood: "Dark", share: 0.10, rest_share: 0.07 },   // x1.43
      { mood: "Sad", share: 0.02, rest_share: 0.005 },   // too small a share to name
      { mood: "Happy", share: 0.05, rest_share: 0.08 },
    ],
    vibe: { valence: 0.44, rest_valence: 0.49, energy: 0.695, rest_energy: 0.70 },
  };
  const h = seasonHeadline(data, "Winter");
  assert.equal(h.title, "Winter runs Dark & Moody");
  assert.equal(h.vibe, "darker than the rest of your year");
  const flat = seasonHeadline({ mood_profile: [{ mood: "Moody", share: 0.2, rest_share: 0.2 }],
    vibe: { valence: 0.5, rest_valence: 0.5, energy: 0.6, rest_energy: 0.6 } }, "Fall");
  assert.equal(flat.title, "Fall keeps your usual balance");
  assert.equal(flat.vibe, "the same energy as the rest of your year");
  assert.equal(seasonHeadline({}, "Spring").vibe, null);
  assert.equal(seasonHeadline({}, "Spring").title, "Not enough mood data for spring yet");
  const only = seasonHeadline({ mood_profile: [{ mood: "Dark", share: 1, rest_share: 0 }, { mood: "Happy", share: 0, rest_share: 1 }] }, "Winter");
  assert.equal(only.title, "Winter runs Dark", "a mood only this season has still leads");
});

test("compassRange pads close points and stays inside 0-1", () => {
  assert.deepEqual(compassRange([0.70, 0.72], 0.1), [0.66, 0.76]);
  assert.deepEqual(compassRange([0.02, 0.98], 0.1), [0, 1]);
  assert.deepEqual(compassRange([null], 0.1), [0, 1]);
});


test("windowSpan turns each window form into calendar dates", () => {
  assert.equal(windowSpan(""), null);
  assert.deepEqual(windowSpan("2025"), { from: "2025-01-01", to: "2025-12-31" });
  assert.deepEqual(windowSpan("2024-02"), { from: "2024-02-01", to: "2024-02-29" });
  assert.deepEqual(windowSpan("2026-winter"), { from: "2025-12-01", to: "2026-02-28" });
  assert.deepEqual(windowSpan("2026-fall"), { from: "2026-09-01", to: "2026-11-30" });
  assert.deepEqual(windowSpan("2026-11-30:2026-12-06"), { from: "2026-11-30", to: "2026-12-06" });
});

test("spanIndexes finds the periods a span overlaps", () => {
  const years = ["2023", "2024", "2025", "2026"];
  assert.deepEqual(spanIndexes(years, windowSpan("2026-winter")), [2, 3]);
  assert.deepEqual(spanIndexes(years, windowSpan("2024-06")), [1, 1]);
  assert.equal(spanIndexes(years, windowSpan("2030")), null);
  const months = ["2026-10", "2026-11", "2026-12"];
  assert.deepEqual(spanIndexes(months, windowSpan("2026-11-30:2026-12-06")), [1, 2]);
  assert.equal(spanIndexes(months, null), null);
});

test("chapterForSpan picks the chapter a window ends in, else the one before", () => {
  const chapters = [
    { id: "2026-summer", start: "2026-06", end: "2026-08" },
    { id: "2026-fall", start: "2026-09", end: "2026-11" },
  ];
  assert.equal(chapterForSpan(chapters, windowSpan("2026-07")).id, "2026-summer");
  assert.equal(chapterForSpan(chapters, windowSpan("2026-12")).id, "2026-fall", "no winter chapter yet");
  assert.equal(chapterForSpan(chapters, windowSpan("2019")), null);
});

test("quietSuggestion tries the last period, then only wider windows", () => {
  const counts = { week_this: 0, week_last: 40, month_this: 3, month_last: 900, season_this: 3, year_this: 5000 };
  assert.equal(quietSuggestion("week_this", counts, 25), "week_last");
  assert.equal(quietSuggestion("month_this", counts, 25), "month_last");
  assert.equal(quietSuggestion("month_this", counts, 1000), "year_this");
  assert.equal(quietSuggestion("season_this", { season_last: 10 }, 25), "all");
  assert.equal(quietSuggestion("week_last", counts, 25), "month_last", "never narrower than the window");
});

test("cubeWindowCounts counts every scrobble per timeframe, matched or not", () => {
  const tf = new Uint8Array([TF_BITS.month_this | TF_BITS.year_this, TF_BITS.year_this, 0]);
  const counts = cubeWindowCounts({ n: 3, tf, track: new Int32Array([-1, 0, 0]) });
  assert.equal(counts.all, 3);
  assert.equal(counts.year_this, 2);
  assert.equal(counts.month_this, 1, "an unmatched scrobble still counts");
  assert.equal(counts.week_this, 0);
  assert.equal(cubeWindowCounts(null), null);
});


test("hourLabel reads a clock hour, wrapping and with minutes", () => {
  assert.equal(hourLabel(0), "12am");
  assert.equal(hourLabel(13), "1pm");
  assert.equal(hourLabel(21.5), "9:30pm");
  assert.equal(hourLabel(25), "1am");
  assert.equal(hourLabel(-1), "11pm");
});

test("daypartHeadline names the busiest part of the day", () => {
  const h = daypartHeadline({ night: 10, morning: 5, afternoon: 20, evening: 65 });
  assert.equal(h.title, "You're an evening listener");
  assert.equal(h.share, 0.65);
  assert.equal(daypartHeadline({}), null);
});

test("routineShift measures the move the short way round the clock", () => {
  assert.equal(hourShift(23, 1), 2);
  assert.equal(hourShift(1, 23), -2);
  const r = routineShift([{ year: 2020, mean_hour: 16 }, { year: 2026, mean_hour: 21.5 }]);
  assert.deepEqual([r.hours, r.later], [5.5, true]);
  assert.equal(routineShift([{ year: 2020, mean_hour: 22 }, { year: 2021, mean_hour: 22.6 }]), null);
  assert.equal(routineShift([{ year: 2020, mean_hour: 22 }]), null);
});

test("fmtMinutes", () => {
  assert.equal(fmtMinutes(45), "45 min");
  assert.equal(fmtMinutes(130), "2h 10m");
  assert.equal(fmtMinutes(120), "2h");
});

test("unwrapHours steps the short way and skips unknown years", () => {
  assert.deepEqual(unwrapHours([22, 23.5, 1, null, 2]), [22, 23.5, 25, null, 26]);
  assert.equal(routineShift([{ year: 2020, mean_hour: 16 }, { year: 2021, mean_hour: null }]), null);
});

test("tracksStory: half the plays, once-heard, top decade, curve ends", () => {
  const rows = [
    { artist: "A", track: "t1", release_year: 2014, play: 10 },
    { artist: "A", track: "t2", release_year: 2016, play: 6 },
    { artist: "B", track: "t3", release_year: 1999, play: 2 },
    { artist: "C", track: "t4", release_year: null, play: 1 },
    { artist: "D", track: "t5", release_year: 2001, play: 1 },
    { artist: "E", track: "t6", release_year: 2002, play: 0 },
  ];
  const s = tracksStory(rows, (t) => t.play);
  assert.equal(s.tracks, 6);
  assert.equal(s.played, 5);
  assert.equal(s.plays, 20);
  assert.equal(s.artists, 4);
  assert.equal(s.half, 1);
  assert.equal(s.once, 2);
  assert.equal(s.top.track.track, "t1");
  assert.equal(s.top.share, 0.5);
  assert.equal(s.decade.decade, 2010);
  assert.equal(s.decade.share, 16 / 19);
  assert.equal(s.halfPlays, 0.5);
  assert.deepEqual(s.curve[0], [0, 0]);
  assert.deepEqual(s.curve[s.curve.length - 1], [1, 1]);
});

test("tracksStory: half needs more than one track when plays are even", () => {
  const rows = [1, 2, 3, 4].map((i) => ({ artist: "A", track: "t" + i, play: 3 }));
  const s = tracksStory(rows, (t) => t.play);
  assert.equal(s.half, 2);
  assert.equal(s.decade, null);
  assert.equal(tracksStory(rows, () => 0), null);
});

test("tracksStory: the half point is on the curve, and unknown artists aren't counted", () => {
  const rows = [10, 1, 1, 1].map((p, i) => ({ artist: i ? "Unknown" : "A", artistMissing: i > 0, track: "t" + i, play: p }));
  const s = tracksStory(rows, (t) => t.play, 2);
  assert.equal(s.half, 1);
  assert.equal(s.halfPlays, 10 / 13);
  assert.ok(s.curve.some(([x, y]) => x === 0.25 && y === 10 / 13));
  assert.equal(s.artists, 1);
});

test("soundStory: focus against the rest, split across labels", () => {
  const tracks = [
    { moods: ["Happy", "Sunny"], genres: ["Pop"], f: 30, all: 60 },
    { moods: ["Dark"], genres: ["Rock"], f: 0, all: 90 },
    { moods: [], genres: ["Pop", "Rock"], f: 12, all: 12 },
  ];
  const s = soundStory(tracks, (t) => t.f, (t) => t.all);
  assert.equal(s.focusPlays, 42);
  assert.equal(s.restPlays, 120);
  const mood = Object.fromEntries(s.moods.map((r) => [r.key, r]));
  assert.equal(mood.Happy.share, 0.5);
  assert.equal(mood.Dark.share, 0);
  assert.equal(mood.Happy.rest, 15 / 120);
  assert.equal(mood.Dark.rest, 90 / 120);
  const genre = Object.fromEntries(s.genres.map((r) => [r.key, r]));
  assert.equal(genre.Pop.share, 36 / 42);
  assert.equal(genre.Rock.rest, 90 / 120);
  assert.deepEqual(s.moodShift.up.map((r) => r.key), ["Happy", "Sunny"]);
  assert.deepEqual(s.moodShift.down.map((r) => r.key), ["Dark"]);
  assert.equal(s.moods[0].key, "Happy");
});

test("soundStory: no comparison when the rest is too small", () => {
  const s = soundStory([{ moods: ["Sad"], genres: ["Jazz"], f: 30, all: 31 }], (t) => t.f, (t) => t.all);
  assert.equal(s.moods[0].rest, null);
  assert.equal(s.moods[0].lift, null);
  assert.equal(s.moodCompared, false);
  assert.deepEqual(s.moodShift, { up: [], down: [] });
});

test("soundStory: unlabelled focus plays aren't a shift, and each dimension stands alone", () => {
  const s = soundStory([
    { moods: [], genres: ["Pop"], f: 30, all: 30 },
    { moods: ["Dark"], genres: ["Rock"], f: 0, all: 30 },
  ], (t) => t.f, (t) => t.all);
  assert.equal(s.moodCompared, false);
  assert.equal(s.genreCompared, true);
  assert.deepEqual(s.moodShift, { up: [], down: [] });
  assert.deepEqual(s.genreShift.up.map((r) => r.key), ["Pop"]);
});

test("soundStory: an exact one-point move counts; out-of-step files compare nothing", () => {
  const rows = [
    { moods: ["A"], genres: ["G"], f: 3, all: 5 },
    { moods: ["B"], genres: ["G"], f: 97, all: 195 },
  ];
  const s = soundStory(rows, (t) => t.f, (t) => t.all);
  assert.deepEqual(s.moodShift.up.map((r) => r.key), ["A"]);
  const k = soundStory([{ moods: ["A"], genres: ["G"], f: 40, all: 30 }, { moods: ["B"], genres: ["H"], f: 0, all: 40 }], (t) => t.f, (t) => t.all);
  assert.equal(k.moodCompared, false);
  assert.equal(k.genreCompared, false);
});
