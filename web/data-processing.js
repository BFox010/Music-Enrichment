/* Pure transforms shared by dashboard.jsx and data-worker.js (via importScripts);
   motion.js and ambient.js also use readPref/writePref.
   No React/DOM/JSX — must run inside a Web Worker.
   Loaded as <script defer> BEFORE app.bundle.js; these top-level decls are globals. */

const SEASON_BY_MONTH = { 12: "winter", 1: "winter", 2: "winter", 3: "spring", 4: "spring", 5: "spring", 6: "summer", 7: "summer", 8: "summer", 9: "fall", 10: "fall", 11: "fall" };
const SEASONS_LIST = ["winter", "spring", "summer", "fall"];

const _pad2 = (n) => String(n).padStart(2, "0");

/* ISO-8601 week key, e.g. "2025-W07". Weeks start Monday and the week
   containing the year's first Thursday is week 1, so a January date can
   legitimately belong to the previous year's final week. */
function isoWeekKey(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;          // Sunday → 7
  t.setUTCDate(t.getUTCDate() + 4 - day);  // shift to the week's Thursday
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t - yearStart) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${_pad2(week)}`;
}

function seasonKey(year, month) {
  return `${Number(year) + (Number(month) === 12 ? 1 : 0)}-${SEASON_BY_MONTH[month]}`;
}

function seasonKeyOf(d) {
  return seasonKey(d.getUTCFullYear(), d.getUTCMonth() + 1);
}

/* Timeframe anchor. Don't anchor on the wall clock alone: a library not synced
   recently then matches nothing in "This month" and reads as no listening.
   Recent data uses the wall clock; otherwise windows count back from the last
   day with data, and `stale` lets the UI say so. */
const FRESH_WITHIN_DAYS = 7;

/* Seeded from the wall clock so the object is coherent before any data has
   been parsed; computeAnchor() overwrites every field once scrobbles land. */
const ANCHOR = (() => {
  const now = new Date();
  return {
    date: now, dataEnd: null, stale: false,
    curYear: now.getUTCFullYear(), lastYear: now.getUTCFullYear() - 1,
    curMonthKey: `${now.getUTCFullYear()}-${_pad2(now.getUTCMonth() + 1)}`,
    lastMonthKey: "",
    curWeekKey: isoWeekKey(now), lastWeekKey: "",
    curSeasonKey: seasonKeyOf(now), lastSeasonKey: "",
  };
})();

function computeAnchor(scrobbleRows) {
  let maxStamp = "";
  for (const s of scrobbleRows || []) {
    const stamp = s.scrobbled_at || "";
    if (stamp > maxStamp) maxStamp = stamp;
  }
  const wall = new Date();
  const dataEnd = maxStamp ? new Date(maxStamp) : null;
  const ageDays = dataEnd ? (wall - dataEnd) / 86400000 : Infinity;
  const stale = !!dataEnd && ageDays > FRESH_WITHIN_DAYS;
  const anchor = stale ? dataEnd : wall;

  const prevMonth = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() - 1, 1));
  const prevWeek = new Date(anchor.getTime() - 7 * 86400000);
  const prevSeason = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() - 3, 1));

  ANCHOR.date = anchor;
  ANCHOR.dataEnd = maxStamp ? maxStamp.slice(0, 10) : null;
  ANCHOR.stale = stale;
  ANCHOR.curYear = anchor.getUTCFullYear();
  ANCHOR.lastYear = ANCHOR.curYear - 1;
  ANCHOR.curMonthKey = `${anchor.getUTCFullYear()}-${_pad2(anchor.getUTCMonth() + 1)}`;
  ANCHOR.lastMonthKey = `${prevMonth.getUTCFullYear()}-${_pad2(prevMonth.getUTCMonth() + 1)}`;
  ANCHOR.curWeekKey = isoWeekKey(anchor);
  ANCHOR.lastWeekKey = isoWeekKey(prevWeek);
  ANCHOR.curSeasonKey = seasonKeyOf(anchor);
  ANCHOR.lastSeasonKey = seasonKeyOf(prevSeason);
  return ANCHOR;
}

/* computeAnchor() normally runs in the worker, a separate realm with its own
   ANCHOR. The main thread must adopt the worker's copy here, or its KPIs,
   filter bar and "data through" note keep the wall-clock seed and label the
   data's month as the current one (#102). */
function adoptAnchor(a) {
  if (!a) return ANCHOR;
  Object.assign(ANCHOR, a);
  // structuredClone keeps a Date, but a JSON hop (or a test) may not.
  if (!(ANCHOR.date instanceof Date)) ANCHOR.date = new Date(ANCHOR.date);
  return ANCHOR;
}

/* The period a "this/last" timeframe actually covers, e.g. "2026-08" for
   month_this. Only worth showing when the anchor is stale, where "This month"
   no longer means the calendar month on the wall. */
function anchorPeriodKey(tf) {
  switch (tf) {
    case "year_this": return String(ANCHOR.curYear);
    case "year_last": return String(ANCHOR.lastYear);
    case "season_this": return ANCHOR.curSeasonKey;
    case "season_last": return ANCHOR.lastSeasonKey;
    case "month_this": return ANCHOR.curMonthKey;
    case "month_last": return ANCHOR.lastMonthKey;
    case "week_this": return ANCHOR.curWeekKey;
    case "week_last": return ANCHOR.lastWeekKey;
    default: return "";
  }
}

/* The server's `window` string for a timeframe ("" = all time), in the grammar
   app/metrics.py::window_predicate parses. Weeks have no key form there, so an
   ISO week goes as its Monday–Sunday date range. */
function windowParam(tf) {
  const key = anchorPeriodKey(tf);
  const wk = /^(\d{4})-W(\d{2})$/.exec(key);
  if (!wk) return key;
  // ISO week 1 is the week holding 4 January.
  const jan4 = new Date(Date.UTC(+wk[1], 0, 4));
  const mon = new Date(jan4.getTime() - ((jan4.getUTCDay() || 7) - 1) * 86400000 + (+wk[2] - 1) * 7 * 86400000);
  const sun = new Date(mon.getTime() + 6 * 86400000);
  return `${mon.toISOString().slice(0, 10)}:${sun.toISOString().slice(0, 10)}`;
}

/* The id /api/album-history takes: url-safe base64 of "artist\0album", both
   trimmed and lower-cased, unpadded. Must match app/metrics.py::_album_id. */
function albumId(artist, album) {
  const a = String(artist || "").trim().toLowerCase(), b = String(album || "").trim().toLowerCase();
  if (!a || !b) return "";
  const bytes = new TextEncoder().encode(a + "\0" + b);
  let bin = "";
  for (const x of bytes) bin += String.fromCharCode(x);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/* Preferences. localStorage throws when site storage is blocked, and these
   reads run during first render, so an unguarded call blanks the page (#113).
   A failed read means "no preference"; a failed write is dropped. */
function readPref(key) {
  try { return localStorage.getItem(key); } catch (e) { return null; }
}
function writePref(key, value) {
  try { localStorage.setItem(key, value); } catch (e) { /* storage blocked */ }
}

// Don't reuse the cube after a partial load: its track indices may no longer match.
function loadedState(prevData, result) {
  if (!result || (!result.nt && !result.ns)) return null;
  const { nt, ns } = result;
  const meta = prevData.meta || {};
  return {
    data: {
      meta: { ...meta, isSample: false,
        trackCount: nt ? nt.length : meta.trackCount,
        scrobbleCount: ns ? ns.total : meta.scrobbleCount },
      tracks: nt || prevData.tracks,
      scrobbles: ns || prevData.scrobbles,
    },
    cube: result.cube || null,
  };
}

function computeAlbums(tracks, { top = 50, minTracks = 2, playOf = (t) => t.play, windowed = false } = {}) {
  const byAlbum = new Map();
  for (const t of tracks || []) {
    const album = (t.album || "").trim();
    const artist = (t.artist || "").trim();
    if (!album || !artist || t.artistMissing) continue;
    const key = artist.toLowerCase() + "\x00" + album.toLowerCase();
    let rec = byAlbum.get(key);
    if (!rec) {
      rec = { plays: [], total: 0, year: null, art: null };
      byAlbum.set(key, rec);
    }
    const plays = playOf(t) || 0;
    rec.album = album;
    rec.artist = artist;
    rec.plays.push(plays);
    rec.total += plays;
    if (!rec.art && t.art) rec.art = t.art;
    if (t.release_year && (rec.year == null || t.release_year < rec.year)) rec.year = t.release_year;
  }
  const out = [];
  for (const { album, artist, plays, total, year, art } of byAlbum.values()) {
    const n = plays.length;
    if (n < minTracks || (windowed && !total)) continue;
    let spread = 0;
    if (total > 0 && n > 1) {
      // Match metrics._album_spread: zero-play tracks contribute to the denominator.
      let entropy = 0;
      for (const p of plays) {
        if (p <= 0) continue;
        const share = p / total;
        entropy -= share * Math.log(share);
      }
      spread = Math.round(1000 * entropy / Math.log(n)) / 1000;
    }
    out.push({ album, artist, track_count: n, plays: total, spread, year, art });
  }
  return out.sort((a, b) => b.plays - a.plays).slice(0, top);
}

/* Inclusive tails avoid calling a large tie group "top 1%". The strip uses
   the midrank, so exact ties occupy the same position in the distribution. */
function audioFeatureDistribution(tracks, feature) {
  const rated = (tracks || [])
    .filter((t) => t.af && typeof t.af[feature] === "number" && Number.isFinite(t.af[feature]))
    .map((t) => ({ ...t, _v: t.af[feature] }))
    .sort((a, b) => a._v - b._v || a.artist.localeCompare(b.artist) || a.track.localeCompare(b.track) || a.i - b.i);
  for (let start = 0; start < rated.length;) {
    let end = start + 1;
    while (end < rated.length && rated[end]._v === rated[start]._v) end++;
    for (let j = start; j < end; j++) {
      rated[j]._percentile = (start + (end - start) / 2) / rated.length;
      rated[j]._topPercent = 100 * (rated.length - start) / rated.length;
      rated[j]._bottomPercent = 100 * end / rated.length;
    }
    start = end;
  }
  return rated;
}

function audioGenreRanges(tracks, feature) {
  const groups = new Map();
  for (const t of tracks) {
    const genre = t.genres?.[0];
    const value = t.af?.[feature];
    if (!genre || !Number.isFinite(value)) continue;
    if (!groups.has(genre)) groups.set(genre, []);
    groups.get(genre).push(value);
  }
  const ranges = new Map();
  for (const [genre, values] of groups) {
    if (values.length < 20) continue;
    values.sort((a, b) => a - b);
    const quantile = (q) => {
      const i = q * (values.length - 1);
      const lo = Math.floor(i), hi = Math.ceil(i);
      return values[lo] + (values[hi] - values[lo]) * (i - lo);
    };
    ranges.set(genre, [quantile(0.05), quantile(0.95)]);
  }
  return ranges;
}

function audioMoodQuadrant(energy, valence) {
  if (!Number.isFinite(energy) || !Number.isFinite(valence)) return null;
  if (energy >= 0.5) return valence >= 0.5 ? "Happy / upbeat" : "Intense / angry";
  return valence >= 0.5 ? "Calm / content" : "Sad / low";
}

function audioQuadrantMoods(tracks) {
  const quadrants = new Map();
  for (const t of tracks) {
    if (t.mood_source !== "centroid" || !Array.isArray(t.moods) || !t.moods.length) continue;
    const quadrant = audioMoodQuadrant(t.af?.energy, t.af?.valence);
    if (!quadrant) continue;
    if (!quadrants.has(quadrant)) quadrants.set(quadrant, new Map());
    const counts = quadrants.get(quadrant);
    for (const mood of t.moods) counts.set(mood, (counts.get(mood) || 0) + 1);
  }
  return new Map([...quadrants].map(([quadrant, counts]) => [
    quadrant, [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b)),
  ]));
}

function normalizeTrack(raw, i) {
  return {
    i,
    artist: raw.artist || "Unknown",
    artistMissing: !raw.artist,
    track: raw.track || "Untitled",
    album: raw.album || "",
    cid: raw.canonical_track_id || raw.cid || null,
    art: raw.artwork_url || raw.art || null,
    release_year: raw.release_year || null,
    genres: Array.isArray(raw.genres) ? raw.genres : [],
    tags: Array.isArray(raw.lastfm_tags) ? raw.lastfm_tags : (Array.isArray(raw.tags) ? raw.tags : []),
    // track / album / artist (#152); rows tagged before tiers came from the track.
    tagTier: raw.lastfm_tags_source || null,
    styles: Array.isArray(raw.discogs_styles) ? raw.discogs_styles : (Array.isArray(raw.styles) ? raw.styles : []),
    moods: raw.mood_tags || raw.moods || null,
    mood_source: raw.mood_source || null,
    mood_confidence: raw.mood_confidence || null,
    play: Number(raw.play_count != null ? raw.play_count : (raw.play || 0)) || 0,
    py: raw.py || null,
    tm: raw.tm != null ? raw.tm : null,
    lm: raw.lm != null ? raw.lm : null,
    tw: raw.tw != null ? raw.tw : null,
    lw: raw.lw != null ? raw.lw : null,
    ts: raw.ts != null ? raw.ts : null,
    ls: raw.ls != null ? raw.ls : null,
    peak_year: raw.peak_year || null,
    first: raw.first_scrobbled || raw.first || null,
    last: raw.last_scrobbled || raw.last || null,
    mbid: !!(raw.musicbrainz_id || raw.mbid),
    spotify: !!(raw.spotify_id || raw.spotify),
    apple: raw.apple_music_available != null ? raw.apple_music_available : (raw.apple || null),
    af: raw.audio_features || raw.af || null,
    sources: raw.enrichment_sources || raw.sources || [],
    sat: raw.saturation_tier != null ? raw.saturation_tier : (raw.sat || null),
    playlists: raw.playlists || []
  };
}

/* "2016–2026" from aggregateScrobbles()'s byYear, or "" when there is none.
   meta.scrobbleRange is set only by the sample library (#120). */
function scrobbleYearRange(byYear) {
  const years = Object.keys(byYear || {}).map(Number).filter((y) => y > 0);
  if (!years.length) return "";
  const lo = Math.min(...years), hi = Math.max(...years);
  return lo === hi ? String(lo) : `${lo}–${hi}`;
}

/* The overview selection after a timeframe change: a selected season the new
   window has no plays in is dropped, or its inert card can't be clicked off. */
function dropEmptySeason(sel, bySeason) {
  if (!sel || !sel.season || (bySeason && bySeason[sel.season] > 0)) return sel;
  return { ...sel, season: null };
}

/* A dropped file's rows. A JSON array if the text opens with "[", else JSONL.
   Throws on a malformed array so the drop can say so instead of failing silently. */
function parseDropText(text) {
  const t = String(text || "").trim();
  if (!t.startsWith("[")) return parseJSONL(t);
  const rows = JSON.parse(t);
  if (!Array.isArray(rows)) throw new Error("not a JSON array");
  return rows;
}

/* "scrobbles", "tracks" or null, by the rows' shape rather than the file name:
   a scrobble row carries its timestamp (or hour + weekday), a track row its
   identity or lifetime play count. Majority of the first rows decides. */
function detectDropKind(rows) {
  let sc = 0, tr = 0, seen = 0;
  for (const r of rows || []) {
    if (!r || typeof r !== "object" || Array.isArray(r)) continue;
    if (r.scrobbled_at != null || (r.hour != null && r.day_of_week != null)) sc++;
    else if (r.canonical_track_id != null || r.play_count != null || r.track != null) tr++;
    if (++seen >= 50) break;
  }
  if (sc > tr) return "scrobbles";
  return tr > 0 ? "tracks" : null;
}

function aggregateScrobbles(rows) {
  // Hours and days remain UTC until #115.
  const byHour = Array(24).fill(0), byDow = Array(7).fill(0), bySeason = { winter: 0, spring: 0, summer: 0, fall: 0 }, byYear = {};
  let total = 0;
  for (const s of rows) {
    total++;
    if (s.hour != null) byHour[s.hour]++;
    if (s.day_of_week != null) byDow[s.day_of_week]++;
    const season = s.season || (s.month ? SEASON_BY_MONTH[s.month] : null);
    if (season) bySeason[season] = (bySeason[season] || 0) + 1;
    if (s.year != null) byYear[s.year] = (byYear[s.year] || 0) + 1;
  }
  return { byHour, byDow, bySeason, byYear, total };
}

function parseJSONL(text) {
  const out = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try { out.push(JSON.parse(t)); } catch (e) { /* skip */ }
  }
  return out;
}

/* Per-track windowed play counts, computed by joining scrobbles → tracks.
   tracks.jsonl only carries a lifetime `play_count`, so without this every
   timeframe except "All time" reads as zero. Keyed on normalized identity. */
function trackKey(o) {
  const a = (o.artist_normalized || o.artist || "").toLowerCase();
  const t = (o.track_normalized || o.track || "").toLowerCase();
  return a + "\x00" + t;
}

/* The credit variants Phase 4e folded into a track (identity_aliases, shipped
   in /tracks.min.jsonl via MIN_TRACK_FIELDS, F-03). A play logged under a
   historical artist credit matches the current row only through one of these;
   without them the browser undercounts where app.metrics._track_index() does
   not. Kept apart from the primary key: the two carry different authority
   when they collide (see buildTrackIndex). */
function aliasKeys(o) {
  const keys = [];
  const aliases = o.identity_aliases;
  if (!Array.isArray(aliases)) return keys;
  for (const alias of aliases) {
    if (!Array.isArray(alias) || alias.length !== 2) continue;
    const a = String(alias[0] || "").toLowerCase().trim();
    const t = String(alias[1] || "").toLowerCase().trim();
    const k = a + "\x00" + t;
    if (keys.indexOf(k) === -1) keys.push(k);
  }
  return keys;
}
/* Alias-aware key → track-array-index map. Collision arbitration must match
   app.metrics._track_index(), or the dashboard and the API credit a scrobble
   to different tracks: a primary key is assigned unconditionally (owning a
   name beats another row's alias, whatever the row order), while an alias only
   fills a key nothing has claimed. Don't make both first-writer-wins: an
   earlier row's alias would shadow a later row's own name (F-03). */
function buildTrackIndex(rawTracks) {
  const idx = new Map();
  for (let i = 0; i < rawTracks.length; i++) {
    idx.set(trackKey(rawTracks[i]), i);
  }
  for (let i = 0; i < rawTracks.length; i++) {
    for (const k of aliasKeys(rawTracks[i])) {
      if (!idx.has(k)) idx.set(k, i);
    }
  }
  return idx;
}

/* Windowed counts per *track*, not per key: each scrobble resolves through the
   shared index to exactly one track, as in app.metrics._lookup(). Don't
   accumulate per key and sum each track's keys: a key two rows claim (one's
   name, the other's alias) would be counted into both. */
function buildPlayWindows(scrobbleRows, idx) {
  computeAnchor(scrobbleRows);
  const map = new Map();
  for (const s of scrobbleRows) {
    const ti = idx.get(trackKey(s));
    if (ti === undefined) continue;
    let e = map.get(ti);
    if (!e) { e = { py: {}, tm: 0, lm: 0, tw: 0, lw: 0, ts: 0, ls: 0 }; map.set(ti, e); }
    if (s.year != null) e.py[s.year] = (e.py[s.year] || 0) + 1;
    const stamp = s.scrobbled_at || "";
    if (!stamp) continue;
    if (stamp.slice(0, 7) === ANCHOR.curMonthKey) e.tm++;
    else if (stamp.slice(0, 7) === ANCHOR.lastMonthKey) e.lm++;

    const d = new Date(stamp);
    const wk = isoWeekKey(d);
    if (wk === ANCHOR.curWeekKey) e.tw++;
    else if (wk === ANCHOR.lastWeekKey) e.lw++;

    const sk = s.month != null && s.year != null
      ? seasonKey(s.year, s.month)
      : seasonKeyOf(d);
    if (sk === ANCHOR.curSeasonKey) e.ts++;
    else if (sk === ANCHOR.lastSeasonKey) e.ls++;
  }
  return map;
}
function attachWindows(rawTracks, scrobbleRows) {
  if (!scrobbleRows || !scrobbleRows.length) return rawTracks;
  // Plays logged under a historical credit resolve through the track's alias
  // keys, so they land on the row that absorbed that credit.
  const win = buildPlayWindows(scrobbleRows, buildTrackIndex(rawTracks));
  for (let i = 0; i < rawTracks.length; i++) {
    const e = win.get(i);
    if (!e) continue;
    const t = rawTracks[i];
    t.py = e.py; t.tm = e.tm; t.lm = e.lm;
    t.tw = e.tw; t.lw = e.lw; t.ts = e.ts; t.ls = e.ls;
  }
  return rawTracks;
}

/* ── scrobble cube ──
   The overview charts cross-filter, so the
   per-scrobble facts are kept as parallel typed arrays: transferable from the
   worker without a structured clone, and re-aggregated in one linear pass.
   `tf` is a bitmask of the timeframe windows each scrobble falls in, computed
   from the same ANCHOR as playInWindow(), which keeps the charts consistent
   with the KPI row. */

const TF_BITS = {
  year_this: 1, year_last: 2, season_this: 4, season_last: 8,
  month_this: 16, month_last: 32, week_this: 64, week_last: 128,
};
const CUBE_NONE = 255;   // sentinel for a missing hour / dow / season

function buildCube(rawTracks, scrobbleRows) {
  if (!scrobbleRows || !scrobbleRows.length) return null;
  const n = scrobbleRows.length;
  const hour = new Uint8Array(n), dow = new Uint8Array(n), season = new Uint8Array(n);
  const tf = new Uint16Array(n), track = new Int32Array(n);

  const idx = rawTracks ? buildTrackIndex(rawTracks) : new Map();

  for (let i = 0; i < n; i++) {
    const s = scrobbleRows[i];
    hour[i] = s.hour != null ? s.hour : CUBE_NONE;
    dow[i] = s.day_of_week != null ? s.day_of_week : CUBE_NONE;
    const se = s.season || (s.month ? SEASON_BY_MONTH[s.month] : null);
    const si = se ? SEASONS_LIST.indexOf(se) : -1;
    season[i] = si >= 0 ? si : CUBE_NONE;
    const ti = idx.get(trackKey(s));
    track[i] = ti != null ? ti : -1;

    let bits = 0;
    if (s.year != null) {
      if (s.year === ANCHOR.curYear) bits |= TF_BITS.year_this;
      else if (s.year === ANCHOR.lastYear) bits |= TF_BITS.year_last;
    }
    const stamp = s.scrobbled_at || "";
    if (stamp) {
      const ym = stamp.slice(0, 7);
      if (ym === ANCHOR.curMonthKey) bits |= TF_BITS.month_this;
      else if (ym === ANCHOR.lastMonthKey) bits |= TF_BITS.month_last;

      const d = new Date(stamp);
      const wk = isoWeekKey(d);
      if (wk === ANCHOR.curWeekKey) bits |= TF_BITS.week_this;
      else if (wk === ANCHOR.lastWeekKey) bits |= TF_BITS.week_last;

      const sk = (s.month != null && s.year != null) ? seasonKey(s.year, s.month) : seasonKeyOf(d);
      if (sk === ANCHOR.curSeasonKey) bits |= TF_BITS.season_this;
      else if (sk === ANCHOR.lastSeasonKey) bits |= TF_BITS.season_last;
    }
    tf[i] = bits;
  }
  return { n, hour, dow, season, tf, track };
}

/* Re-aggregate the cube for one (timeframe, selection) pair.

   Cross-filter rule: a chart is never filtered by its own dimension, so the
   hour chart shows "hours within the selected days" while still displaying
   every hour — otherwise picking an hour would collapse its own chart to a
   single bar. `slice` applies all three dimensions and is what the drill-down
   panel renders; it is only accumulated when something is selected. */
function aggregateCube(cube, timeframe, sel, tracks) {
  const byHour = new Array(24).fill(0);
  const byDow = new Array(7).fill(0);
  const bySeason = { winter: 0, spring: 0, summer: 0, fall: 0 };
  if (!cube || !cube.n) return { byHour, byDow, bySeason, total: 0, slice: null };

  const bit = TF_BITS[timeframe] || 0;
  const { n, hour, dow, season, tf, track } = cube;
  const selH = sel && sel.hour != null ? sel.hour : -1;
  const selD = sel && sel.dow != null ? sel.dow : -1;
  const selS = sel && sel.season ? SEASONS_LIST.indexOf(sel.season) : -1;
  const active = selH >= 0 || selD >= 0 || selS >= 0;

  const seasonN = [0, 0, 0, 0];
  const genres = active ? Object.create(null) : null;
  const moods = active ? Object.create(null) : null;
  const trackHits = active ? Object.create(null) : null;
  const sliceHours = active ? new Array(24).fill(0) : null;
  let total = 0;
  let genreTaggedPlays = 0, moodTaggedPlays = 0;

  for (let i = 0; i < n; i++) {
    if (bit && !(tf[i] & bit)) continue;
    const h = hour[i], d = dow[i], s = season[i];
    const okH = selH < 0 || h === selH;
    const okD = selD < 0 || d === selD;
    const okS = selS < 0 || s === selS;

    if (okD && okS && h < 24) byHour[h]++;
    if (okH && okS && d < 7) byDow[d]++;
    if (okH && okD && s < 4) seasonN[s]++;
    if (!(okH && okD && okS)) continue;

    total++;
    if (!active) continue;
    if (h < 24) sliceHours[h]++;
    const ti = track[i];
    if (ti < 0) continue;
    const t = tracks && tracks[ti];
    if (!t) continue;
    const g = t.genres;
    if (g?.length) genreTaggedPlays++;
    if (g) for (let j = 0; j < g.length; j++) genres[g[j]] = (genres[g[j]] || 0) + 1;
    const m = t.moods;
    if (m?.length) moodTaggedPlays++;
    if (m) for (let j = 0; j < m.length; j++) moods[m[j]] = (moods[m[j]] || 0) + 1;
    const label = `${t.artist || "Unknown"} — ${t.track || "Untitled"}`;
    trackHits[label] = (trackHits[label] || 0) + 1;
  }

  for (let i = 0; i < 4; i++) bySeason[SEASONS_LIST[i]] = seasonN[i];
  const slice = active
    ? { genres, moods, tracks: trackHits, byHour: sliceHours, total, genreTaggedPlays, moodTaggedPlays }
    : null;
  return { byHour, byDow, bySeason, total, slice };
}

// Keep window counts and the cube on the same library snapshot.
function processLibrary(rawTracks, scrobbleRows) {
  const ns = (scrobbleRows && scrobbleRows.length) ? aggregateScrobbles(scrobbleRows) : null;
  let nt = null, cube = null;
  if (rawTracks && rawTracks.length) {
    attachWindows(rawTracks, scrobbleRows);
    cube = buildCube(rawTracks, scrobbleRows);
    nt = rawTracks.map(normalizeTrack);
  }
  return { nt, ns, cube };
}

/* Trajectory picker colour slots, as { name: slotIndex }. A newly selected
   artist takes the lowest free slot; a deselected one frees only its own.
   Never reassign a surviving artist's slot: that recolours its line when
   someone else is toggled. Hashing names instead collides at 8 picks. */
function assignColorSlots(prev, selectedNames, size) {
  const next = {};
  const used = new Array(size).fill(0);
  for (const n of selectedNames) {
    const s = prev ? prev[n] : undefined;
    if (s != null && s < size) { next[n] = s; used[s]++; }
  }
  for (const n of selectedNames) {
    if (next[n] != null) continue;
    let slot = used.indexOf(0);
    // More picks than colours: share the least-used slot rather than move anyone.
    if (slot < 0) slot = used.indexOf(Math.min(...used));
    next[n] = slot;
    used[slot]++;
  }
  return next;
}

/* Picker chips: selected artists first, then the filter's matches, each group
   in the input's (play-count) order, or the picks in the order they were made
   with `bySelection`. Selected chips ignore the filter so a pick can always be
   clicked off; `limit` caps only the unselected tail. */
function orderPickerChips(ranked, selected, query, limit, bySelection) {
  const q = (query || "").trim().toLowerCase();
  const picked = [], rest = [];
  for (const a of ranked) {
    if (selected && selected.has(a.name)) picked.push(a);
    else if (!q || a.name.toLowerCase().includes(q)) rest.push(a);
  }
  if (bySelection && selected) {
    const at = new Map([...selected].map((n, i) => [n, i]));
    picked.sort((a, b) => at.get(a.name) - at.get(b.name));
  }
  const room = Math.max(0, limit - picked.length);
  return { chips: picked.concat(rest.slice(0, room)), picked, hidden: Math.max(0, rest.length - room) };
}

/* One Rolling step. `selected` is in the order picks were made (a Set keeps it): drop the oldest
   and add the first unpicked name below the newest in `ranked`, wrapping to the top at the end.
   Don't sort the picks by rank: after a wrap that drops the name just added from the top. */
function rollSelection(ranked, selected) {
  const rank = new Map(ranked.map((n, i) => [n, i]));
  const picks = [...selected].filter((n) => rank.has(n));
  if (!picks.length || picks.length >= ranked.length) return picks;
  const last = rank.get(picks[picks.length - 1]);
  let next = null;
  for (let k = 1; k <= ranked.length && next == null; k++) {
    const n = ranked[(last + k) % ranked.length];
    if (!selected.has(n)) next = n;
  }
  return picks.slice(1).concat(next == null ? [] : [next]);
}

/* Low/high ends for the vibe ribbon: the 10th and 90th percentiles, so one
   outlier month doesn't flatten every other month into the same colour. */
function vibeRange(values) {
  const v = (values || []).filter((x) => typeof x === "number" && isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const q = (f) => v[Math.floor(f * (v.length - 1))];
  const lo = q(0.1), hi = q(0.9);
  return hi > lo ? [lo, hi] : [lo - 0.05, hi + 0.05];
}

/* Valence picks the hue, indigo (darker) through magenta to amber (brighter);
   energy picks how saturated and light it is. Inputs are 0–1 audio features. */
function vibeColor(valence, energy, vRange, eRange) {
  if (valence == null || energy == null || !vRange || !eRange) return null;
  const t = (x, [lo, hi]) => Math.max(0, Math.min(1, (x - lo) / (hi - lo)));
  const v = t(valence, vRange), e = t(energy, eRange);
  const hue = Math.round(255 + v * 145) % 360;
  return `hsl(${hue} ${Math.round(45 + e * 40)}% ${Math.round(32 + e * 26)}%)`;
}

/* One line for a chapter's mood guess. The API lists moods above the reader's
   usual share (lift >= 1.15) or, failing that, just the commonest one. */
function chapterMoodLine(ch) {
  const moods = (ch && ch.moods) || [];
  if (!moods.length) return null;
  const up = moods.filter((m) => m.lift >= 1.15).map((m) => m.mood);
  if (!up.length) return `Steady, mostly ${moods[0].mood}`;
  const list = up.length > 1 ? `${up.slice(0, -1).join(", ")} & ${up[up.length - 1]}` : up[0];
  return `More ${list} than usual`;
}

/* Flag layout over a chart, as [{ index, stem }]. Candidates are { x, y, w, h,
   priority } in px, (x, y) being the point the stem stands on. Busiest first, each
   takes the shortest stem whose head overlaps no placed head and stays on canvas;
   a candidate with no such stem is left out. */
function placePins(cands, stems) {
  const order = cands.map((c, i) => i).sort((a, b) => cands[b].priority - cands[a].priority || a - b);
  const boxes = [], out = [];
  for (const i of order) {
    const c = cands[i];
    for (const stem of stems) {
      const box = { l: c.x - c.w / 2 - 2, r: c.x + c.w / 2 + 2, t: c.y - stem - c.h, b: c.y - stem };
      if (box.t < 0) break;
      if (boxes.some((o) => box.l < o.r && o.l < box.r && box.t < o.b && o.t < box.b)) continue;
      boxes.push(box);
      out.push({ index: i, stem });
      break;
    }
  }
  return out;
}

/* Radar order for mood axes: bright and energetic round to dark and slow, so neighbours on the
   wheel are related moods. Moods the classifier adds later follow alphabetically. */
const MOOD_WHEEL = ["Happy", "Sunny", "Uplifting", "Love", "Groove", "Dance", "Hype", "Fast",
  "Heavy Bass", "Dark", "Moody", "Sad", "Heartbreak", "Slow"];
function moodWheelOrder(names) {
  const known = MOOD_WHEEL.filter((m) => names.includes(m));
  return known.concat(names.filter((m) => !MOOD_WHEEL.includes(m)).sort());
}

/* Moods a season leans into: lift = season share / rest-of-year share, for moods holding at
   least `minShare` of the season; a mood the rest of the year never has lifts by Infinity.
   Rows { mood, share, rest_share } as /api/seasonal sends them. */
function moodLifts(profile, minShare) {
  return (profile || [])
    .filter((m) => m.share > 0 && m.share >= minShare)
    .map((m) => ({ mood: m.mood, share: m.share, lift: m.rest_share > 0 ? m.share / m.rest_share : Infinity }))
    .sort((a, b) => b.lift - a.lift || b.share - a.share);
}

/* The Seasonal hero's sentence pair. `title` names up to two moods lifted by 8% or more;
   `vibe` compares mean valence and energy (0–1) with the rest of the year, null if unknown. */
function seasonHeadline(data, name) {
  const profile = (data && data.mood_profile) || [];
  // Without tagged plays on both sides there is nothing to compare: say so rather than "usual balance".
  const known = profile.some((m) => m.share > 0) && profile.some((m) => m.rest_share > 0);
  const lifted = known ? moodLifts(profile, 0.04).filter((m) => m.lift >= 1.08).slice(0, 2) : [];
  const title = !known ? `Not enough mood data for ${name.toLowerCase()} yet` : lifted.length
    ? `${name} runs ${lifted.map((m) => m.mood).join(" & ")}`
    : `${name} keeps your usual balance`;
  const v = data && data.vibe;
  let vibe = null;
  if (v && v.valence != null && v.rest_valence != null && v.energy != null && v.rest_energy != null) {
    const dv = v.valence - v.rest_valence, de = v.energy - v.rest_energy, t = 0.01;
    const words = [dv > t ? "brighter" : dv < -t ? "darker" : null, de > t ? "more driving" : de < -t ? "softer" : null]
      .filter(Boolean);
    vibe = words.length ? `${words.join(" and ")} than the rest of your year` : "the same energy as the rest of your year";
  }
  return { title, vibe, lifted, known };
}

/* Axis bounds that frame every point with room to spare; values are 0–1 audio features.
   Seasons sit close together, so a fixed 0–1 axis would stack them on one spot. */
function compassRange(values, minSpan) {
  const v = values.filter((x) => typeof x === "number" && isFinite(x));
  if (!v.length) return [0, 1];
  let lo = Math.min(...v), hi = Math.max(...v);
  const pad = Math.max((hi - lo) * 0.35, (minSpan - (hi - lo)) / 2, 0);
  lo = Math.max(0, lo - pad); hi = Math.min(1, hi + pad);
  return [Math.floor(lo * 100 + 1e-9) / 100, Math.ceil(hi * 100 - 1e-9) / 100];
}


/* The calendar span of a /api `window` string (windowParam's output) as ISO dates
   { from, to }, or null for all time. Winter is Dec–Feb, in the year it ends, as in
   app/metrics.py::window_predicate. */
const SEASON_SPAN = { winter: [12, 2], spring: [3, 5], summer: [6, 8], fall: [9, 11] };
function _monthEnd(y, m) {
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
function windowSpan(win) {
  if (!win) return null;
  let m;
  if ((m = /^(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2})$/.exec(win))) return { from: m[1], to: m[2] };
  if ((m = /^(\d{4})-(winter|spring|summer|fall)$/.exec(win))) {
    const y = +m[1], [a, b] = SEASON_SPAN[m[2]];
    return { from: `${m[2] === "winter" ? y - 1 : y}-${_pad2(a)}-01`, to: _monthEnd(y, b) };
  }
  if ((m = /^(\d{4})-(\d{2})$/.exec(win))) return { from: `${win}-01`, to: _monthEnd(+m[1], +m[2]) };
  if (/^\d{4}$/.test(win)) return { from: `${win}-01-01`, to: `${win}-12-31` };
  return null;
}

/* First and last index of the chart periods ("YYYY" or "YYYY-MM") that overlap a span,
   or null when none do. */
function spanIndexes(periods, span) {
  if (!span) return null;
  let lo = -1, hi = -1;
  periods.forEach((p, i) => {
    const from = p.length === 4 ? `${p}-01-01` : `${p}-01`;
    const to = p.length === 4 ? `${p}-12-31` : _monthEnd(+p.slice(0, 4), +p.slice(5, 7));
    if (from <= span.to && span.from <= to) { if (lo < 0) lo = i; hi = i; }
  });
  return lo < 0 ? null : [lo, hi];
}

/* The chapter (rows { id, start, end } in "YYYY-MM") a span ends in; failing that, the
   last chapter before it, since a quiet stretch has no chapter of its own. */
function chapterForSpan(chapters, span) {
  if (!span || !chapters || !chapters.length) return null;
  const month = span.to.slice(0, 7);
  const inside = chapters.find((c) => c.start <= month && month <= c.end);
  if (inside) return inside;
  const before = chapters.filter((c) => c.start <= month);
  return before.length ? before[before.length - 1] : null;
}

/* Every scrobble's timeframe membership counted, { timeframe id: plays }, matched to the
   library or not. null without a cube. */
function cubeWindowCounts(cube) {
  if (!cube || !cube.n) return null;
  const out = { all: cube.n };
  for (const k of Object.keys(TF_BITS)) out[k] = 0;
  for (let i = 0; i < cube.n; i++) {
    const bits = cube.tf[i];
    if (!bits) continue;
    for (const k in TF_BITS) if (bits & TF_BITS[k]) out[k]++;
  }
  return out;
}

/* Where to send someone from a timeframe with too few plays for a page: the matching
   "last" period, then wider windows (never narrower), then all time.
   counts: { timeframe id: plays }. */
const _TF_WIDTH = { week: 0, month: 1, season: 2, year: 3, all: 4 };
const _TF_ORDER = ["week_this", "week_last", "month_this", "month_last", "season_this",
  "season_last", "year_this", "year_last", "all"];
function quietSuggestion(tf, counts, min) {
  const width = (k) => _TF_WIDTH[k.split("_")[0]];
  const sibling = /_this$/.test(tf) ? tf.replace(/_this$/, "_last") : null;
  const order = [sibling, ..._TF_ORDER.filter((k) => width(k) > width(tf))];
  return order.find((k) => k && (k === "all" || (counts[k] || 0) >= min)) || "all";
}


/* The browser's IANA zone ("America/Chicago"), sent as `tz` so the server buckets hours and
   dates in local time. "" when the runtime can't say; the server then stays in UTC. */
function localZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) { return ""; }
}

/* 0–23 (or a fractional hour, any value; wrapped) as "9pm", "12am", "6:30am". */
function hourLabel(h) {
  const m = Math.round((((h % 24) + 24) % 24) * 60) % 1440;
  const hh = Math.floor(m / 60), mm = m % 60;
  const h12 = hh % 12 || 12;
  return `${h12}${mm ? ":" + String(mm).padStart(2, "0") : ""}${hh < 12 ? "am" : "pm"}`;
}

/* Headline for when someone listens, from /api/listening-story `dayparts`
   ({ night 0–5, morning 6–11, afternoon 12–17, evening 18–23 }). */
const DAYPART_TITLES = {
  night: "You're a night owl", morning: "You're an early listener",
  afternoon: "You're an afternoon listener", evening: "You're an evening listener",
};
const DAYPART_SPANS = { night: "midnight and 6am", morning: "6am and noon", afternoon: "noon and 6pm", evening: "6pm and midnight" };
function daypartHeadline(dayparts) {
  const parts = Object.entries(dayparts || {}).filter(([k]) => DAYPART_TITLES[k]);
  const total = parts.reduce((s, [, n]) => s + n, 0);
  if (!total) return null;
  const [key, n] = parts.sort((a, b) => b[1] - a[1])[0];
  return { key, title: DAYPART_TITLES[key], share: n / total, span: DAYPART_SPANS[key] };
}

/* Signed shortest distance from hour a to hour b on a 24-hour clock, in hours (-12, 12]. */
function hourShift(a, b) {
  let d = ((b - a) % 24 + 24) % 24;
  if (d > 12) d -= 24;
  return d;
}

/* How the usual listening hour moved across `routine` rows ({ year, mean_hour|null }), first to
   last known; null with fewer than two known years or a move under an hour. */
function routineShift(routine) {
  const known = (routine || []).filter((r) => r.mean_hour != null);
  if (known.length < 2) return null;
  const a = known[0], b = known[known.length - 1];
  const hours = hourShift(a.mean_hour, b.mean_hour);
  if (Math.abs(hours) < 1) return null;
  return { from: a, to: b, hours, later: hours > 0 };
}

/* Minutes as "45 min", "2h 10m". */
function fmtMinutes(min) {
  const m = Math.round(min);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)}h${m % 60 ? " " + (m % 60) + "m" : ""}`;
}

