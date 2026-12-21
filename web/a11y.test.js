"use strict";

// #119: cross-filter targets are divs, spans and table cells, so keyboard
// access comes from pressable() in charts.jsx. These render the real
// components (compiled like charts-harness.test.js) and drive them by key.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const React = require("react");
const TestRenderer = require("react-test-renderer");
const { transformSync } = require("esbuild");

function compile(name) {
  const src = fs.readFileSync(path.join(__dirname, name), "utf8");
  const code = transformSync(src, {
    loader: "jsx", jsx: "transform",
    jsxFactory: "React.createElement", jsxFragment: "React.Fragment",
  }).code;
  return `(function(){\n${code}\n})();`;
}

function realm() {
  const ctx = { React, console, Math, Object, Array, String, Number, JSON, Map, Set };
  ctx.window = ctx;
  // Covers live in echarts-charts.jsx, which this realm doesn't load.
  ctx.AlbumArt = () => null;
  ctx.artSrc = () => null;
  vm.createContext(ctx);
  vm.runInContext(compile("charts.jsx"), ctx, { filename: "charts.jsx" });
  vm.runInContext(compile("explorer.jsx"), ctx, { filename: "explorer.jsx" });
  return ctx;
}

const key = (k) => ({ key: k, preventDefault() {} });

test("pressable fires once on Enter or Space and ignores other keys", () => {
  const { pressable } = realm();
  let n = 0;
  const p = pressable(() => n++, { pressed: false });
  assert.equal(p.role, "button");
  assert.equal(p.tabIndex, 0);
  assert.equal(p["aria-pressed"], false);
  p.onKeyDown(key("Enter"));
  p.onKeyDown(key(" "));
  p.onKeyDown(key("a"));
  assert.equal(n, 2);
  assert.equal(pressable(() => {}, { role: null }).role, undefined, "a cell keeps its own role");
});

function renderTable(ctx, sort, onSort, onPickArtist) {
  const rows = [{ i: 0, track: "T", artist: "A", play: 3, tags: [], styles: [], genres: [], moods: [] }];
  let r;
  TestRenderer.act(() => {
    r = TestRenderer.create(React.createElement(ctx.TrackTable, { rows, sort, onSort, onPickArtist }));
  });
  return r;
}

test("table headers carry valid aria-sort, only on the active column", () => {
  const ctx = realm();
  const sortOf = (sort) => {
    const r = renderTable(ctx, sort, () => {}, () => {});
    const out = {};
    for (const th of r.root.findAllByType("th")) {
      if (th.props.tabIndex === 0) out[th.children[0]] = th.props["aria-sort"];
    }
    return out;
  };
  // "plays" is most-first; "artist" and "track" are A–Z.
  assert.deepEqual(sortOf("plays"), { Track: undefined, Artist: undefined, Year: undefined, Plays: "descending" });
  assert.equal(sortOf("plays_asc").Plays, "ascending");
  assert.equal(sortOf("artist").Artist, "ascending");
  assert.equal(sortOf("artist_desc").Artist, "descending");
  assert.equal(sortOf("year_desc").Year, "descending");
  assert.deepEqual(Object.values(sortOf("shuffle")), [undefined, undefined, undefined, undefined]);
});

test("Enter on a header sorts, and on the artist cell filters, exactly once", () => {
  const ctx = realm();
  const sorted = [], picked = [];
  const r = renderTable(ctx, "plays", (k) => sorted.push(k), (a) => picked.push(a));
  const artistTh = r.root.findAllByType("th").find((th) => th.children[0] === "Artist");
  artistTh.props.onKeyDown(key("Enter"));
  assert.deepEqual(sorted, ["artist"]);
  const span = r.root.findByProps({ className: "td-artist col-artist" }).findByProps({ "aria-label": "Filter by A" });
  assert.equal(span.props.onClick, undefined, "the cell's click handles the mouse; a span onClick would double-fire");
  span.props.onKeyDown(key("Enter"));
  assert.deepEqual(picked, ["A"]);
});

test("the stacked artist activates the same filter by touch and keyboard", () => {
  const picked = [];
  const r = renderTable(realm(), "plays", () => {}, (a) => picked.push(a));
  const span = r.root.findByProps({ className: "td-sub" });
  let stopped = 0;
  const stop = { stopPropagation: () => stopped++ };
  span.props.onClick(stop);
  span.props.onKeyDown({ ...key("Enter"), ...stop });
  assert.deepEqual(picked, ["A", "A"]);
  assert.equal(stopped, 2);
});

test("GenreCompare folds the Other family into the one Other segment", () => {
  const ctx = realm();
  const row = (key, share, rest) => ({ key, share, rest });
  const story = { genreCompared: true, genres: [row("Rock", 0.6, 0.5), row("Other", 0.3, 0.2),
    ...["a", "b", "c", "d", "e", "f", "g"].map((k) => row(k, 0.1 / 7, 0.3 / 7))] };
  let r;
  TestRenderer.act(() => {
    r = TestRenderer.create(React.createElement(ctx.GenreCompare, { story, colors: {}, focusLabel: "2026", restLabel: "Before", onPick() {} }));
  });
  const names = r.root.findAllByType("li").map((li) => li.children.find((c) => typeof c === "string"));
  assert.equal(names.filter((n) => n === "Other").length, 1);
  assert.equal(names.at(-1), "Other");
  for (const seg of r.root.findAll((n) => n.type === "span" && /gc-seg other/.test(n.props.className || ""))) {
    assert.equal(seg.props.role, undefined, "Other isn't a filter");
  }
});
