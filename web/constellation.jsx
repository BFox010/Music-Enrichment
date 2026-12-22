/* Tag Constellation: grab a tag and its closest partners stretch along with it.
   Layout and springs are in constellation.js; this file draws them and handles the pointer. */
const { useEffect, useMemo, useRef, useState } = React;

const TAG_FIELDS = [["discogs_styles", "Styles"], ["mood_tags", "Moods"], ["lastfm_tags", "Genres"]];
const NO_GENRE = "#a4a4b2";

/* The canvas, outside React: it redraws up to 60 times a second during a drag.
   on.pick(star or null) reports the tag in hand; on.loose(n) how many are pulled free. */
function constellationSky(canvas, on) {
  const C = CONSTELLATION, ctx = canvas.getContext("2d");
  const calm = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };
  let W = 0, H = 0, data = null, colorOf = () => NO_GENRE, theme = {}, graph = null, radii = [], s = null;
  let loose = new Set(), focus = -1, hover = -1, drag = null, raf = 0, last = 0, owed = 0, snap = 200, ring = null;

  /* Everything is placed and fitted here, before the first draw. Drawing first and fitting
     on a timer is what made the old page open zoomed in and then jump (#165). */
  function build() {
    if (!data || W < 50 || H < 50) return;
    const small = Math.min(W, H) < 480;
    graph = C.build(data, Math.min(160, Math.floor((W * H) / (small ? 3700 : 2500))));
    const top = graph.nodes[0]?.count || 1, big = Math.min(26, Math.max(14, Math.min(W, H) * 0.045)), least = small ? 3 : 3.5;
    radii = graph.nodes.map((n) => least + (big - least) * Math.sqrt(n.count / top));
    s = C.state(C.layout(graph, radii, W, H, { x: small ? 30 : 46, y: 30, gap: small ? 20 : 12 }));
    snap = Math.min(260, Math.min(W, H) * 0.42);
    loose = new Set(); focus = hover = -1; drag = null; ring = null;
    on.loose(0); on.shown(graph.nodes.length); tell(); draw();
  }

  /* ── drawing ── */
  const glows = {};
  function glow(color) {
    if (glows[color]) return glows[color];
    const g = document.createElement("canvas"); g.width = g.height = 96;
    const x = g.getContext("2d"), fade = x.createRadialGradient(48, 48, 10, 48, 48, 48);
    x.fillStyle = color; x.fillRect(0, 0, 96, 96);
    fade.addColorStop(0, "rgba(0,0,0,.5)"); fade.addColorStop(0.45, "rgba(0,0,0,.14)"); fade.addColorStop(1, "rgba(0,0,0,0)");
    x.globalCompositeOperation = "destination-in"; x.fillStyle = fade; x.fillRect(0, 0, 96, 96);
    return (glows[color] = g);
  }
  function line(a, b) { ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); }
  function circle(p, r) { ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, 7); }

  function draw() {
    if (!s) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1), cw = Math.round(W * dpr), ch = Math.round(H * dpr);
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    ctx.setTransform(dpr, 0, 0, dpr, (W / 2) * dpr, (H / 2) * dpr);
    ctx.clearRect(-W / 2, -H / 2, W, H);
    const at = graph.nodes.map((_, i) => C.position(s, i)), held = drag ? drag.i : -1;
    const main = held >= 0 ? held : focus >= 0 ? focus : hover;
    const ties = main < 0 ? [] : s.links.some((l) => l.a === main && l.hop === 1) ? s.links
      : C.neighbourhood(graph, main).filter((l) => l.hop === 1);
    const lit = new Set(main < 0 ? [] : [main, ...ties.map((l) => l.b)]);
    const color = (i) => colorOf(graph.nodes[i]);
    ctx.lineCap = "round";
    ctx.strokeStyle = theme.line;
    for (const [a, b, strength] of graph.lines) {
      if (loose.has(a) || loose.has(b)) continue;
      ctx.globalAlpha = main >= 0 ? 0.1 : 0.16 + 0.42 * strength;
      ctx.lineWidth = 1 + strength;
      line(at[a], at[b]);
    }
    // Limbs thin out as they stretch, so you can see one is about to give.
    const strain = held >= 0 && !loose.has(held) ? Math.min(1, Math.hypot(...s.u[held]) / snap) : 0;
    for (const l of ties) {
      const broken = loose.has(l.a) || loose.has(l.b), thin = l.hop === 2 || broken;
      ctx.globalAlpha = l.hop === 2 ? 0.3 : broken ? 0.4 : 0.55 + 0.4 * l.rel;
      ctx.strokeStyle = color(l.b);
      ctx.lineWidth = thin ? 1.2 : (1.6 + 3.6 * l.rel) * (1 - 0.68 * strain);
      ctx.setLineDash(broken ? [2, 7] : []);
      line(at[l.a], at[l.b]);
    }
    ctx.setLineDash([]);
    const order = graph.nodes.map((_, i) => i).reverse(); // small stars on top
    if (held >= 0) order.push(...order.splice(order.indexOf(held), 1));
    for (const i of order) {
      const p = at[i], r = radii[i] * (i === held ? 1.12 : 1), g = r * 3.1;
      ctx.globalAlpha = main < 0 || lit.has(i) ? 1 : 0.42;
      ctx.drawImage(glow(color(i)), p[0] - g, p[1] - g, g * 2, g * 2);
      ctx.fillStyle = color(i); circle(p, r); ctx.fill();
      if (loose.has(i) || i === focus) {
        ctx.strokeStyle = theme.text; ctx.lineWidth = 1.5;
        if (loose.has(i)) ctx.setLineDash([3, 4]);
        circle(p, r + 5); ctx.stroke(); ctx.setLineDash([]);
      }
    }
    if (ring) { // a star just came loose
      const t = (performance.now() - ring.t) / 380;
      if (t < 1) { ctx.globalAlpha = 1 - t; ctx.strokeStyle = theme.text; ctx.lineWidth = 2; circle(ring.at, 14 + 46 * t); ctx.stroke(); }
      else ring = null;
    }
    names(at, main, lit);
    ctx.globalAlpha = 1;
  }

  /* Names go below, above, right or left of a star, wherever is clear: the ones in play
     first, then by plays. The star in hand always gets its name. */
  function names(at, main, lit) {
    const taken = [];
    ctx.textAlign = "center"; ctx.textBaseline = "top"; ctx.lineJoin = "round";
    for (const i of [...lit, ...graph.nodes.map((_, j) => j).filter((j) => !lit.has(j))]) {
      const bright = lit.has(i), size = i === main ? 15 : bright ? 13 : 12, r = radii[i], text = graph.nodes[i].tag;
      ctx.font = `${bright ? 700 : 500} ${size}px ${theme.font}`;
      const w = ctx.measureText(text).width;
      const clear = (b) => !taken.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1])
        && (bright || !at.some((q, j) => { const e = radii[j] - 1; return j !== i && b[0] < q[0] + e && b[2] > q[0] - e && b[1] < q[1] + e && b[3] > q[1] - e; }));
      let spot = null;
      for (const [dx, dy] of [[0, r + 4], [0, -r - size - 5], [r + w / 2 + 6, -size / 2 - 1], [-r - w / 2 - 6, -size / 2 - 1]]) {
        const x = Math.min(W / 2 - w / 2 - 4, Math.max(-W / 2 + w / 2 + 4, at[i][0] + dx)), y = at[i][1] + dy;
        const box = [x - w / 2 - 3, y - 1, x + w / 2 + 3, y + size + 2];
        if (box[1] > -H / 2 && box[3] < H / 2 && (i === main || clear(box))) { spot = [x, y]; taken.push(box); break; }
      }
      if (!spot) continue;
      ctx.globalAlpha = bright || main < 0 ? 1 : 0.35;
      ctx.strokeStyle = theme.panel; ctx.lineWidth = 3; ctx.strokeText(text, ...spot);
      ctx.fillStyle = bright ? theme.text : theme.text2; ctx.fillText(text, ...spot);
    }
  }

  /* ── the loop runs only while something moves ── */
  function frame(t) {
    raf = 0;
    if (last) owed = Math.min(0.05, owed + (t - last) / 1000);
    last = t;
    while (owed >= C.STEP) { C.step(s, radii, [W / 2, H / 2]); owed -= C.STEP; }
    const still = !drag && !ring && C.settled(s);
    if (still) C.rest(s);
    draw();
    if (!still) raf = requestAnimationFrame(frame);
  }
  /* Reduced motion: go straight to where the springs would end up. */
  function jump() {
    for (let i = 0; i < 260 && (drag || !C.settled(s)); i++) C.step(s, radii, [W / 2, H / 2], 40);
    if (!drag) C.rest(s);
    ring = null; draw();
  }
  function move() {
    if (calm.matches) jump();
    else if (!raf && !document.hidden) { last = 0; raf = requestAnimationFrame(frame); }
  }
  function stop() { if (raf) cancelAnimationFrame(raf); raf = 0; }

  /* ── hands ── */
  function tell() {
    const i = drag ? drag.i : focus >= 0 ? focus : hover;
    on.pick(i < 0 ? null : {
      ...graph.nodes[i], loose: loose.has(i),
      partners: graph.partners[i].slice(0, 5).map((p) => graph.nodes[p.i].tag),
    });
  }
  const point = (e) => { const b = canvas.getBoundingClientRect(); return [e.clientX - b.left - W / 2, e.clientY - b.top - H / 2]; };
  function starAt([x, y], touch) {
    let best = -1, nearest = Infinity;
    if (s) graph.nodes.forEach((_, i) => {
      const p = C.position(s, i), d = Math.hypot(p[0] - x, p[1] - y);
      if (d < Math.max(radii[i] + 5, touch ? 24 : 13) && d - radii[i] < nearest) { nearest = d - radii[i]; best = i; }
    });
    return best;
  }
  function hold(i) {
    C.attach(s, loose.has(i) ? [] : C.neighbourhood(graph, i).filter((l) => !loose.has(l.a) && !loose.has(l.b)));
  }
  /* A tap: the star jumps away from its partners and they answer. */
  function pluck(i) {
    hold(i);
    const c = [0, 0];
    for (const p of graph.partners[i].slice(0, 5)) for (let d = 0; d < 2; d++) c[d] += s.homes[p.i][d] - s.homes[i][d];
    const len = Math.hypot(...c);
    if (!calm.matches) s.v[i] = len ? c.map((v) => (-v / len) * 620) : [0, -620];
    move();
  }
  function down(e) {
    if (!s || e.button || drag) return;
    const at = point(e), i = starAt(at, e.pointerType !== "mouse");
    if (i < 0) { if (focus >= 0) { focus = -1; tell(); if (!raf) draw(); } return; }
    canvas.setPointerCapture(e.pointerId);
    drag = { i, id: e.pointerId, at, from: [...s.u[i]], trail: [[e.timeStamp, ...at]], moved: false };
    s.held = i; focus = i; hover = -1;
    hold(i); tell(); move();
  }
  function drift(e) {
    if (!s) return;
    const [x, y] = point(e);
    if (!drag) {
      const i = e.pointerType === "mouse" ? starAt([x, y], false) : -1;
      canvas.style.cursor = i >= 0 ? "grab" : "default";
      if (i !== hover) { hover = i; tell(); if (!raf) draw(); }
      return;
    }
    if (drag.id !== e.pointerId) return;
    const { i, at, from, trail } = drag, edge = radii[i] + 2;
    const to = [Math.max(-W / 2 + edge, Math.min(W / 2 - edge, x)), Math.max(-H / 2 + edge, Math.min(H / 2 - edge, y))];
    s.u[i] = to.map((v, d) => from[d] + v - at[d]);
    if (Math.hypot(x - at[0], y - at[1]) > 5) drag.moved = true;
    trail.push([e.timeStamp, ...to]);
    while (trail.length > 2 && e.timeStamp - trail[0][0] > 80) trail.shift();
    if (!loose.has(i) && Math.hypot(...s.u[i]) > snap) { // too far: the limbs give
      loose.add(i); s.links = []; ring = { at: to, t: performance.now() };
      on.loose(loose.size); tell();
    }
    move();
  }
  function drop(e) {
    if (!drag || drag.id !== e.pointerId) return;
    const { i, trail, moved } = drag, a = trail[0], b = trail[trail.length - 1], dt = Math.max(16, e.timeStamp - a[0]) / 1000;
    const flick = [(b[1] - a[1]) / dt, (b[2] - a[2]) / dt], cap = Math.min(1, 1500 / (Math.hypot(...flick) || 1));
    drag = null; s.held = -1;
    if (loose.has(i)) {
      if (Math.hypot(...s.u[i]) < snap * 0.35) { loose.delete(i); s.anchor[i] = [0, 0]; hold(i); }
      else s.anchor[i] = [W / 2, H / 2].map((half, d) => { // glide a little, and stay in frame
        const to = s.homes[i][d] + s.u[i][d] + flick[d] * cap * 0.12;
        return Math.max(-half + radii[i] + 6, Math.min(half - radii[i] - 22, to)) - s.homes[i][d];
      });
      on.loose(loose.size);
    } else if (!moved) { pluck(i); return; }
    if (!calm.matches) s.v[i] = flick.map((v) => v * cap);
    tell(); move();
  }
  function leave() { if (hover >= 0) { hover = -1; tell(); if (!raf) draw(); } }
  function key(e) {
    if (!s || !graph.nodes.length) return;
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key], n = graph.nodes.length;
    if (step) focus = focus < 0 ? (step > 0 ? 0 : n - 1) : (focus + step + n) % n;
    else if ((e.key === "Enter" || e.key === " ") && focus >= 0) pluck(focus);
    else if (e.key === "Escape" && focus >= 0) focus = -1;
    else return;
    e.preventDefault(); tell(); if (!raf) draw();
  }
  // touch-action is pan-y, so a swipe scrolls the page unless it starts on a star.
  function touch(e) {
    const t = e.changedTouches[0];
    if (t && starAt(point(t), true) >= 0) e.preventDefault();
  }
  const wake = () => { if (!document.hidden && s && !C.settled(s)) move(); };
  const events = [["pointerdown", down], ["pointermove", drift], ["pointerup", drop], ["pointercancel", drop],
    ["pointerleave", leave], ["keydown", key], ["touchstart", touch, { passive: false }]];
  events.forEach(([type, fn, o]) => canvas.addEventListener(type, fn, o));
  document.addEventListener("visibilitychange", wake);

  return {
    show(next, color, look) {
      const same = next === data;
      data = next; colorOf = color; theme = look;
      if (!same) { stop(); s = null; build(); } else if (!raf) draw();
    },
    resize(w, h) {
      if (w < 50 || h < 50) { stop(); return; } // hidden page
      if (Math.abs(w - W) < 1 && Math.abs(h - H) < 1) { if (s) move(); return; }
      stop(); W = w; H = h; build();
    },
    putBack() {
      loose.clear(); s.links = []; s.anchor = s.anchor.map(() => [0, 0]); focus = -1;
      on.loose(0); tell(); move();
    },
    destroy() {
      stop();
      events.forEach(([type, fn, o]) => canvas.removeEventListener(type, fn, o));
      document.removeEventListener("visibilitychange", wake);
    },
  };
}