/* Hours (0–24, or null) laid out so each step takes the short way round the clock: 23 then 1
   gives 23, 25. Nulls stay null and don't break the chain. */
function unwrapHours(hours) {
  let prev = null;
  return hours.map((h) => {
    if (h == null) return null;
    prev = prev == null ? h : prev + hourShift(prev, h);
    return prev;
  });
}

/* Headline facts for the track explorer's rows; plays come from playOf (all-time or windowed).
   half: fewest tracks that hold half the plays, holding halfPlays of them (0–1).
   curve: [rank share, cumulative play share], always including the half point. */
function tracksStory(rows, playOf, points = 48) {
  const played = [];
  for (const t of rows) { const p = playOf(t); if (p > 0) played.push({ t, p }); }
  played.sort((a, b) => b.p - a.p);
  const n = played.length;
  let plays = 0;
  const cum = [0];
  for (const r of played) { plays += r.p; cum.push(plays); }
  if (!plays) return null;
  let half = 1;
  while (cum[half] * 2 < plays) half++;
  const dec = {};
  let dated = 0;
  for (const r of played) {
    if (!r.t.release_year) continue;
    const d = Math.floor(r.t.release_year / 10) * 10;
    dec[d] = (dec[d] || 0) + r.p;
    dated += r.p;
  }
  const topDec = Object.entries(dec).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  const steps = Math.min(points, n);
  const ranks = new Set([half]);
  for (let j = 0; j <= steps; j++) ranks.add(Math.round((j / steps) * n));
  const curve = [...ranks].sort((a, b) => a - b).map((k) => [k / n, cum[k] / plays]);
  const top = played[0];
  return {
    tracks: rows.length,
    played: n,
    plays,
    artists: new Set(played.filter((r) => !r.t.artistMissing).map((r) => r.t.artist)).size,
    half,
    halfShare: half / n,
    halfPlays: cum[half] / plays,
    once: played.filter((r) => r.p === 1).length,
    top: { track: top.t, plays: top.p, share: top.p / plays },
    decade: topDec ? { decade: +topDec[0], share: topDec[1] / dated } : null,
    curve,
  };
}

