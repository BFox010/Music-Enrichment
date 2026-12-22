"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("./constellation.js");

const W = 1160, H = 580, HALF = [W / 2, H / 2], PAD = { x: 46, y: 30, gap: 12 };

/* Shaped like the real Styles graph: six scenes, a few hubs tied to nearly everything,
   about 12 links a tag, and 98% of tags within two links of the biggest hub. */
function library(n = 114) {
  const nodes = Array.from({ length: n }, (_, i) => ({ tag: `t${i}`, count: Math.round(2700 / (1 + i * 0.35)) + 15 }));
  const edges = [];
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
    const sameScene = a % 6 === b % 6, roll = (a * 7919 + b * 104729) % 100;
    if (!(sameScene ? roll < 60 : roll < (a < 6 ? 45 : 4))) continue;
    edges.push({ source: `t${a}`, target: `t${b}`, weight: Math.ceil(nodes[b].count * (sameScene ? 0.5 : 0.08) * (0.3 + roll / 80)) });
  }
  return { nodes, edges };
}
const sizes = (graph) => graph.nodes.map((n) => 3.5 + 22 * Math.sqrt(n.count / graph.nodes[0].count));
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

function pull(held, distance = 170) {
  const graph = C.build(library()), radii = sizes(graph), homes = C.layout(graph, radii, W, H, PAD), s = C.state(homes);
  const links = C.neighbourhood(graph, held), len = Math.hypot(...homes[held]) || 1;
  const dir = homes[held].map((v) => -v / len); // towards the middle, so it never meets the edge
  C.attach(s, links);
  s.held = held;
  for (let i = 1; i <= 96; i++) { s.u[held] = dir.map((d) => d * distance * Math.min(1, i / 48)); C.step(s, radii, HALF); }
  const moved = s.u.map((u) => Math.hypot(...u)), involved = new Set([held, ...links.map((l) => l.b)]);
  s.held = -1;
  let past = 0, steps = 0;
  while (!C.settled(s) && steps < 1200) { C.step(s, radii, HALF); steps++; past = Math.max(past, -(s.u[held][0] * dir[0] + s.u[held][1] * dir[1])); }
  return { near: links.filter((l) => l.hop === 1).map((l) => moved[l.b]), others: moved.filter((_, i) => !involved.has(i)), past, seconds: steps * C.STEP };
}

test("the same tags always land in the same places", () => {
  const spots = () => { const g = C.build(library()); return C.layout(g, sizes(g), W, H, PAD); };
  assert.deepEqual(spots(), spots());
});

test("every star starts inside the frame and clear of the others, on a desktop and a phone", () => {
  for (const [w, h, n] of [[W, H, 114], [340, 470, 43]]) {
    const graph = C.build(library(), n), radii = sizes(graph).map((r) => (w < 480 ? r * 0.55 : r));
    const homes = C.layout(graph, radii, w, h, w < 480 ? { x: 30, y: 30, gap: 20 } : PAD);
    assert.equal(homes.length, n);
    homes.forEach(([x, y], i) => {
      assert.ok(Math.abs(x) + radii[i] <= w / 2 && Math.abs(y) + radii[i] <= h / 2, `star ${i} is inside ${w}x${h}`);
      for (let j = 0; j < i; j++) assert.ok(Math.hypot(x - homes[j][0], y - homes[j][1]) > radii[i] + radii[j], `${i} and ${j} overlap at ${w}x${h}`);
    });
  }
});

test("one or two stars sit near the middle, not in the corners", () => {
  for (const n of [1, 2]) {
    const graph = C.build({ nodes: library().nodes.slice(0, n), edges: n > 1 ? [{ source: "t0", target: "t1", weight: 5 }] : [] });
    for (const [x, y] of C.layout(graph, sizes(graph), W, H, PAD)) assert.ok(Math.hypot(x, y) < W * 0.25);
  }
});

test("every star with a partner has a line at rest", () => {
  const graph = C.build(library()), joined = new Set(graph.lines.flatMap(([a, b]) => [a, b]));
  graph.nodes.forEach((_, i) => assert.ok(joined.has(i) || !graph.partners[i].length));
  assert.ok(graph.lines.length < graph.nodes.length * 1.5, "few enough lines to read");
});

test("links to tags past the limit are dropped", () => {
  const graph = C.build(library(), 10);
  assert.ok(graph.partners.flat().every((p) => p.i < 10));
});