function TagConstellation({ active, refreshVersion = 0, win = "", genreColors = {} }) {
  const frameRef = useRef(null), canvasRef = useRef(null), sky = useRef(null);
  const [field, setField] = useState("discogs_styles");
  const [graph, setGraph] = useState(null);
  const [failed, setFailed] = useState(false);
  const [star, setStar] = useState(null);
  const [loose, setLoose] = useState(0);
  const [shown, setShown] = useState(0);

  useEffect(() => {
    if (!active) return;
    let stale = false;
    const minCount = field === "mood_tags" ? 1 : 15;
    fetch(`/api/tag-graph?field=${field}&min_count=${minCount}${win ? `&window=${encodeURIComponent(win)}` : ""}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.statusText)))
      .then((g) => { if (!stale) { setGraph(g); setFailed(false); } })
      .catch(() => { if (!stale) { setGraph(null); setFailed(true); } });
    return () => { stale = true; };
  }, [active, field, refreshVersion, win]);

  const has = !!graph?.nodes?.length, moods = graph?.field === "mood_tags";
  const colorOf = useMemo(() => (n) => (moods ? moodColor(n.tag) : genreColors[n.genre] || NO_GENRE), [moods, genreColors]);

  // The canvas exists only while there is something to draw.
  useEffect(() => {
    if (!has) return;
    const made = constellationSky(canvasRef.current, { pick: setStar, loose: setLoose, shown: setShown });
    sky.current = made;
    const watch = new ResizeObserver(([entry]) => made.resize(entry.contentRect.width, entry.contentRect.height));
    watch.observe(frameRef.current);
    return () => { watch.disconnect(); made.destroy(); sky.current = null; };
  }, [has]);

  useEffect(() => {
    if (!has || !sky.current) return;
    const css = getComputedStyle(document.documentElement), v = (name, or) => css.getPropertyValue(name).trim() || or;
    sky.current.show(graph, colorOf, {
      text: v("--text", "#f4f4f7"), text2: v("--text-2", "#b9b9c6"), line: v("--text-2", "#b9b9c6"),
      panel: v("--panel", "#131319"), font: v("--font-body", "system-ui, sans-serif"),
    });
  }, [graph, has, colorOf]);

  const key = useMemo(() => {
    if (!has || moods) return [];
    const plays = {};
    graph.nodes.slice(0, shown).forEach((n) => { plays[n.genre || ""] = (plays[n.genre || ""] || 0) + n.count; });
    return Object.keys(plays).sort((a, b) => !a - !b || plays[b] - plays[a]);
  }, [graph, has, moods, shown]);

  return (
    <section className="block">
      <div className="card">
        <div className="card-head">
          <h3 className="card-title">Tag constellation</h3>
          <div className="card-tools">
            <div className="seg" role="group" aria-label="Tags">
              {TAG_FIELDS.map(([v, l]) => (
                <button key={v} aria-pressed={field === v} onClick={() => setField(v)}>{l}</button>
              ))}
            </div>
          </div>
        </div>
        {has && (
          <>
            <div className="sky" ref={frameRef}>
              <canvas ref={canvasRef} tabIndex={0} role="application"
                aria-label="Tag constellation. Left and right arrows move between tags, Enter plucks one, Escape clears." />
              {loose > 0 && <button className="sky-back" onClick={() => sky.current.putBack()}>{loose > 1 ? "Put them back" : "Put it back"}</button>}
            </div>
            <p className="sky-read" aria-live="polite">{star ? (
              <><b>{star.tag}</b> has {star.count.toLocaleString()} plays.{" "}
                {star.loose ? "It’s loose: leave it anywhere, or drop it near its old spot to reconnect."
                  : star.partners.length > 0 && `It pulls hardest on ${listOf(star.partners)}.`}</>
            ) : "Grab a star and pull. Let go and it springs back, flick it, or keep pulling until it comes loose."}</p>
            {key.length > 0 && (
              <ul className="sky-key">
                {key.map((g) => <li key={g}><i style={{ background: genreColors[g] || NO_GENRE }} />{g || "No main genre"}</li>)}
              </ul>
            )}
            <p className="sky-note">
              Lines join tags you often hear together. Bigger stars have more plays; a play counts for each of its tags.
              {!moods && " Color is the genre most of a tag’s plays belong to."}
              {shown > 0 && shown < graph.nodes.length && ` Showing the ${shown} most played of ${graph.nodes.length} tags.`}
              {graph.field === "lastfm_tags" && " Artist-level tags are left out."}
              {graph.coverage && " " + unlabelledPlays(graph.coverage.plays, graph.coverage.tagged_plays,
                moods ? "mood" : graph.field === "lastfm_tags" ? "Last.fm genre" : "style")}
            </p>
          </>
        )}
        {!graph && !failed && <ChartLoading height={560} />}
        {failed && <div className="empty">Couldn’t load the tags. Try again in a moment.</div>}
        {graph && !has && <div className="empty">No connected tags in this timeframe</div>}
      </div>
    </section>
  );
}

function listOf(names) {
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
}
