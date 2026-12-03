/* ECharts React wrappers. Requires window.echarts (loaded lazily, see below). */
const { useEffect, useLayoutEffect, useRef, useState, useCallback, useMemo } = React;

/* ── CSS-variable theme colours ── */
function themeVars() {
  const s = getComputedStyle(document.documentElement);
  const v = (n) => s.getPropertyValue(n).trim();
  return {
    accent: v("--accent") || "#a78bfa",
    text:   v("--text")   || "#f4f4f7",
    text2:  v("--text-2") || "#b9b9c6",
    muted:  v("--faint")  || "#82828c",
    panel:  v("--panel-2")|| "#1a1a22",
    line:   v("--line")   || "#272732",
  };
}

/* ECharts renders a string tooltip formatter's output as HTML. Track, artist
   and tag names come from Last.fm's crowd-sourced data, so one that contains
   markup ran as script in the page that holds the mutation token (#114).
   Every name interpolated into a formatter goes through this. */
function escapeHtml(v) {
  return String(v).replace(/[&<>"']/g, (ch) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]
  ));
}

/* ── lazy ECharts loader ──
   ECharts (~1 MB) is not in index.html; it is injected on demand — prefetched on
   idle after first paint, loaded immediately when a chart view opens.
   Singleton: the <script> is added at most once and the promise is reused. */
let __echartsPromise = null;
function ensureECharts() {
  if (window.echarts) return Promise.resolve(window.echarts);
  if (__echartsPromise) return __echartsPromise;
  __echartsPromise = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    // Pinned with an integrity hash (#114). "echarts@5" floated to whatever 5.x
    // jsDelivr resolved that day, which no hash can cover. The hash is of the
    // npm tarball's dist/echarts.min.js, which jsDelivr serves verbatim.
    s.src = "https://cdn.jsdelivr.net/npm/echarts@5.6.0/dist/echarts.min.js";
    s.integrity = "sha384-pPi0zxBAoDu6+JXW/C68UZLvBUUtU+7zonhif43rqj7pxsGyqyqzcian2Rj37Rss";
    s.crossOrigin = "anonymous";
    s.async = true;
    s.onload = () => resolve(window.echarts);
    s.onerror = () => {
      __echartsPromise = null;
      // Once per failed load, for the dashboard's error state; the charts
      // themselves just stay empty rather than retrying on a timer.
      window.dispatchEvent(new CustomEvent("ml:echarts-failed"));
      reject(new Error("ECharts failed to load"));
    };
    document.head.appendChild(s);
  });
  return __echartsPromise;
}

/* ── shared ECharts mount hook ── */
function useEChart(ref, onWidth) {
  const chartRef = useRef(null);
  // ECharts can finish loading after a view's data has already arrived, in which
  // case the render effect bailed on a null instance and nothing would wake it.
  // Bumping state on init re-renders, so an effect that lists `chart.current`
  // among its dependencies runs again against the live instance. Every view
  // draws in such an effect, separate from its fetch: ListeningMap, Audio
  // Features, Saturation and Tag Constellation drew inside the fetch callback
  // (or keyed on the stable ref) and stayed blank after a late init (#113).
  const [, setReady] = useState(0);
  useEffect(() => {
    let cancelled = false;
    let ro;
    const onResize = () => {
      const el = ref.current;
      if (!el?.clientWidth) return;
      onWidth?.(el.clientWidth);
      chartRef.current?.resize();
    };
    // ECharts is loaded lazily (deferred, off the first-paint critical path), so
    // wait on the loader. This used to poll window.echarts every 50 ms; when the
    // CDN failed, every mounted chart polled forever with nothing on screen to
    // say why (#113). A failure is now announced once, by ensureECharts.
    function init(lib) {
      if (cancelled || chartRef.current || !ref.current || !lib) return;
      chartRef.current = lib.init(ref.current, null, { renderer: "canvas" });
      setReady((n) => n + 1);
      if (ref.current.clientWidth) onWidth?.(ref.current.clientWidth);
      window.addEventListener("resize", onResize);
      // The container is often 0×0 at init time (skeleton showing, or the page
      // hidden via display:none). Observe it and resize once it gains real size
      // so the chart fills its card instead of rendering into a 0-height canvas.
      if (typeof ResizeObserver !== "undefined") {
        ro = new ResizeObserver(onResize);
        ro.observe(ref.current);
      }
    }
    ensureECharts().then(init, () => {});
    return () => {
      cancelled = true;
      window.removeEventListener("resize", onResize);
      ro?.disconnect();
      chartRef.current?.dispose();
      chartRef.current = null;
    };
  }, [ref, onWidth]);
  return chartRef;
}

/* ── Loading skeleton ── */
function ChartLoading({ height = 420 }) {
  return <div className="echart-loading" style={{ height }}>Loading…</div>;
}

/* ── shared bits ── */
// "&window=…" for the dashboard's shared timeframe (#59); "" for all time.
const winQ = (win) => (win ? `&window=${encodeURIComponent(win)}` : "");
// Joins query parts, dropping empty ones, so all time keeps the bare URL.
const withQuery = (path, ...parts) => {
  const q = parts.filter(Boolean).map((p) => p.replace(/^&/, "")).join("&");
  return q ? `${path}?${q}` : path;
};
// one-line explainer that sits directly under a card-head
const cardDesc  = { margin: "0 0 16px", fontSize: 12.5, lineHeight: 1.55, color: "var(--muted-s)", maxWidth: 640 };

/* ── Timeline chart: plays over time, chapter flags and a vibe ribbon ── */

/* The hidden Trajectory view unmounts (#31), so its state lives at module scope, keyed by the
   year/month toggle. `applied`: the timeframe last turned into a chapter pick. */
const __timelineState = { by: "year", data: {}, chapters: {}, focus: {}, applied: {}, ver: 0 };

/* Flag stem lengths tried in turn, and the head's height in px (.tl-pin-head). */
const PIN_STEMS = [14, 44, 74];
const PIN_HEAD = 32;

const monthLabel = (p) => {
  const [y, m] = String(p).split("-");
  return m ? `${["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][Number(m) - 1]} ${y}` : String(p);
};

/* The chapter's cover: its top song's art, else a lookup for the song, else the artist. */
function chapterCover(ch) {
  const t = ch.top_track;
  if (t) return t.artwork_url || artSrc(t.artist, t.track);
  return ch.top_artist ? artSrc(ch.top_artist.name) : null;
}

function pctDelta(now, prev) {
  if (!prev) return null;
  const d = Math.round(((now - prev) / prev) * 100);
  return `${d > 0 ? "+" : ""}${d}%`;
}

function ChapterPanel({ ch, prevLabel, onStep, index, count }) {
  const delta = pctDelta(ch.plays, ch.prev_plays);
  const mood = chapterMoodLine(ch);
  const t = ch.top_track, a = ch.top_artist, n = ch.newcomer;
  return (
    <div className="tl-chapter">
      <button className="tl-step" onClick={() => onStep(-1)} disabled={index <= 0} aria-label="Previous chapter">‹</button>
      <div className="tl-chapter-main" key={ch.id}>
      <AlbumArt album={(t && t.track) || (a && a.name) || ch.label} src={chapterCover(ch)} size={84} />
      <div className="tl-chapter-body">
        <div className="tl-chapter-head">
          <span className="tl-chapter-label">{ch.label}</span>
          <span className="tl-chapter-plays">
            {ch.plays.toLocaleString()} plays
            {delta && prevLabel && <span className={"tl-delta" + (ch.plays >= ch.prev_plays ? " up" : " down")}> {delta} vs {prevLabel}</span>}
          </span>
        </div>
        {(mood || ch.vibe) && (
          <p className="tl-mood">
            {mood}
            {ch.vibe && <span className="tl-vibe">{ch.vibe}</span>}
          </p>
        )}
        <dl className="tl-facts">
          {a && <><dt>Top artist</dt><dd>{a.name} <span>{Math.round(a.share * 100)}% of plays</span></dd></>}
          {t && <><dt>Top song</dt><dd>{t.track} <span>{t.artist} · {t.plays} plays</span></dd></>}
          {n && <><dt>New</dt><dd>{n.name} <span>{n.plays} plays, first heard here</span></dd></>}
        </dl>
      </div>
      </div>
      <span className="tl-chapter-count">{index + 1}/{count}</span>
      <button className="tl-step" onClick={() => onStep(1)} disabled={index >= count - 1} aria-label="Next chapter">›</button>
    </div>
  );
}

