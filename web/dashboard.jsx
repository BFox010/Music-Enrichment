/* Main app: state, aggregation, layout. */
const { useState, useMemo, useEffect, useRef, useCallback } = React;

/* ── helpers ── */
/* The pure transforms and the timeframe anchor live in web/data-processing.js so
   data-worker.js can importScripts the same code. It loads as a global <script>
   before this bundle, so unqualified names below resolve to it. */

function topEntries(map, n) { return Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, n).map(([key, value]) => ({ key, value })); }

const ACCENT_OPTIONS = ["#f472b6", "#a78bfa", "#5b9dff", "#4ade80"];

/* Moods a person chose. Narrower than MOOD_CURATED_MIN_RANK (config.py), which
   ranks claude_batch as curated for merge precedence; this set is what the reader
   is told the owner labelled, and a Claude batch is model output (#178). */
const OWNER_MOOD_SOURCES = new Set(["audit", "manual"]);

const TIMEFRAMES = [
  ["all", "All time"],
  ["year_this", "This year"],
  ["year_last", "Last year"],
  ["season_this", "This season"],
  ["season_last", "Last season"],
  ["month_this", "This month"],
  ["month_last", "Last month"],
  ["week_this", "This week"],
  ["week_last", "Last week"]
];

function playInWindow(t, tf) {
  if (tf === "all" || !tf) return t.play || 0;
  if (tf === "year_this") return (t.py && t.py[ANCHOR.curYear]) || 0;
  if (tf === "year_last") return (t.py && t.py[ANCHOR.lastYear]) || 0;
  if (tf === "season_this") return t.ts || 0;
  if (tf === "season_last") return t.ls || 0;
  if (tf === "month_this") return t.tm || 0;
  if (tf === "month_last") return t.lm || 0;
  if (tf === "week_this") return t.tw || 0;
  if (tf === "week_last") return t.lw || 0;
  return t.play || 0;
}

/* The active highlight is its own element so it can carry a view-transition-name:
   the browser then tweens that box between items and the marker slides down the
   nav instead of blinking off one row and on to another. */
const PAGE_IDS = ["overview","trajectory","seasonal","mainstream","forgotten","map","albums","discover","explorer","genres","audio","constellation","coverage","sync"];
function pageFromHash() {
  const id = (location.hash || "").slice(1).split("/")[0];
  return PAGE_IDS.includes(id) ? id : null;
}

/* Pages that cover your whole history or library: no timeframe control at all, rather
   than one that changes nothing. The choice stays set for the next page that uses it. */
const TF_HIDDEN = new Set(["coverage", "seasonal", "forgotten", "sync"]);

/* Plays a timeframe needs before a page has something honest to show; below that the page
   gives way to QuietWindow. Pages not listed ignore the timeframe or highlight it. `raw`
   pages count every scrobble; the rest only plays matched to a library track. */
const QUIET = {
  overview: { need: 10, raw: true, name: "Overview", why: "Top artists, tracks and the shape of your day need a handful of plays." },
  mainstream: { need: 25, name: "Mainstream", why: "A score from a few plays would swing on a single song." },
  map: { need: 5, raw: true, name: "Listening Map", why: "The calendar and the hour grid need some plays to light up." },
  albums: { need: 5, name: "Albums", why: "Albums are ranked by their plays in the timeframe." },
  discover: { need: 10, raw: true, name: "Discover", why: "Suggestions are seeded from what you played in the timeframe." },
  explorer: { need: 1, name: "Tracks", why: "Tracks are listed by their plays in the timeframe." },
  genres: { need: 25, name: "Genre & Moods", why: "Mood and genre shares from a few plays would swing on a single song." },
  audio: { need: 25, name: "Audio Features", why: "Energy, mood and tempo averages need enough plays to settle." },
  constellation: { need: 40, name: "Tag Constellation", why: "Tags only connect once enough tracks share them." },
};

const _tfLabel = (tf) => (TIMEFRAMES.find((t) => t[0] === tf) || TIMEFRAMES[0])[1];
const _day = (iso, withYear) => new Date(iso + "T00:00:00Z").toLocaleDateString(undefined,
  { month: "short", day: "numeric", timeZone: "UTC", ...(withYear ? { year: "numeric" } : {}) });

/* Stands in for a page when the timeframe holds too few plays: says how many there are,
   why the page needs more, and offers the nearest timeframe that has enough. */
