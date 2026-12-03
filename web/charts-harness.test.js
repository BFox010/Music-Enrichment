"use strict";

// #113: the real chart components from echarts-charts.jsx, rendered with
// react-test-renderer against a stub ECharts, to pin down how they behave when
// ECharts loads late or not at all.
//
// The .jsx is compiled with the repo's own esbuild and run in a vm context the
// way the bundle runs it in the browser: one IIFE, `React` as a global, and the
// top-level component functions exported onto `window`.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const React = require("react");
const TestRenderer = require("react-test-renderer");
const { transformSync } = require("esbuild");

function compile(file) {
  return transformSync(fs.readFileSync(path.join(__dirname, file), "utf8"), {
    loader: "jsx", jsx: "transform",
    jsxFactory: "React.createElement", jsxFragment: "React.Fragment",
  }).code;
}
const COMPILED = compile("echarts-charts.jsx");
const DETAIL = compile("detail.jsx");
const CHARTS = compile("charts.jsx");
const PROCESSING = fs.readFileSync(path.join(__dirname, "data-processing.js"), "utf8");
const COMPONENTS = ["ListeningMap", "AudioFeaturesChart", "SaturationChart", "TagConstellation"];

// One API response per endpoint, shaped like app.main's.
const API = {
  "/api/time-of-day": { years: [2024], calendar: [["2024-03-01", 4]], hour_weekday: [[12, 0, 3]] },
  "/api/listening-story": {
    plays: 4, days_active: 1, first_date: "2024-03-01", last_date: "2024-03-01",
    hours: Array.from({ length: 24 }, (_, h) => (h === 21 ? 4 : 0)),
    dayparts: { night: 0, morning: 0, afternoon: 0, evening: 4 }, weekend_share: 0,
    streaks: { longest: { days: 1, start: "2024-03-01", end: "2024-03-01" }, current: { days: 1, through: "2024-03-01" } },
    busiest_day: { date: "2024-03-01", plays: 4, top_artist: "A", top_track: null },
    routine: [{ year: 2023, plays: 60, peak_hour: 16, mean_hour: 16.2, night_share: 0 },
      { year: 2024, plays: 80, peak_hour: 21, mean_hour: 21.4, night_share: 0.1 }],
    sessions: { count: 1, median_minutes: 12, median_plays: 4, buckets: [{ label: "<15m", count: 1 }], longest: null },
  },
  "/api/audio-features": {
    scatter: [{ artist: "A", track: "T", energy: 0.5, valence: 0.4, play_count: 3 }],
    histograms: { energy: [{ bin_start: 0.0, count: 2 }] },
  },
  "/api/saturation": [{ tier: "1", count: 5 }],
  "/api/timeline": [{ period: "2024", plays: 4 }],
  "/api/tag-graph": { nodes: [{ tag: "dub", count: 20 }, { tag: "techno", count: 18 }],
    edges: [{ source: "dub", target: "techno", weight: 3 }] },
};
const SEASON_API = {
  total: 20, share: 0.3, plays_per_day: 2, years: [], active_days: 10, artists: 1, discoveries: 1,
  defining: { genres: [], moods: [], artists: [] }, top_tracks: [], staples: [],
};
const MAINSTREAM_API = {
  window: null, score: 70, median_listeners: 282000, plays: 110, covered: 100,
  bands: [
    { key: "deep", min: 0, plays: 10, pct: 10 },
    { key: "niche", min: 10000, plays: 15, pct: 15 },
    { key: "known", min: 100000, plays: 45, pct: 45 },
    { key: "hit", min: 1000000, plays: 30, pct: 30 },
  ],
  by_year: [{ year: 2023, score: 58, plays: 45 }, { year: 2024, score: 70, plays: 55 }],
  deep_total: 1, hits_total: 1,
  deep_cuts: [{ id: "one", track: "Deep Track", artist: "A", album: "Record", artwork_url: "https://example.test/cover.jpg", plays: 10, listeners: 7800 }],
  hits: [{ id: "two", track: "Hit Track", artist: "B", album: "Record II", artwork_url: null, plays: 30, listeners: 1200000 }],
};

