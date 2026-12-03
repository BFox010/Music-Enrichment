"use strict";

// Exercise the shared keyboard helper and the Tracks table's native controls.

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
  const exports = [...src.matchAll(/^function\s+(\w+)\s*\(/gm)].map(([, name]) => `window.${name}=${name};`).join("");
  const code = transformSync(src, {
    loader: "jsx", jsx: "transform",
    jsxFactory: "React.createElement", jsxFragment: "React.Fragment",
  }).code;
  return `(function(){\n${code}\n;${exports}})();`;
}

function realm() {
  const ctx = { React, console, Math, Object, Array, String, Number, JSON, Map, Set };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(compile("charts.jsx"), ctx, { filename: "charts.jsx" });
  vm.runInContext(compile("echarts-charts.jsx"), ctx, { filename: "echarts-charts.jsx" });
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
      const [button] = th.findAllByType("button");
      if (button) out[button.children[0]] = th.props["aria-sort"];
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

test("sortable columns and artist filters use native buttons", () => {
  const ctx = realm();
  const sorted = [], picked = [];
  const r = renderTable(ctx, "plays", (k) => sorted.push(k), (a) => picked.push(a));
  const artistHeader = r.root.findAllByType("button").find((button) => button.children[0] === "Artist");
  artistHeader.props.onClick();
  assert.deepEqual(sorted, ["artist"]);
  const cell = r.root.findByProps({ className: "td-artist col-artist" });
  assert.equal(cell.props.onClick, undefined);
  const button = cell.findByType("button");
  assert.equal(button.props["aria-label"], "Filter by A");
  button.props.onClick();
  assert.deepEqual(picked, ["A"]);
});

test("the stacked artist uses the same native filter action", () => {
  const picked = [];
  const r = renderTable(realm(), "plays", () => {}, (a) => picked.push(a));
  const button = r.root.findByProps({ className: "explorer-artist-button td-sub" });
  assert.equal(button.type, "button");
  button.props.onClick();
  assert.deepEqual(picked, ["A"]);
});
