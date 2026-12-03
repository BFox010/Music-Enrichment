"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const React = require("react");
const TestRenderer = require("react-test-renderer");
const { transformSync } = require("esbuild");

const COMPILED = transformSync(fs.readFileSync(path.join(__dirname, "echarts-charts.jsx"), "utf8"), {
  loader: "jsx", jsx: "transform",
  jsxFactory: "React.createElement", jsxFragment: "React.Fragment",
}).code;

const ROW = {
  artist: "Portishead", track: "Roads", release_year: 1994, genres: ["Trip-Hop"], moods: [],
  peak_year: 2016, peak_plays: 7, recent_plays: 0, total_plays: 8, score: 7.0, last_heard: 2017,
  last_played: "2017-03-10", silence_days: 1208, recent_start: 2019, recent_end: 2020,
  as_of: "2020-06-30", sparkline: [[2016, 7], [2017, 1]],
};

const API = "/api/forgotten-favorites";
const COUNTS = {
  presets: [
    { key: "drifted", label: "Recently drifted", min_peak: 5, recent_years: 1, focus: 0, count: 403 },
    { key: "forgotten", label: "Forgotten", min_peak: 5, recent_years: 2, focus: 0, count: 144 },
    { key: "gone", label: "Long gone", min_peak: 10, recent_years: 3, focus: 0, count: 38 },
    { key: "obsessions", label: "One-year obsessions", min_peak: 5, recent_years: 2, focus: 0.7, count: 86 },
  ],
  grid: [
    { min_peak: 3, recent_years: 2, count: 310 },
    { min_peak: 5, recent_years: 2, count: 144 },
    { min_peak: 10, recent_years: 1, count: 54 },
    { min_peak: 10, recent_years: 2, count: 44 },
    { min_peak: 10, recent_years: 5, count: 0 },
  ],
};
const listUrl = (peak, years, focus = 0) => `${API}?top=100&min_peak=${peak}&recent_years=${years}&focus=${focus}`;

function makeRealm(rows = [ROW], counts = COUNTS) {
  const urls = [];
  const ctx = {
    React, console, Promise, Math, JSON, Object, Array, Number, String, Map, Set, Error, isFinite,
    Infinity, setTimeout, clearTimeout,
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    moodColor: () => "#888",
    fetch: async (url) => {
      urls.push(url);
      if (url === API + "/counts") return { ok: counts != null, json: async () => counts };
      return { ok: true, json: async () => typeof rows === "function" ? rows(url) : rows };
    },
    document: { createElement: () => ({}), head: { appendChild() {} }, documentElement: {} },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(`(function(){\n${COMPILED}\n})();`, ctx, { filename: "echarts-charts.jsx" });
  return { Page: ctx.ForgottenFavoritesPage, urls };
}

const flush = () => new Promise((r) => setTimeout(r, 10));
const flat = (n) => (n == null ? "" : typeof n === "string" ? n
  : Array.isArray(n) ? n.map(flat).join("") : flat(n.children));
const text = (renderer) => flat(renderer.toJSON());
const group = (r, label) => r.root.findByProps({ "aria-label": label }).findAllByType("button");
const countOf = (button) => button.findByProps({ title: "Matching tracks" }).children.join("");
const selected = (buttons) => buttons.filter((b) => b.props["aria-pressed"]).map((b) => b.children[0]);
const click = (button) => TestRenderer.act(async () => button.props.onClick());
const customToggle = (r) => r.root.findByProps({ className: "ff-custom-toggle" });

async function mount(Page, props = {}) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  await TestRenderer.act(async () => { renderer = TestRenderer.create(React.createElement(Page, { active: true, ...props })); });
  await TestRenderer.act(flush);
  return renderer;
}

test("presets show server counts and map to the expected rules, including focus", async () => {
  const { Page, urls } = makeRealm();
  const r = await mount(Page);
  const presets = group(r, "Presets");
  try {
    assert.deepEqual(urls, [API + "/counts", listUrl(5, 2)]);
    assert.deepEqual(selected(presets), ["Forgotten"]);
    assert.deepEqual(presets.map(countOf), ["403", "144", "38", "86"]);
    assert.ok(text(r).includes("Played 5+ times in a year, then barely in the last 2 years."));
    assert.ok(text(r).includes("Roads"));
    assert.equal(customToggle(r).props["aria-expanded"], false);
    assert.equal(r.root.findAllByProps({ "aria-label": "Peak plays" }).length, 0);

    const initialList = r.root.findByProps({ className: "ff-list" });
    await click(presets[3]);
    assert.equal(urls.at(-1), listUrl(5, 2, 0.7));
    assert.deepEqual(selected(presets), ["One-year obsessions"]);
    assert.ok(text(r).includes("2 years, mostly in one year."));
    assert.match(r.root.findByProps({ className: "ff-rule" }).props.title, /70%/);
    assert.notEqual(r.root.findByProps({ className: "ff-list" }), initialList, "the new list mounts for its entrance animation");
    await click(presets[0]);
    assert.equal(urls.at(-1), listUrl(5, 1));
    assert.ok(text(r).includes("then barely in the last year."));
    await click(presets[2]);
    assert.equal(urls.at(-1), listUrl(10, 3));
  } finally {
    await TestRenderer.act(async () => r.unmount());
  }
});