// The page this replaced failed here: dragging one tag moved 98% of the others over 20 px.
test("a pull moves the closest partners, most the closest one, and leaves the rest alone", () => {
  for (const held of [0, 1, 4, 30]) {
    const { near, others } = pull(held);
    assert.ok(near[0] > 50, `closest partner of ${held} moved ${near[0]}`);
    assert.ok(near[0] > near[near.length - 1] * 1.5, "the closest partner clearly moves more than the fifth");
    assert.equal(median(others), 0);
    assert.ok(others.filter((d) => d > 20).length / others.length < 0.1);
  }
});

test("letting go overshoots a little, then stops within two seconds", () => {
  for (const held of [0, 1, 4]) {
    const { past, seconds } = pull(held);
    assert.ok(past > 12 && past < 80, `went ${past} px past home`);
    assert.ok(seconds < 2, `took ${seconds} s`);
  }
});

test("a loose star rests where it was left, and nobody follows it", () => {
  const graph = C.build(library()), radii = sizes(graph), s = C.state(C.layout(graph, radii, W, H, PAD));
  s.anchor[3] = [60, -20];
  s.u[3] = [60, -20];
  for (let i = 0; i < 240; i++) C.step(s, radii, HALF);
  assert.ok(C.settled(s));
  C.rest(s);
  assert.deepEqual(s.u[3], [60, -20]);
  assert.ok(s.u.every((u, i) => i === 3 || (u[0] === 0 && u[1] === 0)));
});

/* ── the component, on a recording canvas ── */
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const React = require("react");
const TestRenderer = require("react-test-renderer");
const { transformSync } = require("esbuild");

const JSX = transformSync(fs.readFileSync(path.join(__dirname, "constellation.jsx"), "utf8"), {
  loader: "jsx", jsx: "transform", jsxFactory: "React.createElement", jsxFragment: "React.Fragment",
}).code;
const ENGINE = fs.readFileSync(path.join(__dirname, "constellation.js"), "utf8");

/** Mounts the page. `frames` holds queued animation frames, `draws` the stars of each redraw. */
async function page(reply, { calm = false, size = [1160, 580] } = {}) {
  const frames = [], draws = [], texts = [], heard = {}, fetches = [];
  const ctx2d = new Proxy({
    clearRect() { draws.push([]); texts.length = 0; },
    arc(x, y, r) { draws[draws.length - 1].push([x, y, r]); },
    fillText(text) { texts.push(text); },
    measureText: (text) => ({ width: text.length * 7 }),
    createRadialGradient: () => ({ addColorStop() {} }),
  }, { get: (o, k) => (k in o ? o[k] : () => {}), set: () => true });
  const canvas = {
    getContext: () => ctx2d, style: {}, setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    addEventListener: (type, fn) => { heard[type] = fn; }, removeEventListener: (type) => { delete heard[type]; },
  };
  let resized = null;
  const realm = {
    React, console, Math, Map, Set, Object, Infinity, Promise, encodeURIComponent, performance,
    requestAnimationFrame: (fn) => frames.push(fn), cancelAnimationFrame() { frames.length = 0; },
    matchMedia: () => ({ matches: calm }), getComputedStyle: () => ({ getPropertyValue: () => "" }),
    document: { hidden: false, documentElement: {}, addEventListener() {}, removeEventListener() {}, createElement: () => ({ getContext: () => ctx2d }) },
    ResizeObserver: class { constructor(fn) { resized = fn; } observe() {} disconnect() {} },
    fetch: async (url) => { fetches.push(url); return reply(url); },
    moodColor: () => "red", unlabelledPlays: () => "29% of plays have no style label.", ChartLoading: () => "Loading…",
  };
  realm.window = realm;
  vm.createContext(realm);
  vm.runInContext(`${ENGINE};window.CONSTELLATION=CONSTELLATION;`, realm);
  vm.runInContext(`(function(){${JSX};window.TagConstellation=TagConstellation;})();`, realm);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const act = (fn) => TestRenderer.act(async () => { await fn(); await new Promise((r) => setTimeout(r, 5)); });
  let root;
  await act(() => { root = TestRenderer.create(React.createElement(realm.TagConstellation, { active: true }), { createNodeMock: (el) => (el.type === "canvas" ? canvas : {}) }); });
  const resize = (w, h) => act(() => resized([{ contentRect: { width: w, height: h } }]));
  if (resized) await resize(...size);
  let clock = 0;
  return {
    act, root, frames, draws, texts, heard, fetches, resize,
    said: () => JSON.stringify(root.toJSON()),
    run: (n) => act(() => { for (let i = 0; i < n && frames.length; i++) frames.shift()(clock += 16); }),
    at: ([x, y], extra) => ({ pointerId: 1, pointerType: "mouse", button: 0, timeStamp: clock, clientX: x + size[0] / 2, clientY: y + size[1] / 2, ...extra }),
  };
}
const found = (body) => () => ({ ok: true, json: async () => body });
const GRAPH = { ...library(), field: "discogs_styles", coverage: { plays: 10, tagged_plays: 7 } };