/** A browser-ish realm with the chart module loaded and every side effect recorded. */
function makeRealm() {
  const rec = { scripts: [], instances: [], events: [], observers: new Map(), pollTimers: 0, fetches: [] };
  const listeners = {};
  const ctx = {
    React, console, Promise, Math, JSON, Object, Array, Number, String, Map, Set, Error, isFinite,
    Infinity, TextEncoder, btoa,
    ReactDOM: { createPortal: (child) => child },
    location: { hash: "" },
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    setTimeout: (fn, ms, ...a) => {
      // The old hook re-armed a 50 ms poll until window.echarts appeared.
      if (ms === 50) rec.pollTimers++;
      return setTimeout(fn, ms, ...a);
    },
    clearTimeout,
    CustomEvent: class { constructor(type) { this.type = type; } },
    addEventListener: (t, fn) => { (listeners[t] ||= []).push(fn); },
    removeEventListener: (t, fn) => { listeners[t] = (listeners[t] || []).filter((f) => f !== fn); },
    dispatchEvent: (e) => { rec.events.push(e.type); (listeners[e.type] || []).forEach((f) => f(e)); },
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(element) { this.element = element; rec.observers.set(element, this.callback); }
      disconnect() { rec.observers.delete(this.element); }
    },
    Kpi: () => null,
    fetch: async (url) => {
      rec.fetches.push(url);
      const key = Object.keys(API).find((k) => url.startsWith(k));
      return { ok: true, json: async () => API[key] };
    },
    document: {
      addEventListener() {}, removeEventListener() {},
      createElement: () => ({}),
      head: { appendChild: (s) => rec.scripts.push(s) },
      documentElement: {},
    },
  };
  ctx.window = ctx;
  ctx.echartsStub = {
    init: (element) => {
      const inst = {
        element,
        options: [],
        setOption(o) { this.options.push(o); this.latest = o; },
        clear() { this.latest = null; },
        resize() {}, dispose() { this.latest = null; }, on() {}, off() {},
        getWidth: () => 800, getHeight: () => 400,
        getModel: () => ({ getSeriesByIndex: () => null }),
      };
      rec.instances.push(inst);
      return inst;
    },
  };
  vm.createContext(ctx);
  vm.runInContext(PROCESSING, ctx, { filename: "data-processing.js" });
  vm.runInContext(`(function(){\n${CHARTS}\n;window.AudioFeatureExtremes=AudioFeatureExtremes;})();`, ctx);
  vm.runInContext(
    `(function(){\n${COMPILED}\n;${[...COMPONENTS, "TimelineChart", "SeasonalPage", "AlbumArt", "artSrc", "useEChart", "themeVars", "ChartLoading", "escapeHtml", "formatCompactCount"].map((n) => `window.${n}=${n};`).join("")}})();`,
    ctx, { filename: "echarts-charts.jsx" },
  );
  vm.runInContext(`(function(){\n${DETAIL}\n;window.SearchBox=SearchBox;window.DetailSheet=DetailSheet;})();`, ctx);
  return { ctx, rec };
}

const flush = () => new Promise((r) => setTimeout(r, 20));

/** Re-check `cond` inside act() until it holds or ~1 s passes. */
async function waitFor(cond) {
  for (let i = 0; i < 50 && !cond(); i++) await TestRenderer.act(flush);
  return cond();
}

async function mount(realm, name, props) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  await TestRenderer.act(async () => {
    renderer = TestRenderer.create(React.createElement(realm.ctx[name], { active: true, ...props }), {
      createNodeMock: ({ props }) => ({ props, clientWidth: 800, clientHeight: 400, style: {}, focus() {} }),
    });
  });
  // Two passes: without knownYears the Listening Map learns its year list first.
  await TestRenderer.act(flush);
  await TestRenderer.act(flush);
  return renderer;
}

for (const name of COMPONENTS) {
  test(`${name} draws once ECharts finishes loading after its data arrived`, async () => {
    const realm = makeRealm();
    const renderer = await mount(realm, name);
    // Unmount even on failure: the old hook's poll loop otherwise keeps the
    // test process alive, which is the very bug under test.
    try {
      assert.equal(realm.rec.instances.length, 0, "no instance before the script loads");

      // The CDN script lands only now, after every fetch has resolved.
      await TestRenderer.act(async () => {
        realm.ctx.echarts = realm.ctx.echartsStub;
        realm.rec.scripts.forEach((s) => s.onload && s.onload());
      });
      // Tag Constellation lays out two animation frames after its instance exists.
      const allDrawn = () => realm.rec.instances.length > 0
        && realm.rec.instances.every((i) => i.options.length > 0);
      assert.ok(await waitFor(allDrawn), `every ${name} chart drew after the late init`);
    } finally {
      await TestRenderer.act(async () => renderer.unmount());
    }
  });
}