function QuietWindow({ page, timeframe, counts, onPick, onSync }) {
  const { need, name, why } = QUIET[page];
  const plays = counts[timeframe] || 0;
  const label = _tfLabel(timeframe).toLowerCase();
  const span = windowSpan(windowParam(timeframe));
  const alt = quietSuggestion(timeframe, counts, need);
  const current = /_this$/.test(timeframe);
  const title = plays === 0
    ? `Nothing played ${label}${current ? " yet" : ""}`
    : `Only ${plays.toLocaleString()} play${plays === 1 ? "" : "s"} ${label}${current ? " so far" : ""}`;
  return (
    <section className="block quiet" key={page + timeframe}>
      <div className="card quiet-card">
        <div className="quiet-ring" style={{ "--pct": Math.min(100, (plays / need) * 100) }} aria-hidden="true">
          <svg viewBox="0 0 120 120">
            <circle cx="60" cy="60" r="52" className="quiet-track" />
            {plays > 0 && <circle cx="60" cy="60" r="52" className="quiet-arc" pathLength="100" />}
          </svg>
          <div className="quiet-num"><b className="num">{plays.toLocaleString()}</b><span>of {need} plays</span></div>
        </div>
        <div className="quiet-body">
          <span className="quiet-kicker">{_tfLabel(timeframe)}{span ? <> · {_day(span.from)} – {_day(span.to, true)}</> : null}</span>
          <h2 className="quiet-title">{title}</h2>
          <p className="quiet-copy">{name} needs about {need} play{need === 1 ? "" : "s"} to say something real. {why}</p>
          <div className="quiet-actions">
            <button className="btn quiet-go" onClick={() => onPick(alt)}>
              Show {_tfLabel(alt).toLowerCase()}
              {alt !== "all" && <span className="quiet-n num">{(counts[alt] || 0).toLocaleString()} plays</span>}
            </button>
            {alt !== "all" && <button className="btn" onClick={() => onPick("all")}>All time</button>}
          </div>
          {span && ANCHOR.dataEnd && ANCHOR.dataEnd < span.to && (
            <p className="quiet-foot">
              Last scrobble {_day(ANCHOR.dataEnd, true)} ·{" "}
              <button className="quiet-link" onClick={onSync}>Open Scrobble Sync</button>
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

/* One timeframe for every page (#59): set it anywhere and it follows you until
   you change it. Desktop gets the chip row on each page that uses it. A phone keeps
   the row on Overview and elsewhere gets a floating chip that opens it as a sheet. */
function TimeframeSlicer({ timeframe, onChange, page }) {
  const [open, setOpen] = useState(false);
  const label = (TIMEFRAMES.find((t) => t[0] === timeframe) || TIMEFRAMES[0])[1];
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  const seg = (
    <div className="seg" role="group" aria-label="Timeframe">
      {TIMEFRAMES.map(([id, l]) => (
        <button key={id} aria-pressed={timeframe === id} onClick={() => { onChange(id); setOpen(false); }}>{l}</button>
      ))}
    </div>
  );
  const note = (
    <span className="slicer-note">
      {timeframe === "all"
        ? (page === "trajectory" ? "Your full history" : "All recorded scrobbles")
        : page === "trajectory"
          ? <><b>{label}</b>{ANCHOR.stale ? <> ({anchorPeriodKey(timeframe)})</> : null} highlighted on your full history</>
          : <>Plays in <b>{label.toLowerCase()}</b>{ANCHOR.stale ? <> ({anchorPeriodKey(timeframe)})</> : null}</>}
      {ANCHOR.stale && ANCHOR.dataEnd ? <> · data through <b>{ANCHOR.dataEnd}</b></> : null}
    </span>
  );
  return (
    <>
      <div className={"slicer slicer-full" + (page === "overview" ? " keep" : "")}>
        <span className="slicer-label">Timeframe</span>
        {seg}
        {note}
      </div>
      {page !== "overview" && (
        <button className="tf-chip" onClick={() => setOpen(true)} aria-haspopup="dialog">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
          {label} <span aria-hidden="true">▾</span>
        </button>
      )}
      {open && (
        <div className="sheet-scrim" onClick={() => setOpen(false)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-label="Timeframe" onClick={(e) => e.stopPropagation()}>
            <span className="slicer-label">Timeframe</span>
            {seg}
            {note}
          </div>
        </div>
      )}
    </>
  );
}

function NavItem({ id, page, onGo, children }) {
  const active = page === id;
  return (
    <button className={"sidenav-item" + (active ? " active" : "")} onClick={() => onGo(id)}>
      {active && <span className="nav-marker" aria-hidden="true" />}
      {children}
    </button>
  );
}

/* ── App ── */
function App() {
  const [data, setData] = useState(() => window.MUSIC_DATA);
  const tracks = useMemo(() => data.tracks.map((t, i) => (t.i != null ? t : normalizeTrack(t, i))), [data]);
  const scrobbles = useMemo(() => {
    const s = data.scrobbles || {};
    const toArr = (v, len) => Array.isArray(v) ? v : Array.from({ length: len }, (_, i) => (v && v[i]) || 0);
    return { ...s, byHour: toArr(s.byHour, 24), byDow: toArr(s.byDow, 7), bySeason: s.bySeason || {}, byYear: s.byYear || {}, total: s.total || 0 };
  }, [data]);

  // The hash carries the page so a reload or a bookmark lands where you were.
  const [page, setPage] = useState(() => pageFromHash() || "overview");
  const [density, setDensity] = useState(() => readPref("ml.density") || "comfortable");
  const [accent, setAccent] = useState(() => readPref("ml.accent") || "#a78bfa");
  // Both motion features are opt-out and remember the choice; the modules own
  // the localStorage key, this is just the mirrored state the Tweaks UI binds to.
  const [ambient, setAmbient] = useState(() => readPref("ml.ambient") !== "off");
  const [pointerFx, setPointerFx] = useState(() => readPref("ml.pointerfx") !== "off");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("plays");
  const [timeframe, setTimeframe] = useState(() => {
    const v = readPref("ml.timeframe");
    return TIMEFRAMES.some((t) => t[0] === v) ? v : "all";
  });
  useEffect(() => { writePref("ml.timeframe", timeframe); }, [timeframe]);
  const [shuffleSeed, setShuffleSeed] = useState(1);
  const [infoOpen, setInfoOpen] = useState(false);
  const [detail, setDetail] = useState(null);  // { kind, id, … } for DetailSheet (#140)
  const closeDetail = useCallback(() => setDetail(null), []);
  const [filters, setFilters] = useState({ genre: "", mood: "", tag: "", decade: "", artist: "", firstFrom: "", firstTo: "" });
  const [cube, setCube] = useState(() => window.MUSIC_DATA && window.MUSIC_DATA.cube || null);
  // Overview cross-filter. Each dimension is independent, so "Tuesdays at 9am
  // in summer" is expressible; null means that dimension is unconstrained.
  const [sel, setSel] = useState({ hour: null, dow: null, season: null });

  // ECharts components (assigned to window by echarts-charts.jsx, which loads before this file)
  const TrajectoryPage   = window.TrajectoryPage;
  const ListeningMap     = window.ListeningMap;
  const AudioFeaturesChart = window.AudioFeaturesChart;
  const SaturationChart  = window.SaturationChart;
  const TagConstellation = window.TagConstellation;
  const AlbumsPage               = window.AlbumsPage;
  const DiscoverPage             = window.DiscoverPage;
  const MainstreamPage           = window.MainstreamPage;
  const ForgottenFavoritesPage   = window.ForgottenFavoritesPage;
  const [dzShow, setDzShow] = useState(false);
  const [toast, setToast] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  // Bumped whenever the server's data changes (Refresh or Scrobble Sync) so
  // every API-backed page drops its cached response and re-fetches (#112).
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [isLoadingLive, setIsLoadingLive] = useState(true);
  const [isLiveLibrary, setIsLiveLibrary] = useState(false);
  const { syncStatus, syncNow, fetchSyncStatus } = useSyncStatus(refreshVersion);
  const syncedAt = lastSyncDate(syncStatus?.last_sync);
  const fileRef = useRef(null);
  const dragDepth = useRef(0);

  // Monotonic generation token shared by every data-load path. Each
  // runProcessLibrary() call claims the next one; a result arriving after a
  // newer call claimed it is dropped, so a slow refresh finishing after a
  // faster one can't un-apply it.
  const loadGenRef = useRef(0);

  /* Runs processLibrary() off the main thread via data-worker.js, falling
     back to the synchronous path when Worker is unavailable or errors. The
     one worker-request helper for every load path (F-08b).

     `input` is {tracksText, scrobblesText} (raw JSONL, parsed in the worker)
     or {trRows, scRows} (pre-parsed rows from a drop, which may be a plain
     JSON array). Resolves to {nt, ns, cube}, or null when a newer
     load claimed the generation first. */
  const runProcessLibrary = useCallback((input) => {
    const myGen = ++loadGenRef.current;
    return new Promise((resolve) => {
      const runSync = () => {
        if (loadGenRef.current !== myGen) { resolve(null); return; }
        const trRows = input.trRows !== undefined ? input.trRows
          : (input.tracksText ? parseJSONL(input.tracksText) : null);
        const scRows = input.scRows !== undefined ? input.scRows
          : (input.scrobblesText ? parseJSONL(input.scrobblesText) : null);
        resolve(processLibrary(trRows, scRows));
      };
      if (typeof Worker === "undefined") { runSync(); return; }
      let worker;
      try {
        worker = new Worker("data-worker.js");
      } catch (e) { runSync(); return; }
      worker.onmessage = (e) => {
        worker.terminate();
        if (loadGenRef.current !== myGen) { resolve(null); return; }
        const m = e.data || {};
        if (m.ok) {
          adoptAnchor(m.anchor);
          resolve({ nt: m.nt, ns: m.ns, cube: m.cube });
        }
        else runSync();
      };
      worker.onerror = () => { worker.terminate(); runSync(); };
      worker.postMessage(input);
    });
  }, []);

  const applyLoad = useCallback((result, live = false) => {
    if (!result || (!result.nt && !result.ns)) return false;
    setData((d) => loadedState(d, result).data);
    setCube(result.cube || null);
    if (!live || result.nt) setIsLiveLibrary(live);
    return true;
  }, []);

  /* ECharts (~1 MB) is off the first-paint path: prefetch on idle, and load
     immediately if a chart page opens first. ensureECharts() is a singleton.
     Its failure is reported through the ml:echarts-failed event below, so the
     rejection itself is swallowed here instead of surfacing as unhandled. */
  const loadECharts = () => { window.ensureECharts && window.ensureECharts().catch(() => {}); };
  useEffect(() => {
    const idle = window.requestIdleCallback || ((cb) => setTimeout(cb, 1500));
    const id = idle(loadECharts);
    return () => (window.cancelIdleCallback || clearTimeout)(id);
  }, []);
  useEffect(() => {
    const CHART_PAGES = ["trajectory", "map", "audio", "albums", "mainstream", "coverage"];
    if (CHART_PAGES.includes(page)) loadECharts();
  }, [page]);
  const [chartsFailed, setChartsFailed] = useState(false);
  useEffect(() => {
    const onFail = () => setChartsFailed(true);
    window.addEventListener("ml:echarts-failed", onFail);
    return () => window.removeEventListener("ml:echarts-failed", onFail);
  }, []);

  /* apply accent + density to <html> */
  useEffect(() => {
    document.documentElement.setAttribute("data-density", density);
    document.documentElement.style.setProperty("--accent", accent);
    writePref("ml.density", density);
    writePref("ml.accent", accent);
  }, [density, accent]);

  useEffect(() => { if (window.MLAmbient) window.MLAmbient.setEnabled(ambient); }, [ambient]);
  useEffect(() => { if (window.MOTION) window.MOTION.setPointerFx(pointerFx); }, [pointerFx]);

  /* expose hooks for the Tweaks panel */
  useEffect(() => {
    window.__ml = { density, setDensity, accent, setAccent };
    window.dispatchEvent(new CustomEvent("ml:state"));
  }, [density, accent]);

  // One timer for the one toast slot, or an earlier toast's timer clears the
  // next toast early (#120).
  const toastTimer = useRef(null);
  const showToast = useCallback((msg) => {
    clearTimeout(toastTimer.current);
    setToast(msg);
    toastTimer.current = setTimeout(() => setToast(""), 2600);
  }, []);

  /* Legend dialog (#119): focus moves in on open and back to the opener on
     close; Escape closes, and Tab cycles inside instead of reaching the page. */
  const infoRef = useRef(null);
  useEffect(() => {
    if (!infoOpen) return undefined;
    const opener = document.activeElement;
    const dialog = infoRef.current;
    if (dialog) dialog.focus();
    const onKey = (e) => {
      if (e.key === "Escape") { setInfoOpen(false); return; }
      if (e.key !== "Tab" || !dialog) return;
      const stops = [...dialog.querySelectorAll("button, [href], input, select, [tabindex]:not([tabindex='-1'])")];
      if (!stops.length) { e.preventDefault(); return; }
      const i = stops.indexOf(document.activeElement);
      const next = e.shiftKey ? (i <= 0 ? stops.length - 1 : i - 1) : (i + 1) % stops.length;
      e.preventDefault();
      stops[next].focus();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (opener && opener.focus) opener.focus();
    };
  }, [infoOpen]);

  /* Page switches go through a View Transition: the outgoing page lifts and
     fades while the incoming one settles up into place, and the sidebar's
     active marker slides between entries. flushSync is required — the browser
     snapshots the DOM when the callback returns, so the state update has to
     have committed by then rather than being batched for later. MOTION falls
     back to a plain call where the API is missing or motion is unwanted. */
  const pageRef = useRef(page);
  pageRef.current = page;
  // On a phone the nav is a sideways strip; a later page's tab would sit off-screen.
  useEffect(() => {
    if (!window.matchMedia("(max-width: 768px)").matches) return;
    document.querySelector(".sidenav-item.active")?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [page]);
  const goPage = useCallback((next) => {
    if (pageRef.current === next) return;
    const apply = () => ReactDOM.flushSync(() => setPage(next));
    // push, not replace: Back (and iOS swipe-back) steps through pages instead of leaving the app.
    history.pushState(null, "", "#" + next);
    if (window.MOTION) window.MOTION.viewTransition(apply); else apply();
  }, []);
  useEffect(() => {
    const onPop = () => { const id = pageFromHash() || "overview"; if (id !== pageRef.current) setPage(id); };
    window.addEventListener("popstate", onPop);
    window.addEventListener("hashchange", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("hashchange", onPop);
    };
  }, []);

  /* Re-reads the live library after the server's data changed. Shared by
     Refresh and Scrobble Sync so the KPIs and charts pick up new plays (#112). */
  const reloadLiveLibrary = useCallback(async () => {
    try {
      const [tr, sc] = await Promise.allSettled([
        fetch("tracks.min.jsonl").then((res) => res.ok ? res.text() : Promise.reject()),
        fetch("scrobbles.jsonl").then((res) => res.ok ? res.text() : Promise.reject()),
      ]);
      const tracksText = tr.status === "fulfilled" ? tr.value : null;
      const scrobblesText = sc.status === "fulfilled" ? sc.value : null;
      applyLoad(await runProcessLibrary({ tracksText, scrobblesText }), true);
    } catch (e) { /* live fetch optional */ }
    setRefreshVersion((v) => v + 1);
  }, [runProcessLibrary, applyLoad]);

  const doRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const r = await fetch("/api/refresh", { method: "POST" });
      const d = await r.json();
      if (!r.ok) {
        showToast("Refresh failed: " + (d.detail || r.statusText));
        return;
      }
      const newCount = d.sync?.new ?? 0;
      showToast(newCount > 0 ? `+${newCount} new scrobble${newCount !== 1 ? "s" : ""}` : "Up to date");
      await reloadLiveLibrary();
    } catch (e) {
      showToast("Refresh error: " + e.message);
    } finally {
      setRefreshing(false);
    }
  }, [showToast, reloadLiveLibrary]);

  /* ── file loading ── */
  const handleFiles = useCallback(async (fileList) => {
    const files = Array.from(fileList);
    let rawTracks = null, rawScrob = null, names = [], bad = [];
    for (const f of files) {
      let rows;
      try { rows = parseDropText(await f.text()); }
      catch (e) { bad.push(f.name + " isn't valid JSON"); continue; }
      const kind = detectDropKind(rows);
      if (kind === "scrobbles") { rawScrob = rows; names.push(f.name); }
      else if (kind === "tracks") { rawTracks = rows; names.push(f.name); }
      else bad.push(f.name + " isn't tracks or scrobbles");
    }
    // Bail before touching runProcessLibrary: claiming its load generation is
    // what supersedes an in-flight load, so doing it for a drop we can't use
    // would discard the real library the live fetch was still processing.
    if (!rawTracks && !rawScrob) {
      showToast("Couldn't load that — " + (bad.join("; ") || "expected tracks.jsonl or scrobbles.jsonl"));
      return;
    }
    // Process only after every file is read, so the scrobble cross-join works
    // regardless of arrival order.
    const result = await runProcessLibrary({ trRows: rawTracks, scRows: rawScrob });
    if (!result) return; // superseded by a newer load
    applyLoad(result);
    showToast(`Loaded your data — ${names.join(", ")}` + (bad.length ? ` · skipped: ${bad.join("; ")}` : ""));
  }, [showToast, runProcessLibrary, applyLoad]);

  /* Live library, when served alongside (i.e. from the repo). */
  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        // Slim projection + scrobbles. Parsing and the cross-join happen off
        // the main thread via the shared worker helper (runProcessLibrary),
        // so the shell stays responsive on a fresh mobile load.
        const [tr, sc] = await Promise.allSettled([
          fetch("tracks.min.jsonl").then((r) => r.ok ? r.text() : Promise.reject()),
          fetch("scrobbles.jsonl").then((r) => r.ok ? r.text() : Promise.reject())
        ]);
        if (cancelled) return;
        const tracksText = tr.status === "fulfilled" ? tr.value : null;
        const scrobblesText = sc.status === "fulfilled" ? sc.value : null;
        if (!tracksText && !scrobblesText) { setIsLoadingLive(false); return; }

        const result = await runProcessLibrary({ tracksText, scrobblesText });
        if (cancelled) return;
        if (applyLoad(result, true)) showToast("Loaded your live library from the repo");
        setIsLoadingLive(false);
      } catch (e) { if (!cancelled) setIsLoadingLive(false); /* sample stays */ }
    })();
    return () => { cancelled = true; };
  }, [showToast, runProcessLibrary, applyLoad]);

  /* drag + drop */
  useEffect(() => {
    const onOver = (e) => { e.preventDefault(); };
    const onEnter = (e) => { e.preventDefault(); if ([...(e.dataTransfer?.types || [])].includes("Files")) { dragDepth.current++; setDzShow(true); } };
    const onLeave = (e) => { e.preventDefault(); dragDepth.current--; if (dragDepth.current <= 0) { dragDepth.current = 0; setDzShow(false); } };
    const onDrop = (e) => { e.preventDefault(); dragDepth.current = 0; setDzShow(false); if (e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files); };
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    return () => { window.removeEventListener("dragover", onOver); window.removeEventListener("dragenter", onEnter); window.removeEventListener("dragleave", onLeave); window.removeEventListener("drop", onDrop); };
  }, [handleFiles]);

  /* ── filtering ── */
  const setFilter = (kind, val) => setFilters((f) => ({ ...f, [kind]: f[kind] === val ? "" : val }));
  const setFilterValue = (kind, val) => setFilters((f) => ({ ...f, [kind]: val }));
  const removeFilter = (kind) => setFilters((f) => ({ ...f, [kind]: "" }));
  const clearFilters = () => setFilters({ genre: "", mood: "", tag: "", decade: "", artist: "", firstFrom: "", firstTo: "" });

  /* windowed play count for the active timeframe */
  const playOf = useCallback((t) => playInWindow(t, timeframe), [timeframe]);
  const isInWindow = useCallback((t) => timeframe === "all" || playOf(t) > 0, [timeframe, playOf]);
  const win = windowParam(timeframe);
  const matchedPlays = useMemo(() => Object.fromEntries(TIMEFRAMES.map(([id]) =>
    [id, tracks.reduce((sum, t) => sum + playInWindow(t, id), 0)])), [tracks]);
  const rawPlays = useMemo(() => cubeWindowCounts(cube), [cube]);
  const tfPlays = (QUIET[page] && QUIET[page].raw && rawPlays) || matchedPlays;
  // Only the live server library's counts are trusted: before it loads they all read 0, and a
  // dropped file's counts say nothing about what the server-backed pages would fetch.
  const quiet = isLiveLibrary && timeframe !== "all" && !!QUIET[page] && tfPlays[timeframe] < QUIET[page].need;
  const on = (id) => page === id && !quiet;
  // The card's buttons vanish with it, so focus moves to the timeframe now chosen.
  const pickQuiet = (tf) => {
    setTimeframe(tf);
    requestAnimationFrame(() => {
      const el = document.querySelector('.slicer-full .seg button[aria-pressed="true"]');
      (el && el.offsetParent ? el : document.querySelector(".tf-chip"))?.focus();
    });
  };

  /* Computed from the WHOLE library, so colors survive filtering and selection. */
  const genreColorMap = useMemo(() => {
    const count = {};
    for (const t of tracks) for (const g of t.genres) count[g] = (count[g] || 0) + 1;
    const ordered = Object.entries(count).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([g]) => g);
    const hues = [330, 262, 192, 152, 28, 50, 210, 96, 280, 125]; // one per genre: Jazz, tenth, used to wrap to Hip-Hop's
    const map = {};
    ordered.forEach((g, i) => { map[g] = `oklch(0.72 0.14 ${hues[i % hues.length]})`; });
    map["Other"] = "oklch(0.55 0.02 280)";
    return map;
  }, [tracks]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tracks.filter((t) => {
      if (filters.genre && !t.genres.includes(filters.genre)) return false;
      if (filters.mood && !(t.moods || []).includes(filters.mood)) return false;
      if (filters.tag && !t.tags.includes(filters.tag) && !t.styles.includes(filters.tag)) return false;
      if (filters.artist && t.artist !== filters.artist) return false;
      if (filters.decade) { const d = t.release_year ? Math.floor(t.release_year / 10) * 10 : null; if (String(d) !== filters.decade) return false; }
      if (filters.firstFrom || filters.firstTo) {
        const fy = t.first ? parseInt(String(t.first).slice(0, 4), 10) : null;
        if (fy == null || Number.isNaN(fy)) return false;
        if (filters.firstFrom && fy < parseInt(filters.firstFrom, 10)) return false;
        if (filters.firstTo && fy > parseInt(filters.firstTo, 10)) return false;
      }
      if (q && !(t.artist.toLowerCase().includes(q) || t.track.toLowerCase().includes(q))) return false;
      return true;
    });
  }, [tracks, filters, search]);

  const sorted = useMemo(() => {
    const a = [...filtered];
    if (sort === "shuffle") {
      // deterministic shuffle keyed by shuffleSeed
      let s = shuffleSeed * 2654435761 >>> 0;
      const rng = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
      for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    }
    else if (sort.startsWith("plays")) a.sort((x, y) => sort === "plays_asc" ? playOf(x) - playOf(y) : playOf(y) - playOf(x));
    else if (sort.startsWith("artist")) { const d = sort.endsWith("_desc") ? -1 : 1; a.sort((x, y) => d * x.artist.localeCompare(y.artist)); }
    else if (sort.startsWith("track")) { const d = sort.endsWith("_desc") ? -1 : 1; a.sort((x, y) => d * x.track.localeCompare(y.track)); }
    else if (sort.startsWith("year")) { const d = sort === "year_asc" ? 1 : -1; a.sort((x, y) => d * ((x.release_year || 0) - (y.release_year || 0))); }
    else if (sort === "recent") a.sort((x, y) => (y.last || "").localeCompare(x.last || ""));
    return a;
  }, [filtered, sort, shuffleSeed, playOf]);

  const toggleSort = (key) => {
    if (key === "plays") setSort((s) => s === "plays" ? "plays_asc" : "plays");
    else if (key === "year") setSort((s) => s === "year_desc" ? "year_asc" : "year_desc");
    else if (key === "artist") setSort((s) => s === "artist" ? "artist_desc" : "artist");
    else if (key === "track") setSort((s) => s === "track" ? "track_desc" : "track");
  };

  /* ── aggregations (from filtered set) ── */
  const agg = useMemo(() => {
    const artistPlays = {}, moodCount = {}, moodOwned = {}, genreCount = {}, tagCount = {};
    let withMood = 0, cov = { tags: 0, mbid: 0, styles: 0, af: 0, apple: 0, mood: 0, spotify: 0, tagTiers: {} };
    let totalPlays = 0;
    /* Tag charts are play-weighted with conserved mass: one play contributes
       exactly 1.0, split across that track's tags. Counting one vote per track
       described the library rather than the listening, and let a 4-tag track
       outvote a 2-tag one purely because of which pipeline labeled it. */
    const addMass = (bucket, keys, plays) => {
      if (!keys || !keys.length || plays <= 0) return;
      const share = plays / keys.length;
      for (const k of keys) bucket[k] = (bucket[k] || 0) + share;
    };
    let moodTaggedPlays = 0, genreTaggedPlays = 0, libraryPlays = 0, libraryMoodTaggedPlays = 0;
    for (const t of filtered) {
      const p = playOf(t);
      artistPlays[t.artist] = (artistPlays[t.artist] || 0) + p;
      totalPlays += p;
      addMass(moodCount, t.moods, p);
      // Track the hand-labelled portion separately so the bars can show how
      // much of each mood is a judgement versus an inference.
      if (OWNER_MOOD_SOURCES.has(t.mood_source)) addMass(moodOwned, t.moods, p);
      if (t.moods && t.moods.length && p > 0) moodTaggedPlays += p;
      if (t.moods && t.moods.length) withMood++;
      addMass(genreCount, t.genres, p);
      if (t.genres.length && p > 0) genreTaggedPlays += p;
      libraryPlays += t.play || 0;
      // Only Coverage shows tags, and it describes the library: all-time plays, not the window's.
      addMass(tagCount, [...(t.tags || []), ...(t.styles || [])], t.play || 0);
      if (t.tags.length) { cov.tags++; const tier = t.tagTier || "track"; cov.tagTiers[tier] = (cov.tagTiers[tier] || 0) + 1; }
      if (t.mbid) cov.mbid++;
      if (t.styles.length) cov.styles++;
      if (t.af) cov.af++;
      if (t.apple) cov.apple++;
      // Length-checked: an empty mood_tags array is truthy.
      if (t.moods && t.moods.length) {
        cov.mood++;
        libraryMoodTaggedPlays += t.play || 0;
      }
      if (t.spotify) cov.spotify++;
    }
    const n = filtered.length || 1;
    const topArtists = topEntries(artistPlays, 12).filter((a) => a.value > 0).map((a) => {
      const own = filtered.filter((t) => t.artist === a.key);
      // Cover of their most-played track that has one; HBars asks the server otherwise.
      const art = own.filter((t) => t.art).sort((x, y) => playOf(y) - playOf(x))[0]?.art || null;
      return { ...a, art, sub: own.length + " trk" };
    });
    const topTracks = [...filtered].map((t) => ({ ...t, wp: playOf(t) })).filter((t) => t.wp > 0).sort((a, b) => b.wp - a.wp).slice(0, 12);
    const moods = topEntries(moodCount, 14).map((m) => ({ ...m, owned: moodOwned[m.key] || 0 }));
    const genresAll = Object.entries(genreCount).sort((a, b) => b[1] - a[1]);
    // "Other" is also a genre family, so it joins the rollup instead of taking its own slot.
    const named = genresAll.filter(([key]) => key !== "Other");
    const genresTop = named.slice(0, 8).map(([key, value]) => ({ key, value }));
    const otherG = named.slice(8).reduce((s, [, v]) => s + v, genreCount.Other || 0);
    if (otherG > 0) genresTop.push({ key: "Other", value: otherG });
    const genreTotal = genresTop.reduce((s, g) => s + g.value, 0);
    const tags = topEntries(tagCount, 24);
    const completeness = Math.round(((cov.tags + cov.mbid + cov.styles + cov.af + cov.apple + cov.mood) / (n * 6)) * 100);
    const coverageRows = [
      { label: "Mood tags", value: cov.mood },
      { label: "MusicBrainz ID", value: cov.mbid },
      { label: "Discogs styles", value: cov.styles },
      { label: "Audio features", value: cov.af },
      { label: "Last.fm tags", value: cov.tags,
        parts: ["track", "album", "artist"].map((k) => ({ label: k, value: cov.tagTiers[k] || 0 })) },
      { label: "Apple Music", value: cov.apple },
      { label: "Spotify ID", value: cov.spotify }
    ];
    return {
      topArtists, topTracks, moods, genresTop, genreTotal, tags, coverageRows,
      uniqueArtists: Object.keys(artistPlays).filter((k) => artistPlays[k] > 0).length,
      totalPlays, withMood, completeness, genreTaggedPlays,
      // Share of plays in this window that carry any mood. Worth showing
      // because it is uneven across windows — the classifier leaves a mood
      // blank when the audio features cannot predict it, so the denominator
      // behind the mood chart moves as you change timeframe.
      moodTaggedPlays,
      libraryMoodCaption: unlabelledPlays(libraryPlays, libraryMoodTaggedPlays, "mood", "all-time plays"),
      maxArtist: topArtists[0]?.value || 1, maxTrack: topTracks[0]?.wp || 1,
      maxMood: moods[0]?.value || 1
    };
  }, [filtered, playOf]);

  const genreColors = genreColorMap;
  // Genre & Moods compares a focus period with the rest of history: the timeframe, or this year
  // when the timeframe is all time.
  const sound = useMemo(() => {
    const focusTf = timeframe === "all" ? "year_this" : timeframe;
    return soundStory(filtered, (t) => playInWindow(t, focusTf), (t) => t.play || 0);
  }, [filtered, timeframe]);
  const soundLabels = timeframe === "all"
    ? { focus: String(ANCHOR.curYear), rest: `Before ${ANCHOR.curYear}`, versus: "compared with the years before", restPhrase: "the years before" }
    : { focus: _tfLabel(timeframe), rest: "Rest of history", versus: "compared with the rest of your history", restPhrase: "the rest of your history" };
  const moodRest = useMemo(() => (timeframe === "all" || !sound.moodCompared ? null
    : Object.fromEntries(sound.moods.map((r) => [r.key, r.rest]))), [sound, timeframe]);
  const meta = data.meta;
  // The Listening Map's year picker, from the scrobbles already loaded, so it
  // needn't ask /api/time-of-day for the list first. Never the sample's years.
  const knownYears = useMemo(() => {
    if (meta.isSample) return null;
    const ys = Object.keys(scrobbles.byYear).map(Number).filter((y) => y > 0).sort((a, b) => a - b);
    return ys.length ? ys : null;
  }, [meta.isSample, scrobbles]);
  const nf = (x) => x.toLocaleString();
  const tfLabel = timeframe === "all" ? "by scrobbles" : TIMEFRAMES.find((t) => t[0] === timeframe)[1].toLowerCase();

  /* ── overview cross-filter ──
     Every overview chart reads one re-aggregation of the scrobble cube, so the
     timeframe and chart selections compose: the hour chart shows the selected
     days, the day chart the selected hours, the drill-down their intersection.
     One linear pass over typed arrays, memoized on its inputs.

     No cube (bundled sample, a failed load, or a single-file drop) falls back to
     the pre-baked aggregates, which ignore the timeframe — stale, but not empty. */
  const DOW_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const view = useMemo(() => {
    if (!cube) return { byHour: scrobbles.byHour, byDow: scrobbles.byDow, bySeason: scrobbles.bySeason, total: scrobbles.total, slice: null };
    return aggregateCube(cube, timeframe, sel, tracks);
  }, [cube, timeframe, sel, tracks, scrobbles]);

  const pickDim = (dim, value) => setSel((cur) => ({ ...cur, [dim]: cur[dim] === value ? null : value }));
  // `view` here is already the new timeframe's.
  useEffect(() => { setSel((cur) => dropEmptySeason(cur, view.bySeason)); }, [timeframe]);
  const clearSel = () => setSel({ hour: null, dow: null, season: null });
  const selActive = sel.hour != null || sel.dow != null || sel.season != null;
  // Read as one phrase: "Tuesday · 9 AM · Summer listening".
  const drillLabel = [
    sel.dow != null ? DOW_NAMES[sel.dow] : null,
    sel.hour != null ? fmt12full(sel.hour) : null,
    sel.season ? sel.season.charAt(0).toUpperCase() + sel.season.slice(1) : null,
  ].filter(Boolean).join(" · ") + " listening";
  // available decades / first-heard years for the explorer slicers
  const explorerRanges = useMemo(() => {
    const decs = new Set(), yrs = new Set();
    for (const t of tracks) {
      if (t.release_year) decs.add(Math.floor(t.release_year / 10) * 10);
      if (t.first) { const y = parseInt(String(t.first).slice(0, 4), 10); if (!Number.isNaN(y)) yrs.add(y); }
    }
    return { decades: [...decs].sort((a, b) => a - b), years: [...yrs].sort((a, b) => a - b) };
  }, [tracks]);

  /* The backdrop is tinted by whatever is actually on screen: the selected
     genre if there is one, otherwise the dominant genres of the current
     filter. Same oklch() strings the donut and legend are drawn with, so the
     room and the chart always agree. */
  useEffect(() => {
    if (!window.MLAmbient) return;
    const top = agg.genresTop.map((g) => g.key).filter((k) => k !== "Other" && k !== filters.genre);
    // A selected genre takes two of the four blobs rather than all four: the
    // room leans toward that colour instead of flooding with it, which keeps
    // the backdrop a hint and not a filter over the whole page.
    const keys = filters.genre ? [filters.genre, filters.genre, ...top] : top;
    window.MLAmbient.setColors(keys.slice(0, 4).map((k) => genreColorMap[k]).filter(Boolean));
  }, [filters.genre, agg.genresTop, genreColorMap]);

  /* mobile-friendly feedback: toast the match count whenever filters change */
  const firstFilterRun = useRef(true);
  useEffect(() => {
    if (firstFilterRun.current) { firstFilterRun.current = false; return; }
    const active = Object.entries(filters).filter(([, v]) => v);
    if (active.length) showToast(`${filtered.length.toLocaleString()} tracks match — ${active.map(([k, v]) => v).join(" · ")}`);
  }, [filters]);

  return (
    <div className="shell">

      {/* ── Top app bar (Music Dashboard) ─────────────────────────── */}
      <header className="appbar">
        <div className="appbar-brand">
          <span className="appbar-logo">🎵</span>
          <h1>Music Dashboard</h1>
          <div className={"appbar-meta" + (syncedAt ? " has-sync" : "")}>
            <span className="appbar-counts">{nf(tracks.length)} tracks · {nf(scrobbles.total)} scrobbles · {scrobbleYearRange(scrobbles.byYear) || meta.scrobbleRange}</span>
            <span className={"pill-live" + (isLoadingLive ? " loading" : meta.isSample ? "" : " real")}>{isLoadingLive ? "loading library…" : meta.isSample ? "sample data" : "live data"}</span>
            {syncedAt && <time className="appbar-sync" dateTime={syncedAt.toISOString()} title={syncedAt.toLocaleString()}>synced {relativeTime(syncedAt, syncNow, "narrow")}</time>}
          </div>
        </div>
        <div className="appbar-actions">
          <SearchBox value={search} onChange={setSearch} onOpen={setDetail} />
          <input ref={fileRef} type="file" accept=".jsonl,.json" multiple style={{ display: "none" }} onChange={(e) => { handleFiles(e.target.files); e.target.value = ""; }} />
          {/* A framing host opens Tweaks itself; standalone, this is the only way in. */}
          {window.parent === window && (
            <button className="btn btn-icon" onClick={toggleTweaks} title="Display settings: accent, density, motion" aria-label="Display settings">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" /></svg>
            </button>
          )}
        </div>
      </header>

      <div className="layout">

        {/* ── Sidebar ─────────────────────────────────────────────── */}
        <nav className="sidebar">
          <div className="sidenav">

            <div className="sidenav-section">Overview</div>
            <NavItem id="overview" page={page} onGo={goPage}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>
              Overview
            </NavItem>

            <div className="sidenav-section">Listening</div>
            <NavItem id="trajectory" page={page} onGo={goPage}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 18c3-8 7-10 9-5s5 3 9-5"/><path d="M3 12c2-5 5-7 8-4s5 4 10-2"/><path d="M3 6c2-3 4-4 6-2s4 4 12-2"/></svg>
              Trajectory
            </NavItem>
            <NavItem id="seasonal" page={page} onGo={goPage}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/></svg>
              Seasonal
            </NavItem>
            <NavItem id="mainstream" page={page} onGo={goPage}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 19v-4m5 4v-8m6 8V7m5 12V3" /></svg>
              Mainstream
            </NavItem>
            <NavItem id="forgotten" page={page} onGo={goPage}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 22C6.48 22 2 17.52 2 12S6.48 2 12 2s10 4.48 10 10-4.48 10-10 10z"/><path d="M12 8v4l3 3"/><path d="M8 2.5l-2.5 2.5"/><path d="M16 2.5l2.5 2.5"/></svg>
              Forgotten
            </NavItem>
            <NavItem id="map" page={page} onGo={goPage}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
              Listening Map
            </NavItem>

            <div className="sidenav-section">Library</div>
            <NavItem id="albums" page={page} onGo={goPage}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.6"/></svg>
              Albums
            </NavItem>
            <NavItem id="discover" page={page} onGo={goPage}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z"/></svg>
              Discover
            </NavItem>
            <NavItem id="explorer" page={page} onGo={goPage}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
              Tracks
            </NavItem>
            <NavItem id="genres" page={page} onGo={goPage}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 2a10 10 0 1 0 10 10"/><path d="M12 2v10l6.6 3.8"/></svg>
              Genre &amp; Moods
            </NavItem>
            <NavItem id="audio" page={page} onGo={goPage}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
              Audio Features
            </NavItem>
            <NavItem id="constellation" page={page} onGo={goPage}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="5" cy="5" r="1.5"/><circle cx="19" cy="5" r="1.5"/><circle cx="12" cy="19" r="1.5"/><circle cx="5" cy="19" r="1.5"/><circle cx="19" cy="19" r="1.5"/><line x1="6.5" y1="5" x2="17.5" y2="5"/><line x1="5" y1="6.5" x2="5" y2="17.5"/><line x1="19" y1="6.5" x2="19" y2="17.5"/><line x1="6.5" y1="19" x2="17.5" y2="19"/><line x1="6.5" y1="6.5" x2="17.5" y2="17.5"/></svg>
              Tag Constellation
            </NavItem>

            <div className="sidenav-section">Data</div>
            <NavItem id="coverage" page={page} onGo={goPage}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg>
              Coverage
            </NavItem>
            <NavItem id="sync" page={page} onGo={goPage}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M1 4v6h6"/><path d="M23 20v-6h-6"/><path d="M20.49 9A9 9 0 005.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 013.51 15"/></svg>
              Scrobble Sync
            </NavItem>
          </div>
        </nav>

        {/* ── Main content ────────────────────────────────────────── */}
        <div className="main-content">
          {chartsFailed && (
            <div className="slicer-note" role="alert" style={{ display: "block", margin: "0 0 16px" }}>
              Charts couldn't load: the ECharts script failed to download. Check the connection and reload the page.
            </div>
          )}
          {!TF_HIDDEN.has(page) && <TimeframeSlicer timeframe={timeframe} onChange={setTimeframe} page={page} />}
          {quiet && <QuietWindow page={page} timeframe={timeframe} counts={tfPlays} onPick={pickQuiet} onSync={() => goPage("sync")} />}

        {/* ── PAGE: Overview ──────────────────────────────────────── */}
        <div style={{ display: on("overview") ? "" : "none" }}>

          <div className="kpis">
            <Kpi label="Tracks" val={nf(filtered.length)} sub={filtered.length !== tracks.length ? <>of <b>{nf(tracks.length)}</b> total</> : "unique in library"} />
            <Kpi label={timeframe === "all" ? "Scrobbles" : "Plays"} val={nf(agg.totalPlays)} sub={<>across <b>{nf(agg.uniqueArtists)}</b> artists</>} />
            <Kpi label="Artists" val={nf(agg.uniqueArtists)} sub={timeframe === "all" ? "distinct performers" : "played in window"} />
            <Kpi label="Avg plays" val={(agg.totalPlays / (filtered.length || 1)).toFixed(1)} sub="per track" />
            <Kpi label="Enriched" val={agg.completeness + "%"} sub="field completeness" spark={agg.completeness} />
            <Kpi label="Mood-tagged" val={Math.round((agg.withMood / (filtered.length || 1)) * 100) + "%"} sub={<>{nf(agg.withMood)} classified</>} spark={Math.round((agg.withMood / (filtered.length || 1)) * 100)} />
          </div>

          <section className="block">
            <div className="grid g-32">
              <div className="card">
                <div className="card-head"><h3 className="card-title">When the music plays</h3><span className="card-meta">{sel.dow != null ? DOW_NAMES[sel.dow].toLowerCase() + "s only · click to explore" : "hour · click to explore"}</span></div>
                <HourChart data={view.byHour} onPick={(h) => pickDim("hour", h)} activeKey={sel.hour} />
              </div>
              <div className="card">
                <div className="card-head"><h3 className="card-title">Weekly rhythm</h3><span className="card-meta">{sel.hour != null ? fmt12full(sel.hour) + " only · click to explore" : "day · click to explore"}</span></div>
                <DowChart data={view.byDow} onPick={(i) => pickDim("dow", i)} activeKey={sel.dow} />
              </div>
            </div>
          </section>
          {selActive && (
            <section className="block">
              {/* "Tracks & time" shows a by-hour radial, which only says
                  something while the hour dimension is still open. */}
              <DrillPanel label={drillLabel} slice={view.slice} onClose={clearSel} views={sel.hour == null} />
            </section>
          )}
          <section className="block">
            <div className="card">
              <div className="card-head norule" style={{ marginBottom: 12 }}>
                <h3 className="card-title">Seasons of listening</h3>
                <span className="card-meta">{selActive ? "within your selection · click to explore" : "season · click to explore"}</span>
              </div>
              <Seasons data={view.bySeason} total={view.total} onPick={(s) => pickDim("season", s)} activeKey={sel.season} />
            </div>
          </section>
          <section className="block">
            <div className="grid g-2">
              <div className="card">
                <div className="card-head"><h3 className="card-title">Top artists</h3><span className="card-meta">{tfLabel} · click to filter</span></div>
                <HBars items={agg.topArtists} max={agg.maxArtist} activeKey={filters.artist} onPick={(k) => setFilter("artist", k)} unit="plays" />
              </div>
              <div className="card">
                <div className="card-head"><h3 className="card-title">Most played tracks</h3><span className="card-meta">{tfLabel} · top 12</span></div>
                <TrackList items={agg.topTracks.map((t) => ({ ...t, play: t.wp }))} max={agg.maxTrack} />
              </div>
            </div>
          </section>
        </div>

        {/* ── PAGE: Trajectory (overall timeline + per-artist) ────── */}
        <div style={{ display: page === "trajectory" ? "" : "none" }}>
          {TrajectoryPage && <TrajectoryPage active={page === "trajectory"} refreshVersion={refreshVersion} win={win} winLabel={_tfLabel(timeframe)} />}
        </div>

        {/* ── PAGE: Listening Map ─────────────────────────────────── */}
        <div style={{ display: on("map") ? "" : "none" }}>
          {ListeningMap && <ListeningMap active={on("map")} refreshVersion={refreshVersion} knownYears={knownYears} win={win} />}
        </div>

        {/* ── PAGE: Audio Features ────────────────────────────────── */}
        <div style={{ display: on("audio") ? "" : "none" }}>
          {AudioFeaturesChart && <AudioFeaturesChart active={on("audio")} refreshVersion={refreshVersion} win={win} />}
          <AudioFeatureExtremes tracks={tracks} isInWindow={isInWindow} />
        </div>

        {/* ── PAGE: Albums ────────────────────────────────────────── */}
        <div style={{ display: on("albums") ? "" : "none" }}>
          {AlbumsPage && <AlbumsPage active={on("albums")} tracks={tracks} playOf={playOf} win={win} live={isLiveLibrary} refreshVersion={refreshVersion} onOpen={setDetail} />}
        </div>

        {/* ── PAGE: Discover ──────────────────────────────────────── */}
        <div style={{ display: on("discover") ? "" : "none" }}>
          {DiscoverPage && <DiscoverPage active={on("discover")} win={win} refreshVersion={refreshVersion} />}
        </div>

        {/* ── PAGE: Seasonal Favorites ────────────────────────────── */}
        <div style={{ display: page === "seasonal" ? "" : "none" }}>
          <div className="page-intro">
            <h2 className="page-title">Seasonal favorites</h2>
            <p className="page-lede">How you listen, season by season.</p>
          </div>
          {SeasonalPage && <SeasonalPage active={page === "seasonal"} refreshVersion={refreshVersion} onOpen={setDetail} />}
        </div>

        {/* ── PAGE: Mainstream ─────────────────────────────────────── */}
        <div style={{ display: on("mainstream") ? "" : "none" }}>
          {MainstreamPage && <MainstreamPage active={on("mainstream")} refreshVersion={refreshVersion} win={win} onOpen={setDetail} />}
        </div>

        {/* ── PAGE: Forgotten Favorites ───────────────────────────── */}
        <div style={{ display: page === "forgotten" ? "" : "none" }}>
          {ForgottenFavoritesPage && <ForgottenFavoritesPage active={page === "forgotten"} refreshVersion={refreshVersion} onOpen={setDetail} />}
        </div>

        {/* ── PAGE: Tag Constellation ─────────────────────────────── */}
        <div style={{ display: on("constellation") ? "" : "none" }}>
          {TagConstellation && <TagConstellation active={on("constellation")} refreshVersion={refreshVersion} win={win} genreColors={genreColors} />}
        </div>

        {/* ── PAGE: Genre & Moods ─────────────────────────────────── */}
        <div style={{ display: on("genres") ? "" : "none" }}>
          <SoundHero tfLabel={_tfLabel(timeframe)} topGenre={agg.genresTop.find((g) => g.key !== "Other")?.key}
            topMoods={agg.moods.slice(0, 2).map((m) => m.key)} story={sound} focusLabel={soundLabels.focus} versus={soundLabels.versus} restPhrase={soundLabels.restPhrase}
            genreColors={genreColors} onMood={(k) => setFilter("mood", k)} onGenre={(k) => setFilter("genre", k)} />
          <section className="block">
            <div className="grid g-2">
              <div className="card">
                <div className="card-head"><h3 className="card-title">Mood spectrum</h3><span className="card-meta">share of plays · click to filter</span></div>
                <p className="tag-caption">Each play is shared evenly across a track's moods. {unlabelledPlays(agg.totalPlays, agg.moodTaggedPlays, "mood")}
                  {moodRest && <> The tick marks each mood's share in the rest of your history.</>}</p>
                <MoodBars items={agg.moods} max={agg.maxMood} total={agg.moodTaggedPlays} rest={moodRest} activeKey={filters.mood} onPick={(k) => setFilter("mood", k)} />
              </div>
              <div className="card">
                <div className="card-head"><h3 className="card-title">Genre balance</h3><span className="card-meta">share of plays · click to filter</span></div>
                <p className="tag-caption">Each play counts once, under the song's main genre. Shares are of labelled plays. {unlabelledPlays(agg.totalPlays, agg.genreTaggedPlays, "genre")}</p>
                <GenreDonut items={agg.genresTop} total={agg.genreTotal} colors={genreColors} activeKey={filters.genre} onPick={(k) => k !== "Other" && setFilter("genre", k)} size={176} active={on("genres")} />
                <GenreCompare story={sound} colors={genreColors} focusLabel={soundLabels.focus} restLabel={soundLabels.rest} activeKey={filters.genre} onPick={(k) => setFilter("genre", k)} />
              </div>
            </div>
          </section>
        </div>

        {/* ── PAGE: Coverage ──────────────────────────────────────── */}
        <div style={{ display: page === "coverage" ? "" : "none" }}>
          <section className="block">
            <div className="grid g-32">
              <div className="card">
                <div className="card-head"><h3 className="card-title">Tags &amp; styles</h3><span className="card-meta">Last.fm + Discogs · click to filter</span></div>
                <TagCloud items={agg.tags} activeKey={filters.tag} onPick={(k) => setFilter("tag", k)} />
              </div>
              <div className="card">
                <div className="card-head"><h3 className="card-title">Enrichment coverage</h3><span className="card-meta">{filtered.length !== tracks.length ? "filtered" : "library"}</span></div>
                <p className="tag-caption">Each track counts once per field. {agg.libraryMoodCaption}</p>
                <CoverageBars rows={agg.coverageRows} total={filtered.length} />
              </div>
            </div>
          </section>
          <section className="block">
            {SaturationChart && <SaturationChart active={page === "coverage"} refreshVersion={refreshVersion} />}
          </section>
        </div>

        {/* ── PAGE: Track Explorer ────────────────────────────────── */}
        <div style={{ display: on("explorer") ? "" : "none" }}>
          <TracksStory rows={filtered} playOf={playOf} tfLabel={_tfLabel(timeframe)} narrowed={filtered.length !== tracks.length} onOpen={setDetail} />
          <FilterBar filters={filters} onRemove={removeFilter} onClear={clearFilters} sort={sort} onSort={setSort} onToggle={setFilter} onRange={setFilterValue} decades={explorerRanges.decades} years={explorerRanges.years} curYear={ANCHOR.curYear} />
          <section className="block">
            <div className="card">
              <div className="card-head">
                <h3 className="card-title">Track explorer</h3>
                <div className="explorer-actions">
                  <button className="icon-btn shuffle-btn" onClick={() => { setSort("shuffle"); setShuffleSeed((s) => s + 1); }} title="Shuffle tracks">
                    <svg key={shuffleSeed} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M16 3h5v5" /><path d="M4 20L21 3" /><path d="M21 16v5h-5" /><path d="M15 15l6 6" /><path d="M4 4l5 5" /></svg>
                    Shuffle
                  </button>
                  <button className="icon-btn" onClick={() => setInfoOpen(true)} title="What do these mean?" aria-label="Legend">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9" /><path d="M12 16v-4" /><path d="M12 8h.01" /></svg>
                    Legend
                  </button>
                  <span className="card-meta">{nf(sorted.length)} tracks</span>
                </div>
              </div>
              <TrackTable rows={sorted} sort={sort} onSort={toggleSort} onPickArtist={(a) => setFilter("artist", a)} playOf={playOf} timeframe={timeframe} onOpen={setDetail} />
            </div>
          </section>
        </div>

        {/* ── PAGE: Scrobble Sync ─────────────────────────────────── */}
        <div style={{ display: page === "sync" ? "" : "none" }}>
          <ScrobbleSync status={syncStatus} now={syncNow} fetchStatus={fetchSyncStatus} onSynced={reloadLiveLibrary} onRefresh={doRefresh} refreshing={refreshing} onLoadFiles={() => fileRef.current && fileRef.current.click()} />
        </div>

        {/* ── Persistent overlays ─────────────────────────────────── */}
        <div className={"dropzone" + (dzShow ? " show" : "")}>
          <div className="dz-inner">
            <div className="dz-t">Drop your library files</div>
            <div className="dz-s">tracks.jsonl &nbsp;·&nbsp; scrobbles.jsonl</div>
          </div>
        </div>
        <div className={"toast" + (toast ? " show" : "")}>{toast}</div>
        {detail && <DetailSheet key={detail.kind + ":" + detail.id} target={detail} onClose={closeDetail} />}

        {infoOpen && ReactDOM.createPortal(
          <div className="modal-scrim" onClick={() => setInfoOpen(false)}>
            <div className="modal" ref={infoRef} role="dialog" aria-modal="true" aria-labelledby="legend-title" tabIndex={-1}
                 onClick={(e) => e.stopPropagation()}>
              <div className="modal-head">
                <h3 className="card-title" id="legend-title">Reading the track explorer</h3>
                <button className="modal-x" onClick={() => setInfoOpen(false)} aria-label="Close">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M18 6L6 18M6 6l12 12" /></svg>
                </button>
              </div>
              <div className="modal-body">
                <div className="legend-group">
                  <div className="legend-gtitle">Mood source <span className="lg-note">how a track's mood tags were assigned</span></div>
                  <div className="legend-item"><span className="msrc manual">manual</span><span>Hand-reviewed in the heavy-bass pass; outranks every other source.</span></div>
                  <div className="legend-item"><span className="msrc audit">audit</span><span>Human-reviewed and corrected — highest confidence.</span></div>
                  <div className="legend-item"><span className="msrc claude_batch">claude</span><span>Classified by the Claude batch labeller from tags, lyrics &amp; audio features.</span></div>
                  <div className="legend-item"><span className="msrc centroid">centroid</span><span>Inferred from audio-feature similarity to labelled tracks — medium confidence.</span></div>
                </div>
                <div className="legend-group">
                  <div className="legend-gtitle">Data coverage <span className="lg-note">the squares keep their order on every row — colour tells you which is which</span></div>
                  {COV_SOURCES.map((c, i) => (
                    <div className="legend-item" key={c.key}>
                      <span className="covdots">
                        {COV_SOURCES.map((o, j) => (
                          <span key={o.key} className={"covdot" + (i === j ? " on" : "")} style={{ "--cov": o.color }}></span>
                        ))}
                      </span>
                      <span><b>{c.label}</b> — {c.note}</span>
                    </div>
                  ))}
                  <div className="legend-item">
                    <span className="covdots"><span className="covdot warn" style={{ "--cov": COV_SOURCES.find((c) => c.key === "moods").color }}></span></span>
                    <span>A <b>hollow</b> square is a source that is present but lower-confidence — today only a centroid-inferred mood.</span>
                  </div>
                  <div className="legend-item">
                    <span className="covdots"><span className="covdot"></span></span>
                    <span>A <b>dim</b> square means that source is missing for the track.</span>
                  </div>
                </div>
                <div className="legend-group">
                  <div className="legend-gtitle">Plays <span className="lg-note">in the timeframe you picked</span></div>
                  <div className="legend-item"><span className="td-plays legend-plays" style={{ "--pw": 0.6 }}><span className="pbar"><i /></span></span><span>The bar under each count compares it with the most played track in the list.</span></div>
                </div>
                <div className="legend-group">
                  <div className="legend-gtitle">Moods <span className="lg-note">grouped into families — warm is energy, blue is low, green is bright</span></div>
                  <div className="mood-key">
                    {Object.keys(MOOD_COLORS).map((m) => (
                      <span className="minimood" key={m} style={{ "--mood": MOOD_COLORS[m] }}>{m}</span>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}

        <TweaksPanel title="Tweaks">
          <TweakSection label="Accent" />
          <TweakColor label="Accent" value={accent} options={ACCENT_OPTIONS} onChange={setAccent} />
          <TweakSection label="Layout" />
          <TweakRadio label="Density" value={density} options={["comfortable", "compact"]} onChange={setDensity} />
          <TweakSection label="Motion" />
          <TweakToggle label="Ambient backdrop" value={ambient} onChange={setAmbient} />
          <TweakToggle label="Pointer effects" value={pointerFx} onChange={setPointerFx} />
        </TweaksPanel>
        </div>
      </div>
    </div>
  );
}

const _REL_UNITS = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]];

function relativeTime(date, now, style = "long") {
  // Clamped: a stamp just ahead of a stale `now` (or a skewed clock) is "just now".
  const secs = Math.min(0, (date.getTime() - now) / 1000);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: style === "narrow" ? "always" : "auto", style });
  for (const [unit, size] of _REL_UNITS) {
    if (Math.abs(secs) >= size) return rtf.format(Math.round(secs / size), unit);
  }
  return "just now";
}