// #165: the old page drew zoomed in, then re-fitted 1.5 s later.
test("the first drawing is the final one, with nothing scheduled after it", async () => {
  const p = await page(found(GRAPH));
  assert.equal(p.draws[0].length, 114, "every star, in the very first drawing");
  assert.ok(p.draws[0].every(([x, y, r]) => Math.abs(x) + r <= 580 && Math.abs(y) + r <= 290), "all in view");
  assert.equal(p.frames.length, 0, "no animation frame waiting");
  for (const again of p.draws) assert.deepEqual(again, p.draws[0]);
  await p.act(() => p.root.unmount());
});

test("dragging, letting go, and stopping", async () => {
  const p = await page(found(GRAPH)), star = p.draws[0][113]; // drawn last: the most played
  const to = star.slice(0, 2).map((v, d) => v - Math.sign(v) * [90, 40][d]); // towards the middle
  await p.act(() => p.heard.pointerdown(p.at(star)));
  assert.match(p.said(), /"t0".* plays\..*It pulls hardest on /);
  await p.act(() => p.heard.pointermove(p.at(to)));
  await p.run(40);
  const held = p.draws[p.draws.length - 1].filter(([x, y]) => Math.hypot(x - to[0], y - to[1]) < 0.01);
  assert.ok(held.length, "the star is under the pointer");
  await p.act(() => p.heard.pointerup(p.at(to, { timeStamp: 5000 })));
  await p.run(200);
  assert.equal(p.frames.length, 0, "the page stops drawing once everything is home");
  await p.act(() => p.root.unmount());
});

test("a hard pull breaks a star loose, and the button puts it back", async () => {
  const p = await page(found(GRAPH)), star = p.draws[0][113], away = [star[0] > 0 ? star[0] - 330 : star[0] + 330, star[1]];
  const button = () => p.root.root.findAllByProps({ className: "sky-back" });
  await p.act(() => p.heard.pointerdown(p.at(star)));
  await p.act(() => p.heard.pointermove(p.at(away)));
  await p.act(() => p.heard.pointerup(p.at(away, { timeStamp: 5000 })));
  await p.run(300);
  assert.equal(button().length, 1);
  assert.match(p.said(), /loose/);
  await p.act(() => button()[0].props.onClick());
  await p.run(300);
  assert.equal(button().length, 0);
  assert.ok(p.draws[p.draws.length - 1].some(([x, y]) => Math.hypot(x - star[0], y - star[1]) < 0.01), "back where it began");
  await p.act(() => p.root.unmount());
});

test("reduced motion never schedules a frame", async () => {
  const p = await page(found(GRAPH), { calm: true }), star = p.draws[0][113];
  await p.act(() => p.heard.pointerdown(p.at(star)));
  await p.act(() => p.heard.pointermove(p.at([star[0] + 60, star[1]])));
  await p.act(() => p.heard.pointerup(p.at([star[0] + 60, star[1]], { timeStamp: 5000 })));
  assert.equal(p.frames.length, 0);
  await p.act(() => p.root.unmount());
});

test("the keyboard reaches every tag", async () => {
  const p = await page(found(GRAPH)), press = (key) => p.act(() => p.heard.keydown({ key, preventDefault() {} }));
  await press("ArrowRight");
  assert.match(p.said(), /"t0"/);
  await press("ArrowLeft");
  assert.match(p.said(), /"t113"/);
  await press("Escape");
  assert.match(p.said(), /Grab a star and pull/);
  await p.act(() => p.root.unmount());
});

test("a phone shows fewer stars and says so; hiding the page draws nothing", async () => {
  const p = await page(found(GRAPH), { size: [340, 470] });
  assert.equal(p.draws[0].length, 43);
  assert.match(p.said(), /Showing the 43 most played of 114 tags\./);
  const before = p.draws.length;
  await p.resize(0, 0);
  assert.equal(p.draws.length, before);
  await p.act(() => p.root.unmount());
});

test("an empty timeframe and a failed request say different things", async () => {
  const empty = await page(found({ nodes: [], edges: [], field: "discogs_styles" }));
  assert.match(empty.said(), /No connected tags in this timeframe/);
  const failed = await page(() => ({ ok: false, statusText: "no" }));
  assert.match(failed.said(), /Couldn’t load the tags/);
  await empty.act(() => empty.root.unmount());
  await failed.act(() => failed.root.unmount());
});
