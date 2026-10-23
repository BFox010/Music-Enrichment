/* Presentational chart components. All styling via themes.css classNames + CSS vars. */
const { useMemo, useState, useRef, useLayoutEffect } = React;

/* ── mood colour identity ──
   Pinned by name, not by rank position like genres: a mood must be the same
   colour on every surface (bar, chip, table cell), and those rank differently.
   Fourteen moods are too many for a flat categorical palette, so they form six
   hue families separated by lightness; lightness carries meaning within a
   family (Heavy Bass is the dark end of warm, Dark of blue).
   Same oklch() authoring as dashboard.jsx's genreColorMap, so ambient.js can parse them. */
const MOOD_COLORS = {
  // tender — rose
  "Love":       "oklch(0.74 0.16 12)",
  "Heartbreak": "oklch(0.55 0.15 358)",
  // energy — warm
  "Hype":       "oklch(0.74 0.17 55)",
  "Fast":       "oklch(0.80 0.14 78)",
  "Heavy Bass": "oklch(0.55 0.13 45)",
  // bright — yellow through green
  "Sunny":      "oklch(0.86 0.15 95)",
  "Happy":      "oklch(0.80 0.16 122)",
  "Uplifting":  "oklch(0.76 0.15 150)",
  // calm — low-chroma cyan, deliberately the quietest swatch
  "Slow":       "oklch(0.74 0.09 198)",
  // low — blue through violet
  "Sad":        "oklch(0.68 0.12 248)",
  "Moody":      "oklch(0.62 0.13 278)",
  "Dark":       "oklch(0.53 0.13 292)",
  // movement — magenta
  "Groove":     "oklch(0.66 0.14 318)",
  "Dance":      "oklch(0.72 0.19 340)",
};

/* A mood the classifier or the audit file grows later still gets a stable
   colour rather than falling back to the accent, which would make it look like
   every other unstyled thing. Hash the name to a hue so it is at least
   consistent across surfaces and across reloads. */
function moodColor(name) {
  if (!name) return "var(--accent)";
  const known = MOOD_COLORS[name];
  if (known) return known;
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  return `oklch(0.70 0.12 ${h})`;
}

/* Keyboard parity for a clickable div/span (#119): focusable, Enter or Space
   activates. Pass `pressed` where the target has a selected state. A table
   cell passes role: null so it keeps its own role; a cell is not a button. */
function pressable(onActivate, { pressed, role = "button", label } = {}) {
  const props = {
    tabIndex: 0,
    onClick: onActivate,
    onKeyDown: (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      onActivate(e);
    },
  };
  if (role) props.role = role;
  if (pressed !== undefined) props["aria-pressed"] = !!pressed;
  if (label) props["aria-label"] = label;
  return props;
}

/* ── FLIP: ranked lists travel to their new order ──
   Rows animate to their new positions instead of blinking into place, which is
   what shows you what the filter did — which rows survived, which collapsed.

   "First" is read during render, while the DOM still holds the previous list;
   "Last/Invert/Play" runs in the layout effect. The signature guard keeps that
   DOM read off renders where the order cannot have changed (a search keystroke
   re-renders these without touching their contents), so layout is never forced
   for nothing. */
function useFlipRows(sig) {
  const ref = useRef(null);
  const prev = useRef(null);
  const lastSig = useRef(null);
  const changed = sig !== lastSig.current;
  if (changed) prev.current = window.MOTION ? window.MOTION.captureRects(ref.current) : null;
  useLayoutEffect(() => {
    if (!changed) return;
    lastSig.current = sig;
    if (window.MOTION) window.MOTION.playFlip(ref.current, prev.current);
  });
  return ref;
}