test("a failed ECharts download is announced once and nothing polls", async () => {
  const realm = makeRealm();
  const renderer = await mount(realm, "ListeningMap");
  try {
    await TestRenderer.act(async () => {
      realm.rec.scripts.forEach((s) => s.onerror && s.onerror());
      await new Promise((r) => setTimeout(r, 250));
    });
    assert.deepEqual(realm.rec.events.filter((e) => e === "ml:echarts-failed"), ["ml:echarts-failed"]);
    assert.equal(realm.rec.pollTimers, 0, "no 50 ms poll loop left running");
    assert.equal(realm.rec.instances.length, 0);
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

test("the Listening Map leads with a headline, records and the routine shift", async () => {
  const realm = makeRealm();
  realm.ctx.echarts = realm.ctx.echartsStub;
  const renderer = await mount(realm, "ListeningMap", { knownYears: [2024] });
  try {
    const text = (cls) => renderer.root.findAllByProps({ className: cls }).map((n) => n.children.join(""));
    assert.deepEqual(text("season-headline"), ["You're an evening listener"]);
    assert.ok(text("card-title").includes("You've moved later"));
    assert.equal(renderer.root.findAll((n) => typeof n.props.className === "string" && n.props.className.startsWith("day-bar")).length, 24);
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

// The dashboard already knows the years from the loaded scrobbles: no year-less request.
test("the Listening Map asks for the latest known year directly", async () => {
  const realm = makeRealm();
  const renderer = await mount(realm, "ListeningMap", { knownYears: [2023, 2024] });
  try {
    assert.deepEqual(realm.rec.fetches.filter((u) => u.startsWith("/api/time-of-day")).map((u) => u.replace(/[?&]tz=[^&]*/, "")), ["/api/time-of-day?year=2024"]);
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

test("without known years the Listening Map learns them first", async () => {
  const realm = makeRealm();
  const renderer = await mount(realm, "ListeningMap");
  try {
    assert.deepEqual(realm.rec.fetches.filter((u) => u.startsWith("/api/time-of-day")).map((u) => u.replace(/[?&]tz=[^&]*/, "")), ["/api/time-of-day", "/api/time-of-day?year=2024"]);
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

test("timeframe changes to empty clear every previous chart series", async () => {
  const cases = [
    ["ListeningMap", { years: [], calendar: [], hour_weekday: [] }],
    ["AudioFeaturesChart", { scatter: [], histograms: {} }],
    ["TagConstellation", { nodes: [], edges: [] }],
  ];
  for (const [name, empty] of cases) {
    const realm = makeRealm();
    const { ctx, rec } = realm;
    ctx.echarts = ctx.echartsStub;
    const fetch = ctx.fetch;
    ctx.fetch = (url) => url.includes("window=") ? Promise.resolve({ ok: true, json: async () => empty }) : fetch(url);
    const renderer = await mount(realm, name, { knownYears: [2024] });
    try {
      assert.ok(await waitFor(() => rec.instances.every((i) => i.latest?.series.length)), name);
      await TestRenderer.act(async () => renderer.update(React.createElement(ctx[name], { active: true, knownYears: [2024], win: "2023" })));
      assert.ok(rec.instances.every((i) => i.latest === null), name);
      assert.ok(renderer.root.findAllByProps({ className: "empty" }).length, name);
    } finally {
      await TestRenderer.act(async () => renderer.unmount());
    }
  }
});

test("the timeline keeps the full history and draws the timeframe as a band", async () => {
  const realm = makeRealm();
  const { ctx, rec } = realm;
  ctx.echarts = ctx.echartsStub;
  const renderer = await mount(realm, "TimelineChart", { win: "2024", winLabel: "Last year" });
  try {
    assert.ok(await waitFor(() => rec.instances.some((i) => i.latest?.series.length)));
    assert.ok(rec.fetches.every((u) => !String(u).includes("window=")), "never asks for a cropped history");
    const band = rec.instances[0].latest.series.find((x) => x.id === "window");
    assert.ok(band && band.data.some((v) => v === 1), "the window's periods are shaded");
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

test("the listening calendar recomputes orientation, cell size and height on container resize", async () => {
  const realm = makeRealm();
  realm.ctx.echarts = realm.ctx.echartsStub;
  const renderer = await mount(realm, "ListeningMap", { knownYears: [2024] });
  try {
    const calendar = realm.rec.instances[0];
    const el = calendar.element;
    assert.equal(calendar.latest.calendar[0].orient, "horizontal");
    const wideHeight = el.style.height;
    el.clientWidth = 305;
    await TestRenderer.act(async () => realm.rec.observers.get(el)());
    assert.equal(calendar.latest.calendar[0].orient, "vertical");
    assert.equal(calendar.latest.calendar[0].cellSize[0], 36);
    assert.ok(parseInt(el.style.height) > parseInt(wideHeight));
    el.clientWidth = 599;
    await TestRenderer.act(async () => realm.rec.observers.get(el)());
    assert.equal(calendar.latest.calendar[0].orient, "horizontal");
    assert.equal(calendar.latest.calendar[0].cellSize[0], 10);
    assert.equal(realm.rec.fetches.filter((u) => u.startsWith("/api/time-of-day")).length, 1);
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

test("search hides the old query's results during debounce and after failure", async () => {
  const realm = makeRealm();
  const { ctx } = realm;
  let finishBeta;
  const artwork = "https://example.test/album.jpg";
  const results = { tracks: [{ id: "one", track: "Track", album: "Record", artist: "A", artwork_url: artwork }], albums: [] };
  ctx.fetch = (url) => {
    if (url.includes("q=alpha")) return Promise.resolve({ ok: true, json: async () => results });
    if (url.includes("q=beta")) return new Promise((resolve) => { finishBeta = resolve; });
    return Promise.reject(new Error("offline"));
  };
  const onChange = () => {};
  const onOpen = () => assert.fail("search opened a stale result");
  const renderer = await mount(realm, "SearchBox", { value: "alpha", onChange, onOpen });
  const changeQuery = (value) => renderer.update(React.createElement(ctx.SearchBox, { value, onChange, onOpen }));
  const hits = () => renderer.root.findAllByProps({ className: "search-hit" });
  try {
    TestRenderer.act(() => renderer.root.findByType("input").props.onFocus());
    assert.ok(await waitFor(() => hits().length === 1));
    assert.equal(hits()[0].findByType("img").props.src, artwork);
    TestRenderer.act(() => changeQuery("beta"));
    assert.equal(hits().length, 0);
    assert.ok(await waitFor(() => finishBeta));
    TestRenderer.act(() => changeQuery("gamma"));
    await TestRenderer.act(async () => finishBeta({ ok: true, json: async () => results }));
    await TestRenderer.act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    assert.equal(hits().length, 0);
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

test("a replacement album cover loads after the first URL fails", async () => {
  const realm = makeRealm();
  const { ctx } = realm;
  const renderer = await mount(realm, "AlbumArt", { album: "Record", src: "broken" });
  try {
    TestRenderer.act(() => renderer.root.findByType("img").props.onError());
    assert.equal(renderer.root.findByProps({ className: "album-art" }).children[0], "R");
    TestRenderer.act(() => renderer.update(React.createElement(ctx.AlbumArt, { album: "Record", src: "fixed" })));
    const img = renderer.root.findByType("img");
    assert.equal(img.props.src, "fixed");
    assert.equal(img.props.referrerPolicy, "no-referrer");
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

test("the Albums page can add server artwork to its client-computed rows", async () => {
  const realm = makeRealm();
  const { ctx } = realm;
  const opened = [];
  const artwork = "https://example.test/record.jpg";
  const id = ctx.albumId("A", "Record");
  ctx.fetch = async () => ({
    ok: true,
    json: async () => [{ artist: "A", album: "Record", id, artwork_url: artwork }],
  });
  const tracks = [2, 0, 1].map((play) => ({ artist: "A", album: "Record", play }));
  const renderer = await mount(realm, "AlbumsPage", { tracks, live: true, onOpen: (target) => opened.push(target) });
  try {
    const row = renderer.root.findByProps({ "aria-label": "Open history for Record" });
    assert.equal(row.findByType("img").props.src, artwork);
    assert.equal(row.findByProps({ className: "album-artist" }).children.join(""), "A · 3 tracks");
    TestRenderer.act(() => row.props.onClick());
    assert.equal(opened[0].id, id);
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

test("Discover shows recommendations and empty states for the current timeframe and refresh", async () => {
  const realm = makeRealm();
  const { ctx, rec } = realm;
  const pending = [];
  ctx.fetch = (url) => {
    rec.fetches.push(url);
    return new Promise((resolve) => pending.push((data) => resolve({ ok: true, json: async () => data })));
  };
  const artistUrl = "https://music.apple.com/us/search?term=New+Artist";
  const trackUrl = "https://music.apple.com/us/search?term=New+Artist+New+Song";
  const empty = { window: "all", seeds: { artists: 0, tracks: 0 }, artists: [], tracks: [] };
  const fixture = {
    window: "week_last", seeds: { artists: 2, tracks: 1 },
    artists: [{ artist: "New Artist", score: 100, because: ["Seed A", "Seed B"], url: artistUrl }],
    tracks: [{ artist: "New Artist", track: "New Song", score: 85, because: ["Seed Song"], url: trackUrl }],
  };
  const renderer = await mount(realm, "DiscoverPage", { active: false });
  const render = (win, refreshVersion) => renderer.update(React.createElement(ctx.DiscoverPage, { active: true, win, refreshVersion }));
  const links = () => renderer.root.findAllByType("a");
  const emptyLabels = () => renderer.root.findAllByProps({ className: "empty" });
  try {
    assert.deepEqual(rec.fetches, []);
    TestRenderer.act(() => render("month_this", 0));
    assert.equal(renderer.root.findAllByType(ctx.ChartLoading).length, 2);
    TestRenderer.act(() => render("week_last", 0));
    TestRenderer.act(() => render("week_last", 1));
    assert.deepEqual(rec.fetches, [
      "/api/discover?top=30&window=month_this",
      "/api/discover?top=30&window=week_last",
      "/api/discover?top=30&window=week_last",
    ]);
    await TestRenderer.act(async () => pending[2](fixture));
    await TestRenderer.act(async () => { pending[0](empty); pending[1](empty); });

    assert.equal(renderer.root.findByType("h2").children.join(""), "Discover");
    assert.deepEqual(renderer.root.findAllByType("h3").map((h) => h.children.join("")), ["Artists", "Tracks"]);
    const [artist, track] = links();
    assert.deepEqual(links().map((a) => a.props.href), [artistUrl, trackUrl]);
    assert.equal(artist.findByProps({ title: "Seed A, Seed B" }).children.join(""), "← Seed A, Seed B");
    assert.equal(track.findByProps({ title: "Seed Song" }).children.join(""), "← Seed Song");
    assert.equal(track.findByProps({ title: "New Song" }).children.join(""), "New Song");
    assert.equal(track.findByProps({ title: "New Artist" }).children.join(""), "New Artist");
    assert.deepEqual(links().map((a) => a.findByType("img").props.src),
      ["/api/art?artist=New%20Artist", "/api/art?artist=New%20Artist&track=New%20Song"]);
    assert.equal(track.props.target, "_blank");
    assert.equal(track.props.rel, "noopener");
    assert.equal(track.findByProps({ title: "Similarity score" }).findByType("span").props.style.width, "85%");

    TestRenderer.act(() => render("", 1));
    assert.equal(rec.fetches.at(-1), "/api/discover?top=30");
    assert.equal(links().length, 0);
    await TestRenderer.act(async () => pending[3](empty));
    assert.deepEqual(emptyLabels().map((el) => el.children.join("")), ["None", "None"]);
    assert.ok(emptyLabels().every((el) => el.props.title === undefined));

    TestRenderer.act(() => render("", 2));
    await TestRenderer.act(async () => pending[4]({ ...empty, error: "no_key" }));
    assert.deepEqual(emptyLabels().map((el) => el.children.join("")), ["None", "None"]);
    assert.ok(emptyLabels().every((el) => el.props.title === "Last.fm API key missing"));
    assert.equal(rec.scripts.length, 0);
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

test("audio extremes use library ranks and show genre outliers in the row and details", async () => {
  const realm = makeRealm();
  const tracks = Array.from({ length: 20 }, (_, i) => ({
    i, artist: "A", track: String(i), genres: ["Rock"], af: { energy: i / 19 },
  }));
  const renderer = await mount(realm, "AudioFeatureExtremes", { tracks, isInWindow: (t) => t.i === 19 });
  try {
    const rows = renderer.root.findAllByProps({ className: "afx-row" });
    assert.equal(rows.length, 2);
    assert.equal(rows[0].findByProps({ className: "afx-val" }).children.join(""), "1.000 · top 5%");
    assert.equal(rows[0].findByProps({ className: "afx-bar" }).children[0].props.style.left, "97.5%");
    assert.match(rows[0].findByProps({ className: "afx-unusual" }).props.title, /different recording/);
    const detail = renderer.root.findAllByProps({ className: "afx-detail" })[0];
    assert.equal(detail.findByProps({ className: "afx-unusual" }).children.join(""), "unusual for Rock");
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

test("Seasonal restores tabs from the hash and an older request cannot refill its cache", async () => {
  const realm = makeRealm();
  const { ctx, rec } = realm;
  ctx.location.hash = "#seasonal/summer";
  const pending = [];
  ctx.fetch = (url) => {
    rec.fetches.push(url);
    return new Promise((resolve) => pending.push((data) => resolve({ ok: true, json: async () => data })));
  };
  const renderer = await mount(realm, "SeasonalPage");
  const render = (active, refreshVersion) => renderer.update(React.createElement(ctx.SeasonalPage, { active, refreshVersion }));
  const changeHash = (hash, event) => {
    ctx.location.hash = hash;
    ctx.dispatchEvent({ type: event });
  };
  const selected = () => renderer.root.findByProps({ role: "tab", "aria-selected": true }).children.join("");
  try {
    assert.equal(selected(), "Summer");
    TestRenderer.act(() => render(false, 1));
    TestRenderer.act(() => render(true, 1));
    assert.equal(pending.length, 2);
    await TestRenderer.act(async () => pending[1]({ total: 0 }));
    await TestRenderer.act(async () => pending[0](SEASON_API));
    TestRenderer.act(() => changeHash("#seasonal/fall", "hashchange"));
    assert.equal(selected(), "Fall");
    assert.equal(pending.length, 3);
    TestRenderer.act(() => changeHash("#seasonal/summer", "popstate"));
    assert.equal(selected(), "Summer");
    assert.equal(renderer.root.findByProps({ className: "big" }).children.join(""), "No summer plays yet");
    assert.equal(pending.length, 3);
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

test("Seasonal shows optional albums with artwork and opens album history", async () => {
  const realm = makeRealm();
  const { ctx } = realm;
  const open = [];
  let data = SEASON_API;
  const artwork = "https://example.test/album.jpg";
  const album = { id: "album", album: "Record", artist: "A", plays: 20, artwork_url: artwork };
  ctx.location.hash = "#seasonal/summer";
  ctx.fetch = async () => ({ ok: true, json: async () => data });
  const onOpen = (target) => open.push(target);
  const renderer = await mount(realm, "SeasonalPage", { onOpen });
  try {
    assert.doesNotMatch(JSON.stringify(renderer.toJSON()), /Most played albums/);
    data = { ...SEASON_API, top_albums: [album] };
    await TestRenderer.act(async () => renderer.update(React.createElement(ctx.SeasonalPage, { active: true, refreshVersion: 1, onOpen })));
    const row = renderer.root.findByProps({ "aria-label": "Open history for Record" });
    assert.equal(row.findByType("img").props.src, artwork);
    TestRenderer.act(() => row.props.onClick());
    assert.equal(open[0].kind, "album");
    assert.equal(open[0].id, "album");
    assert.equal(open[0].artwork, artwork);
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

test("Seasonal tells the mood story: headline, only-here cards and a staples streak grid", async () => {
  const realm = makeRealm();
  const { ctx } = realm;
  ctx.location.hash = "#seasonal/winter";
  const data = {
    ...SEASON_API,
    mood_profile: [{ mood: "Dark", share: 0.12, rest_share: 0.08 }, { mood: "Happy", share: 0.05, rest_share: 0.07 }],
    vibe: { energy: 0.65, valence: 0.42, rest_energy: 0.7, rest_valence: 0.48 },
    compass: { winter: { energy: 0.65, valence: 0.42, plays: 20 } },
    only_here: [{ name: "Clipse", plays: 10, season_share: 1, top_track: { track: "Birds", plays: 6 }, artwork_url: null }],
    season_years: [2024, 2025, 2026],
    staples: [{ id: "s", track: "Alright", artist: "K", plays: 9, years: [2024, 2026], by_year: { 2024: 4, 2026: 5 } }],
  };
  ctx.fetch = async () => ({ ok: true, json: async () => data });
  const renderer = await mount(realm, "SeasonalPage", { onOpen: () => {} });
  try {
    const text = (cls) => renderer.root.findAllByProps({ className: cls }).map((n) => n.children.join(""));
    assert.deepEqual(text("season-headline"), ["Winter runs Dark"]);
    assert.deepEqual(text("season-vibe"), ["Darker and softer than the rest of your year."]);
    assert.deepEqual(text("only-name"), ["Clipse"]);
    const cells = renderer.root.findAll((n) => typeof n.props.className === "string" && n.props.className.startsWith("streak-cell"));
    assert.deepEqual(cells.map((n) => n.props.className), ["streak-cell on", "streak-cell", "streak-cell on"]);
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

test("Mainstream renders listener bands, rankings, and a yearly score", async () => {
  const realm = makeRealm();
  const { ctx, rec } = realm;
  const opened = [];
  ctx.fetch = async () => ({ ok: true, json: async () => MAINSTREAM_API });
  ctx.echarts = ctx.echartsStub;
  const renderer = await mount(realm, "MainstreamPage", { onOpen: (target) => opened.push(target) });
  try {
    const root = renderer.root;
    const score = root.findByProps({ className: "mainstream-score num" });
    assert.equal(score.children[0], "70");
    assert.equal(score.findByType("span").children[0], "/100");
    assert.equal(root.findByProps({ className: "mainstream-median" }).children.join(""), "282k listeners, median play");
    assert.deepEqual(root.findByProps({ className: "mainstream-bands" }).findAllByType("span").map((n) => n.props.style.flexGrow), [10, 15, 45, 30]);
    assert.deepEqual(root.findAllByProps({ className: "mainstream-listeners num" }).map((n) => n.children[0]), ["7.8k", "1.2M"]);
    const [row] = root.findAllByType("button");
    assert.equal(row.findByType("img").props.width, 36);
    row.props.onClick();
    assert.deepEqual({ ...opened[0] }, { kind: "track", id: "one", title: "Deep Track", artist: "A", album: "Record", artwork: MAINSTREAM_API.deep_cuts[0].artwork_url });
    const chart = rec.instances[0].latest;
    assert.deepEqual([chart.yAxis.min, chart.yAxis.max], [0, 100]);
    assert.deepEqual(Array.from(chart.xAxis.data), [2023, 2024]);
    assert.deepEqual(Array.from(chart.series[0].data), [58, 70]);
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

test("Mainstream follows the window and refresh, ignoring stale responses and showing None", async () => {
  const realm = makeRealm();
  const { ctx } = realm;
  const pending = new Map();
  ctx.fetch = (url) => new Promise((resolve) => pending.set(url, (data) => resolve({ ok: true, json: async () => data })));
  const renderer = await mount(realm, "MainstreamPage", { win: "2024" });
  const update = (refreshVersion) => renderer.update(React.createElement(ctx.MainstreamPage, { active: true, win: "2025-01", refreshVersion }));
  try {
    TestRenderer.act(() => update(0));
    const first = "/api/mainstream?top=15&window=2024";
    const current = "/api/mainstream?top=15&window=2025-01";
    assert.deepEqual([...pending.keys()], [first, current]);
    await TestRenderer.act(async () => pending.get(current)({ ...MAINSTREAM_API, score: 0, median_listeners: 1000, by_year: MAINSTREAM_API.by_year.slice(0, 1) }));
    await TestRenderer.act(async () => pending.get(first)(MAINSTREAM_API));
    assert.equal(renderer.root.findByProps({ className: "mainstream-score num" }).children[0], "0");
    assert.equal(renderer.root.findAllByProps({ className: "mainstream-chart" }).length, 0);

    const previous = pending.get(current);
    TestRenderer.act(() => update(1));
    assert.notEqual(pending.get(current), previous);
    await TestRenderer.act(async () => pending.get(current)({ ...MAINSTREAM_API, score: null, median_listeners: null }));
    assert.equal(renderer.root.findByProps({ className: "empty" }).children.join(""), "None");
    assert.equal(renderer.root.findAllByType("button").length, 0);
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

function mainstreamTrackRows(band, offset, count) {
  const template = band === "deep" ? MAINSTREAM_API.deep_cuts[0] : MAINSTREAM_API.hits[0];
  return Array.from({ length: count }, (_, i) => {
    const id = `${band}-${offset + i + 1}`;
    return { ...template, id, track: id };
  });
}

function observeMainstream(ctx) {
  const observers = new Map();
  ctx.IntersectionObserver = class {
    constructor(callback, { root }) {
      assert.equal(root.props.className, "mainstream-track-scroll");
      this.title = root.props["aria-label"];
      this.intersect = (isIntersecting = true) => callback([{ isIntersecting }]);
    }
    observe(sentinel) {
      assert.equal(sentinel.props.className, "mainstream-track-tail");
      observers.set(this.title, this);
    }
    disconnect() { observers.delete(this.title); }
  };
  return observers;
}

test("Mainstream appends independent 30-track batches and stops at each total", async () => {
  const realm = makeRealm();
  const { ctx } = realm;
  const observers = observeMainstream(ctx);
  const requests = [];
  ctx.fetch = async (url) => {
    const { pathname, searchParams } = new URL(url, "https://example.test");
    if (pathname === "/api/mainstream") return { ok: true, json: async () => ({
      ...MAINSTREAM_API, by_year: [], deep_total: 46, hits_total: 17,
      deep_cuts: mainstreamTrackRows("deep", 0, 15), hits: mainstreamTrackRows("hit", 0, 15),
    }) };
    assert.equal(pathname, "/api/mainstream/tracks");
    const params = Object.fromEntries(searchParams);
    return new Promise((resolve) => requests.push({ params, finish(total) {
      const offset = Number(params.offset);
      const items = mainstreamTrackRows(params.band, offset, Math.min(30, total - offset));
      resolve({ ok: true, json: async () => ({ band: params.band, offset, total, items }) });
    } }));
  };
  const opened = [];
  const renderer = await mount(realm, "MainstreamPage", { win: "2024", onOpen: (target) => opened.push(target) });
  try {
    const root = renderer.root;
    const list = (title) => root.findByProps({ role: "region", "aria-label": title });
    const ranks = (title) => list(title).findAllByProps({ className: "album-rank num" }).map((row) => Number(row.children[0]));
    assert.deepEqual(root.findAllByProps({ title: "Total tracks" }).map((n) => n.children[0]), ["46", "17"]);
    const deep = observers.get("Deep cuts");
    TestRenderer.act(() => deep.intersect(false));
    assert.equal(requests.length, 0);
    TestRenderer.act(() => {
      deep.intersect();
      deep.intersect();
    });
    assert.equal(requests.length, 1);
    assert.equal(list("Deep cuts").findByProps({ role: "status" }).findByProps({ className: "echart-loading" }).children[0], "Loading…");
    assert.equal(list("Hits").findAllByProps({ className: "echart-loading" }).length, 0);
    TestRenderer.act(() => observers.get("Hits").intersect());
    assert.deepEqual(requests.map(({ params }) => params), [
      { band: "deep", offset: "15", limit: "30", window: "2024" },
      { band: "hit", offset: "15", limit: "30", window: "2024" },
    ]);
    await TestRenderer.act(async () => requests[1].finish(17));
    assert.equal(ranks("Hits").at(-1), 17);
    assert.equal(ranks("Deep cuts").at(-1), 15);
    assert.equal(observers.has("Hits"), false);
    assert.equal(list("Hits").findAllByProps({ role: "status" }).length, 0);

    await TestRenderer.act(async () => requests[0].finish(46));
    assert.deepEqual(ranks("Deep cuts"), Array.from({ length: 45 }, (_, i) => i + 1));
    const appended = list("Deep cuts").findAllByType("button").at(-1);
    assert.equal(appended.findByType("img").props.width, 36);
    appended.props.onClick();
    assert.equal(opened[0].id, "deep-45");
    TestRenderer.act(() => observers.get("Deep cuts").intersect());
    assert.deepEqual(requests[2].params, { band: "deep", offset: "45", limit: "30", window: "2024" });
    await TestRenderer.act(async () => requests[2].finish(46));
    assert.equal(ranks("Deep cuts").at(-1), 46);
    assert.equal(observers.size, 0);
    assert.equal(root.findAllByProps({ className: "mainstream-track-tail" }).length, 0);
    assert.equal(requests.length, 3);
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

test("Mainstream resets both scroll lists on timeframe change and refresh", async () => {
  const realm = makeRealm();
  const { ctx } = realm;
  const observers = observeMainstream(ctx);
  const pending = [];
  const summary = {
    ...MAINSTREAM_API, by_year: [], deep_total: 3, hits_total: 3,
  };
  ctx.fetch = async (url) => {
    if (url.startsWith("/api/mainstream?")) return { ok: true, json: async () => summary };
    return new Promise((resolve) => pending.push({ url, finish(track) {
      resolve({ ok: true, json: async () => ({ total: 3, items: [{ ...MAINSTREAM_API.deep_cuts[0], id: track, track }] }) });
    } }));
  };
  const renderer = await mount(realm, "MainstreamPage", { win: "2024" });
  const change = (win, refreshVersion) => renderer.update(React.createElement(ctx.MainstreamPage, { active: true, win, refreshVersion }));
  const intersectBoth = () => TestRenderer.act(() => {
    observers.get("Deep cuts").intersect();
    observers.get("Hits").intersect();
  });
  const names = () => renderer.root.findAllByProps({ className: "album-name" }).map((n) => n.children[0]);
  try {
    intersectBoth();
    await TestRenderer.act(async () => pending[0].finish("2024 deep"));
    assert.deepEqual(names(), ["Deep Track", "2024 deep", "Hit Track"]);

    await TestRenderer.act(async () => change("2025-01", 0));
    assert.deepEqual(names(), ["Deep Track", "Hit Track"]);
    intersectBoth();
    await TestRenderer.act(async () => {
      pending[1].finish("2024 hit");
      pending[3].finish("2025 hit");
    });
    assert.deepEqual(names(), ["Deep Track", "Hit Track", "2025 hit"]);

    await TestRenderer.act(async () => change("2025-01", 1));
    intersectBoth();
    await TestRenderer.act(async () => pending[2].finish("Before refresh"));
    assert.deepEqual(names(), ["Deep Track", "Hit Track"]);
    assert.deepEqual(pending.map(({ url }) => url), ["2024", "2025-01", "2025-01"].flatMap((win) =>
      ["deep", "hit"].map((band) => `/api/mainstream/tracks?band=${band}&offset=1&limit=30&window=${win}`)));
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

test("Mainstream can load without an observer and retry the same offset", async () => {
  const realm = makeRealm();
  const { ctx } = realm;
  const requests = [];
  ctx.fetch = async (url) => {
    if (url.startsWith("/api/mainstream?")) return { ok: true, json: async () => ({
      ...MAINSTREAM_API, by_year: [], deep_total: 2, hits: [], hits_total: 0,
    }) };
    requests.push(url);
    if (requests.length === 1) return { ok: false, statusText: "Unavailable" };
    return { ok: true, json: async () => ({ total: 2, items: mainstreamTrackRows("deep", 1, 1) }) };
  };
  const renderer = await mount(realm, "MainstreamPage");
  try {
    const root = renderer.root;
    assert.equal(root.findByProps({ role: "region", "aria-label": "Hits" }).findByProps({ className: "empty" }).children[0], "None");
    const button = () => root.findByProps({ className: "btn" });
    assert.equal(button().children[0], "Load more");
    await TestRenderer.act(async () => button().props.onClick());
    assert.equal(button().children[0], "Retry");
    await TestRenderer.act(async () => button().props.onClick());
    assert.equal(root.findAllByProps({ className: "btn" }).length, 0);
    assert.deepEqual(requests, Array(2).fill("/api/mainstream/tracks?band=deep&offset=1&limit=30"));
  } finally {
    await TestRenderer.act(async () => renderer.unmount());
  }
});

test("track and album histories show the API cover and complete dates", async () => {
  for (const kind of ["track", "album"]) {
    const realm = makeRealm();
    const { ctx } = realm;
    const artwork = "https://example.test/history.jpg";
    ctx.fetch = async () => ({
      ok: true,
      json: async () => ({
        album: "Record", track: "Song", artist: "A", total: 2, peak: {}, monthly: [],
        first: "2020-09-19T02:00:00Z", last: "2024-06-18T12:00:00Z", artwork_url: artwork,
        listeners: kind === "track" ? 7800 : null,
      }),
    });
    const renderer = await mount(realm, "DetailSheet", { target: { kind, id: "one" }, onClose() {} });
    try {
      assert.equal(renderer.root.findByType("img").props.src, artwork);
      const listeners = renderer.root.findAllByType("span").find((n) => n.children[0] === "Global listeners");
      assert.equal(listeners?.parent.findByProps({ className: "detail-stat-val num" }).children[0], kind === "track" ? "7.8k" : undefined);
      const dates = renderer.root.findAllByProps({ className: "detail-stat-val num detail-date" }).map((t) => t.children[0]);
      assert.deepEqual(dates, ["2020-09-19", "2024-06-18"].map((iso) =>
        new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
      ));
    } finally {
      await TestRenderer.act(async () => renderer.unmount());
    }
  }
});

// #114: ECharts renders a string formatter's output as HTML, and track, artist
// and tag names come from Last.fm's crowd-sourced data.
const EVIL = '<img src=x onerror="alert(1)">';

test("names in every tooltip render as text, not markup", async () => {
  const saved = { ...API };
  API["/api/audio-features"] = {
    scatter: [{ artist: EVIL, track: "T", energy: 0.5, valence: 0.4, play_count: 3 }],
    histograms: {},
  };
  API["/api/tag-graph"] = { nodes: [{ tag: EVIL, count: 20 }, { tag: "dub", count: 18 }],
    edges: [{ source: EVIL, target: "dub", weight: 3 }] };
  API["/api/saturation"] = [{ tier: EVIL, count: 5 }];
  try {
    const shown = [];
    for (const name of ["AudioFeaturesChart", "TagConstellation", "SaturationChart"]) {
      const realm = makeRealm();
      realm.ctx.echarts = realm.ctx.echartsStub;
      const renderer = await mount(realm, name);
      try {
        await waitFor(() => realm.rec.instances.some((i) => i.options.length));
        const opt = realm.rec.instances.flatMap((i) => i.options).find((o) => o.tooltip);
        const fmt = opt.tooltip.formatter;
        const series = opt.series[0];
        if (name === "AudioFeaturesChart") shown.push(fmt({ data: series.data[0] }));
        if (name === "SaturationChart") shown.push(fmt({ name: series.data[0].name, value: 5, percent: 100 }));
        if (name === "TagConstellation") {
          shown.push(fmt({ dataType: "node", data: series.data[0] }));
          shown.push(fmt({ dataType: "edge", data: series.edges[0] }));
        }
      } finally {
        await TestRenderer.act(async () => renderer.unmount());
      }
    }
    assert.equal(shown.length, 4);
    for (const html of shown) {
      assert.ok(!html.includes("<img"), html);
      assert.ok(html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"), html);
    }
  } finally {
    Object.assign(API, saved);
  }
});