test("custom counts follow the other lever and choosing a value clears preset focus", async () => {
  const { Page, urls } = makeRealm();
  const r = await mount(Page);
  try {
    const presets = group(r, "Presets");
    await click(presets[3]);
    await click(customToggle(r));
    assert.equal(customToggle(r).props["aria-expanded"], true);
    assert.deepEqual(selected(presets), ["One-year obsessions"]);
    assert.equal(urls.length, 3, "opening the controls keeps the current results");

    const peak = group(r, "Peak plays");
    assert.deepEqual(peak.map(countOf), ["310", "144", "44", "—"]);
    await click(peak[1]);
    assert.equal(urls.at(-1), listUrl(5, 2), "the matching pair clears focus too");
    assert.deepEqual(selected(presets), []);
    assert.deepEqual(selected(peak), ["5 plays"]);
    assert.equal(customToggle(r).props["aria-current"], true);

    await click(peak[2]);
    const years = group(r, "Recent window");
    assert.deepEqual(years.map(countOf), ["54", "44", "—", "0"]);
    await click(years[0]);
    assert.equal(urls.at(-1), listUrl(10, 1));
    assert.equal(countOf(peak[2]), "54");
    assert.ok(text(r).includes("Played 10+ times in a year, then barely in the last year."));
    assert.equal(urls.filter((u) => u.endsWith("/counts")).length, 1);

    await TestRenderer.act(async () => r.update(React.createElement(Page, { active: true })));
    assert.equal(urls.length, 6, "same version and thresholds keep the current results");
    await TestRenderer.act(async () => r.update(React.createElement(Page, { active: true, refreshVersion: 1 })));
    assert.deepEqual(urls.slice(6), [API + "/counts", listUrl(10, 1)]);

    await click(presets[1]);
    assert.equal(customToggle(r).props["aria-expanded"], false);
    assert.deepEqual(selected(presets), ["Forgotten"]);
  } finally {
    await TestRenderer.act(async () => r.unmount());
  }
});

test("an older preset response cannot overwrite the current list", async () => {
  let finish;
  const slow = new Promise((resolve) => { finish = resolve; });
  const { Page } = makeRealm((url) => url === listUrl(5, 1) ? slow : [ROW]);
  const r = await mount(Page);
  try {
    const presets = group(r, "Presets");
    await click(presets[0]);
    assert.ok(text(r).includes("Loading…"));
    assert.ok(!text(r).includes("Roads"));
    await click(presets[2]);
    await TestRenderer.act(async () => finish([{ ...ROW, track: "Older result" }]));
    assert.ok(text(r).includes("Roads"));
    assert.ok(!text(r).includes("Older result"));
  } finally {
    await TestRenderer.act(async () => r.unmount());
  }
});

test("each row shows peak -> now, the silence, and a cover", async () => {
  const { Page } = makeRealm([{ ...ROW, artwork_url: "https://img/roads.jpg" }]);
  const r = await mount(Page, { active: true, refreshVersion: 0 });
  const t = text(r);
  for (const s of ["7", "→", "0", "2016", "now", "3.3 yr ago", "peak year", "last 2 years", "· 1"]) {
    assert.ok(t.includes(s), `missing ${JSON.stringify(s)}`);
  }
  // The exact window and as-of date stay one hover away, not in the copy.
  const key = r.root.find((n) => n.props && n.props.className === "ff-key");
  assert.ok(key.props.title.includes("2019–2020") && key.props.title.includes("30 Jun 2020"), key.props.title);
  assert.equal(r.root.findByType("img").props.src, "https://img/roads.jpg");
  await TestRenderer.act(async () => r.unmount());
});

test("empty results say None and failed counts leave the controls usable", async () => {
  const { Page, urls } = makeRealm([], null);
  const r = await mount(Page);
  try {
    assert.equal(r.root.findByProps({ role: "status" }).children.join(""), "None");
    const presets = group(r, "Presets");
    assert.deepEqual(presets.map(countOf), ["—", "—", "—", "—"]);
    await click(presets[3]);
    assert.equal(urls.at(-1), listUrl(5, 2, 0.7));
    await click(customToggle(r));
    await click(group(r, "Recent window")[2]);
    assert.equal(urls.at(-1), listUrl(5, 3));
  } finally {
    await TestRenderer.act(async () => r.unmount());
  }
});
