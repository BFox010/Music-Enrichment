/* Layout and springs for the Tag Constellation. Pure functions, no DOM: loaded as a
   plain <script> before the bundle, and by `node --test`, like data-processing.js.
   web/constellation.jsx draws what this computes. */
const CONSTELLATION = (() => {
  // Chosen by the owner on a test page with sliders (Tension 65, Bounce 60).
  const HOME = 150;          // pull back to a star's own spot
  const DAMPING = 9;         // lower wobbles longer
  const REACH = 0.66;        // how much of a pull the closest partner follows
  // Closer partners follow further. Without this they all move about the same.
  const RANK_REACH = [1, 0.84, 0.68, 0.54, 0.42];
  // A limb pulls along its length, and a partner also follows the move itself. The limb
  // alone does almost nothing when a star is dragged towards its partner.
  const LIMB = 0.45, FOLLOW = 0.6;
  const STEP = 1 / 120;

  /* Strength = shared plays / sqrt(plays A x plays B), so popular tags don't win every
     pairing. `nodes` must be sorted by plays; only the first `limit` are used. */
  function build({ nodes: all, edges }, limit = Infinity) {
    const nodes = all.slice(0, limit), index = new Map(nodes.map((n, i) => [n.tag, i]));
    const partners = nodes.map(() => []);
    for (const e of edges) {
      const a = index.get(e.source), b = index.get(e.target);
      if (a === undefined || b === undefined) continue;
      const strength = e.weight / Math.sqrt(nodes[a].count * nodes[b].count);
      partners[a].push({ i: b, strength });
      partners[b].push({ i: a, strength });
    }
    for (const list of partners) list.sort((x, y) => y.strength - x.strength || x.i - y.i);
    // Lines at rest: everyone's closest partner, so no star is stranded, plus mutual top-twos.
    const seen = new Set(), lines = [];
    const add = (a, p) => {
      const key = `${Math.min(a, p.i)}-${Math.max(a, p.i)}`;
      if (!seen.has(key)) { seen.add(key); lines.push([a, p.i, p.strength]); }
    };
    partners.forEach((list, a) => {
      if (list[0]) add(a, list[0]);
      if (list[1] && partners[list[1].i].slice(0, 2).some((q) => q.i === a)) add(a, list[1]);
    });
    return { nodes, partners, lines };
  }

  /* Related tags near each other. No randomness: the same tags always land in the same spots. */
  function relax(graph) {
    const n = graph.nodes.length, pull = [];
    const P = graph.nodes.map((_, i) => { // sunflower spiral, most played in the middle
      const r = Math.sqrt((i + 0.5) / n), a = i * 2.399963;
      return [r * Math.cos(a), r * Math.sin(a)];
    });
    graph.partners.forEach((list, a) => list.slice(0, 3).forEach((p, rank) =>
      pull.push([a, p.i, (p.strength / list[0].strength) * [1, 0.6, 0.35][rank]])));
    const k = 1.7 / Math.sqrt(n), rounds = 260;
    for (let round = 0; round < rounds; round++) {
      const heat = 0.12 * Math.pow(1 - round / rounds, 1.4) + 0.001;
      const F = P.map((p) => [-p[0] * 0.35 * k, -p[1] * 0.35 * k]);
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        const x = P[i][0] - P[j][0], y = P[i][1] - P[j][1], f = (k * k) / Math.max(x * x + y * y, 1e-4);
        F[i][0] += x * f; F[i][1] += y * f; F[j][0] -= x * f; F[j][1] -= y * f;
      }
      for (const [a, b, w] of pull) {
        const x = P[b][0] - P[a][0], y = P[b][1] - P[a][1], f = (w * Math.hypot(x, y)) / k;
        F[a][0] += x * f; F[a][1] += y * f; F[b][0] -= x * f; F[b][1] -= y * f;
      }
      for (let i = 0; i < n; i++) {
        const len = Math.hypot(F[i][0], F[i][1]) || 1, s = Math.min(len, heat) / len;
        P[i][0] += F[i][0] * s; P[i][1] += F[i][1] * s;
      }
    }
    return P;
  }

  /* One axis as 0-1, half by position and half by rank, so clumps open up. */
  function spread(points, d) {
    if (points.length < 2) return points.map(() => 0.5);
    const v = points.map((p) => p[d]), lo = Math.min(...v), hi = Math.max(...v), rank = [];
    v.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0] || a[1] - b[1])
      .forEach(([, i], r) => { rank[i] = r / (v.length - 1); });
    return v.map((x, i) => 0.5 * rank[i] + 0.5 * ((x - lo) / (hi - lo || 1)));
  }

  /* Final positions in px, measured from the middle of a w x h frame. The page draws these
     on its first frame, so there is nothing to zoom or settle afterwards. */
  function layout(graph, radii, w, h, pad) {
    const n = graph.nodes.length, unit = relax(graph), fill = Math.min(1, 0.4 + n / 60); // a few stars stay together
    const limit = [(w / 2 - pad.x), (h / 2 - pad.y)];
    const at = [0, 1].map((d) => spread(unit, d).map((v) => (2 * v - 1) * limit[d] * fill));
    const [X, Y] = at;
    for (let round = 0; round < 160; round++) {
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        const x = X[j] - X[i], y = (Y[j] - Y[i]) || 0.01, d = Math.hypot(x, y), need = radii[i] + radii[j] + pad.gap;
        if (d >= need) continue;
        const push = (need - d) / 2 / d;
        X[i] -= x * push; X[j] += x * push; Y[i] -= y * push; Y[j] += y * push;
      }
      at.forEach((axis, d) => axis.forEach((v, i) => {
        const edge = limit[d] - 1.6 * radii[i]; // room for a big star's glow
        axis[i] = Math.max(-edge, Math.min(edge, v));
      }));
    }
    return X.map((x, i) => [x, Y[i]]);
  }

  /* What a grab moves: five partners, plus one friend each for the closest three. Every other
     star stays put; when all links pulled, one drag moved 98% of the field. */
  function neighbourhood(graph, held) {
    const spring = (r) => (HOME * r) / (1 - r);
    const near = graph.partners[held].slice(0, RANK_REACH.length), used = new Set([held, ...near.map((p) => p.i)]);
    const links = near.map((p, rank) => {
      const rel = p.strength / near[0].strength;
      return { a: held, b: p.i, hop: 1, rel, k: spring(REACH * RANK_REACH[rank] * Math.pow(rel, 1.2)) };
    });
    for (const p of near.slice(0, 3)) {
      const friend = graph.partners[p.i].find((q) => !used.has(q.i));
      if (!friend) continue;
      used.add(friend.i);
      links.push({ a: p.i, b: friend.i, hop: 2, rel: 0.2, k: spring(REACH * 0.32) });
    }
    return links;
  }

  /* homes: resting spots. u, v: each star's offset from home and its speed.
     anchor: where home has been moved to, for a star pulled loose. */
  function state(homes) {
    const zero = () => homes.map(() => [0, 0]);
    return { homes, u: zero(), v: zero(), anchor: zero(), links: [], held: -1 };
  }
  const position = (s, i) => [s.homes[i][0] + s.u[i][0], s.homes[i][1] + s.u[i][1]];

  function attach(s, links) {
    s.links = links.map((l) => ({
      ...l, rest: Math.hypot(s.homes[l.b][0] - s.homes[l.a][0], s.homes[l.b][1] - s.homes[l.a][1]),
    }));
  }

  /* One fixed step. The held star goes where the pointer puts it; the rest is springs.
     `half` is the frame's half-size, which stars bounce off. */
  function step(s, radii, half, damping = DAMPING) {
    const A = s.u.map((u, i) => [0, 1].map((d) => -HOME * (u[d] - s.anchor[i][d]) - damping * s.v[i][d]));
    for (const l of s.links) {
      const p = position(s, l.a), q = position(s, l.b), line = [q[0] - p[0], q[1] - p[1]];
      const len = Math.hypot(...line) || 1e-3, stretch = len - l.rest, limb = (l.k * stretch * (stretch > 0 ? 1 : 0.35)) / len;
      for (let d = 0; d < 2; d++) {
        const lag = (s.u[l.b][d] - s.anchor[l.b][d]) - (s.u[l.a][d] - s.anchor[l.a][d]);
        const f = LIMB * limb * line[d] + FOLLOW * l.k * lag;
        A[l.a][d] += f; A[l.b][d] -= f;
      }
    }
    if (s.held >= 0) { // stars in the way get nudged aside
      const p = position(s, s.held);
      s.homes.forEach((_, i) => {
        if (i === s.held) return;
        const q = position(s, i), x = q[0] - p[0], y = q[1] - p[1], d = Math.hypot(x, y), need = radii[i] + radii[s.held] + 8;
        if (d >= need) return;
        const f = (HOME * 7 * (need - d)) / (d || 1);
        A[i][0] += (d ? x : 1) * f; A[i][1] += y * f;
      });
    }
    s.homes.forEach((home, i) => {
      if (i === s.held) { s.v[i] = [0, 0]; return; }
      for (let d = 0; d < 2; d++) {
        s.v[i][d] += A[i][d] * STEP;
        s.u[i][d] += s.v[i][d] * STEP;
        const edge = half[d] - radii[i], p = home[d] + s.u[i][d];
        if (Math.abs(p) > edge) { s.u[i][d] = Math.sign(p) * edge - home[d]; s.v[i][d] *= -0.45; }
      }
    });
  }

  const settled = (s) => s.held < 0 && s.u.every((u, i) =>
    Math.hypot(u[0] - s.anchor[i][0], u[1] - s.anchor[i][1]) < 0.4 && Math.hypot(...s.v[i]) < 4);

  /* Land exactly, so the page can stop drawing. */
  function rest(s) {
    s.u = s.anchor.map((a) => [...a]);
    s.v = s.u.map(() => [0, 0]);
    s.links = [];
  }

  return { STEP, build, layout, neighbourhood, state, position, attach, step, settled, rest };
})();

if (typeof module === "object" && module.exports) module.exports = CONSTELLATION;