/* Mood and genre shares of a focus period against the rest of history; focusOf/allOf give a
   track's plays and rest is all minus focus. Shares (0–1) are of labelled plays, each play split
   evenly across a track's labels, as on the charts. A dimension is compared only when both sides
   hold minRest labelled plays and no track has more focus plays than plays in all (files out of
   step); otherwise its rest and lift are null. */
function soundStory(tracks, focusOf, allOf, minRest = 25) {
  const mk = () => ({ f: {}, r: {}, fT: 0, rT: 0 });
  const m = mk(), g = mk();
  const add = (a, labels, fp, rp) => {
    if (!labels || !labels.length || (fp <= 0 && rp <= 0)) return;
    for (const l of labels) {
      a.f[l] = (a.f[l] || 0) + fp / labels.length;
      a.r[l] = (a.r[l] || 0) + rp / labels.length;
    }
    a.fT += fp;
    a.rT += rp;
  };
  let focusPlays = 0, restPlays = 0, skewed = false;
  for (const t of tracks) {
    const fp = focusOf(t) || 0;
    const all = allOf(t) || 0;
    if (fp > all) skewed = true;
    const rp = Math.max(0, all - fp);
    focusPlays += fp;
    restPlays += rp;
    add(m, t.moods, fp, rp);
    add(g, t.genres, fp, rp);
  }
  const comparable = (a) => !skewed && a.fT >= minRest && a.rT >= minRest;
  const rows = (a) => Object.keys(a.f).filter((key) => a.f[key] > 0 || a.r[key] > 0).map((key) => {
    const share = a.fT ? a.f[key] / a.fT : 0;
    const rest = comparable(a) ? a.r[key] / a.rT : null;
    return { key, share, rest, lift: rest == null ? null : share - rest };
  }).sort((x, y) => y.share - x.share || x.key.localeCompare(y.key));
  // A shift worth a sentence: at least 1 point, on a label holding 3% of either side. EPS keeps
  // exact one-point moves, which float subtraction lands just under 0.01.
  const EPS = 1e-9;
  const shifts = (rs) => {
    const c = rs.filter((x) => x.lift != null && Math.max(x.share, x.rest) >= 0.03 - EPS && Math.abs(x.lift) >= 0.01 - EPS);
    return {
      up: c.filter((x) => x.lift > 0).sort((x, y) => y.lift - x.lift).slice(0, 3),
      down: c.filter((x) => x.lift < 0).sort((x, y) => x.lift - y.lift).slice(0, 2),
    };
  };
  const moods = rows(m), genres = rows(g);
  return {
    focusPlays, restPlays, moods, genres,
    moodCompared: comparable(m), genreCompared: comparable(g),
    moodShift: shifts(moods), genreShift: shifts(genres),
  };
}