/* Always the full history: the shared timeframe is drawn as a band over it and opens its chapter. */
function TimelineChart({ active, refreshVersion = 0, win = "", winLabel = "" }) {
  const elRef = useRef(null);
  const placeRef = useRef(null);
  // useEChart resizes after calling this, so the flags are placed on the next frame.
  const onWidth = useCallback(() => requestAnimationFrame(() => placeRef.current?.()), []);
  const chart = useEChart(elRef, onWidth);
  const [by, setBy] = useState(__timelineState.by);
  const key = by;
  const [rows, setRows] = useState(() => __timelineState.data[key] || null);
  const [chap, setChap] = useState(() => __timelineState.chapters[key] || null);
  const [pins, setPins] = useState([]);
  const [focus, setFocus] = useState(() => __timelineState.focus[key] || null);
  const loading = rows === null;
  useEffect(() => { __timelineState.by = by; });
  // Saved under the key it was chosen in: an effect would file the outgoing view's pick under the new key.
  const pick = (id) => { __timelineState.focus[key] = id; setFocus(id); };

  useEffect(() => {
    if (!active) return;
    // A refresh rewrites scrobbles.jsonl underneath the cache, so the cache that
    // survives the #31 toggle has to drop on a refresh or the page shows old counts.
    if (__timelineState.ver !== refreshVersion) {
      __timelineState.ver = refreshVersion;
      __timelineState.data = {};
      __timelineState.chapters = {};
    }
    let stale = false;
    const cached = __timelineState.data[key];
    if (cached) setRows(cached);
    else {
      setRows(null);
      fetch(`/api/timeline?by=${by}`)
        .then((r) => r.ok ? r.json() : Promise.reject(r.statusText))
        .then((d) => {
          if (stale) return;
          __timelineState.data[key] = d || [];
          setRows(__timelineState.data[key]);
        })
        .catch(() => { if (!stale) setRows([]); });
    }
    // Chapters are decoration: the curve draws without them, and a failure leaves no flags.
    const cachedCh = __timelineState.chapters[key];
    if (cachedCh) setChap(cachedCh);
    else {
      setChap(null);
      fetch(`/api/trajectory-chapters?by=${by === "month" ? "season" : "year"}`)
        .then((r) => r.ok ? r.json() : Promise.reject(r.statusText))
        .then((d) => {
          if (stale) return;
          __timelineState.chapters[key] = d && Array.isArray(d.chapters) ? d : { chapters: [], months: [] };
          setChap(__timelineState.chapters[key]);
        })
        .catch(() => {});
    }
    setFocus(__timelineState.focus[key] || null);
    return () => { stale = true; };
  }, [active, by, refreshVersion]);

  const chapters = (chap && chap.chapters) || [];
  const span = windowSpan(win);
  // A new timeframe opens the chapter it falls in; returning to the view keeps a manual pick.
  useEffect(() => {
    if (!chapters.length || __timelineState.applied[key] === win) return;
    __timelineState.applied[key] = win;
    const ch = chapterForSpan(chapters, span);
    if (ch) pick(ch.id);
  }, [win, chap]);
  const ribbonOn = (by === "month" ? (chap && chap.months) || [] : chapters).some((f) => f.valence != null);

  useEffect(() => {
    placeRef.current = null;
    if (!active || !chart.current) return;
    if (!rows?.length) { chart.current.clear(); setPins([]); return; }
    chart.current.resize();
    const c = themeVars();
    const periods = rows.map((d) => d.period);
    const plays   = rows.map((d) => d.plays);

    // Ribbon: one cell per period, coloured by that period's mean valence and energy.
    const feats = new Map(by === "month"
      ? ((chap && chap.months) || []).map((m) => [m.period, m])
      : chapters.map((ch) => [ch.id, ch]));
    const cells = periods.map((p) => feats.get(p) || null);
    const vR = vibeRange(cells.map((f) => f && f.valence));
    const eR = vibeRange(cells.map((f) => f && f.energy));
    const ribbon = cells.map((f) => ({
      value: 1, feat: f,
      itemStyle: { color: (f && vibeColor(f.valence, f.energy, vR, eR)) || c.line },
    }));
    const hasRibbon = ribbon.some((r) => r.feat && r.feat.valence != null);
    const band = spanIndexes(periods, span);

    const tooltip = (params) => {
      const list = Array.isArray(params) ? params : [params];
      const line = list.find((p) => p.seriesIndex === 0);
      const cell = list.find((p) => p.seriesIndex === 1);
      const i = (line || cell || {}).dataIndex;
      if (i == null) return "";
      const f = ribbon[i] && ribbon[i].feat;
      let out = `<b>${escapeHtml(by === "month" ? monthLabel(periods[i]) : periods[i])}</b><br/>${plays[i].toLocaleString()} plays`;
      if (f && (f.valence != null || f.energy != null)) {
        const v = (x) => (x == null ? "–" : x.toFixed(2));
        out += `<br/><span style="opacity:.75">valence ${v(f.valence)} · energy ${v(f.energy)}</span>`;
      }
      return out;
    };

    chart.current.setOption({
      backgroundColor: "transparent",
      animation: !prefersReducedMotion(),
      tooltip: { trigger: "axis", backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.text }, formatter: tooltip },
      axisPointer: { link: [{ xAxisIndex: "all" }] },
      grid: [
        { top: 78, bottom: hasRibbon ? 58 : 36, left: 52, right: 16 },
        { height: 9, bottom: 40, left: 52, right: 16, show: false },
      ],
      xAxis: [
        { gridIndex: 0, type: "category", data: periods,
          axisLabel: { show: !hasRibbon, color: c.muted, rotate: periods.length > 24 ? 45 : 0, fontSize: 11,
            formatter: (p) => by === "month" ? monthLabel(p) : p },
          axisTick: { show: !hasRibbon }, axisLine: { lineStyle: { color: c.line } }, splitLine: { show: false } },
        { gridIndex: 1, type: "category", data: periods, show: hasRibbon,
          axisLabel: { color: c.muted, rotate: periods.length > 24 ? 45 : 0, fontSize: 11,
            formatter: (p) => by === "month" ? monthLabel(p) : p },
          axisTick: { show: false }, axisLine: { show: false } },
      ],
      yAxis: [
        { gridIndex: 0, type: "value", axisLabel: { color: c.muted }, splitLine: { lineStyle: { color: c.line, type: "dashed" } } },
        { gridIndex: 1, type: "value", max: 1, show: false },
        { gridIndex: 0, type: "value", max: 1, show: false },
      ],
      series: [
        {
          type: "line", data: plays, smooth: true,
          symbol: "circle", symbolSize: 4,
          lineStyle: { color: c.accent, width: 2 },
          itemStyle: { color: c.accent },
          areaStyle: {
            color: { type: "linear", x: 0, y: 0, x2: 0, y2: 1,
              colorStops: [{ offset: 0, color: c.accent + "55" }, { offset: 1, color: c.accent + "05" }] },
          },
          animationDuration: 900,
        },
        {
          type: "bar", xAxisIndex: 1, yAxisIndex: 1, data: hasRibbon ? ribbon : [],
          barCategoryGap: 0, barWidth: "100%", cursor: "default",
          emphasis: { disabled: true }, animationDuration: 600, animationDelay: (i) => i * 8,
        },
        {
          // Full-height columns behind the curve; a bar fills its whole period, which a
          // markArea between category centres would not.
          id: "window", type: "bar", yAxisIndex: 2, silent: true, z: 0, barCategoryGap: 0, barWidth: "100%",
          tooltip: { show: false }, animationDuration: 500,
          data: band ? periods.map((_, i) => (i >= band[0] && i <= band[1] ? 1 : 0)) : [],
          itemStyle: { color: c.accent + "22", borderColor: c.accent + "88", borderWidth: 0 },
          // Anchored to the band's inner side, so a band at either end keeps its label on the chart.
          label: { show: true, distance: 8, color: c.accent, fontSize: 11, fontWeight: 600,
            position: band && band[0] > periods.length / 2 ? "insideBottomRight" : "insideBottomLeft",
            formatter: (p) => (band && p.dataIndex === band[0] && p.value ? winLabel : "") },
        },
      ],
    }, true);

    // Flags sit on the curve; two stem lengths let neighbours share the width,
    // and a flag with no room on either row stays off the chart (the panel still steps to it).
    const place = () => {
      const inst = chart.current;
      if (!inst || typeof inst.convertToPixel !== "function") return;
      const index = new Map(periods.map((p, i) => [p, i]));
      const cands = [];
      for (const ch of chapters) {
        const i = index.get(by === "month" ? ch.anchor : ch.id);
        if (i == null) continue;
        const pt = inst.convertToPixel({ seriesIndex: 0 }, [i, plays[i]]);
        if (!pt || !isFinite(pt[0])) continue;
        // Month view shows bare covers (the label appears on the focused flag); widths match .tl-pin-head.
        const w = by === "month" ? PIN_HEAD : 44 + ch.label.length * 7;
        cands.push({ ch, x: pt[0], y: pt[1], w, h: PIN_HEAD, priority: ch.plays });
      }
      const placed = placePins(cands, PIN_STEMS);
      setPins(placed.map(({ index: k, stem }) => ({ ...cands[k], stem })).sort((a, b) => a.x - b.x));
    };
    placeRef.current = place;
    place();
  }, [active, rows, chap, win, chart.current]);

  const fi = chapters.findIndex((ch) => ch.id === focus);
  const shown = chapters.length ? chapters[fi >= 0 ? fi : chapters.length - 1] : null;
  const shownIdx = shown ? chapters.indexOf(shown) : -1;
  const step = (d) => {
    const n = Math.min(chapters.length - 1, Math.max(0, shownIdx + d));
    if (chapters[n]) pick(chapters[n].id);
  };

  return (
    <section className="block">
      <div className="card">
        <div className="card-head">
          <h3 className="card-title">Scrobble timeline</h3>
          <div className="card-tools">
            <div className="seg" role="group">
              {[["year","By Year"],["month","By Month"]].map(([v,l]) => (
                <button key={v} aria-pressed={by === v} onClick={() => setBy(v)}>{l}</button>
              ))}
            </div>
            <span className="card-meta">{by === "month" ? "flags by season" : "flags by year"}</span>
          </div>
        </div>
        <div className="tl-stage" style={{ display: rows?.length ? "block" : "none" }}>
          <div className="echart-wrap" ref={elRef} role="img" aria-label="Scrobbles over time" />
          <div className="tl-pins">
            {pins.map((p, i) => (
              <button
                key={key + p.ch.id}
                className={"tl-pin" + (by === "month" ? " bare" : "") + (shown && shown.id === p.ch.id ? " on" : "")}
                style={{ left: p.x, top: p.y, "--stem": p.stem + "px", "--d": (900 + i * 70) + "ms" }}
                onMouseEnter={() => pick(p.ch.id)} onFocus={() => pick(p.ch.id)} onClick={() => pick(p.ch.id)}
                aria-label={`${p.ch.label}${p.ch.top_artist ? ": " + p.ch.top_artist.name : ""}`}
              >
                <span className="tl-pin-stem" />
                <span className="tl-pin-head">
                  <AlbumArt album={p.ch.label} src={chapterCover(p.ch)} size={26} />
                  <span className="tl-pin-label">{by === "month" ? p.ch.label.replace(/^(\w{3})\w* (\d{2})(\d{2})$/, "$1 ’$3") : p.ch.label}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
        {rows?.length > 0 && ribbonOn && (
          <div className="tl-key" aria-hidden="true">
            <span>darker</span><span className="tl-key-bar" /><span>brighter</span>
            <span className="tl-key-note">ribbon: mood of the music · deeper = more energy</span>
          </div>
        )}
        {shown && rows?.length > 0 && (
          <ChapterPanel ch={shown} index={shownIdx} count={chapters.length} onStep={step}
            prevLabel={shownIdx > 0 ? chapters[shownIdx - 1].label : null} />
        )}
        {loading && <ChartLoading />}
        {rows && !rows.length && <div className="empty">No scrobbles yet</div>}
      </div>
    </section>
  );
}

/* ── Artist Trajectory (line / stream + artist picker) ── */

/* How deep into the play-count tail the picker can reach. The page used to
   fetch 20, which made it a view of the same heavy-rotation handful and
   nothing else. Measured 2026-08-29 against the committed library: 300 costs
   ~19 KB gzipped and ~35 ms server-side, against ~3 KB at 20 — and the fetch is
   gated on the page being open, so the dashboard's first paint is untouched
   either way. /api/artist-trajectory caps at 500 if this needs to go further. */
const TRAJECTORY_TOP = 300;

/* How many artists the picker seeds with, and how many Shuffle draws. */
const TRAJECTORY_SEED = 8;

/* Chips are cheap individually but 300 of them is a real layout cost on every
   keystroke. Render a window of the current ordering and tell the reader the
   filter box reaches the rest. */
const TRAJECTORY_CHIP_LIMIT = 80;

/* Artists by total plays, descending — the picker's ordering and the source of
   both the "Top N" seed and the shuffle pool. */
function rankArtists(rows) {
  const totals = {};
  rows.forEach(([, c, n]) => { totals[n] = (totals[n] || 0) + c; });
  return Object.keys(totals).sort((a, b) => totals[b] - totals[a]).map((n) => ({ name: n, total: totals[n] }));
}

/* Series colours: the --artist-1…8 tokens in themes.css. Read as resolved
   hex for ECharts; the chip dot uses the var() itself. */
const TRAJECTORY_COLORS = 8;
function artistPalette() {
  const s = getComputedStyle(document.documentElement);
  return Array.from({ length: TRAJECTORY_COLORS }, (_, i) => s.getPropertyValue(`--artist-${i + 1}`).trim() || undefined);
}

/* Held across the unmount the view toggle causes (see __timelineState): the
   payload is the page's largest fetch, and losing the reader's artist
   selection on every flick of the toggle would make the picker unusable.
   `slots` too: dropping it on unmount would repaint every line on return. */
const __trajectoryState = { raw: null, mode: "lines", selected: null, query: "", slots: null, ver: 0, rolling: null };

/* Rolling: ms between steps, each dropping the oldest pick and adding the next artist down;
   the last SWAP_MS of each step is the hand-off, when both chips are marked before they move. */
const ROLL_EVERY_MS = 2800;
const SWAP_MS = 650;
/* Chip moves after a hand-off (ms); matches the line fade in the chart. */
const CHIP_MOVE_MS = 520;

/* FLIP the picker's chips from `prev` rects ({ key -> {x, y} }) to where they are now. The chip
   that left the picks fades in at its new place instead of flying across the list. */
function flipChips(container, prev, left) {
  if (!container || !prev || (window.MOTION && window.MOTION.reduced)) return;
  for (const el of container.querySelectorAll("[data-flip-key]")) {
    for (const a of el.getAnimations()) if (a.id === "chip") a.cancel();
    const key = el.dataset.flipKey;
    const before = prev.get(key);
    const r = el.getBoundingClientRect();
    let anim;
    if (!before || key === left) {
      anim = el.animate([{ opacity: 0, scale: 0.86 }, { opacity: 1, scale: 1 }],
        { duration: CHIP_MOVE_MS, delay: key === left ? 160 : 0, easing: "cubic-bezier(.2,.7,.2,1)", fill: "backwards" });
    } else {
      const dx = before.x - r.left, dy = before.y - r.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      anim = el.animate([{ translate: `${dx}px ${dy}px` }, { translate: "0 0" }],
        { duration: CHIP_MOVE_MS, easing: "cubic-bezier(.3,.7,.2,1)" });
    }
    anim.id = "chip";
  }
}

const prefersReducedMotion = () =>
  !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

function ArtistTrajectory({ active, refreshVersion = 0, win = "", winLabel = "" }) {
  const elRef = useRef(null);
  const chart = useEChart(elRef);
  const [raw, setRaw] = useState(__trajectoryState.raw);
  const [mode, setMode] = useState(__trajectoryState.mode);
  const [selected, setSelected] = useState(__trajectoryState.selected);  // Set of artist names
  const [query, setQuery] = useState(__trajectoryState.query);
  const [loading, setLoading] = useState(!__trajectoryState.raw);
  const [rolling, setRolling] = useState(() => __trajectoryState.rolling ?? !prefersReducedMotion());
  const [hover, setHover] = useState(false);
  const [swap, setSwap] = useState(null);  // { out, in } during a Rolling hand-off
  const lastSwap = useRef(null);           // the hand-off the next chip FLIP is committing
  // Series drawn last time, and the mode they were drawn in: see the draw effect.
  const drawn = useRef({ mode: null, names: [] });
  useEffect(() => {
    __trajectoryState.raw = raw;
    __trajectoryState.mode = mode;
    __trajectoryState.selected = selected;
    __trajectoryState.query = query;
    __trajectoryState.rolling = rolling;
  });

  // Fetch once; seed the selection with the most-played TRAJECTORY_SEED.
  useEffect(() => {
    if (!active) return;
    // See __timelineState: the cache outlives the component, so a refresh has to
    // invalidate it explicitly. Dropping `raw` re-enters this effect and fetches.
    if (__trajectoryState.ver !== refreshVersion) {
      __trajectoryState.ver = refreshVersion;
      __trajectoryState.raw = null;
      if (raw) { setLoading(true); setRaw(null); return; }
    }
    if (raw) return;
    setLoading(true);
    fetch(`/api/artist-trajectory?top=${TRAJECTORY_TOP}`)
      .then((r) => r.ok ? r.json() : Promise.reject(r.statusText))
      .then((d) => {
        const rows = (d && d.data) || [];
        const seed = new Set(rankArtists(rows).slice(0, TRAJECTORY_SEED).map((a) => a.name));
        // Straight into module state as well as component state: the view can be
        // toggled away mid-flight, and this is the page's one big fetch — a
        // response already paid for should not be thrown away with the unmount.
        __trajectoryState.raw = { data: rows };
        // A refresh keeps the artists you picked; only a first load seeds.
        if (!__trajectoryState.selected || !__trajectoryState.selected.size) __trajectoryState.selected = seed;
        setLoading(false);
        setRaw(__trajectoryState.raw);
        setSelected(__trajectoryState.selected);
      })
      .catch(() => setLoading(false));
  }, [active, raw, refreshVersion]);

  const artists = useMemo(() => (raw ? rankArtists(raw.data) : []), [raw]);
  const picked = useMemo(() => (selected ? artists.filter((a) => selected.has(a.name)) : []), [artists, selected]);
  const slots = useMemo(
    () => assignColorSlots(__trajectoryState.slots, picked.map((a) => a.name), TRAJECTORY_COLORS),
    [picked],
  );
  useEffect(() => { __trajectoryState.slots = slots; }, [slots]);

  useEffect(() => {
    if (!active || !chart.current) return;
    if (!raw || !selected) { chart.current.clear(); drawn.current = { mode: null, names: [] }; return; }
    chart.current.resize();
    // Same mode: merge by series id, so lines that stay keep still, a new one draws in and a
    // dropped one fades for a step before it is removed. A full redraw re-animates every line.
    const merge = drawn.current.mode === mode;
    const setOpt = (o) => (merge ? chart.current.setOption(o, { replaceMerge: ["series"] }) : chart.current.setOption(o, true));
    const c = themeVars();
    const palette = artistPalette();
    const names = picked.map((a) => a.name);
    const colorOf = (n) => palette[slots[n]];
    const order = new Map(names.map((n, i) => [n, i]));
    const rows = raw.data.filter((d) => order.has(d[2]));
    if (!rows.length) { chart.current.clear(); drawn.current = { mode: null, names: [] }; return; }
    const leaving = mode === "lines" ? drawn.current.names.filter((n) => !order.has(n)) : [];
    drawn.current = { mode, names };

    if (mode === "stream") {
      // themeRiver colours layers from the palette in order of first appearance,
      // so the rows are sorted into `names` order. Unsorted, colours follow the data.
      rows.sort((a, b) => order.get(a[2]) - order.get(b[2]));
      setOpt({
        backgroundColor: "transparent",
        tooltip: { trigger: "axis", axisPointer: { type: "line" }, backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.text } },
        legend: { type: "scroll", bottom: 0, data: names, textStyle: { color: c.text2, fontSize: 11 } },
        singleAxis: { top: 24, bottom: 60, type: "time", axisLabel: { color: c.muted }, axisLine: { lineStyle: { color: c.line } }, splitLine: { lineStyle: { color: c.line, type: "dashed" } } },
        series: [{ id: "river", type: "themeRiver", color: names.map(colorOf), emphasis: { focus: "adjacency" }, label: { show: true, fontSize: 10, color: c.text }, data: rows }],
      });
    } else {
      const periods = [...new Set(raw.data.map((d) => d[0]))].sort();
      const byName = {};
      raw.data.forEach((d) => { (byName[d[2]] ||= {})[d[0]] = d[1]; });
      const line = (n, gone) => {
        const m = byName[n] || {};
        return {
          id: "artist:" + n, name: n, type: "line", smooth: true, smoothMonotone: "x",
          showSymbol: false, connectNulls: true, emphasis: { focus: "series" }, silent: gone, z: gone ? 1 : 2,
          lineStyle: { width: 2, color: gone ? c.muted : colorOf(n), opacity: gone ? 0 : 1 },
          itemStyle: { color: gone ? c.muted : colorOf(n) }, tooltip: { show: !gone },
          animationDuration: 1100, animationDurationUpdate: 700,
          data: periods.map((p) => m[p] || 0),
        };
      };
      const series = names.map((n) => line(n, false)).concat(leaving.map((n) => line(n, true)));
      // Columns, not a markArea: a markArea between two points has no width for a single month.
      const band = spanIndexes(periods.map((p) => p.slice(0, 7)), windowSpan(win));
      series.push({
        id: "window", type: "bar", yAxisIndex: 1, silent: true, z: 0, barCategoryGap: 0, barWidth: "100%",
        tooltip: { show: false },
        data: band ? periods.map((_, i) => (i >= band[0] && i <= band[1] ? 1 : 0)) : [],
        itemStyle: { color: c.accent + "1f" },
        label: { show: true, color: c.accent, fontSize: 11, fontWeight: 600, distance: 6,
          position: band && band[0] > periods.length / 2 ? "insideTopRight" : "insideTopLeft",
          formatter: (p) => (band && p.dataIndex === band[0] && p.value ? winLabel : "") },
      });
      setOpt({
        backgroundColor: "transparent",
        tooltip: { trigger: "axis", axisPointer: { type: "line" }, order: "valueDesc", backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.text } },
        legend: { type: "scroll", bottom: 0, data: names, textStyle: { color: c.text2, fontSize: 11 } },
        grid: { top: 20, left: 54, right: 20, bottom: 56 },
        xAxis: { type: "category", data: periods.map((p) => p.slice(0, 7)), boundaryGap: false, axisLabel: { color: c.muted, rotate: periods.length > 18 ? 45 : 0, fontSize: 10 }, axisLine: { lineStyle: { color: c.line } } },
        yAxis: [
          { type: "value", name: "plays / mo", nameTextStyle: { color: c.muted, fontSize: 10 }, axisLabel: { color: c.muted }, splitLine: { lineStyle: { color: c.line, type: "dashed" } } },
          { type: "value", max: 1, show: false },
        ],
        series,
      });
    }
  }, [active, raw, mode, selected, picked, slots, win, chart.current]);

  // Rolling waits while the pointer is on the chart, so a tooltip can be read. Each step marks the
  // outgoing and incoming chips first (the hand-off), then commits the new picks.
  useEffect(() => {
    if (!rolling || !active || hover || !selected || !selected.size) return;
    let commit;
    const step = setTimeout(() => {
      const next = rollSelection(artists.map((a) => a.name), selected);
      const out = [...selected].find((n) => !next.includes(n));
      const inn = next.find((n) => !selected.has(n));
      const apply = () => { lastSwap.current = { out, in: inn }; setSwap(null); setSelected(new Set(next)); };
      if (prefersReducedMotion() || !out) { apply(); return; }
      setSwap({ out, in: inn });
      commit = setTimeout(apply, SWAP_MS);
    }, ROLL_EVERY_MS - SWAP_MS);
    return () => { clearTimeout(step); clearTimeout(commit); setSwap(null); };
  }, [rolling, active, hover, selected, artists]);

  const toggleArtist = (name) => setSelected((s) => { const n = new Set(s); n.has(name) ? n.delete(name) : n.add(name); return n; });
  const resetTop = () => setSelected(new Set(artists.slice(0, TRAJECTORY_SEED).map((a) => a.name)));

  /* Partial Fisher-Yates over a copy: the whole point is to surface artists the
     top-N ordering buries, so every artist in the payload is equally likely. */
  const shuffleArtists = () => {
    const pool = artists.map((a) => a.name);
    const n = Math.min(TRAJECTORY_SEED, pool.length);
    for (let i = 0; i < n; i++) {
      const j = i + Math.floor(Math.random() * (pool.length - i));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    setSelected(new Set(pool.slice(0, n)));
  };

  const { chips: shownArtists, hidden: hiddenCount } = useMemo(
    () => orderPickerChips(artists, selected, query, TRAJECTORY_CHIP_LIMIT, true),
    [artists, selected, query],
  );
  const selCount = selected ? selected.size : 0;

  // Chips travel to their new place when a pick moves them between groups (window.MOTION's FLIP).
  const chipsRef = useRef(null);
  const chipRects = useRef(null);
  const chipSig = shownArtists.map((a) => a.name + (selected && selected.has(a.name) ? "+" : "")).join("|");
  const lastChipSig = useRef(chipSig);
  if (chipSig !== lastChipSig.current && window.MOTION) chipRects.current = window.MOTION.captureRects(chipsRef.current);
  useLayoutEffect(() => {
    if (chipSig === lastChipSig.current) return;
    lastChipSig.current = chipSig;
    flipChips(chipsRef.current, chipRects.current, lastSwap.current && lastSwap.current.out);
    chipRects.current = null;
    lastSwap.current = null;
  });

  return (
    <section className="block">
      <div className="card">
        <div className="card-head">
          <h3 className="card-title">Artist trajectory</h3>
          <div className="card-tools">
            <div className="seg" role="group">
              {[["lines", "Lines"], ["stream", "Stream"]].map(([v, l]) => (
                <button key={v} aria-pressed={mode === v} onClick={() => setMode(v)}>{l}</button>
              ))}
            </div>
            <span className="card-meta">monthly plays · {artists.length} artists</span>
          </div>
        </div>
        <p style={cardDesc}><b>Lines</b>: plays per month per artist. <b>Stream</b>: the same, stacked. <b>Roll</b> moves the picks down your list, one artist at a time.{win && mode === "stream" ? <> The {winLabel.toLowerCase()} band shows in <b>Lines</b>.</> : null}</p>
        <div className="artist-picker">
          <div className="ap-search">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></svg>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter artists…" aria-label="Filter artists" />
            <span className="ap-count">{selCount} shown</span>
            <button className="ap-reset" onClick={shuffleArtists} title={`Pick ${TRAJECTORY_SEED} at random from all ${artists.length} artists`}>Shuffle</button>
            <button className="ap-reset" onClick={resetTop} title={`Reset to the ${TRAJECTORY_SEED} most-played`}>Top {TRAJECTORY_SEED}</button>
            <button className={"ap-reset ap-roll" + (rolling ? " on" : "")} onClick={() => setRolling((r) => !r)} aria-pressed={rolling}
              title="Every few seconds, drop the top pick and add the next artist down the list">
              <span className="ap-roll-dot" aria-hidden="true" />{rolling ? "Rolling" : "Roll"}
            </button>
          </div>
          <div className="ap-chips" ref={chipsRef}>
            {shownArtists.map((a) => {
              const on = !!(selected && selected.has(a.name));
              // The incoming chip shows the colour it inherits from the outgoing one during the hand-off.
              const leaving = swap && swap.out === a.name;
              const arriving = swap && swap.in === a.name;
              const slot = on ? slots[a.name] : arriving ? slots[swap.out] : undefined;
              return (
                <button key={a.name} data-flip-key={a.name} onClick={() => toggleArtist(a.name)}
                  className={"ap-chip" + (on ? " on" : "") + (leaving ? " leaving" : "") + (arriving ? " arriving" : "")}
                  style={slot != null ? { "--ap-color": `var(--artist-${slot + 1})` } : undefined}>
                  <span className="ap-dot"></span>{a.name}
                </button>
              );
            })}
          </div>
          {hiddenCount > 0 && (
            <p className="ap-more">{hiddenCount} more — type to narrow the list.</p>
          )}
        </div>
        <div className="echart-wrap tall" ref={elRef} role="img" aria-label="Monthly plays for the selected artists" style={{ display: loading ? "none" : "block" }}
          onPointerEnter={(e) => { if (e.pointerType === "mouse") setHover(true); }} onPointerLeave={() => setHover(false)} />
        {loading && <ChartLoading height={560} />}
      </div>
    </section>
  );
}

/* ── Trajectory page: the two time-oriented views behind one toggle (#31) ──
   Timeline used to be its own nav entry; both views answer "how did this move
   over time", so they share a page.

   The hidden view is unmounted, not merely handed active={false}: useEChart
   disposes on unmount, so the toggle never leaves a second idle ECharts
   instance holding a canvas — which is the cost the `active` prop exists to
   avoid in the first place. Each view keeps its fetched payload and its own
   controls in module state (__timelineState / __trajectoryState), so coming
   back to a view is a re-render rather than a re-fetch. */
function TrajectoryPage({ active, refreshVersion = 0, win = "", winLabel = "" }) {
  const [view, setView] = useState("overall");
  return (
    <div>
      <div className="page-intro">
        <h2 className="page-title">Trajectory</h2>
        <p className="page-lede">How your listening moved over time.</p>
      </div>
      <div className="slicer">
        <span className="slicer-label">View</span>
        <div className="seg" role="group" aria-label="Trajectory view">
          {[["overall", "Overall"], ["artist", "By artist"]].map(([v, l]) => (
            <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>{l}</button>
          ))}
        </div>
        <span className="slicer-note">
          {view === "overall"
            ? <>Every scrobble counted, by <b>year</b> or <b>month</b></>
            : <>Monthly plays for the artists you pick</>}
        </span>
      </div>
      {view === "overall"
        ? <TimelineChart active={active} refreshVersion={refreshVersion} win={win} winLabel={winLabel} />
        : <ArtistTrajectory active={active} refreshVersion={refreshVersion} win={win} winLabel={winLabel} />}
    </div>
  );
}

/* ── Listening Map: calendar heatmap (per year) + hour×day grid ── */
const tzQ = () => { const z = localZone(); return z ? `tz=${encodeURIComponent(z)}` : ""; };
const DAYPART_OF_HOUR = (h) => (h < 6 ? "night" : h < 12 ? "morning" : h < 18 ? "afternoon" : "evening");
const _dayLabel = (iso, opts = {}) => new Date(iso + "T12:00:00Z").toLocaleDateString(undefined,
  { month: "short", day: "numeric", year: "numeric", timeZone: "UTC", ...opts });

/* Headline, the shape of a day as 24 bars, and the records: streaks and the busiest day. */
function MapHero({ story, onDay }) {
  const head = daypartHeadline(story.dayparts);
  const hours = story.hours || [];
  const max = Math.max(1, ...hours);
  const peak = hours.indexOf(Math.max(...hours));
  const { longest, current } = story.streaks || {};
  const busy = story.busiest_day;
  return (
    <section className="block card map-hero">
      <div className="map-hero-text">
        <span className="season-kicker">How you listen</span>
        <h2 className="season-headline">{head ? head.title : "Your listening rhythm"}</h2>
        {head && (
          <p className="season-vibe">
            {Math.round(head.share * 100)}% of your plays land between {head.span}; your busiest hour is {hourLabel(peak)}.
            {" "}Weekends take {Math.round((story.weekend_share || 0) * 100)}%.
          </p>
        )}
      </div>
      <div className="day-ribbon" role="img" aria-label={`Plays by hour of the day, busiest at ${hourLabel(peak)}`}>
        {hours.map((n, h) => (
          <div key={h} className={"day-bar dp-" + DAYPART_OF_HOUR(h) + (h === peak ? " peak" : "")}
               style={{ "--h": (n / max) * 100 + "%", "--i": h }} title={`${hourLabel(h)}: ${n.toLocaleString()} plays`}>
            <i />
          </div>
        ))}
        <div className="day-ribbon-axis" aria-hidden="true">
          {[0, 6, 12, 18].map((h) => <span key={h} style={{ left: (h / 24) * 100 + "%" }}>{hourLabel(h)}</span>)}
        </div>
      </div>
      <div className="sstats">
        <SeasonStat value={story.days_active || 0} label="days with music" note={story.first_date ? `since ${_dayLabel(story.first_date)}` : null} />
        <SeasonStat value={longest ? longest.days : 0} label="longest streak" note={longest ? `${_dayLabel(longest.start, { year: undefined })} – ${_dayLabel(longest.end)}` : "days in a row"} />
        <SeasonStat value={current ? current.days : 0} label="current streak" note={current ? `through ${_dayLabel(current.through)}` : story.last_date ? `last played ${_dayLabel(story.last_date)}` : "days in a row"} />
        {busy ? (
          <button className="sstat map-busy" onClick={() => onDay(busy.date)}>
            <span className="sstat-val num">{busy.plays.toLocaleString()}</span>
            <span className="sstat-label" title="Repeats of one track played 5+ times in a row are left out">busiest day</span>
            <span className="sstat-note">{_dayLabel(busy.date)}{busy.top_artist ? ` · mostly ${busy.top_artist}` : ""}</span>
          </button>
        ) : <SeasonStat value={0} label="busiest day" />}
      </div>
    </section>
  );
}

/* One day's plays in order, opened from the calendar or the busiest-day record. */
function DayPanel({ date, win, refreshVersion, onClose }) {
  const [res, setRes] = useState(null);
  const panelRef = useRef(null);
  useEffect(() => { panelRef.current && panelRef.current.focus({ preventScroll: true }); }, [date]);
  useEffect(() => {
    let stale = false;
    setRes(null);
    fetch(withQuery("/api/day", `date=${date}`, winQ(win), tzQ()))
      .then((r) => (r.ok ? r.json() : Promise.reject(r.statusText)))
      .then((d) => { if (!stale) setRes(d); })
      .catch(() => { if (!stale) setRes({ plays: [], error: true }); });
    return () => { stale = true; };
  }, [date, win, refreshVersion]);
  const plays = (res && res.plays) || [];
  return (
    <div className="day-panel" key={date} ref={panelRef} tabIndex={-1}>
      <div className="day-panel-head">
        <div>
          <span className="season-kicker">{_dayLabel(date, { weekday: "long" })}</span>
          <h4>{res ? `${plays.length.toLocaleString()} play${plays.length === 1 ? "" : "s"}` : "Loading…"}</h4>
        </div>
        <button className="btn btn-icon" onClick={onClose} aria-label="Close day">✕</button>
      </div>
      {res && !plays.length && <div className="dr-empty">{res.error ? "Couldn't load this day." : "Nothing played this day."}</div>}
      <ol className="day-plays">
        {plays.map((p, i) => (
          <li key={i} style={{ "--i": Math.min(i, 30) }}>
            <span className="day-time num">{p.time}</span>
            <AlbumArt album={p.track} src={p.artwork_url || artSrc(p.artist, p.track)} size={30} />
            <span className="day-meta"><b>{p.track}</b><span>{p.artist}</span></span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/* The usual listening hour per year, each point placed the short way round the clock from the
   one before so a move across midnight reads as an hour, not a day. Years without a usual
   hour (mean_hour null) leave a gap. */
function RoutineChart({ routine, active }) {
  const ref = useRef(null);
  const chart = useEChart(ref);
  useEffect(() => {
    if (!active || !chart.current) return;
    if (!routine.length) { chart.current.clear(); return; }
    const c = themeVars();
    const maxPlays = Math.max(...routine.map((r) => r.plays));
    const ys = unwrapHours(routine.map((r) => r.mean_hour));
    const peaks = routine.map((r, i) => (ys[i] == null ? null : ys[i] + hourShift(r.mean_hour, r.peak_hour)));
    const all = [...ys, ...peaks].filter((v) => v != null);
    const lo = Math.floor(Math.min(...all) / 6) * 6, hi = Math.max(lo + 12, Math.ceil(Math.max(...all) / 6) * 6);
    chart.current.resize();
    chart.current.setOption({
      backgroundColor: "transparent", animation: !prefersReducedMotion(),
      tooltip: { trigger: "item", backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.text },
        formatter: (p) => { const r = routine[p.dataIndex]; return r ? `<b>${r.year}</b><br/>${r.mean_hour == null ? "no usual hour" : "usually around " + hourLabel(r.mean_hour)}<br/>busiest hour ${hourLabel(r.peak_hour)}<br/>${Math.round(r.night_share * 100)}% after midnight<br/>${r.plays.toLocaleString()} plays` : ""; } },
      grid: { top: 18, bottom: 30, left: 56, right: 18 },
      xAxis: { type: "category", data: routine.map((r) => String(r.year)), axisLine: { lineStyle: { color: c.line } }, axisTick: { show: false }, axisLabel: { color: c.muted } },
      yAxis: { type: "value", min: lo, max: hi, interval: 6, inverse: true,
        axisLabel: { color: c.muted, formatter: (v) => hourLabel(v) }, splitLine: { lineStyle: { color: c.line, type: "dashed" } } },
      series: [
        { id: "mean", type: "line", smooth: 0.35, data: ys, connectNulls: false,
          lineStyle: { color: c.accent, width: 2.5 }, symbol: "circle",
          symbolSize: (v, p) => 8 + 14 * Math.sqrt(routine[p.dataIndex].plays / maxPlays),
          itemStyle: { color: c.accent, borderColor: c.panel, borderWidth: 2 },
          label: { show: true, position: "top", distance: 10, color: c.text2, fontSize: 10.5, formatter: (p) => (routine[p.dataIndex].mean_hour == null ? "" : hourLabel(routine[p.dataIndex].mean_hour)) },
          animationDuration: 1200, animationEasing: "cubicOut" },
        { id: "peak", type: "scatter", data: peaks, symbol: "diamond", symbolSize: 9,
          itemStyle: { color: c.text2, opacity: 0.55 }, z: 1 },
      ],
    }, true);
  }, [active, routine, chart.current]);
  return <div ref={ref} className="routine-chart" role="img" aria-label="Your usual listening hour, year by year" />;
}

function MapSessions({ sessions, active }) {
  const ref = useRef(null);
  const chart = useEChart(ref);
  const buckets = sessions.buckets || [];
  useEffect(() => {
    if (!active || !chart.current) return;
    if (!buckets.length) { chart.current.clear(); return; }
    const c = themeVars();
    const peak = Math.max(...buckets.map((b) => b.count));
    chart.current.resize();
    chart.current.setOption({
      backgroundColor: "transparent", animation: !prefersReducedMotion(),
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.text } },
      grid: { top: 22, bottom: 26, left: 8, right: 8, containLabel: true },
      xAxis: { type: "category", data: buckets.map((b) => b.label), axisLine: { lineStyle: { color: c.line } }, axisTick: { show: false }, axisLabel: { color: c.muted, fontSize: 10.5, interval: 0 } },
      yAxis: { type: "value", show: false },
      series: [{ type: "bar", barWidth: "58%", data: buckets.map((b) => ({ value: b.count, itemStyle: { color: c.accent, opacity: b.count === peak ? 1 : 0.55, borderRadius: [5, 5, 0, 0] } })),
        label: { show: true, position: "top", color: c.text2, fontSize: 11, formatter: (p) => p.value.toLocaleString() },
        animationDelay: (i) => i * 90 }],
    }, true);
  }, [active, sessions, chart.current]);
  const lo = sessions.longest;
  return (
    <Reveal className="block">
      <div className="grid g-2">
        <div className="card">
          <div className="card-head norule"><h3 className="card-title">Sessions</h3><span className="card-meta">a new one after 30 quiet minutes</span></div>
          <div className="session-facts">
            <div><b className="num">{(sessions.count || 0).toLocaleString()}</b><span>sessions</span></div>
            <div><b className="num">{fmtMinutes(sessions.median_minutes || 0)}</b><span>typical length</span></div>
            <div><b className="num">{Math.round(sessions.median_plays || 0)}</b><span>tracks in a typical one</span></div>
          </div>
          <div ref={ref} className="session-chart" role="img" aria-label="Sessions by length" />
        </div>
        <div className="card session-longest">
          <div className="card-head norule"><h3 className="card-title">Your longest session</h3>{lo && <span className="card-meta">{_dayLabel(lo.start.slice(0, 10), { weekday: "short" })}</span>}</div>
          {lo ? (
            <div className="longest-body">
              <AlbumArt album={(lo.artists[0] && lo.artists[0].name) || "session"} src={lo.artwork_url} size={92} />
              <div>
                <div className="longest-len num">{fmtMinutes(lo.minutes)}</div>
                <div className="longest-sub">{lo.plays.toLocaleString()} tracks · {lo.start.slice(11, 16)} – {lo.end.slice(11, 16)}</div>
                <ol className="longest-artists">
                  {lo.artists.map((a) => <li key={a.name}><span>{a.name}</span><span className="num">{a.plays}</span></li>)}
                </ol>
              </div>
            </div>
          ) : <div className="dr-empty">No sessions in this timeframe.</div>}
        </div>
      </div>
    </Reveal>
  );
}

function ListeningMap({ active, refreshVersion = 0, knownYears = null, win = "" }) {
  const calRef  = useRef(null);
  const [calWidth, setCalWidth] = useState(0);
  const calChart = useEChart(calRef, setCalWidth);
  const [years, setYears] = useState([]);
  const [picked, setYear] = useState(null);
  const [loading, setLoading] = useState(true);
  const [mapData, setMapData] = useState(null);
  const [story, setStory] = useState(null);
  const [day, setDay] = useState(null);
  // Default to the latest year the dashboard already knows of; only without
  // that list does the first request go out year-less to learn it.
  const latestKnown = knownYears && knownYears.length ? knownYears[knownYears.length - 1] : null;
  const year = picked != null ? picked : latestKnown;
  const yearList = years.length ? years : (knownYears || []);

  useEffect(() => {
    if (!active) return;
    let stale = false;
    const key = `${win}|${refreshVersion}`;
    fetch(withQuery("/api/listening-story", winQ(win), tzQ()))
      .then((r) => (r.ok ? r.json() : Promise.reject(r.statusText)))
      .then((d) => { if (!stale) setStory({ ...d, key }); })
      .catch(() => { if (!stale) setStory({ error: true, key }); });
    return () => { stale = true; };
  }, [active, refreshVersion, win]);
  // A window change closes the open day; a story from another window isn't shown.
  useEffect(() => { setDay(null); }, [win]);

  useEffect(() => {
    if (!active) return;
    setLoading(true);
    // Clicking 2023 then 2024 quickly could draw 2024 under a "2023" selection
    // when the responses crossed (#113); only the newest request may land.
    let stale = false;
    fetch(withQuery("/api/time-of-day", year != null && `year=${year}`, winQ(win), tzQ()))
      .then((r) => r.ok ? r.json() : Promise.reject(r.statusText))
      .then((data) => {
        if (stale) return;
        // No year known: this pass only learns the list and picks the latest,
        // and the effect re-runs with that filter.
        if (year == null) {
          if (data.years && data.years.length) { setYears(data.years); setYear(data.years[data.years.length - 1]); }
          else { setMapData(null); setLoading(false); }
          return;
        }
        // Every response carries the year list, so a year a sync just added
        // appears without a separate request. A window that excludes the shown
        // year moves the calendar to the window's latest year.
        if (data.years && data.years.length) {
          setYears(data.years);
          if (!data.years.includes(year)) { setYear(data.years[data.years.length - 1]); return; }
        }
        setMapData({ year, data });
        setLoading(false);
      })
      .catch(() => { if (!stale) { setMapData(null); setLoading(false); } });
    return () => { stale = true; };
  }, [active, year, refreshVersion, win]);

  useEffect(() => {
    if (!active || loading || !calChart.current || !calRef.current) return;
    if (!mapData?.data.calendar?.length) { calChart.current.clear(); return; }
    const { year, data } = mapData;
    const c = themeVars();
    // The calendar starts brighter: its floor is "1 play", which must stand out from an empty day.
    const calScale = ["#3b2a72", "#5a3bb5", "#7c4ddb", c.accent];

    // Run weeks down the screen when 53 columns would make cells too small.
    const max = Math.max(...data.calendar.map((d) => d[1]));
    const width = calRef.current.clientWidth || calWidth || 600;
    const vertical = width < 560;
    const cell = vertical ? Math.max(1, Math.min(44, Math.floor((width - 44 - 8) / 7))) : Math.floor((width - 42 - 18) / 53);
    const gap = cell >= 24 ? 3 : cell >= 12 ? 2 : 1;
    const top = vertical ? 44 : 30, legend = 46; // Room for day labels and the legend, in px.
    const el = calRef.current;
    el.style.height = (vertical ? top + 54 * cell : top + 7 * cell) + legend + "px";
    calChart.current.resize();
    calChart.current.setOption({
      backgroundColor: "transparent", animation: !prefersReducedMotion(),
      tooltip: { formatter: (p) => `${p.data[0]} — ${p.data[1]} plays<br/><span style="opacity:.6">click to see the day</span>`, backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.text } },
      // min 1, not 0: a 1-play day has to read differently from an empty one,
      // and empty days are not in the series (they take the calendar's colour).
      visualMap: { min: 1, max: Math.max(max, 2), type: "continuous", orient: "horizontal", left: "center", bottom: 4,
        itemWidth: 12, itemHeight: 140, text: [`${max} plays`, "1"], textGap: 8,
        inRange: { color: calScale }, textStyle: { color: c.muted, fontSize: 11 } },
      calendar: [{
        top, left: vertical ? 44 : 42, right: vertical ? 8 : 18, range: String(year),
        orient: vertical ? "vertical" : "horizontal",
        cellSize: [cell, cell],
        itemStyle: { color: "#14141b", borderWidth: gap, borderColor: c.panel, borderRadius: 3 },
        splitLine: { show: false },
        yearLabel: { show: false },
        dayLabel: { color: c.muted, fontSize: 10, firstDay: 1, nameMap: ["Su","Mo","Tu","We","Th","Fr","Sa"] },
        monthLabel: { color: c.text2, fontSize: 11, fontWeight: 600, ...(vertical ? { position: "start", margin: 6 } : {}) },
      }],
      series: [{ type: "heatmap", coordinateSystem: "calendar", data: data.calendar, cursor: "pointer",
        itemStyle: { borderRadius: 3, borderWidth: gap, borderColor: c.panel },
        emphasis: { itemStyle: { borderColor: c.text, borderWidth: 1.5 } },
        animationDuration: 700, animationDelay: (i) => Math.min(i * 3, 900) }],
    }, true);
    calChart.current.off("click");
    calChart.current.on("click", (p) => { if (p.data && p.data[0]) setDay(p.data[0]); });
  }, [active, loading, mapData, calWidth, calChart.current]);

  const hasDays = !!mapData?.data.calendar?.length;
  const fresh = story && story.key === `${win}|${refreshVersion}`;
  const ok = fresh && !story.error && story.plays > 0;
  const shift = ok ? routineShift(story.routine) : null;
  // A day opened from the records may sit in another year: bring the calendar to it.
  const openDay = (date) => { setDay(date); const y = +date.slice(0, 4); if (y !== year) setYear(y); };

  return (
    <div className="map-page">
      {!fresh && <ChartLoading height={260} />}
      {fresh && !ok && <div className="empty"><div className="big">{story.error ? "Couldn't load your listening" : "No plays here yet"}</div></div>}
      {ok && <MapHero story={story} onDay={openDay} />}
      <Reveal className="block">
        <div className="card">
          <div className="card-head">
            <h3 className="card-title">Listening calendar</h3>
            <div className="card-tools">
              {yearList.length > 1 && (
                <div className="seg seg-sm" role="group" aria-label="Calendar year">
                  {yearList.map((y) => (
                    <button key={y} aria-pressed={year === y} onClick={() => { setYear(y); setDay(null); }}>{y}</button>
                  ))}
                </div>
              )}
              {hasDays && (
                <input type="date" className="day-pick" aria-label="Open a day"
                  min={mapData.data.calendar[0][0]} max={mapData.data.calendar[mapData.data.calendar.length - 1][0]}
                  value={day || ""} onChange={(e) => e.target.value && openDay(e.target.value)} />
              )}
              <span className="card-meta">plays per day{year ? ` · ${year}` : ""} · click a day</span>
            </div>
          </div>
          {loading && <ChartLoading height={220} />}
          {!loading && !hasDays && <div className="empty">No days with plays</div>}
          <div ref={calRef} className="echart-wrap cal" role="img" aria-label={`Plays per day${year ? " in " + year : ""}`} style={{ display: loading || !hasDays ? "none" : "block" }} />
          {day && hasDays && <DayPanel date={day} win={win} refreshVersion={refreshVersion} onClose={() => setDay(null)} />}
        </div>
      </Reveal>
      {ok && story.routine && story.routine.length > 1 && (
        <Reveal className="block">
          <div className="card">
            <div className="card-head norule">
              <h3 className="card-title">{shift ? `You've moved ${shift.later ? "later" : "earlier"}` : "Your routine over the years"}</h3>
              <span className="card-meta">usual hour · ◆ busiest hour</span>
            </div>
            {shift && (
              <p className="routine-lede">
                Your usual listening hour went from <b>{hourLabel(shift.from.mean_hour)}</b> in {shift.from.year} to{" "}
                <b>{hourLabel(shift.to.mean_hour)}</b> in {shift.to.year}, {Math.abs(shift.hours).toFixed(1)} hours {shift.later ? "later" : "earlier"}.
              </p>
            )}
            <RoutineChart routine={story.routine} active={active} />
          </div>
        </Reveal>
      )}
      {ok && story.sessions && <MapSessions sessions={story.sessions} active={active} />}
      {ok && <p className="season-foot">Times in your local time zone{localZone() ? ` (${localZone()})` : ""}.</p>}
    </div>
  );
}

/* ── Audio Features: scatter + histograms ── */

/* The scatter's offered axes: app/metrics.py _HISTOGRAM_FEATURES. `bounded`
   pins an axis to 0–1. Tempo (BPM) and loudness (dB, negative) must
   auto-scale; a 0–1 range squashes them into one corner. */
const AF_FEATURES = {
  energy:       { label: "Energy",       bounded: true,  fmt: (v) => v.toFixed(2) },
  valence:      { label: "Valence",      bounded: true,  fmt: (v) => v.toFixed(2) },
  danceability: { label: "Danceability", bounded: true,  fmt: (v) => v.toFixed(2) },
  acousticness: { label: "Acousticness", bounded: true,  fmt: (v) => v.toFixed(2) },
  speechiness:  { label: "Speechiness",  bounded: true,  fmt: (v) => v.toFixed(2) },
  tempo:        { label: "Tempo",        bounded: false, unit: "BPM", fmt: (v) => `${v.toFixed(0)} BPM` },
  loudness:     { label: "Loudness",     bounded: false, unit: "dB",  fmt: (v) => `${v.toFixed(1)} dB` },
};

/* Outlives a page switch, like __trajectoryState. */
const __afState = { x: "energy", y: "valence" };
const AF_HISTS = [
  { key: "energy",       color: "--accent" },
  { key: "valence",      color: "--accent-2" },
  { key: "danceability", color: "--season-spring" },
  { key: "acousticness", color: "--season-winter" },
];

const AFX_PLOT_GRID = { top: 16, bottom: 44, left: 56, right: 16 };
const AFX_LEVERS = ["energy", "valence", "tempo"];
const AFX_SHAPES = ["circle", "diamond"];

function afxMatches(artist, values, ranges, pair) {
  return (!pair || pair.includes(artist)) && ranges.every(([key, [lower, upper]]) => {
    const value = values?.[key];
    if (!Number.isFinite(value)) return false;
    // Match the scatter API's four-decimal precision at filter boundaries.
    const rounded = Number(value.toFixed(4));
    return rounded >= lower && rounded <= upper;
  });
}

function afxAxisRange(rows, key) {
  if (AF_FEATURES[key].bounded) return [0, 1];
  let min = Infinity, max = -Infinity;
  for (const row of rows) {
    if (!Number.isFinite(row[key])) continue;
    min = Math.min(min, row[key]);
    max = Math.max(max, row[key]);
  }
  if (!Number.isFinite(min)) return key === "tempo" ? [0, 300] : [-40, 0];
  const step = key === "tempo" ? 10 : 5;
  const lower = Math.floor(min / step) * step;
  return [lower, Math.max(Math.ceil(max / step) * step, lower + step)];
}

function afxRangeLabel(key, [lower, upper]) {
  const { label, unit } = AF_FEATURES[key];
  const format = (n) => Number(n.toFixed(4));
  const bounds = lower === -Infinity ? `≤ ${format(upper)}` : upper === Infinity
    ? `≥ ${format(lower)}` : `${format(lower)}–${format(upper)}`;
  return `${label} ${bounds}${unit ? " " + unit : ""}`;
}

function AfxCount({ value, label }) {
  const animated = useCountUp(value);
  return (
    <span className="afx-count" role="status">
      <span className="sr-only">{value.toLocaleString()} {label}</span>
      <span aria-hidden="true"><b className="num">{Math.round(animated).toLocaleString()}</b> {label}</span>
    </span>
  );
}

function AfxRange({ feature, domain, range, onChange }) {
  const { label, bounded, unit } = AF_FEATURES[feature];
  const [min, max] = domain;
  const low = Math.max(min, Math.min(max, range?.[0] ?? min));
  const high = Math.max(min, Math.min(max, range?.[1] ?? max));
  const setBound = (index, value) => {
    const lower = index === 0 ? Math.min(value, high) : low;
    const upper = index === 1 ? Math.max(value, low) : high;
    onChange(feature, lower === min && upper === max ? null : [
      lower === min ? -Infinity : lower, upper === max ? Infinity : upper,
    ]);
  };
  const pct = (v) => ((v - min) / (max - min || 1)) * 100;
  return (
    <fieldset className="afx-range">
      <legend>{label}{unit ? ` · ${unit}` : ""}</legend>
      <div className="afx-range-values num" aria-hidden="true">{low} – {high}</div>
      {/* Two inputs share one track; only their thumbs take pointer events. */}
      <div className="afx-range-track" style={{ "--lo": `${pct(low)}%`, "--hi": `${pct(high)}%` }}>
        {[[0, "min", low], [1, "max", high]].map(([index, name, value]) => (
          <input key={name} type="range" aria-label={`${label} ${name}`} aria-valuetext={unit ? `${value} ${unit}` : undefined}
            min={min} max={max} step={bounded ? 0.01 : 1} value={value}
            onChange={(e) => setBound(index, Number(e.target.value))} />
        ))}
      </div>
    </fieldset>
  );
}

function AfxBrush({ chart, onSelect }) {
  const start = useRef(null);
  const [box, setBox] = useState(null);
  const point = (e) => {
    const { left, top, width, height } = e.currentTarget.getBoundingClientRect();
    return [Math.max(0, Math.min(width, e.clientX - left)), Math.max(0, Math.min(height, e.clientY - top))];
  };
  const clear = () => {
    start.current = null;
    setBox(null);
  };
  return (
    <div className="afx-brush" aria-hidden="true" style={AFX_PLOT_GRID}
      onPointerDown={(e) => {
        if (e.button !== 0 || start.current) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { id: e.pointerId, point: point(e) };
      }}
      onPointerMove={(e) => {
        if (start.current?.id !== e.pointerId) return;
        const [x, y] = point(e);
        const [x0, y0] = start.current.point;
        setBox({ left: Math.min(x, x0), top: Math.min(y, y0), width: Math.abs(x - x0), height: Math.abs(y - y0) });
      }}
      onLostPointerCapture={clear}
      onPointerUp={(e) => {
        if (start.current?.id !== e.pointerId) return;
        const from = start.current.point;
        const to = point(e);
        clear();
        if (Math.abs(to[0] - from[0]) < 4 || Math.abs(to[1] - from[1]) < 4) return;
        const toData = ([x, y]) => chart.convertFromPixel({ gridIndex: 0 }, [x + AFX_PLOT_GRID.left, y + AFX_PLOT_GRID.top]);
        const a = toData(from), b = toData(to);
        if (Array.isArray(a) && Array.isArray(b) && a.every(Number.isFinite) && b.every(Number.isFinite)) {
          onSelect(a.map((value, i) => [Math.min(value, b[i]), Math.max(value, b[i])].map((n) => Number(n.toFixed(4)))));
        }
      }}>
      {box && <span className="afx-brush-box" style={box} />}
    </div>
  );
}

function AfxCompareCard({ artist, cover, points, xKey, yKey, index }) {
  const mean = (key) => points.length
    ? AF_FEATURES[key].fmt(points.reduce((sum, row) => sum + row[key], 0) / points.length)
    : "None";
  return (
    <div className="afx-cohort">
      <div className="afx-cohort-head">
        <AlbumArt src={cover.artwork_url || cover.art || artSrc(artist, cover.track)} album={artist} size={36} />
        <div className="afx-cohort-name">
          <strong>{artist}</strong>
          <AfxCount value={points.length} label="tracks" />
        </div>
        <span className={`afx-symbol afx-symbol-${AFX_SHAPES[index]}`} aria-hidden="true" />
      </div>
      <dl className="afx-means" aria-label="Average plotted values">
        {[xKey, yKey].map((key) => (
          <div key={key}><dt title="Mean across plotted tracks">{AF_FEATURES[key].label}</dt><dd className="num">{mean(key)}</dd></div>
        ))}
      </dl>
    </div>
  );
}

function AfxDistributions({ active, loading, rows }) {
  const ref = useRef(null);
  const [width, setWidth] = useState(800);
  const chart = useEChart(ref, setWidth);
  const cols = width < 540 ? 2 : 4;
  const histograms = useMemo(() => AF_HISTS.flatMap(({ key, color }) => {
    const counts = Array(10).fill(0);
    let total = 0;
    for (const row of rows) {
      if (!Number.isFinite(row[key])) continue;
      counts[Math.max(0, Math.min(9, Math.floor(row[key] * 10)))]++;
      total++;
    }
    return total ? [{ key, color, counts }] : [];
  }), [rows]);
  const height = cols === 2 && histograms.length > 2 ? 280 : 180;

  useEffect(() => {
    if (!active || loading || !chart.current) return;
    if (!histograms.length) return chart.current.clear();
    const c = themeVars();
    const styles = getComputedStyle(document.documentElement);
    const columns = Math.min(cols, histograms.length);
    const cell = 100 / columns;
    const max = Math.max(...histograms.flatMap(({ counts }) => counts));
    const maxCount = Math.ceil(max / 4) * 4;
    const bins = Array.from({ length: 10 }, (_, i) => (i / 10).toFixed(1));
    const y = (i) => Math.floor(i / columns) * (height / Math.ceil(histograms.length / columns));
    chart.current.resize();
    chart.current.setOption({
      animation: !prefersReducedMotion(),
      animationDuration: 420, animationDurationUpdate: 350, animationEasingUpdate: "cubicOut",
      tooltip: { trigger: "axis", confine: true, backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.text } },
      title: histograms.map(({ key }, i) => ({
        text: AF_FEATURES[key].label, left: `${(i % columns + 0.5) * cell}%`, top: y(i) + 4,
        textAlign: "center", textStyle: { color: c.text2, fontSize: 12, fontWeight: 500 },
      })),
      grid: histograms.map((_, i) => ({
        left: (i % columns) * width / columns + 30,
        width: Math.max(1, width / columns - 40),
        top: y(i) + 30, height: height / Math.ceil(histograms.length / columns) - 60,
      })),
      xAxis: histograms.map((_, i) => ({
        gridIndex: i, type: "category", data: bins,
        axisLabel: { color: c.muted, fontSize: 10, interval: (j) => j === 0 || j === 5 || j === 9 },
        axisLine: { lineStyle: { color: c.line } }, axisTick: { show: false },
      })),
      yAxis: histograms.map((_, i) => ({
        gridIndex: i, type: "value", max: maxCount, minInterval: 1,
        axisLabel: { show: i % columns === 0, color: c.muted, fontSize: 9, formatter: formatCompactCount },
        splitLine: { lineStyle: { color: c.line, type: "dashed" } },
      })),
      series: histograms.map(({ key, color, counts }, i) => ({
        id: key, type: "bar", xAxisIndex: i, yAxisIndex: i, data: counts,
        itemStyle: { color: styles.getPropertyValue(color).trim() || c.accent, opacity: 0.85, borderRadius: [3, 3, 0, 0] },
      })),
    }, { replaceMerge: ["title", "grid", "xAxis", "yAxis", "series"] });
  }, [active, chart.current, cols, height, histograms, loading, width]);

  return (
    <Reveal className="block">
      <div className="card afx-card">
        <div className="card-head norule">
          <h3 className="card-title">Feature distributions</h3>
          <span className="card-meta" title="Tracks in the current selection per 0.1 interval">Tracks per bin</span>
        </div>
        {loading && <ChartLoading height={height} />}
        {!loading && !histograms.length && <div className="empty">None</div>}
        <div ref={ref} role="img" aria-label="Track counts by audio feature and value"
          style={{ height, display: loading || !histograms.length ? "none" : undefined }} />
      </div>
    </Reveal>
  );
}

function AudioFeaturesChart({ active, refreshVersion = 0, win = "", tracks, isInWindow }) {
  const plot = useRef(null);
  const exploreControl = useRef(null);
  const chart = useEChart(plot);
  const [response, setResponse] = useState(null);
  const [xKey, setXKey] = useState(__afState.x);
  const [yKey, setYKey] = useState(__afState.y);
  const [explore, setExplore] = useState(false);
  const [ranges, setRanges] = useState({});
  const [brush, setBrush] = useState(null);
  const [brushing, setBrushing] = useState(false);
  const [artists, setArtists] = useState(null);
  const controlsId = React.useId();
  const plotId = React.useId();
  const fx = AF_FEATURES[xKey], fy = AF_FEATURES[yKey];

  useEffect(() => { __afState.x = xKey; __afState.y = yKey; }, [xKey, yKey]);
  useEffect(() => {
    setBrushing(false);
    if (!active) return;
    setResponse(null);
    let stale = false;
    const finish = (data) => { if (!stale) setResponse({ data, win, refreshVersion }); };
    fetch(withQuery("/api/audio-features", winQ(win)))
      .then((r) => r.ok ? r.json() : Promise.reject(r.statusText))
      .then(finish, () => finish(null));
    return () => { stale = true; };
  }, [active, refreshVersion, win]);

  const loading = response?.win !== win || response?.refreshVersion !== refreshVersion;
  const raw = useMemo(() => (response?.data?.scatter || []).map((row, index) => ({ ...row, index })), [response]);
  const limits = useMemo(() => Object.fromEntries(
    Object.keys(AF_FEATURES).map((key) => [key, afxAxisRange(raw, key)]),
  ), [raw]);
  const maxPlays = useMemo(() => raw.reduce((max, row) => Math.max(max, row.play_count || 1), 1), [raw]);
  const artistData = useMemo(() => {
    const counts = new Map();
    for (const row of raw) {
      if (!row.artist) continue;
      const prior = counts.get(row.artist);
      if (prior) prior.count++;
      else counts.set(row.artist, { count: 1, cover: row });
    }
    const names = [...counts.keys()].sort((a, b) => a.localeCompare(b));
    const defaults = [...names].sort((a, b) => counts.get(b).count - counts.get(a).count).slice(0, 2);
    return { counts, names, defaults };
  }, [raw]);
  const pair = artists && artists.every((name) => artistData.counts.has(name)) ? artists : null;
  useEffect(() => {
    if (!loading && artists && !pair) setArtists(null);
  }, [loading, artists, pair]);
  const bounds = useMemo(() => [
    ...Object.entries(ranges),
    ...Object.entries(brush || {}),
  ], [ranges, brush]);
  const filtered = useMemo(() => raw.filter((row) => afxMatches(row.artist, row, bounds, pair)), [raw, bounds, pair]);
  const points = useMemo(
    () => filtered.filter((row) => Number.isFinite(row[xKey]) && Number.isFinite(row[yKey])),
    [filtered, xKey, yKey],
  );
  const clouds = useMemo(() => pair ? pair.map((artist) => points.filter((row) => row.artist === artist)) : [points], [pair, points]);
  const matchesTrack = useCallback((t) => (!isInWindow || isInWindow(t)) && afxMatches(t.artist, t.af, bounds, pair),
    [isInWindow, bounds, pair]);
  const setRange = (key, range) => setRanges((prior) => {
    const next = { ...prior };
    if (range) next[key] = range;
    else delete next[key];
    return next;
  });
  const reset = (e) => {
    if (e?.detail === 0) exploreControl.current?.focus();
    setRanges({});
    setBrush(null);
    setBrushing(false);
    setArtists(null);
  };
  const chips = [
    ...Object.entries(ranges).map(([key, range]) => [key, afxRangeLabel(key, range), () => setRange(key, null)]),
    ...(brush ? [["brush", "Brush · " + Object.entries(brush).map(([key, range]) => afxRangeLabel(key, range)).join(" · "), () => setBrush(null)]] : []),
    ...(pair ? [["artists", "Artist comparison", () => setArtists(null)]] : []),
  ];

  useEffect(() => {
    if (!active || loading || !chart.current) return;
    if (!points.length) return chart.current.clear();
    const c = themeVars();
    const contrast = getComputedStyle(document.documentElement).getPropertyValue("--accent-2").trim() || "#fbbf24";
    const axis = (f, [min, max]) => ({
      name: f.unit ? `${f.label} (${f.unit})` : f.label, nameLocation: "middle",
      type: "value", min, max,
      nameTextStyle: { color: c.text2, fontSize: 12, fontWeight: 500 },
      axisLabel: { color: c.muted, hideOverlap: true },
      splitLine: { lineStyle: { color: c.line, type: "dashed" } },
    });
    chart.current.resize();
    chart.current.setOption({
      animation: !prefersReducedMotion(),
      animationDuration: 420, animationDurationUpdate: 350, animationEasingUpdate: "cubicOut",
      tooltip: {
        formatter: ({ data }) => `<b>${escapeHtml(data.name)}</b><br>${fx.label}: ${fx.fmt(data.value[0])}<br>${fy.label}: ${fy.fmt(data.value[1])}<br>Plays: ${data.value[2]}`,
        confine: true, backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.text },
        extraCssText: "max-width: min(300px, 65vw); white-space: normal; overflow-wrap: anywhere;",
      },
      grid: AFX_PLOT_GRID,
      xAxis: { ...axis(fx, limits[xKey]), nameGap: 28 },
      yAxis: { ...axis(fy, limits[yKey]), nameGap: 38, nameRotate: 90 },
      series: clouds.map((rows, i) => ({
        id: `cloud-${i}`, type: "scatter", symbol: AFX_SHAPES[i],
        data: rows.map((row) => ({
          id: String(row.index), value: [row[xKey], row[yKey], row.play_count || 0],
          name: `${row.artist} — ${row.track}`,
          symbolSize: Math.max(5, Math.sqrt((row.play_count || 1) / maxPlays) * 18),
        })),
        itemStyle: { color: i ? contrast : c.accent, opacity: pair ? 0.8 : 0.6 },
        emphasis: { itemStyle: { opacity: 1 } },
      })),
    }, { replaceMerge: ["series"] });
  }, [active, chart.current, clouds, fx, fy, limits, loading, maxPlays, pair, points.length, xKey, yKey]);

  return (
    <div className="afx-page">
      <Reveal className="block">
        <div className="card afx-card afx-hero">
          <div className="card-head norule">
            <h3 className="card-title">{fx.label} × {fy.label}</h3>
            {!loading && <AfxCount value={points.length} label="plotted tracks" />}
          </div>
          <div className="afx-toolbar" onKeyDown={(e) => { if (e.key === "Escape") setBrushing(false); }}>
            {[["X", xKey, setXKey, yKey], ["Y", yKey, setYKey, xKey]].map(([axis, value, set, other]) => (
              <label className="afx-picker" key={axis}>
                <span>{axis}</span>
                <select value={value} aria-label={`${axis} axis feature`} onChange={(e) => { setBrushing(false); set(e.target.value); }}>
                  {Object.entries(AF_FEATURES).map(([key, f]) => (
                    <option key={key} value={key} disabled={key === other}>{f.label}</option>
                  ))}
                </select>
              </label>
            ))}
            <div className="afx-actions">
              <button type="button" className="afx-button" aria-controls={plotId} aria-pressed={brushing}
                title="Drag a rectangle on the plot. Keyboard: use the ranges in Explore."
                disabled={!brushing && (loading || !points.length || !chart.current)} onClick={() => setBrushing(!brushing)}>
                {brushing ? "Cancel brush" : "Brush"}
              </button>
              <button type="button" ref={exploreControl} className="afx-button" aria-controls={controlsId} aria-expanded={explore}
                onClick={() => setExplore(!explore)}>Explore <span aria-hidden="true">{explore ? "−" : "+"}</span></button>
            </div>
          </div>
          <div id={controlsId} className="afx-explore" hidden={!explore}>
            <div className="afx-range-grid">
              {[...new Set([...AFX_LEVERS, xKey, yKey])].map((key) => (
                <AfxRange key={key} feature={key} domain={limits[key]} range={ranges[key]} onChange={setRange} />
              ))}
            </div>
            <div className="afx-compare-controls">
              <button type="button" className="afx-button" aria-pressed={!!pair} disabled={artistData.names.length < 2 || loading}
                onClick={() => setArtists(pair ? null : artistData.defaults)}>Compare artists</button>
              {pair && pair.map((value, index) => (
                <label className="afx-picker" key={index}>
                  <span>Artist {index === 0 ? "A" : "B"}</span>
                  <select value={value} onChange={(e) => setArtists(pair.map((name, i) => i === index ? e.target.value : name))}>
                    {artistData.names.map((name) => (
                      <option key={name} value={name} disabled={name === pair[1 - index]}>{name}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </div>
          {chips.length > 0 && (
            <div className="afx-chips" role="group" aria-label="Active filters">
              {chips.map(([key, label, remove]) => (
                <button type="button" className="afx-chip" key={key} aria-label={`Remove ${label}`} onClick={(e) => {
                  if (e?.detail === 0) {
                    (chips.length === 1 ? exploreControl.current : e.currentTarget.nextElementSibling)?.focus();
                  }
                  remove();
                }}>
                  {label} <span aria-hidden="true">×</span>
                </button>
              ))}
              <button type="button" className="afx-button" onClick={reset}>Reset</button>
            </div>
          )}
          {pair && !loading && (
            <div className="afx-cohorts">
              {pair.map((artist, i) => (
                <AfxCompareCard key={artist} artist={artist} cover={artistData.counts.get(artist).cover}
                  points={clouds[i]} index={i} xKey={xKey} yKey={yKey} />
              ))}
            </div>
          )}
          {loading && <ChartLoading height={360} />}
          {!loading && !points.length && <div className="empty">None</div>}
          <div id={plotId} className="afx-plot" hidden={loading || !points.length}>
            <div ref={plot} className="afx-scatter" role="img" aria-label={`${points.length} tracks plotted by ${fx.label} and ${fy.label}. Bubble size represents plays.`} />
            {brushing && chart.current && <AfxBrush chart={chart.current} onSelect={([x, y]) => {
              setBrush({ [xKey]: x, [yKey]: y });
              setBrushing(false);
            }} />}
          </div>
          {!loading && !!points.length && (
            <div className="afx-chart-key" title="One point per track · size by play count">{brushing ? "Drag to select" : "Size · Plays"}</div>
          )}
          {active && tracks && <AfxExplainer tracks={tracks} />}
        </div>
      </Reveal>
      <AfxDistributions active={active} loading={loading} rows={filtered} />
      {active && tracks && <AudioFeatureExtremes tracks={tracks} matches={matchesTrack} />}
    </div>
  );
}

/* ── Saturation donut (folded into the Coverage page) ── */
function SaturationChart({ active, refreshVersion = 0 }) {
  const elRef = useRef(null);
  const chart = useEChart(elRef);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const TIER_LABELS = { "1": "Tier 1 — Heavy rotation", "2": "Tier 2 — Regular", "3": "Tier 3 — Deep cuts", "unranked": "Unranked" };

  useEffect(() => {
    if (!active) return;
    setLoading(true);
    fetch("/api/saturation")
      .then((r) => r.ok ? r.json() : Promise.reject(r.statusText))
      .then((d) => { setLoading(false); setData(d); })
      .catch(() => setLoading(false));
  }, [active, refreshVersion]);

  useEffect(() => {
    if (!active || !chart.current) return;
    if (!data?.length) { chart.current.clear(); return; }
    const render = () => {
      if (!chart.current) return;
      chart.current.resize();
      const c = themeVars();
      const narrow = elRef.current && elRef.current.clientWidth < 520;
      const COLORS = { "1": c.accent, "2": c.accent + "aa", "3": c.accent + "55", "unranked": c.line };
      chart.current.setOption({
        backgroundColor: "transparent",
        tooltip: { trigger: "item", formatter: (p) => `${escapeHtml(p.name)}<br>${p.value} tracks (${p.percent}%)`,
          backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.text } },
        legend: narrow
          ? { orient: "horizontal", bottom: 0, left: "center", textStyle: { color: c.text2, fontSize: 11 } }
          : { orient: "vertical", right: 12, top: "center", textStyle: { color: c.text2, fontSize: 12 } },
        series: [{
          type: "pie", radius: ["46%", "72%"], center: narrow ? ["50%", "42%"] : ["36%", "50%"],
          avoidLabelOverlap: false, label: { show: false },
          emphasis: { label: { show: true, fontSize: 14, fontWeight: "bold", color: c.text },
            itemStyle: { shadowBlur: 10, shadowColor: "rgba(0,0,0,.5)" } },
          data: data.map((d) => ({
            name: TIER_LABELS[d.tier] || d.tier,
            value: d.count,
            itemStyle: { color: COLORS[d.tier] || c.muted },
          })),
        }],
      }, true);
    };
    render();
    window.addEventListener("resize", render);
    return () => window.removeEventListener("resize", render);
    // `chart` is a stable ref, so listing it never re-ran this after a late
    // init; the instance itself does (#113).
  }, [active, data, chart.current]);

  return (
    <div className="card">
      <div className="card-head">
        <h3 className="card-title">Rotation tiers</h3>
        <span className="card-meta">tracks by the tier you assigned their artist</span>
      </div>
      <p style={cardDesc}>From <code>taste_profile.md</code>. <b>1</b> heavy rotation · <b>2</b> moderate · <b>3</b> special-context · <b>Unranked</b> not tiered.</p>
      <div className="echart-wrap" ref={elRef} role="img" aria-label="Tracks per rotation tier" style={{ display: loading ? "none" : "block", height: 320 }} />
      {loading && <ChartLoading height={320} />}
    </div>
  );
}

/* ── Albums (most-played, with listening spread) ── */
function _albumHue(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % 360;
}
const ALBUM_SORT_DESC = {
  plays: <><b>Plays</b>: total scrobbles.</>,
  spread: <><b>Spread</b>: how evenly plays cover the album's tracks. 100% = even.</>,
  tracks: <><b>Tracks</b>: the album's songs in your library.</>,
};

/* Server-side cover lookup for rows with no artwork_url; 404s to the gradient tile. */
function artSrc(artist, track) {
  if (!artist) return null;
  return "/api/art?artist=" + encodeURIComponent(artist) + (track ? "&track=" + encodeURIComponent(track) : "");
}

function AlbumArt({ album, src, size = 44 }) {
  return <AlbumCover key={src} album={album} src={src} size={size} />;
}

function AlbumCover({ album, src, size }) {
  const [failed, setFailed] = useState(false);
  const hue = _albumHue(album || "");
  const fallback = { background: `linear-gradient(135deg, hsl(${hue} 52% 44%), hsl(${(hue + 42) % 360} 50% 28%))` };
  return (
    <span className="album-art" style={{ ...fallback, width: size, height: size }} aria-hidden="true">
      {src && !failed
        ? <img src={src} alt="" loading="lazy" decoding="async" width={size} height={size} referrerPolicy="no-referrer" onError={() => setFailed(true)} />
        : (album || "?").charAt(0).toUpperCase()}
    </span>
  );
}

function AlbumsPage({ active, tracks, playOf, win = "", refreshVersion = 0, live, onOpen }) {
  const [sort, setSort] = useState("plays");
  const [metadata, setMetadata] = useState(null);
  const data = useMemo(() => computeAlbums(tracks, { top: 60, minTracks: 3, playOf, windowed: !!win }), [tracks, playOf, win]);

  useEffect(() => {
    setMetadata(null);
    if (!active || !live) return;
    let stale = false;
    fetch(withQuery("/api/albums", winQ(win)))
      .then((r) => r.ok ? r.json() : null)
      .then((rows) => {
        if (stale || !Array.isArray(rows)) return;
        setMetadata(new Map(rows.map((row) => [albumId(row.artist, row.album), row])));
      })
      .catch(() => {});
    return () => { stale = true; };
  }, [active, live, win, refreshVersion]);

  const rows = useMemo(() => {
    const a = [...data];
    if (sort === "spread") a.sort((x, y) => y.spread - x.spread || y.plays - x.plays);
    else if (sort === "tracks") a.sort((x, y) => y.track_count - x.track_count || y.plays - x.plays);
    else a.sort((x, y) => y.plays - x.plays);
    return a;
  }, [data, sort]);
  const maxPlays = Math.max(1, ...rows.map((r) => r.plays));

  return (
    <section className="block">
      <div className="card">
        <div className="card-head">
          <h3 className="card-title">Albums you sat with</h3>
          <div className="card-tools">
            <div className="seg seg-sm" role="group">
              {[["plays", "Plays"], ["spread", "Spread"], ["tracks", "Tracks"]].map(([v, l]) => (
                <button key={v} aria-pressed={sort === v} onClick={() => setSort(v)}>{l}</button>
              ))}
            </div>
            <span className="card-meta">≥3 tracks · top 60</span>
          </div>
        </div>
        <p style={cardDesc}>{ALBUM_SORT_DESC[sort]}</p>
        {
          rows.length ? (
            <div className="album-list">
              {rows.map((a, i) => {
                const key = albumId(a.artist, a.album);
                const row = live ? metadata?.get(key) : null;
                const id = row?.id || key;
                const artwork = row?.artwork_url || a.art;
                return (
                  <div className={"album-row" + (onOpen ? " clickable" : "")} key={key}
                       {...(onOpen ? pressable(() => onOpen({ kind: "album", id, title: a.album, artist: a.artist, artwork }), { label: "Open history for " + a.album }) : {})}>
                    <span className="album-rank num">{i + 1}</span>
                    <AlbumArt album={a.album} src={artwork} />
                    <div className="album-meta">
                      <div className="album-name" title={a.album}>{a.album}</div>
                      <div className="album-artist">{a.artist}{a.year ? ` · ${a.year}` : ""} · {a.track_count} tracks</div>
                    </div>
                    <div className="album-spread" title={`Spread ${Math.round(a.spread * 100)}%: how evenly your plays fall across its tracks`}>
                      <div className="album-spread-track"><div className="album-spread-fill" style={{ width: (a.spread * 100) + "%" }}></div></div>
                      <span className="album-spread-val num">{Math.round(a.spread * 100)}%</span>
                    </div>
                    <div className="album-plays">
                      <div className="mini"><span style={{ width: (a.plays / maxPlays * 100) + "%" }}></span></div>
                      <span className="pc num">{a.plays}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="empty">{win ? "No albums played in this timeframe" : "No albums yet"}</div>
          )
        }
      </div>
    </section>
  );
}

/* ── Tag Constellation (force graph) ── */
function TagConstellation({ active, refreshVersion = 0, win = "" }) {
  const elRef = useRef(null);
  const chart = useEChart(elRef);
  const [field, setField] = useState("discogs_styles");
  const [loading, setLoading] = useState(true);
  const [graph, setGraph] = useState(null);

  const FIELDS = [
    ["discogs_styles", "Styles"],
    ["mood_tags",      "Moods"],
    ["lastfm_tags",    "Genres"],
  ];

  useEffect(() => {
    if (!active) return;
    setLoading(true);
    let stale = false;
    const minCount = field === "mood_tags" ? 1 : 15;
    fetch(`/api/tag-graph?field=${field}&min_count=${minCount}${winQ(win)}`)
      .then((r) => r.ok ? r.json() : Promise.reject(r.statusText))
      .then((g) => {
        if (stale) return;
        setGraph(g);
        setLoading(false);
      })
      .catch(() => { if (!stale) { setGraph(null); setLoading(false); } });
    return () => { stale = true; };
  }, [active, field, refreshVersion, win]);

  // Layout is keyed on the instance as well as the data, so a graph that
  // arrived before ECharts finished loading is drawn once it does (#113).
  useEffect(() => {
    if (!active || !chart.current) return;
    if (!graph?.nodes?.length) { chart.current.clear(); return; }
    const { nodes, edges = [] } = graph;
    let fitTimer = null;
    let onWinResize = null;
    let rafA = 0, rafB = 0;
    let fitted = false;

    // Read settled node positions and patch the view (zoom + center) so the
    // bounding box of the cluster fills the canvas with margin. Layout stays
    // "force" — physics keeps running, only the camera moves.
    const fitView = () => {
      const inst = chart.current;
      if (!inst) return;
      const cw = inst.getWidth(), ch = inst.getHeight();
      if (cw < 10 || ch < 10) return;  // canvas not laid out yet — skip
      const gdata = inst.getModel().getSeriesByIndex(0)?.getData();
      if (!gdata || gdata.count() === 0) return;
      let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
      let ok = true;
      gdata.each((idx) => {
        const p = gdata.getItemLayout(idx);
        if (!p || !isFinite(p[0]) || !isFinite(p[1])) { ok = false; return; }
        if (p[0] < xMin) xMin = p[0]; if (p[0] > xMax) xMax = p[0];
        if (p[1] < yMin) yMin = p[1]; if (p[1] > yMax) yMax = p[1];
      });
      if (!ok || !isFinite(xMin)) return;
      const bw = xMax - xMin, bh = yMax - yMin;
      if (bw <= 0 || bh <= 0) return;
      const cxData = (xMin + xMax) / 2, cyData = (yMin + yMax) / 2;
      const margin = 1.2;
      const zoom = Math.min(cw / (bw * margin), ch / (bh * margin));
      if (!isFinite(zoom) || zoom <= 0) return;
      inst.setOption({ series: [{ zoom, center: [cxData, cyData] }] });
      fitted = true;
    };

    const setupChart = (nodes, edges) => {
      if (!chart.current) return;
      chart.current.resize();
      const c = themeVars();
      const maxCount  = nodes[0]?.count || 1;
      const maxWeight = edges.reduce((m, e) => Math.max(m, e.weight), 1);
      const nodeColor = (i, n) =>
        `hsl(${Math.round((i / Math.max(n - 1, 1)) * 260 + 200)}, 58%, 50%)`;
      // Seed each node on a circle so the force sim starts from a 2-D spread
      // instead of all-zero coords (which whip them across the screen). Radius
      // is generous so the seeded ring already approximates the equilibrium
      // spread the sim will produce. Centered on (0,0) because ECharts force
      // gravity pulls nodes toward the origin regardless of where we seed them —
      // matching that center keeps the initial view aligned with where the
      // nodes will actually settle.
      const cw = chart.current.getWidth(), ch = chart.current.getHeight();
      const R = Math.min(cw, ch) * 0.46;

      const symSize = (d) => Math.max(14, Math.sqrt(d.count / maxCount) * 72);
      const nodeData = nodes.map((d, i) => {
        const x = R * Math.cos((2 * Math.PI * i) / nodes.length);
        const y = R * Math.sin((2 * Math.PI * i) / nodes.length);
        return {
          name: d.tag, value: d.count, x, y,
          symbolSize: symSize(d),
          itemStyle: { color: nodeColor(i, nodes.length) },
          label: { show: d.count >= maxCount * 0.08, fontSize: 11, color: c.text },
        };
      });
      const edgeData = edges.map((e) => ({
        source: e.source, target: e.target, value: e.weight,
        lineStyle: {
          width: Math.max(0.5, Math.log2(e.weight + 1) * 0.9),
          opacity: 0.18 + (e.weight / maxWeight) * 0.32,
          color: "source", curveness: 0,
        },
      }));
      chart.current.setOption({
        backgroundColor: "transparent",
        tooltip: {
          formatter(p) {
            if (p.dataType === "edge") return `<b>${escapeHtml(p.data.source)}</b> ↔ <b>${escapeHtml(p.data.target)}</b><br>${p.data.value} shared tracks`;
            return `<b>${escapeHtml(p.data.name)}</b><br>${p.data.value} tracks`;
          },
          backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.text },
        },
        series: [{
          type: "graph", layout: "force",
          center: [0, 0],  // align initial view with the (0,0) gravity well
          // Per-node repulsion scaled with symbol area so big circles push
          // harder than small ones — keeps the large hub nodes from sliding
          // under each other while still letting small nodes pack in close.
          force: {
            // Per-node repulsion scales with symbol area so big circles push
            // much harder than small ones — keeps the large hub nodes from
            // sliding under each other while small nodes can still pack in.
            repulsion: nodeData.map((n) => Math.min(4000, Math.max(420, n.symbolSize * n.symbolSize / 1.4))),
            // edgeLength min larger than the biggest-pair diameter (~72) so
            // even strongly connected hub pairs sit edge-to-edge, not overlapping.
            gravity: 0.13, edgeLength: [150, 240],
            layoutAnimation: true, friction: 0.4,
          },
          roam: true, draggable: true,
          label: { show: false, formatter: "{b}" },
          emphasis: { scale: true, focus: "adjacency",
            label: { show: true, fontSize: 12, color: c.text },
            lineStyle: { opacity: 0.85, width: 2 } },
          data: nodeData,
          edges: edgeData,
        }],
      }, true);

      // One fit ~1.5s in, after the force sim has roughly settled. Layout stays
      // "force", so nodes keep bouncing — only the camera moves.
      fitTimer = setTimeout(fitView, 1500);
      // Re-fit on window resize so framing follows the new canvas size.
      onWinResize = () => { if (fitted) fitView(); };
      window.addEventListener("resize", onWinResize);
    };

    // setLoading(false) flips the wrap from display:none to block, but the
    // DOM update is async (React hasn't painted yet). Wait two animation
    // frames so the wrap has real dimensions before we seed the layout —
    // otherwise every node spawns at (0,0) and the view computes against
    // a 0×0 canvas, producing zoom=0 and a blank chart.
    rafA = requestAnimationFrame(() => {
      rafB = requestAnimationFrame(() => setupChart(nodes, edges));
    });

    return () => {
      if (fitTimer) clearTimeout(fitTimer);
      if (rafA) cancelAnimationFrame(rafA);
      if (rafB) cancelAnimationFrame(rafB);
      if (onWinResize) window.removeEventListener("resize", onWinResize);
    };
  }, [active, graph, chart.current]);

  return (
    <section className="block">
      <div className="card">
        <div className="card-head">
          <h3 className="card-title">Tag constellation</h3>
          <div className="card-tools">
            <div className="seg" role="group">
              {FIELDS.map(([v, l]) => (
                <button key={v} aria-pressed={field === v} onClick={() => setField(v)}>{l}</button>
              ))}
            </div>
            <span className="card-meta">force graph</span>
          </div>
        </div>
        <p style={cardDesc}>Bigger = more tracks. Links = shared tracks.</p>
        <div className="echart-wrap tall" ref={elRef} style={{ display: loading || !graph?.nodes?.length ? "none" : "block" }} />
        {loading && <ChartLoading height={560} />}
        {!loading && !graph?.nodes?.length && <div className="empty">No connected tags in this timeframe</div>}
      </div>
    </section>
  );
}

/* ── Forgotten Favorites sparkline (pure SVG, no ECharts) ── */
// Silent years are padded in as zero bars through the window's end, so the gap shows.
function FfSparkline({ sparkline, peakYear, recentStart, recentEnd }) {
  if (!sparkline || !sparkline.length) return null;
  const byYear = new Map(sparkline);
  const first = sparkline[0][0];
  const last = Math.max(recentEnd || 0, sparkline[sparkline.length - 1][0]);
  const series = [];
  for (let y = first; y <= last; y++) series.push([y, byYear.get(y) || 0]);
  const W = 120, H = 38, GAP = 2;
  const n = series.length;
  const bw = Math.max(3, Math.min(12, Math.floor((W - GAP * (n - 1)) / n))); // capped: a short history would draw slabs
  const totalW = n * bw + (n - 1) * GAP;
  const max = Math.max(...series.map(([, v]) => v), 1);

  return (
    <svg width={totalW} height={H} role="img" aria-label={`Plays per year${peakYear ? ", peak " + peakYear : ""}`} style={{ display: "block", overflow: "visible" }}>
      {series.map(([yr, plays], i) => {
        const bh = plays ? Math.max(3, (plays / max) * (H - 4)) : 1.5;
        const x = i * (bw + GAP);
        const isPeak  = yr === peakYear;
        const isRecent = yr >= recentStart;
        const fill    = isPeak ? "var(--accent)" : isRecent || !plays ? "var(--faint-line)" : "var(--muted-s)";
        const opacity = (isRecent || !plays) && !isPeak ? 0.5 : 1;
        return (
          <g key={yr}>
            <title>{`${yr}: ${plays} play${plays === 1 ? "" : "s"}`}</title>
            <rect x={x} y={H - bh} width={bw} height={bh} fill={fill} rx={1.5} opacity={opacity} />
            {isPeak && (
              <rect x={x} y={H - bh - 4} width={bw} height={3}
                fill="var(--accent)" rx={1}
                style={{ filter: "blur(2px)", opacity: 0.65 }} />
            )}
          </g>
        );
      })}
    </svg>
  );
}

/* ── Forgotten Favorites page ── */
const FF_TOP = 100;
const FF_PEAK_OPTS = [3, 5, 10, 20];   // server accepts 1..100
const FF_WINDOW_OPTS = [1, 2, 3, 5];   // server accepts 1..5
const FF_MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ffDay = (iso) => `${+iso.slice(8, 10)} ${FF_MON[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
function ffSilence(days) {
  if (days < 45) return `${days} day${days === 1 ? "" : "s"}`;
  if (days < 365) return `${Math.round(days / 30.44)} mo`;
  return `${(days / 365.25).toFixed(1).replace(/\.0$/, "")} yr`;
}
const ffSpan = (a, b) => (a === b ? String(b) : `${a}–${b}`);

function ForgottenFavoritesPage({ active, refreshVersion = 0, onOpen }) {
  const [minPeak, setMinPeak] = useState(5);
  const [recentYears, setRecentYears] = useState(2);
  const [items, setItems] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [shown, setShown] = useState(25);
  // Don't key this on refreshVersion alone: a threshold change must refetch too.
  const loadedKey = useRef(null);

  useEffect(() => {
    if (!active) return;
    const key = `${refreshVersion}|${minPeak}|${recentYears}`;
    if (loadedKey.current === key) return;  // already loaded for this version + thresholds
    loadedKey.current = key;                // claim up-front to avoid double-fetch
    setLoading(true);
    setError(null);
    setShown(25);
    fetch(`/api/forgotten-favorites?top=${FF_TOP}&min_peak=${minPeak}&recent_years=${recentYears}`)
      .then((r) => r.ok ? r.json() : Promise.reject(r.statusText))
      .then((d) => { if (loadedKey.current !== key) return; setItems(d); setLoading(false); })
      .catch((e) => { if (loadedKey.current !== key) return; loadedKey.current = null; setError(String(e)); setLoading(false); });
  }, [active, refreshVersion, minPeak, recentYears]);

  if (!active) return null;

  const head    = items && items.length ? items[0] : null;
  const window_ = head ? ffSpan(head.recent_start, head.recent_end)
                       : `the last ${recentYears === 1 ? "calendar year" : recentYears + " calendar years"} of your data`;
  const asOf    = head && head.as_of ? ffDay(head.as_of) : null;
  const meta    = !items || loading ? "biggest drop first"
                : items.length >= FF_TOP ? `biggest drop first · top ${FF_TOP}`
                : `biggest drop first · ${items.length}`;
  const visible = (items || []).slice(0, shown);

  let body;
  if (loading) body = <ChartLoading height={400} />;
  else if (error) body = <div className="empty"><div className="big">Could not load</div><div>{error}</div></div>;
  else if (!items) body = null;
  else if (!items.length) body = (
    <div className="empty">
      <div className="big">Nothing at these settings</div>
      <div>Lower the peak or shorten the window.</div>
    </div>
  );
  else body = (
    <>
      <div className="ff-list">
        {visible.map((item, i) => {
          const win = ffSpan(item.recent_start, item.recent_end);
          return (
            <div className={"ff-row" + (onOpen && item.id ? " clickable" : "")} key={item.artist + "|" + item.track}
                 {...(onOpen && item.id ? pressable(() => onOpen({ kind: "track", id: item.id, title: item.track, artist: item.artist,
                   artwork: item.artwork_url, recent: { start: item.recent_start, end: item.recent_end } }), { label: "Open history for " + item.track }) : {})}>
              <span className="ff-rank num">{i + 1}</span>
              <AlbumArt album={item.track} src={item.artwork_url || artSrc(item.artist, item.track)} size={42} />
              <div className="ff-info">
                <div className="ff-track">{item.track}</div>
                <div className="ff-artist">{item.artist}</div>
                <div className="ff-tags">
                  {item.silence_days != null && (
                    <span className="ff-badge ff-badge-muted" title={item.last_played ? "Last played " + ffDay(item.last_played) : undefined}>
                      {ffSilence(item.silence_days)} ago
                    </span>
                  )}
                  {item.genres.slice(0, 1).map((g) => <span className="ff-tag" key={g}>{g}</span>)}
                  {item.moods.slice(0, 1).map((m) => <span className="ff-tag ff-tag-mood" key={m} style={{ "--mood": moodColor(m) }}>{m}</span>)}
                </div>
              </div>
              <div className="ff-spark-wrap">
                <FfSparkline sparkline={item.sparkline} peakYear={item.peak_year}
                  recentStart={item.recent_start} recentEnd={item.recent_end} />
              </div>
              {/* Then -> now is the fade itself; rows sort by their ratio. */}
              <div className="ff-drop" title={`${item.peak_plays} plays in ${item.peak_year}, ${item.recent_plays} in ${win}`}>
                <span className="ff-drop-nums num">
                  <span className="ff-then">{item.peak_plays}</span>
                  <span className="ff-arrow" aria-label="down to">→</span>
                  <span className="ff-now">{item.recent_plays}</span>
                </span>
                <span className="ff-drop-lab num"><span>{item.peak_year}</span><span>now</span></span>
              </div>
            </div>
          );
        })}
      </div>
      {items.length > shown && (
        <div className="tablefoot">
          <span>Showing {shown} of {items.length}</span>
          <button className="linkbtn" onClick={() => setShown((s) => s + 25)}>Show more ↓</button>
        </div>
      )}
      {items.length < 10 && (
        <div className="tablefoot">
          <span>Lower the peak or shorten the window to see more.</span>
        </div>
      )}
    </>
  );

  return (
    <div>
      <div className="page-intro">
        <h2 className="page-title">Forgotten favorites</h2>
        <p className="page-lede">Tracks you played a lot once and rarely play now.</p>
      </div>
      <section className="block">
        <div className="card">
          <div className="card-head">
            <h3 className="card-title">Faded from rotation</h3>
            <div className="card-tools">
              <label className="fb-sort af-pick">
                <span className="af-pick-label">Peak ≥</span>
                <select value={minPeak} onChange={(e) => setMinPeak(+e.target.value)} aria-label="Minimum plays in the peak year">
                  {FF_PEAK_OPTS.map((n) => <option key={n} value={n}>{n} plays</option>)}
                </select>
              </label>
              <label className="fb-sort af-pick">
                <span className="af-pick-label">Window</span>
                <select value={recentYears} onChange={(e) => setRecentYears(+e.target.value)} aria-label="Recent window in calendar years">
                  {FF_WINDOW_OPTS.map((n) => <option key={n} value={n}>{n === 1 ? "1 year" : `${n} years`}</option>)}
                </select>
              </label>
              <span className="card-meta">{meta}</span>
            </div>
          </div>
          <div className="ff-key" title={`Now = ${window_}${asOf ? `, through ${asOf}` : ""}`}>
            <span><i className="ff-key-peak" />peak year</span>
            <span><i className="ff-key-now" />now ({recentYears === 1 ? "last year" : `last ${recentYears} years`})</span>
          </div>
          {body}
        </div>
      </section>
    </div>
  );
}

/* ── Discover page ── */
function DiscoverPage({ active, refreshVersion = 0, win = "" }) {
  const [response, setResponse] = useState(null);
  const key = `${refreshVersion}|${win}`;
  const current = response?.key === key ? response : null;

  useEffect(() => {
    if (!active || current) return;
    let stale = false;
    fetch(`/api/discover?top=30${winQ(win)}`)
      .then((r) => r.ok ? r.json() : null)
      .then((data) => { if (!stale) setResponse({ key, data }); })
      .catch(() => { if (!stale) setResponse({ key, data: null }); });
    return () => { stale = true; };
  }, [active, current, key, win]);

  if (!active) return null;

  const data = current?.data;
  const noKey = data?.error === "no_key";
  return (
    <div>
      <div className="page-intro">
        <h2 className="page-title">Discover</h2>
      </div>
      <section className="block grid g-2 discover-grid" aria-busy={!current}>
        {[["artists", "Artists"], ["tracks", "Tracks"]].map(([type, label]) => {
          const items = data?.[type] || [];
          return (
            <div className="card" key={type}>
              <div className="card-head"><h3 className="card-title">{label}</h3></div>
              {!current ? <ChartLoading height={200} /> : !data ? (
                <div className="empty">Could not load</div>
              ) : noKey || !items.length ? (
                <div className="empty" title={noKey ? "Last.fm API key missing" : undefined}>None</div>
              ) : (
                <ol className="discover-list" role="list">
                  {items.map((item, i) => {
                    const name = item.track || item.artist;
                    const because = item.because.join(", ");
                    return (
                      <li key={JSON.stringify([item.artist, item.track])}>
                        <a className="discover-row" href={item.url} target="_blank" rel="noopener">
                          <span className="album-rank num" aria-hidden="true">{i + 1}</span>
                          <AlbumArt album={name} src={artSrc(item.artist, item.track)} size={36} />
                          <div className="album-meta">
                            <div className="album-name" title={name}>{name}</div>
                            {item.track && <div className="album-artist" title={item.artist}>{item.artist}</div>}
                            <div className="discover-score" title="Similarity score" role="meter" aria-label="Similarity score"
                                 aria-valuemin={0} aria-valuemax={100} aria-valuenow={item.score}>
                              <span style={{ width: `${item.score}%` }} />
                            </div>
                            {because && <div className="album-artist" title={because}>← {because}</div>}
                          </div>
                          <span className="discover-external" aria-hidden="true">↗</span>
                        </a>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          );
        })}
      </section>
    </div>
  );
}

/* ── Mainstream ── */
const MAINSTREAM_BANDS = [
  ["deep", "Deep cuts", "<10k"],
  ["niche", "Niche", "10k–100k"],
  ["known", "Known", "100k–1M"],
  ["hit", "Hits", "1M+"],
];
const compactCount = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

function formatCompactCount(count) {
  return compactCount.format(count).replace(/K$/, "k");
}

function MainstreamYears({ years }) {
  const ref = useRef(null);
  const chart = useEChart(ref);
  useEffect(() => {
    if (!chart.current) return;
    const c = themeVars();
    chart.current.setOption({
      backgroundColor: "transparent",
      tooltip: { trigger: "axis", backgroundColor: c.panel, borderColor: c.line,
        textStyle: { color: c.text }, valueFormatter: (score) => `${score}/100` },
      grid: { top: 12, bottom: 24, left: 36, right: 22 },
      xAxis: { type: "category", data: years.map((row) => row.year), boundaryGap: false,
        axisLine: { lineStyle: { color: c.line } }, axisTick: { show: false },
        axisLabel: { color: c.muted, hideOverlap: true } },
      yAxis: { type: "value", min: 0, max: 100, interval: 25, axisLabel: { color: c.muted },
        splitLine: { lineStyle: { color: c.line, type: "dashed" } } },
      series: [{ name: "Score", type: "line", data: years.map((row) => row.score), symbol: "circle",
        symbolSize: 6, itemStyle: { color: c.accent }, lineStyle: { width: 2 } }],
    }, true);
  }, [years, chart.current]);
  return (
    <section className="block card">
      <div className="card-head"><h3 className="card-title">By year</h3></div>
      <div ref={ref} className="mainstream-chart" role="img" aria-label="Mainstream score by year, from 0 to 100" />
    </section>
  );
}

function MainstreamTracks({ title, tracks, onOpen }) {
  return (
    <section className="card">
      <div className="card-head"><h3 className="card-title">{title}</h3></div>
      {tracks.length ? (
        <>
          <div className="mainstream-track-grid mainstream-track-labels" aria-hidden="true">
            <span>Plays</span><span title="Global Last.fm listeners">Listeners</span>
          </div>
          <ol className="mainstream-tracks" role="list">
            {tracks.map(({ id, track, artist, album, artwork_url: artwork, plays, listeners }, i) => (
              <li key={id}>
                <button type="button" className="mainstream-track-grid mainstream-track"
                        disabled={!onOpen} onClick={() => onOpen({ kind: "track", id, title: track, artist, album, artwork })}
                        aria-label={`Open history for ${track} by ${artist}, ${plays} plays, ${listeners.toLocaleString()} global listeners`}>
                  <span className="album-rank num" aria-hidden="true">{i + 1}</span>
                  <AlbumArt album={album || track} src={artwork || artSrc(artist, track)} size={36} />
                  <span className="album-meta">
                    <span className="album-name" title={track}>{track}</span>
                    <span className="album-artist" title={artist}>{artist}</span>
                  </span>
                  <span className="mainstream-plays num">{plays.toLocaleString()}</span>
                  <span className="mainstream-listeners num" title={`${listeners.toLocaleString()} global Last.fm listeners`}>
                    {formatCompactCount(listeners)}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </>
      ) : <div className="empty">None</div>}
    </section>
  );
}

function MainstreamPage({ active, refreshVersion = 0, win = "", onOpen }) {
  const [result, setResult] = useState(null);
  const key = `${refreshVersion}|${win}`;
  useEffect(() => {
    if (!active) return;
    let stale = false;
    fetch(`/api/mainstream?top=15${winQ(win)}`)
      .then((r) => r.ok ? r.json() : Promise.reject(r.statusText))
      .then((data) => { if (!stale) setResult({ key, data }); })
      .catch(() => { if (!stale) setResult({ key, error: true }); });
    return () => { stale = true; };
  }, [active, key, win]);

  if (!active) return null;
  const current = result?.key === key ? result : null;
  const data = current?.data;
  const bandsByKey = new Map(data?.bands.map((band) => [band.key, band]));
  const bands = MAINSTREAM_BANDS.map(([key, label, range]) => ({ ...bandsByKey.get(key), key, label, range }));
  return (
    <div className="mainstream-page">
      <div className="page-intro"><h2 className="page-title">Mainstream</h2></div>
      <section className="block card">
        <div className="card-head">
          <h3 className="card-title" title="Play-weighted median of log₁₀ global Last.fm listeners. 1k listeners = 0, about 3.2M = 100.">Score</h3>
        </div>
        {!current ? <ChartLoading height={130} /> : current.error ? <div className="empty" role="alert">Could not load</div>
          : data.score == null ? <div className="empty">None</div> : (
            <>
              <div className="mainstream-score num">{data.score}<span>/100</span></div>
              <div className="mainstream-scale" aria-hidden="true">
                <span style={{ "--score": `${data.score}%` }} />
              </div>
              <div className="mainstream-scale-labels"><span>niche</span><span>mainstream</span></div>
              {data.median_listeners != null && (
                <div className="mainstream-median" title={`${data.median_listeners.toLocaleString()} global Last.fm listeners for the median play`}>
                  {formatCompactCount(data.median_listeners)} listeners, median play
                </div>
              )}
            </>
          )}
      </section>
      {data?.score != null && (
        <>
          <section className="block card">
            <div className="card-head">
              <h3 className="card-title" title={`Share of plays with a Last.fm listener count (${data.covered.toLocaleString()} of ${data.plays.toLocaleString()} plays).`}>Listener bands</h3>
            </div>
            <div className="mainstream-bands" aria-hidden="true">
              {bands.map(({ key, pct }) => (
                <span key={key} className={`mainstream-band-${key}`} style={{ flexGrow: pct }} />
              ))}
            </div>
            <ul className="mainstream-legend" role="list">
              {bands.map(({ key, label, range, plays, pct }) => (
                <li key={key} className={`mainstream-band-${key}`} title={`${plays.toLocaleString()} plays`}>
                  <i aria-hidden="true" />
                  <span>{label} <span className="mainstream-range">{range}</span></span>
                  <strong className="num">{pct}%</strong>
                </li>
              ))}
            </ul>
          </section>
          {data.by_year.length >= 2 && <MainstreamYears years={data.by_year} />}
          <div className="grid g-2 mainstream-lists">
            <MainstreamTracks title="Deep cuts" tracks={data.deep_cuts} onOpen={onOpen} />
            <MainstreamTracks title="Hits" tracks={data.hits} onOpen={onOpen} />
          </div>
        </>
      )}
    </div>
  );
}

Object.assign(window, {
  TrajectoryPage, ListeningMap,
  AudioFeaturesChart, SaturationChart, TagConstellation, AlbumsPage,
  ForgottenFavoritesPage, MainstreamPage, DiscoverPage,
});

/* ── Seasonal: one tab per season, each a full page of that season's habits (#144) ── */
const SEASON_TABS = [["winter", "Winter"], ["spring", "Spring"], ["summer", "Summer"], ["fall", "Fall"]];
const __seasonalCache = { ver: -1, data: {} };

function _seasonFromHash() {
  const [page, sub] = (location.hash || "").split("/");
  if (page !== "#seasonal") return null;
  return SEASON_TABS.some(([k]) => k === sub) ? sub : null;
}

function defaultSeason() {
  const date = ANCHOR.date instanceof Date ? ANCHOR.date : new Date();
  return SEASON_BY_MONTH[date.getUTCMonth() + 1];
}
function _pctDiff(a, b) {
  if (!b) return null;
  const d = Math.round((a / b - 1) * 100);
  return d === 0 ? "same as the rest of the year" : `${d > 0 ? "+" : ""}${d}% vs your average`;
}

/* Fade-and-rise for a section the first time it scrolls into view. Without an
   IntersectionObserver (tests, old browsers) or under reduced motion it starts visible. */
function useReveal() {
  const ref = useRef(null);
  const [shown, setShown] = useState(() => typeof IntersectionObserver === "undefined" || prefersReducedMotion());
  useEffect(() => {
    if (shown || !ref.current) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setShown(true); io.disconnect(); }
    }, { rootMargin: "0px 0px -8% 0px" });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [shown]);
  return [ref, shown];
}

function Reveal({ className = "", children, as: Tag = "section" }) {
  const [ref, shown] = useReveal();
  return <Tag ref={ref} className={"reveal " + className + (shown ? " in" : "")}>{children}</Tag>;
}

/* Counts up to `value` over ~0.9 s whenever it changes, from wherever it was. */
function useCountUp(value) {
  const [n, setN] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    if (prefersReducedMotion() || typeof requestAnimationFrame !== "function") { setN(value); from.current = value; return; }
    const start = from.current, t0 = Date.now(), dur = 900;
    let id;
    const tick = () => {
      const t = Math.min(1, (Date.now() - t0) / dur);
      const v = start + (value - start) * (1 - Math.pow(1 - t, 3));
      setN(v);
      from.current = v;
      if (t < 1) id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [value]);
  return n;
}

function SeasonStat({ value, digits = 0, suffix = "", label, note }) {
  const n = useCountUp(value);
  return (
    <div className="sstat">
      <span className="sstat-val num">{n.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })}{suffix}</span>
      <span className="sstat-label">{label}</span>
      {note && <span className="sstat-note">{note}</span>}
    </div>
  );
}

const seasonYearLabel = (season, y) => (season === "winter" ? `${y - 1}–${String(y).slice(2)}` : String(y));

/* Mood fingerprint: every mood's share of the season against the rest of the year. The axes keep
   one order for all four seasons (moodWheelOrder), so switching tabs morphs the shape in place. */
function MoodRadar({ data, color, active }) {
  const ref = useRef(null);
  const chart = useEChart(ref);
  useEffect(() => {
    if (!active || !chart.current) return;
    const profile = data.mood_profile || [];
    if (!profile.length) { chart.current.clear(); return; }
    const c = themeVars();
    const by = new Map(profile.map((m) => [m.mood, m]));
    const names = moodWheelOrder(profile.map((m) => m.mood));
    const lifted = new Set(moodLifts(profile, 0.04).filter((m) => m.lift >= 1.08).map((m) => m.mood));
    // Square-root radius: one dominant mood would otherwise flatten every other spoke to the centre.
    const r = (v) => Math.sqrt(v);
    const max = r(Math.max(...profile.map((m) => Math.max(m.share, m.rest_share)))) * 1.08;
    chart.current.resize();
    chart.current.setOption({
      backgroundColor: "transparent",
      animation: !prefersReducedMotion(), animationDurationUpdate: 800, animationEasingUpdate: "cubicInOut",
      tooltip: {
        trigger: "item", backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.text, fontSize: 12 },
        formatter: () => names.map((n) => {
          const m = by.get(n);
          const lift = m.rest_share ? m.share / m.rest_share : null;
          return `${escapeHtml(n)} <b>${Math.round(m.share * 100)}%</b> <span style="opacity:.6">vs ${Math.round(m.rest_share * 100)}%${lift ? ` · ×${lift.toFixed(2)}` : ""}</span>`;
        }).join("<br/>"),
      },
      radar: {
        indicator: names.map((n) => ({ name: n, max })),
        radius: "68%", center: ["50%", "53%"], splitNumber: 4,
        axisName: {
          color: c.muted, fontSize: 11,
          formatter: (n) => (lifted.has(n) ? `{hi|${n}}` : n),
          rich: { hi: { color, fontWeight: 700, fontSize: 12 } },
        },
        splitLine: { lineStyle: { color: c.line } },
        splitArea: { areaStyle: { color: ["transparent"] } },
        axisLine: { lineStyle: { color: c.line } },
      },
      series: [{
        id: "moods", type: "radar", symbol: "none",
        data: [
          { name: "Rest of the year", value: names.map((n) => r(by.get(n).rest_share)),
            lineStyle: { color: c.muted, width: 1.2, type: "dashed" }, areaStyle: { opacity: 0 } },
          { name: "This season", value: names.map((n) => r(by.get(n).share)),
            lineStyle: { color, width: 2.4 }, areaStyle: { color, opacity: 0.22 } },
        ],
      }],
    });
  }, [active, data, color, chart.current]);
  return <div ref={ref} className="season-radar" role="img" aria-label="Share of each mood this season against the rest of the year" />;
}

const COMPASS_SEASONS = ["winter", "spring", "summer", "fall"];

/* Every season on one energy × valence plane; a ring marks the open tab and glides between them. */
function MoodCompass({ data, season, active }) {
  const ref = useRef(null);
  const chart = useEChart(ref);
  useEffect(() => {
    if (!active || !chart.current) return;
    const comp = data.compass || {};
    const pts = COMPASS_SEASONS.filter((k) => comp[k] && comp[k].energy != null && comp[k].valence != null);
    if (!pts.length) { chart.current.clear(); return; }
    const c = themeVars();
    const css = getComputedStyle(document.documentElement);
    const colorOf = (k) => css.getPropertyValue(`--season-${k}`).trim() || c.accent;
    const xR = compassRange(pts.map((k) => comp[k].energy), 0.03);
    const yR = compassRange(pts.map((k) => comp[k].valence), 0.03);
    const here = comp[season];
    const label = (k) => SEASON_TABS.find(([s]) => s === k)[1];
    const axis = (name, range) => ({
      type: "value", min: range[0], max: range[1], name, nameLocation: "middle", nameGap: name.startsWith("valence") ? 40 : 26,
      nameTextStyle: { color: c.muted, fontSize: 10.5 },
      axisLabel: { color: c.muted, fontSize: 9.5, formatter: (v) => v.toFixed(2) },
      axisLine: { lineStyle: { color: c.line } }, splitLine: { lineStyle: { color: c.line, type: "dashed", opacity: 0.6 } },
    });
    chart.current.resize();
    chart.current.setOption({
      backgroundColor: "transparent",
      animation: !prefersReducedMotion(), animationDurationUpdate: 800, animationEasingUpdate: "cubicInOut",
      tooltip: {
        trigger: "item", backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.text, fontSize: 12 },
        formatter: (p) => p.data && p.data.k
          ? `<b>${label(p.data.k)}</b><br/>energy ${comp[p.data.k].energy.toFixed(3)}<br/>valence ${comp[p.data.k].valence.toFixed(3)}<br/>${comp[p.data.k].plays.toLocaleString()} plays`
          : "",
      },
      grid: { top: 26, right: 20, bottom: 42, left: 58 },
      xAxis: axis("energy  →  more driving", xR),
      yAxis: axis("valence  →  brighter", yR),
      series: [
        {
          id: "ring", type: "scatter", silent: true, z: 1,
          data: here && here.energy != null ? [[here.energy, here.valence]] : [],
          symbolSize: 46, itemStyle: { color: "transparent", borderColor: colorOf(season), borderWidth: 2, opacity: 0.9 },
        },
        {
          id: "seasons", type: "scatter", z: 2,
          data: pts.map((k) => ({
            k, value: [comp[k].energy, comp[k].valence],
            symbolSize: k === season ? 22 : 11,
            itemStyle: { color: colorOf(k), opacity: k === season ? 1 : 0.55,
              shadowBlur: k === season ? 18 : 0, shadowColor: colorOf(k) },
            // Seasons can sit a few thousandths apart, so only the open one is labelled on the plot.
            label: { show: k === season, formatter: label(k), position: "top", distance: 12, color: c.text, fontSize: 12.5, fontWeight: 700 },
          })),
        },
      ],
    });
  }, [active, data, season, chart.current]);
  return (
    <>
      <div ref={ref} className="season-compass" role="img" aria-label="Each season's mean energy and valence" />
      <div className="compass-key" aria-hidden="true">
        {COMPASS_SEASONS.map((k) => (
          <span key={k} className={"season-" + k + (k === season ? " on" : "")}><i />{SEASON_TABS.find(([s]) => s === k)[1]}</span>
        ))}
      </div>
    </>
  );
}

function SeasonHero({ data, season, name, color, active }) {
  const head = seasonHeadline(data, name);
  const vs = _pctDiff(data.plays_per_day, data.baseline_plays_per_day);
  return (
    <section className="block card season-hero-card">
      <div className="season-hero-text" key={season}>
        <span className="season-kicker">How {name.toLowerCase()} sounds</span>
        <h2 className="season-headline">{head.title}</h2>
        {head.vibe && <p className="season-vibe">{head.vibe[0].toUpperCase() + head.vibe.slice(1)}.</p>}
      </div>
      {head.known && <div className="season-hero-charts">
        <div>
          <div className="season-sub">Mood fingerprint <span className="season-key"><i className="k-season" />{name} <i className="k-rest" />rest of year</span></div>
          <MoodRadar data={data} color={color} active={active} />
        </div>
        <div>
          <div className="season-sub">Mood compass</div>
          <MoodCompass data={data} season={season} active={active} />
        </div>
      </div>}
      <div className="sstats">
        <SeasonStat value={Math.round(data.share * 100)} suffix="%" label="of your listening" note={`${data.total.toLocaleString()} plays`} />
        <SeasonStat value={data.plays_per_day} digits={1} label="plays a day" note={vs} />
        <SeasonStat value={data.artists} label="artists" note="played this season" />
        <SeasonStat value={data.discoveries} label="discoveries" note="tracks first heard now" />
      </div>
    </section>
  );
}

/* Season share as a ring around the cover: the part of an artist's plays that land in this season. */
function OnlyHere({ data, season, name, onOpen }) {
  const rows = data.only_here || [];
  const genres = ((data.defining && data.defining.genres) || []).filter((d) => d.lift >= SEASON_MIN_LIFT);
  return (
    <Reveal className="block">
      <div className="card">
        <div className="card-head norule"><h3 className="card-title">Only in {name.toLowerCase()}</h3><span className="card-meta">70%+ of their plays</span></div>
        {rows.length ? (
          <div className="only-grid">
            {rows.map((a, i) => {
              const src = a.artwork_url || artSrc(a.name, a.top_track && a.top_track.track);
              return (
                <div className="only-card" key={season + a.name} style={{ "--i": i, "--pct": a.season_share * 100 }}>
                  <div className="only-art">
                    <svg viewBox="0 0 64 64" aria-hidden="true">
                      <circle cx="32" cy="32" r="29" className="only-track" />
                      <circle cx="32" cy="32" r="29" className="only-arc" pathLength="100" />
                    </svg>
                    <AlbumArt album={a.name} src={src} size={46} />
                  </div>
                  <div className="only-meta">
                    <div className="only-name">{a.name}</div>
                    <div className="only-sub"><b>{Math.round(a.season_share * 100)}%</b> in {name.toLowerCase()} · {a.plays} plays</div>
                    {a.top_track && <div className="only-track-name">{a.top_track.track}</div>}
                  </div>
                </div>
              );
            })}
          </div>
        ) : <div className="dr-empty">No artist lives only in {name.toLowerCase()}: what you play here, you play all year.</div>}
        {genres.length > 0 && (
          <div className="only-genres">
            <span className="season-sub">Leans {name.toLowerCase()}</span>
            <div className="season-chips">
              {genres.map((d) => <span className="tagchip" key={d.name} title={`${d.plays} plays this season`}>{d.name}<span className="tc-n num">×{d.lift.toFixed(1)}</span></span>)}
            </div>
          </div>
        )}
      </div>
    </Reveal>
  );
}

/* A 24-hour clock (midnight at the top) and the week, each against the year-round shape. */
function SeasonRhythm({ data, name, color, active }) {
  const cRef = useRef(null), dRef = useRef(null);
  const clock = useEChart(cRef), week = useEChart(dRef);
  useEffect(() => {
    if (!active) return;
    const c = themeVars();
    const tip = { backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.text } };
    const round = (v) => Math.round(v * 10) / 10;
    const hours = data.hours || [], base = (data.baseline_hours || []).map(round);
    if (clock.current) {
      clock.current.resize();
      clock.current.setOption({
        backgroundColor: "transparent",
        animation: !prefersReducedMotion(), animationDurationUpdate: 700, animationEasingUpdate: "cubicInOut",
        tooltip: { ...tip, trigger: "axis", axisPointer: { type: "shadow" } },
        polar: { radius: ["14%", "80%"] },
        angleAxis: {
          type: "category", data: Array.from({ length: 24 }, (_, h) => `${h}:00`), startAngle: 90 + 7.5,
          axisLine: { lineStyle: { color: c.line } }, axisTick: { show: false },
          axisLabel: { color: c.muted, fontSize: 10, interval: 2, formatter: (v) => v.replace(":00", "h") },
          splitLine: { show: true, lineStyle: { color: c.line, opacity: 0.4 } },
        },
        radiusAxis: { axisLine: { show: false }, axisLabel: { show: false }, axisTick: { show: false }, splitLine: { lineStyle: { color: c.line, type: "dashed", opacity: 0.5 } } },
        series: [
          { id: "season", name: name, type: "bar", coordinateSystem: "polar", data: hours, barCategoryGap: "18%",
            itemStyle: { color, borderRadius: 3 }, animationDelay: (i) => i * 25 },
          { id: "base", name: "Year-round", type: "line", coordinateSystem: "polar", data: base,
            symbol: "none", smooth: 0.3, lineStyle: { color: c.text2, width: 1.3, type: "dashed", opacity: 0.8 } },
        ],
      });
    }
    if (week.current) {
      week.current.resize();
      week.current.setOption({
        backgroundColor: "transparent",
        animation: !prefersReducedMotion(), animationDurationUpdate: 700, animationEasingUpdate: "cubicInOut",
        tooltip: { ...tip, trigger: "axis" },
        grid: { top: 14, bottom: 24, left: 38, right: 8 },
        xAxis: { type: "category", data: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], axisLine: { lineStyle: { color: c.line } }, axisTick: { show: false }, axisLabel: { color: c.muted, fontSize: 10 } },
        yAxis: { type: "value", axisLabel: { color: c.muted, fontSize: 10 }, splitLine: { lineStyle: { color: c.line, type: "dashed" } } },
        series: [
          { id: "season", name, type: "bar", data: data.dow || [], barWidth: "52%", itemStyle: { color, borderRadius: [4, 4, 0, 0] }, animationDelay: (i) => i * 60 },
          { id: "base", name: "Year-round", type: "line", data: (data.baseline_dow || []).map(round), symbol: "circle", symbolSize: 5,
            lineStyle: { color: c.text2, width: 1.3, type: "dashed" }, itemStyle: { color: c.text2 } },
        ],
      });
    }
  }, [active, data, color, name, clock.current, week.current]);
  const peak = (data.hours || []).reduce((best, v, h, a) => (v > a[best] ? h : best), 0);
  return (
    <Reveal className="block">
      <div className="grid g-2">
        <div className="card">
          <div className="card-head norule"><h3 className="card-title">When {name.toLowerCase()} plays</h3><span className="card-meta">busiest at {hourLabel(peak)}</span></div>
          <div ref={cRef} className="season-clock" role="img" aria-label="Plays by hour on a 24-hour clock, this season against year-round" />
        </div>
        <div className="card">
          <div className="card-head norule"><h3 className="card-title">Through the week</h3><span className="card-meta">bars {name.toLowerCase()} · dashes year-round</span></div>
          <div ref={dRef} className="season-chart" role="img" aria-label="Plays by weekday, this season against year-round" />
        </div>
      </div>
    </Reveal>
  );
}

const SEASON_TOP = 10;

function SeasonTops({ data, season, onOpen }) {
  const tracks = (data.top_tracks || []).slice(0, SEASON_TOP);
  const albums = (data.top_albums || []).slice(0, SEASON_TOP);
  const tmax = tracks[0]?.plays || 1, amax = albums[0]?.plays || 1;
  const openTrack = (t) => onOpen && t.id && onOpen({ kind: "track", id: t.id, title: t.track, artist: t.artist });
  const row = (key, i, art, title, sub, plays, max, open, label) => (
    <div className={"trk srow" + (open ? " clickable" : "")} key={season + key} style={{ "--i": i, "--w": (plays / max) * 100 + "%" }}
         {...(open ? pressable(open, { label }) : {})}>
      <span className="trk-rank num">{i + 1}</span>
      {art}
      <div className="srow-meta"><div className="trk-name">{title}</div><div className="trk-artist">{sub}</div></div>
      <div className="trk-plays"><div className="mini"><span /></div><span className="pc num">{plays}</span></div>
    </div>
  );
  return (
    <Reveal className="block">
      <div className={"grid" + (albums.length ? " g-2" : "")}>
        <div className="card">
          <div className="card-head norule"><h3 className="card-title">Most played tracks</h3><span className="card-meta">top {tracks.length}</span></div>
          <div className="tracklist">
            {tracks.map((t, i) => row(t.id || t.artist + t.track, i,
              <AlbumArt album={t.track} src={t.artwork_url || artSrc(t.artist, t.track)} size={34} />,
              t.track, t.artist, t.plays, tmax, onOpen && t.id ? () => openTrack(t) : null, "Open history for " + t.track))}
          </div>
        </div>
        {albums.length > 0 && (
          <div className="card">
            <div className="card-head norule"><h3 className="card-title">Most played albums</h3><span className="card-meta">top {albums.length}</span></div>
            <div className="tracklist">
              {albums.map((a, i) => row(a.id || albumId(a.artist, a.album), i,
                <AlbumArt album={a.album} src={a.artwork_url} size={34} />,
                a.album, a.artist, a.plays, amax,
                onOpen && a.id ? () => onOpen({ kind: "album", id: a.id, title: a.album, artist: a.artist, artwork: a.artwork_url }) : null,
                "Open history for " + a.album))}
            </div>
          </div>
        )}
      </div>
    </Reveal>
  );
}

/* Staples as a streak grid: one row per track, one column per season-year, a dot sized by that
   year's plays. Read across a row to see a song come back. */
function SeasonStaples({ data, season, name, onOpen }) {
  const staples = data.staples || [];
  const cols = data.season_years && data.season_years.length
    ? data.season_years
    : [...new Set(staples.flatMap((t) => t.years || []))].sort((a, b) => a - b);
  const max = Math.max(1, ...staples.flatMap((t) => Object.values(t.by_year || {})));
  const open = (t) => onOpen && t.id && onOpen({ kind: "track", id: t.id, title: t.track, artist: t.artist });
  return (
    <Reveal className="block">
      <div className="card">
        <div className="card-head norule"><h3 className="card-title">{name} staples</h3><span className="card-meta">back in 3+ {name.toLowerCase()}s</span></div>
        {staples.length ? (
          <div className="streak" style={{ "--cols": cols.length }}>
            <div className="streak-row streak-head" aria-hidden="true">
              <span />
              {cols.map((y) => <span key={y} className="streak-year">{seasonYearLabel(season, y)}</span>)}
              <span />
            </div>
            {staples.map((t, r) => {
              const by = t.by_year || {};
              const has = new Set(t.years || []);
              const plays = (y) => by[y] ?? by[String(y)] ?? (has.has(y) ? 1 : 0);
              // The dots are visual; this is the same data as text for screen readers and the row's name.
              const spoken = cols.filter((y) => plays(y)).map((y) => `${seasonYearLabel(season, y)}: ${plays(y)} plays`).join(", ");
              return (
                <div className={"streak-row" + (onOpen && t.id ? " clickable" : "")} key={season + (t.id || t.artist + t.track)}
                     {...(onOpen && t.id ? pressable(() => open(t), { label: `Open history for ${t.track}. ${spoken}` }) : {})}>
                  <div className="streak-meta"><div className="trk-name">{t.track}</div><div className="trk-artist">{t.artist}</div><span className="sr-only">{spoken}</span></div>
                  {cols.map((y, ci) => {
                    const n = plays(y);
                    const size = n ? 8 + 14 * Math.sqrt(n / max) : 5;
                    return (
                      <span key={y} className={"streak-cell" + (n ? " on" : "")} aria-hidden="true" title={n ? `${seasonYearLabel(season, y)}: ${n} plays` : undefined}>
                        <i style={{ width: size, height: size, "--d": (r * 40 + ci * 70) + "ms" }} />
                      </span>
                    );
                  })}
                  <span className="streak-n num">{(t.years || []).length}×</span>
                </div>
              );
            })}
          </div>
        ) : <div className="dr-empty">Nothing you've come back to in three different {name.toLowerCase()}s yet.</div>}
      </div>
    </Reveal>
  );
}

function SeasonYears({ years, color, active }) {
  const ref = useRef(null);
  const chart = useEChart(ref);
  useEffect(() => {
    if (!active || !chart.current) return;
    if (!years?.length) { chart.current.clear(); return; }
    const c = themeVars();
    const peak = Math.max(...years.map((y) => y.plays));
    chart.current.resize();
    chart.current.setOption({
      backgroundColor: "transparent",
      animation: !prefersReducedMotion(), animationDurationUpdate: 700, animationEasingUpdate: "cubicInOut",
      tooltip: { trigger: "axis", backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.text },
        formatter: (p) => { const y = years[p[0].dataIndex]; return `${escapeHtml(y.label)}: ${y.plays} plays${y.top_artist ? `<br>Top artist: ${escapeHtml(y.top_artist)}` : ""}`; } },
      grid: { top: 34, bottom: 24, left: 40, right: 8 },
      xAxis: { type: "category", data: years.map((y) => y.label), axisLine: { lineStyle: { color: c.line } }, axisTick: { show: false }, axisLabel: { color: c.muted, fontSize: 10 } },
      yAxis: { type: "value", axisLabel: { color: c.muted, fontSize: 10 }, splitLine: { lineStyle: { color: c.line, type: "dashed" } } },
      series: [{
        id: "years", type: "bar", barMaxWidth: 40, animationDelay: (i) => i * 90,
        data: years.map((y) => ({ value: y.plays, itemStyle: { color, opacity: y.plays === peak ? 1 : 0.6, borderRadius: [4, 4, 0, 0] } })),
        label: { show: true, position: "top", color: c.text2, fontSize: 10.5, width: 96, overflow: "truncate",
          formatter: (p) => years[p.dataIndex].top_artist || "" },
      }],
    }, true);
  }, [active, years, color, chart.current]);
  return <div ref={ref} className="season-chart short" role="img" aria-label="Plays in this season, year by year, with each year's top artist" />;
}

// A lift near 1 is the season's usual share, not something that defines it.
const SEASON_MIN_LIFT = 1.1;

function SeasonalPage({ active, refreshVersion = 0, onOpen }) {
  const [season, setSeason] = useState(() => _seasonFromHash() || defaultSeason());
  const [response, setResponse] = useState(null);
  // The last season that loaded stays on screen while the next one fetches, so charts morph
  // between seasons instead of dropping to a skeleton.
  const [shown, setShown] = useState(null);
  const current = response?.season === season && response?.version === refreshVersion ? response : null;
  const { data, error } = current || {};
  useEffect(() => { if (data) setShown({ season, data }); }, [data, season]);

  useEffect(() => {
    if (!active) return;
    const syncSeason = () => setSeason(_seasonFromHash() || defaultSeason());
    syncSeason();
    window.addEventListener("popstate", syncSeason);
    window.addEventListener("hashchange", syncSeason);
    return () => {
      window.removeEventListener("popstate", syncSeason);
      window.removeEventListener("hashchange", syncSeason);
    };
  }, [active]);

  useEffect(() => {
    if (__seasonalCache.ver !== refreshVersion) { __seasonalCache.ver = refreshVersion; __seasonalCache.data = {}; }
    if (!active) return;
    const save = (result) => setResponse({ season, version: refreshVersion, ...result });
    const cached = __seasonalCache.data[season];
    if (cached) { save({ data: cached }); return; }
    setResponse(null);
    let stale = false;
    fetch(withQuery("/api/seasonal", `season=${season}`, tzQ()))
      .then((r) => (r.ok ? r.json() : Promise.reject(r.statusText)))
      .then((d) => {
        if (stale || __seasonalCache.ver !== refreshVersion) return;
        __seasonalCache.data[season] = d;
        save({ data: d });
      })
      .catch((e) => { if (!stale) save({ error: String(e) }); });
    return () => { stale = true; };
  }, [active, season, refreshVersion]);

  const pick = (s) => { setSeason(s); history.replaceState(null, "", "#seasonal/" + s); };
  const view = data ? { season, data } : !error && shown && shown.data.total ? shown : null;
  const vSeason = view ? view.season : season;
  const name = (SEASON_TABS.find(([k]) => k === vSeason) || SEASON_TABS[0])[1];
  const color = (typeof getComputedStyle === "function" && getComputedStyle(document.documentElement).getPropertyValue(`--season-${vSeason}`).trim()) || themeVars().accent;

  let body;
  if (error) body = <div className="empty"><div className="big">Couldn't load {name.toLowerCase()}</div><div>{error}</div></div>;
  else if (!view) body = <ChartLoading height={360} />;
  else if (!view.data.total) body = <div className="empty"><div className="big">No {name.toLowerCase()} plays yet</div><div>Nothing in your history falls in this season.</div></div>;
  else {
    const d = view.data;
    body = (
      <div className={"season-body" + (view.season !== season ? " is-loading" : "")}>
        <SeasonHero data={d} season={vSeason} name={name} color={color} active={active} />
        <OnlyHere data={d} season={vSeason} name={name} onOpen={onOpen} />
        <SeasonRhythm data={d} name={name} color={color} active={active} />
        <SeasonTops data={d} season={vSeason} onOpen={onOpen} />
        <SeasonStaples data={d} season={vSeason} name={name} onOpen={onOpen} />
        <Reveal className="block">
          <div className="card">
            <div className="card-head norule"><h3 className="card-title">{name} through the years</h3><span className="card-meta">plays · top artist</span></div>
            <SeasonYears years={d.years} color={color} active={active} />
          </div>
        </Reveal>
        <p className="season-foot">Winter = Dec–Feb, counted in the year it ends. Times in your local time zone.</p>
      </div>
    );
  }

  return (
    <div className={"season-page season-" + vSeason}>
      <div className="slicer">
        <div className="seg" role="tablist" aria-label="Season">
          {SEASON_TABS.map(([k, l]) => (
            <button key={k} role="tab" aria-selected={season === k} aria-pressed={season === k} onClick={() => pick(k)}>{l}</button>
          ))}
        </div>
      </div>
      {body}
    </div>
  );
}