/* ── Ranked horizontal bars (Top Artists) ── */
function HBars({ items, max, activeKey, onPick, unit }) {
  const ref = useFlipRows(items.map((it) => it.key).join("|"));
  return (
    <div className="hbars" ref={ref}>
      {items.map((it, i) => (
        <div
          key={it.key}
          data-flip-key={it.key}
          className={"hbar" + (activeKey === it.key ? " active" : "")}
          {...(onPick ? pressable(() => onPick(it.key), { pressed: activeKey === it.key }) : {})}
          title={`${it.key} — ${it.value.toLocaleString()} ${unit}`}
        >
          <span className="rank num">{i + 1}</span>
          <div className="hbar-main">
            <div className="hbar-name">{it.key}</div>
            <div className="hbar-track"><div className="hbar-fill" style={{ width: (max ? (it.value / max) * 100 : 0) + "%" }}></div></div>
          </div>
          <div className="hbar-val num">{it.value.toLocaleString()}{it.sub != null && <small> · {it.sub}</small>}</div>
        </div>
      ))}
    </div>
  );
}

/* ── Top tracks list ── */
function TrackList({ items, max }) {
  const ref = useFlipRows(items.map((t) => t.i).join("|"));
  return (
    <div className="tracklist" ref={ref}>
      {items.map((t, i) => (
        <div className="trk" key={t.i} data-flip-key={t.i}>
          <span className="trk-rank num">{i + 1}</span>
          <div style={{ minWidth: 0 }}>
            <div className="trk-name">{t.track}</div>
            <div className="trk-artist">{t.artist}</div>
          </div>
          <div className="trk-plays">
            <div className="mini"><span style={{ width: (max ? (t.play / max) * 100 : 0) + "%" }}></span></div>
            <span className="pc num">{t.play}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

/* ── Hour-of-day chart (24 bars), 12-hour am/pm labels ── */
function fmt12(h) {
  const ap = h < 12 ? "am" : "pm";
  let hr = h % 12; if (hr === 0) hr = 12;
  return hr + ap;
}
function fmt12full(h) {
  const ap = h < 12 ? "AM" : "PM";
  let hr = h % 12; if (hr === 0) hr = 12;
  return hr + ":00 " + ap;
}
function HourChart({ data, onPick, activeKey }) {
  const max = Math.max(...data, 1);
  const peak = data.indexOf(max);
  return (
    <div>
      <div className={"hours" + (onPick ? " interactive" : "")}>
        {data.map((v, h) => (
          <div
            className={"hcol" + (h === peak ? " peak" : "") + (activeKey === h ? " sel" : "")}
            key={h}
            {...(onPick ? pressable(() => onPick(h), { pressed: activeKey === h, label: `${fmt12full(h)}, ${v.toLocaleString()} plays` }) : {})}
            title={`${fmt12full(h)} — ${v.toLocaleString()} plays`}
          >
            <div className="hbarv" style={{ height: (v / max) * 100 + "%" }}></div>
          </div>
        ))}
      </div>
      <div className="hours-axis">
        {data.map((_, h) => <span key={h}>{h % 3 === 0 ? fmt12(h) : ""}</span>)}
      </div>
    </div>
  );
}

/* ── Day of week ── */
function DowChart({ data, onPick, activeKey }) {
  const labels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const max = Math.max(...data, 1);
  return (
    <div className="dow">
      {data.map((v, i) => (
        <div
          className={"dowrow" + (onPick ? " clickable" : "") + (activeKey === i ? " sel" : "")}
          key={i}
          {...(onPick ? pressable(() => onPick(i), { pressed: activeKey === i }) : {})}
        >
          <span className="dlabel">{labels[i]}</span>
          <div className="dtrack"><div className="dfill" style={{ width: (v / max) * 100 + "%" }}></div></div>
          <span className="dval num">{v.toLocaleString()}</span>
        </div>
      ))}
    </div>
  );
}

/* ── Seasons ── */
function Seasons({ data, total, onPick, activeKey }) {
  const order = [["winter", "❄"], ["spring", "✿"], ["summer", "☀"], ["fall", "🍂"]];
  const max = Math.max(...Object.values(data), 1);
  return (
    <div className="seasons">
      {order.map(([s, glyph]) => {
        const v = data[s] || 0;
        // A season outside the timeframe has no plays: a bare "0" reads as a
        // real measurement, so it is dashed out and made inert. A selected one
        // stays clickable, or the selection couldn't be undone.
        const empty = v === 0;
        const pickable = onPick && (!empty || activeKey === s);
        return (
          <div
            className={"season season-" + s + (pickable ? " clickable" : "") + (empty ? " s-empty" : "") + (activeKey === s ? " sel" : "")}
            key={s}
            {...(pickable ? pressable(() => onPick(s), { pressed: activeKey === s }) : {})}
          >
            <div className="s-top">
              <span className="s-name">{s}</span>
              <span className="s-glyph">{glyph}</span>
            </div>
            <div className="s-val num">{empty ? "—" : v.toLocaleString()}</div>
            <div className="s-bar"><span style={{ width: (v / max) * 100 + "%" }}></span></div>
            <div className="s-pct num">{empty ? "none in range" : (total ? Math.round((v / total) * 100) : 0) + "% of plays"}</div>
          </div>
        );
      })}
    </div>
  );
}

/* ── Drill-down: top genres/moods for a time slice (overview cards) ── */
function _topN(obj, n) {
  return Object.entries(obj || {}).sort((a, b) => b[1] - a[1]).slice(0, n);
}
function DrillRows({ items, accent, plain, wide }) {
  const max = items.length ? items[0][1] : 1;
  if (!items.length) return <div className="dr-empty">No tagged plays in this slice</div>;
  return (
    <div className={"drill-rows" + (wide ? " wide" : "")}>
      {items.map(([k, v]) => {
        // For tracks (wide+plain), split "Artist — Track" onto two lines so neither gets truncated to nothing.
        let nameNode = k;
        if (wide && plain) {
          const idx = k.indexOf(" — ");
          if (idx > 0) {
            const artist = k.slice(0, idx);
            const title = k.slice(idx + 3);
            nameNode = (
              <>
                <span className="dr-title">{title}</span>
                <span className="dr-artist">{artist}</span>
              </>
            );
          }
        }
        return (
          <div className="drill-row" key={k}>
            <span className={"dr-name" + (plain ? " plain" : "") + (wide ? " wide" : "")} title={k}>{nameNode}</span>
            <div className="dr-track"><div className="dr-fill" style={{ width: (v / max) * 100 + "%", background: (typeof accent === "function" ? accent(k) : accent) || "var(--accent)" }}></div></div>
            <span className="dr-val num">{v.toLocaleString()}</span>
          </div>
        );
      })}
    </div>
  );
}
/* Radial (polar) clock of plays-by-hour for a slice — visually distinct from
   the linear "When the music plays" bars. Pure SVG, no ECharts. */
function RadialHours({ data, accent }) {
  const arr = (Array.isArray(data) && data.length === 24) ? data : new Array(24).fill(0);
  const total = arr.reduce((a, b) => a + b, 0);
  if (!total) return <div className="dr-empty">No time-of-day data in this slice</div>;
  const max = Math.max(...arr, 1);
  const peak = arr.indexOf(max);
  const cx = 108, cy = 108, innerR = 20, maxR = 86, tickR = 100;
  const pol = (r, a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const ang = (h) => (h / 24) * 2 * Math.PI - Math.PI / 2;
  const wedge = (h, v) => {
    const r = innerR + (maxR - innerR) * (v / max);
    const a0 = ang(h) + 0.014, a1 = ang(h + 1) - 0.014;
    const [x0, y0] = pol(innerR, a0), [x1, y1] = pol(r, a0);
    const [x2, y2] = pol(r, a1), [x3, y3] = pol(innerR, a1);
    return `M${x0},${y0} L${x1},${y1} A${r},${r} 0 0 1 ${x2},${y2} L${x3},${y3} A${innerR},${innerR} 0 0 0 ${x0},${y0} Z`;
  };
  const ticks = [["12a", 0], ["6a", 6], ["12p", 12], ["6p", 18]];
  return (
    <div className="radial-hours">
      <svg viewBox="0 0 216 216" role="img" aria-label="Scrobbles by time of day">
        <circle cx={cx} cy={cy} r={maxR} className="rh-ring" />
        <circle cx={cx} cy={cy} r={innerR} className="rh-ring" />
        {arr.map((v, h) => (
          <path key={h} d={wedge(h, v)} className={"rh-wedge" + (h === peak ? " peak" : "")}
                style={{ fill: h === peak ? "var(--good)" : (accent || "var(--accent)"), fillOpacity: 0.35 + 0.6 * (v / max) }}>
            <title>{fmt12full(h)} — {v.toLocaleString()} plays</title>
          </path>
        ))}
        {ticks.map(([lab, h]) => {
          const [tx, ty] = pol(tickR, ang(h));
          return <text key={h} x={tx} y={ty} className="rh-tick" dominantBaseline="middle" textAnchor="middle">{lab}</text>;
        })}
      </svg>
    </div>
  );
}
function DrillPanel({ label, slice, onClose, views }) {
  const [view, setView] = useState("tags"); // "tags" | "tracks"
  const genres = _topN(slice && slice.genres, 6);
  const moods = _topN(slice && slice.moods, 6);
  const tracks = _topN(slice && slice.tracks, 8);
  const showTracks = views && view === "tracks";
  return (
    <div className="drill-panel">
      <div className="drill-head">
        <span className="drill-eyebrow">Drill-down</span>
        <span className="drill-title">{label}</span>
        <span className="drill-sub num">{((slice && slice.total) || 0).toLocaleString()} plays</span>
        <button className="drill-x" onClick={onClose} aria-label="Close drill-down">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M18 6L6 18M6 6l12 12" /></svg>
        </button>
      </div>
      {views && (
        <div className="drill-views">
          <div className="seg" role="group">
            <button aria-pressed={view === "tags"} onClick={() => setView("tags")}>Genres &amp; moods</button>
            <button aria-pressed={view === "tracks"} onClick={() => setView("tracks")}>Tracks &amp; time</button>
          </div>
        </div>
      )}
      {showTracks ? (
        <div className="drill-cols">
          <div className="drill-col">
            <div className="drill-coltitle">Top tracks</div>
            <DrillRows items={tracks} accent="var(--accent-2)" plain wide />
          </div>
          <div className="drill-col">
            <div className="drill-coltitle">Scrobbles by time of day</div>
            <RadialHours data={slice && slice.byHour} accent="var(--accent)" />
          </div>
        </div>
      ) : (
      <div className="drill-cols">
        <div className="drill-col">
          <div className="drill-coltitle">Top genres</div>
          <DrillRows items={genres} accent="var(--accent)" />
        </div>
        <div className="drill-col">
          <div className="drill-coltitle">Top moods</div>
          <DrillRows items={moods} accent={moodColor} />
        </div>
      </div>
      )}
    </div>
  );
}

/* ── Audio-feature extremes: top/bottom tracks per feature ──
   Front-end only: reads t.af off the normalized `tracks` array, so no extra
   endpoint. Colors mirror the Audio Features histograms. */
const AUDIO_FEATURES = [
  ["energy",       "Energy",       "#e040fb", "How intense and active a track feels — loud, fast, and noisy scores high; calm and mellow scores low."],
  ["valence",      "Valence",      "#40c4ff", "The musical positivity a track conveys — cheerful and upbeat scores high; sad or moody scores low."],
  ["danceability", "Danceability", "#69f0ae", "How suited a track is for dancing, based on tempo, rhythm steadiness, and beat strength."],
  ["acousticness", "Acousticness", "#ffab40", "Confidence that a track is acoustic — organic, unplugged recordings score high; electronic ones score low."],
];
function afxValue(value) {
  return Number.isFinite(value) ? value.toFixed(3) : "—";
}
function afxSource(source) {
  return source === "reccobeats" ? "ReccoBeats" : source === "exportify" ? "Spotify via Exportify" : source || "Source unavailable";
}
function AfxRows({ items, color, tail }) {
  if (!items.length) return <div className="dr-empty">No tracks with this feature</div>;
  return (
    <div className="afx-rows">
      {items.map((t, i) => (
        <details className="afx-item" key={t.i}>
          <summary className="afx-row">
            <span className="afx-rank num">{i + 1}</span>
            <span className="afx-meta">
              <span className="afx-track" title={t.track}>{t.track}</span>
              <span className="afx-artist" title={t.artist}>{t.artist}</span>
            </span>
            <span className="afx-val">{afxValue(t._v)} · {tail} {Math.max(1, Math.ceil(tail === "top" ? t._topPercent : t._bottomPercent))}%</span>
            <span className="afx-bar" aria-hidden="true"><span style={{ left: (t._percentile * 100) + "%", background: color }} /></span>
          </summary>
          <div className="afx-detail">
            <div className="afx-detail-name">{t.track} — {t.artist}</div>
            <dl className="afx-values">
              {AUDIO_FEATURES.map(([k, l]) => <div key={k}><dt>{l}</dt><dd>{afxValue(t.af[k])}</dd></div>)}
              {Number.isFinite(t.af.tempo) && <div><dt>Tempo</dt><dd>{t.af.tempo.toFixed(1)} BPM</dd></div>}
              {Number.isFinite(t.af.loudness) && <div><dt>Loudness</dt><dd>{t.af.loudness.toFixed(1)} dB</dd></div>}
              {(t.af.mode === 0 || t.af.mode === 1) && <div><dt>Mode</dt><dd>{t.af.mode === 1 ? "Major" : "Minor"}</dd></div>}
            </dl>
            <p>{afxSource(t.af.source)} · model estimates</p>
            {audioMoodQuadrant(t.af.energy, t.af.valence) && <p>Energy × valence: {audioMoodQuadrant(t.af.energy, t.af.valence).toLowerCase()} (midpoint sketch).</p>}
          </div>
        </details>
      ))}
    </div>
  );
}
function AfxExplainer({ distributions, sources }) {
  const [open, setOpen] = useState(() => typeof window.matchMedia === "function" && window.matchMedia("(min-width: 769px)").matches);
  return (
    <details className="afx-help" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>How this works</summary>
      <div className="afx-help-body">
        <ul>
          {AUDIO_FEATURES.map(([k, l, , description]) => {
            const rated = distributions[k];
            const low = rated[0], high = rated[rated.length - 1];
            return <li key={k}><strong>{l}.</strong> {description} {low && high ? <span className="afx-example">Low: {low.track} — {low.artist} ({afxValue(low._v)}). High: {high.track} — {high.artist} ({afxValue(high._v)}).</span> : "No rated examples in this library."}</li>;
          })}
        </ul>
        <p>All four scales run from 0 to 1. These are model estimates from audio analysis, not hand labels. Sources in this library: {sources.length ? sources.map(afxSource).join(", ") : "unavailable"}. Expand a row for its source and inputs.</p>
        <div className="afx-quadrant" role="group" aria-label="Energy by valence, midpoint 0.5">
          <div className="afx-quadrant-axis">Energy × valence · midpoint 0.5</div>
          <div><strong>{audioMoodQuadrant(0.75, 0.25)}</strong><span>High energy · low valence</span></div>
          <div><strong>{audioMoodQuadrant(0.75, 0.75)}</strong><span>High energy · high valence</span></div>
          <div><strong>{audioMoodQuadrant(0.25, 0.25)}</strong><span>Low energy · low valence</span></div>
          <div><strong>{audioMoodQuadrant(0.25, 0.75)}</strong><span>Low energy · high valence</span></div>
        </div>
        <p>Energy and valence help inform mood tags, as in the scatter above. This quadrant is a simplified guide, not a mood verdict. Danceability and acousticness are separate axes.</p>
      </div>
    </details>
  );
}
// `tracks` arrives already narrowed to the shared timeframe (dashboard.jsx).
function AudioFeatureExtremes({ tracks, n = 100 }) {
  const [feat, setFeat] = useState("energy");
  const [key, label, color, desc] = AUDIO_FEATURES.find(([k]) => k === feat) || AUDIO_FEATURES[0];
  const libraryTracks = tracks || [];
  const distributions = useMemo(() => Object.fromEntries(AUDIO_FEATURES.map(([k]) => [k, audioFeatureDistribution(libraryTracks, k)])), [libraryTracks]);
  const sources = useMemo(() => [...new Set((libraryTracks || []).filter((t) => t.af).map((t) => t.af.source || "Source unavailable"))].sort(), [libraryTracks]);
  const rated = distributions[key];
  // Descending groups retain the alphabetical order within exact ties.
  const top = useMemo(() => [...rated].sort((a, b) => b._v - a._v).slice(0, n), [rated, n]);
  const bottom = rated.slice(0, n);
  const count = rated.length;

  return (
    <section className="block">
      <div className="card">
        <div className="card-head">
          <h3 className="card-title">Audio-feature extremes</h3>
          <div className="card-tools">
            <div className="seg seg-sm" role="group">
              {AUDIO_FEATURES.map(([k, l]) => (
                <button key={k} aria-pressed={feat === k} onClick={() => setFeat(k)}>{l}</button>
              ))}
            </div>
            <span className="card-meta">top &amp; bottom {n} · {count.toLocaleString()} rated tracks</span>
          </div>
        </div>
        <AfxExplainer distributions={distributions} sources={sources} />
        <p style={{ margin: "0 0 16px", fontSize: 12.5, lineHeight: 1.55, color: "var(--muted-s)", maxWidth: 640 }}>{desc}</p>
        <p className="afx-reading">The % is where a track sits in your library; the strip marks it from lowest to highest. Tap a row for all four values.</p>
        <div className="afx-grid">
          <div>
            <div className="afx-col-title">Most {label.toLowerCase()}</div>
            <div className="afx-scroll"><AfxRows items={top} color={color} tail="top" /></div>
          </div>
          <div>
            <div className="afx-col-title">Least {label.toLowerCase()}</div>
            <div className="afx-scroll"><AfxRows items={bottom} color={color} tail="bottom" /></div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ── Seasonal favorites: 4-up genres/moods/tracks per season ── */
const SEASON_TOP_TRACKS = 20;

/* Which edges of a scroll box hide rows, so the fade marks a scroll region and
   not the end of the list. Rows are fixed-height, so the count alone moves the
   scroll extent. */
function useScrollEdges(ref, rowCount) {
  const [edges, setEdges] = useState({ above: false, below: false });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const update = () => {
      const above = el.scrollTop > 1;
      const below = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
      setEdges((p) => (p.above === above && p.below === below ? p : { above, below }));
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    // The page mounts hidden (0 height); showing it resizes the box.
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    if (ro) ro.observe(el);
    return () => { el.removeEventListener("scroll", update); if (ro) ro.disconnect(); };
  }, [rowCount]);
  return edges;
}

function SeasonTracks({ tracks, label }) {
  const ref = useRef(null);
  const { above, below } = useScrollEdges(ref, tracks.length);
  const tmax = tracks.length ? tracks[0][1] : 1;
  const scrolls = above || below;
  return (
    <div ref={ref} className={"tracklist mini-tl" + (above ? " more-above" : "") + (below ? " more-below" : "")}
         tabIndex={scrolls ? 0 : undefined} role={scrolls ? "region" : undefined} aria-label={scrolls ? label : undefined}>
      {tracks.length ? tracks.map(([key, plays], i) => {
        const parts = key.split(" — ");
        const artist = parts.shift(); const title = parts.join(" — ");
        return (
          <div className="trk" key={key}>
            <span className="trk-rank num">{i + 1}</span>
            <div style={{ minWidth: 0 }}>
              <div className="trk-name">{title || artist}</div>
              <div className="trk-artist">{title ? artist : ""}</div>
            </div>
            <div className="trk-plays">
              <div className="mini"><span style={{ width: (plays / tmax) * 100 + "%" }}></span></div>
              <span className="pc num">{plays}</span>
            </div>
          </div>
        );
      }) : <div className="dr-empty">—</div>}
    </div>
  );
}

function SeasonalFavorites({ drill }) {
  const order = [["winter", "❄", "Winter"], ["spring", "✿", "Spring"], ["summer", "☀", "Summer"], ["fall", "🍂", "Fall"]];
  if (!drill || !drill.season) {
    return <div className="empty"><div className="big">No seasonal data yet</div><div>Load your library (tracks + scrobbles) to see seasonal favorites.</div></div>;
  }
  return (
    <div className="grid g-2 seasonal-grid">
      {order.map(([key, glyph, name]) => {
        const s = drill.season[key] || { genres: {}, moods: {}, tracks: {}, total: 0 };
        const genres = _topN(s.genres, 4), moods = _topN(s.moods, 4), tracks = _topN(s.tracks, SEASON_TOP_TRACKS);
        return (
          <div className={"card season-card season-" + key} key={key}>
            <div className="card-head norule">
              <h3 className="card-title">{name} <span className="season-glyph">{glyph}</span></h3>
              <span className="card-meta">{(s.total || 0).toLocaleString()} plays</span>
            </div>
            <div className="season-sub">Top genres</div>
            <div className="season-chips">
              {genres.length ? genres.map(([g, n]) => <span className="tagchip" key={g}>{g}<span className="tc-n num">{n}</span></span>) : <span className="dr-empty">—</span>}
            </div>
            <div className="season-sub">Top moods</div>
            <div className="season-chips">
              {moods.length ? moods.map(([m, n]) => <span className="tagchip mood-chip" key={m} style={{ "--mood": moodColor(m) }}>{m}<span className="tc-n num">{n}</span></span>) : <span className="dr-empty">—</span>}
            </div>
            <div className="season-sub">Most played</div>
            <SeasonTracks tracks={tracks} label={name + " most played"} />
          </div>
        );
      })}
    </div>
  );
}

/* ── Mood distribution ── */
function MoodBars({ items, max, activeKey, onPick }) {
  /* Each bar splits the curated share (OWNER_MOOD_SOURCES in dashboard.jsx)
     from the classifier-inferred share. The classifier may emit only the moods
     it can predict, so those draw on one more source than the withheld ones;
     without the split that asymmetry reads as a fact about your taste. */
  const ref = useFlipRows(items.map((m) => m.key).join("|"));
  return (
    <div className="moods" ref={ref}>
      {items.map((m) => {
        const pct = (v) => (max ? (v / max) * 100 : 0);
        const owned = m.owned != null ? m.owned : m.value;
        const inferred = Math.max(0, m.value - owned);
        const inferredPct = m.value > 0 ? Math.round((inferred / m.value) * 100) : 0;
        return (
          <div
            key={m.key}
            data-flip-key={m.key}
            className={"moodrow" + (activeKey === m.key ? " active" : "")}
            style={{ "--mood": moodColor(m.key) }}
            {...(onPick ? pressable(() => onPick(m.key), { pressed: activeKey === m.key }) : {})}
            title={`${m.key} — ${Math.round(m.value).toLocaleString()} plays`
              + (inferred > 0 ? ` · ${inferredPct}% inferred by classifier` : " · all hand-labelled")}
          >
            <span className="m-name">{m.key}</span>
            <div className="m-track">
              <div className="m-fill" style={{ width: pct(owned) + "%", background: m.color || moodColor(m.key) }}></div>
              <div
                className="m-fill m-fill-inferred"
                style={{
                  width: pct(inferred) + "%",
                  background: m.color || moodColor(m.key),
                  opacity: 0.38,
                }}
              ></div>
            </div>
            <span className="m-val num">{Math.round(m.value).toLocaleString()}</span>
          </div>
        );
      })}
    </div>
  );
}

/* ── Genre donut (SVG) + legend ── */
function GenreDonut({ items, total, colors, activeKey, onPick, size = 132 }) {
  const legendRef = useFlipRows(items.map((it) => it.key).join("|"));
  const r = size / 2;
  const stroke = size * 0.17;
  const radius = r - stroke / 2 - 1;
  const circ = 2 * Math.PI * radius;
  let offset = 0;
  const segs = items.map((it) => {
    const frac = total ? it.value / total : 0;
    const seg = { ...it, frac, dash: frac * circ, offset };
    offset += frac * circ;
    return seg;
  });
  return (
    <div className="donut-wrap">
      <div className="donut" style={{ width: size, height: size }}>
        <svg width={size} height={size} style={{ transform: "rotate(-90deg)" }} role="img"
             aria-label={"Genre share of plays: " + segs.map((s) => `${s.key} ${Math.round(s.frac * 100)}%`).join(", ")}>
          <circle cx={r} cy={r} r={radius} fill="none" stroke="var(--track-bg)" strokeWidth={stroke} />
          {segs.map((s) => (
            <circle
              key={s.key}
              cx={r} cy={r} r={radius} fill="none"
              stroke={colors[s.key] || "var(--accent)"}
              strokeWidth={activeKey === s.key ? stroke + 3 : stroke}
              strokeDasharray={`${Math.max(s.dash - 1.5, 0)} ${circ}`}
              strokeDashoffset={-s.offset}
              style={{ transition: "stroke-width .2s, stroke-dasharray .5s", cursor: "pointer", opacity: activeKey && activeKey !== s.key ? 0.4 : 1 }}
              onClick={() => onPick && onPick(s.key)}
            />
          ))}
        </svg>
        <div className="donut-center">
          <div className="dc-num num">{items.length}</div>
          <div className="dc-lab">genres</div>
        </div>
      </div>
      <div className="donut-legend" ref={legendRef}>
        {segs.map((s) => (
          <div key={s.key} data-flip-key={s.key} className={"glegend" + (activeKey === s.key ? " active" : "")}
               {...(onPick ? pressable(() => onPick(s.key), { pressed: activeKey === s.key }) : {})}>
            <span className="sw" style={{ background: colors[s.key] }}></span>
            <span className="gname">{s.key}</span>
            <span className="gval num">{Math.round(s.frac * 100)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ── Tag cloud (ranked chips) ── */
function TagCloud({ items, activeKey, onPick }) {
  const ref = useFlipRows(items.map((t) => t.key).join("|"));
  return (
    <div className="tagcloud" ref={ref}>
      {items.map((t) => (
        <div key={t.key} data-flip-key={t.key} className={"tagchip" + (activeKey === t.key ? " active" : "")}
             {...(onPick ? pressable(() => onPick(t.key), { pressed: activeKey === t.key }) : {})}>
          {t.key}<span className="tc-n num">{Math.round(t.value).toLocaleString()}</span>
        </div>
      ))}
    </div>
  );
}

/* ── Coverage bars ── */
function CoverageBars({ rows, total }) {
  return (
    <div className="coverage">
      {rows.map((r) => {
        const pct = total ? (r.value / total) * 100 : 0;
        const color = pct >= 75 ? "var(--good)" : pct >= 50 ? "var(--accent)" : "var(--warn)";
        return (
          <div className="covrow" key={r.label}>
            <div className="cov-top">
              <span className="cov-label">{r.label}</span>
              <span className="cov-pct num">{pct.toFixed(1)}% <small>· {r.value.toLocaleString()}</small></span>
            </div>
            <div className="cov-track"><div className="cov-fill" style={{ width: pct + "%", background: color }}></div></div>
          </div>
        );
      })}
    </div>
  );
}

Object.assign(window, { MOOD_COLORS, moodColor, pressable, HBars, TrackList, HourChart, DowChart, Seasons, MoodBars, GenreDonut, TagCloud, CoverageBars, DrillPanel, SeasonalFavorites });