function lastSyncDate(lastSync) {
  if (!lastSync?.synced_at) return null;
  const date = new Date(lastSync.synced_at);
  return isNaN(date) ? null : date;
}

function LastSync({ lastSync, now }) {
  const at = lastSyncDate(lastSync);
  if (!at) {
    return <div className="sync-sub sync-last">Last synced: no successful sync recorded yet</div>;
  }
  const n = lastSync.new;
  return (
    <div className="sync-sub sync-last">
      Last synced <b title={lastSync.synced_at}>{at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</b>
      {" · "}{relativeTime(at, now)}
      {" · "}{n > 0 ? `+${n.toLocaleString()} new scrobble${n !== 1 ? "s" : ""}` : "no new scrobbles"}
    </div>
  );
}

function useSyncStatus(refreshVersion) {
  const [syncStatus, setSyncStatus] = useState(null);
  const [syncNow, setSyncNow] = useState(Date.now);
  const latestRequest = useRef(0);

  const fetchSyncStatus = useCallback(async () => {
    const request = ++latestRequest.current;
    try {
      const r = await fetch("/api/lastfm/status");
      if (!r.ok) return;
      const status = await r.json();
      if (request === latestRequest.current) {
        setSyncStatus(status);
        setSyncNow(Date.now());
      }
    } catch (e) { /* server not running */ }
  }, []);

  useEffect(() => { fetchSyncStatus(); }, [fetchSyncStatus, refreshVersion]);
  useEffect(() => {
    const id = setInterval(() => setSyncNow(Date.now()), 60000);
    return () => { clearInterval(id); latestRequest.current++; };
  }, []);
  return { syncStatus, syncNow, fetchSyncStatus };
}

function ScrobbleSync({ status, now, fetchStatus, onSynced, onRefresh, refreshing, onLoadFiles }) {
  const [syncing, setSyncing] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  const doSync = async () => {
    setSyncing(true);
    setResult(null);
    setError(null);
    try {
      const r = await fetch("/api/lastfm/sync", { method: "POST" });
      const d = await r.json();
      if (!r.ok) {
        setError(d.detail || "Sync failed");
      } else {
        setResult(d);
        // A sync that wrote nothing leaves the library as it was; skip the
        // re-process.
        await Promise.all([fetchStatus(), onSynced && d.new !== 0 ? onSynced() : null]);
      }
    } catch (e) {
      setError("Network error: " + e.message);
    } finally {
      setSyncing(false);
    }
  };

  const notConfigured = status && !status.configured;
  const range = status
    ? (status.first_scrobbled_at ? status.first_scrobbled_at.slice(0, 4) : "—") + "–" + (status.last_scrobbled_at ? status.last_scrobbled_at.slice(0, 4) : "—")
    : null;

  return (
    <section className="block">
      <div className="card sync-card">
        <div className="card-head">
          <h3 className="card-title">Scrobble sync</h3>
          <span className="card-meta">Last.fm API</span>
        </div>
        {status ? (
          <div>
            <div className="sync-stat">{(status.scrobble_count || 0).toLocaleString()} scrobbles</div>
            <div className="sync-sub">{range}</div>
            {status.username && <div className="sync-sub" style={{ marginTop: 4 }}>Account: <b>{status.username}</b></div>}
            <LastSync lastSync={status.last_sync} now={now} />
            {ANCHOR.stale && ANCHOR.dataEnd && (
              <div className="sync-sub">
                Newest play is from <b>{ANCHOR.dataEnd}</b>, over {FRESH_WITHIN_DAYS} days ago, so time windows count back from it.
              </div>
            )}
          </div>
        ) : (
          <div className="sync-sub">Loading status…</div>
        )}
        {notConfigured && (
          <div className="sync-hint">
            Set <code>LASTFM_API_KEY</code> and <code>LASTFM_USERNAME</code> in your <code>.env</code> file to enable live sync.
          </div>
        )}
        <button className="btn-sync" onClick={doSync} disabled={syncing || !!notConfigured}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ width: 16, height: 16 }}>
            <path d="M1 4v6h6"/><path d="M23 20v-6h-6"/><path d="M20.49 9A9 9 0 005.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 013.51 15"/>
          </svg>
          {syncing ? "Syncing…" : "Sync from Last.fm"}
        </button>
        {result && (
          <div className="sync-result">
            {result.new} new scrobble{result.new !== 1 ? "s" : ""} added · {(result.total || 0).toLocaleString()} total
          </div>
        )}
        {error && <div className="sync-result sync-error">{error}</div>}
      </div>
      {/* Occasional maintenance, so it lives here rather than in the app bar (#148). */}
      <div className="card sync-card">
        <div className="card-head">
          <h3 className="card-title">Library</h3>
        </div>
        <div className="sync-sub"><b>Refresh</b> syncs Last.fm and re-runs the enrichment pipeline. <b>Load data</b> opens a local tracks.jsonl or scrobbles.jsonl; dropping the file anywhere on the page works too.</div>
        <div className="sync-actions">
          <button className="btn" onClick={onRefresh} disabled={refreshing}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ animation: refreshing ? "spin 1s linear infinite" : "none" }}><path d="M1 4v6h6"/><path d="M23 20v-6h-6"/><path d="M20.49 9A9 9 0 005.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 013.51 15"/></svg>
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
          <button className="btn" onClick={onLoadFiles}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 3v12m0-12l-4 4m4-4l4 4" /><path d="M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2" /></svg>
            Load data
          </button>
        </div>
      </div>
    </section>
  );
}

function Kpi({ label, val, sub, spark }) {
  return (
    <div className="kpi">
      <span className="kpi-label">{label}</span>
      <span className="kpi-val">{val}</span>
      <span className="kpi-sub">{sub}</span>
      {spark != null && <span className="kpi-spark"><span style={{ width: spark + "%" }}></span></span>}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
