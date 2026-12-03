/* Presentational chart components. All styling via themes.css classNames + CSS vars. */
const { useMemo, useState, useRef, useLayoutEffect } = React;

function topEntries(map, n) {
  return Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, n).map(([key, value]) => ({ key, value }));
}

// Split one play across its labels so tracks with more labels carry the same weight.
function addPlayMass(bucket, keys, plays) {
  if (!keys?.length || plays <= 0) return;
  const share = plays / keys.length;
  for (const k of keys) bucket[k] = (bucket[k] || 0) + share;
}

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
          <AlbumArt album={it.key} src={it.art || artSrc(it.key)} size={30} />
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
          <AlbumArt album={t.album || t.track} src={t.art || artSrc(t.artist, t.track)} size={34} />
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
const AFX_DETAIL_FEATURES = [
  ...AUDIO_FEATURES.map(([key, label]) => [key, label, afxValue]),
  ["speechiness", "Speechiness", afxValue],
  ["instrumentalness", "Instrumentalness", afxValue],
  ["liveness", "Liveness", afxValue],
  ["tempo", "Tempo", (v) => `${v.toFixed(1)} BPM`],
  ["loudness", "Loudness", (v) => `${v.toFixed(1)} dB`],
];
function afxValue(value) {
  return Number.isFinite(value) ? value.toFixed(3) : "—";
}
function afxSource(source) {
  return source === "reccobeats" ? "ReccoBeats" : source === "exportify" ? "Spotify via Exportify" : source || "Source unavailable";
}
function AfxUnusual({ track, feature, ranges }) {
  const genre = track.genres?.[0];
  const range = ranges[feature].get(genre);
  const value = track.af[feature];
  if (!range || !Number.isFinite(value) || (value >= range[0] && value <= range[1])) return null;
  return <span className="afx-unusual" title="Outside the 5th–95th percentile for this primary genre. The audio data may match a different recording.">unusual for {genre}</span>;
}

function AfxRows({ items, color, tail, feature, ranges }) {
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
            <AfxUnusual track={t} feature={feature} ranges={ranges} />
            <span className="afx-bar" aria-hidden="true"><span style={{ left: (t._percentile * 100) + "%", background: color }} /></span>
          </summary>
          <div className="afx-detail">
            <div className="afx-detail-name">{t.track} — {t.artist}</div>
            <dl className="afx-values">
              {AFX_DETAIL_FEATURES.map(([k, l, format], i) => (
                (i < AUDIO_FEATURES.length || Number.isFinite(t.af[k])) && (
                  <div key={k}>
                    <dt>{l}</dt>
                    <dd>{format(t.af[k])}<AfxUnusual track={t} feature={k} ranges={ranges} /></dd>
                  </div>
                )
              ))}
              {(t.af.mode === 0 || t.af.mode === 1) && <div><dt>Mode</dt><dd>{t.af.mode === 1 ? "Major" : "Minor"}</dd></div>}
            </dl>
            <p>{afxSource(t.af.source)} · model estimates</p>
          </div>
        </details>
      ))}
    </div>
  );
}
function AfxExplainer({ distributions, sources, quadrants }) {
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
        <p>0–1 model estimates ({sources.length ? sources.map(afxSource).join(", ") : "source unknown"}), not hand labels.</p>
        <div className="afx-quadrant" role="group" aria-label="Energy by valence, midpoint 0.5">
          <div className="afx-quadrant-axis">Energy × valence · midpoint 0.5</div>
          {[
            [0.75, 0.25, "High energy · low valence"],
            [0.75, 0.75, "High energy · high valence"],
            [0.25, 0.25, "Low energy · low valence"],
            [0.25, 0.75, "Low energy · high valence"],
          ].map(([energy, valence, label]) => (
            <div key={label}>
              <strong>{quadrants.get(audioMoodQuadrant(energy, valence))?.join(" · ") || "No classifier tags"}</strong>
              <span>{label}</span>
            </div>
          ))}
        </div>
        <p>Most common mood tags in each quadrant.</p>
      </div>
    </details>
  );
}
function AudioFeatureExtremes({ tracks, isInWindow = () => true, n = 100 }) {
  const [feat, setFeat] = useState("energy");
  const [key, label, color, desc] = AUDIO_FEATURES.find(([k]) => k === feat) || AUDIO_FEATURES[0];
  const distributions = useMemo(() => Object.fromEntries(AUDIO_FEATURES.map(([k]) => [k, audioFeatureDistribution(tracks, k)])), [tracks]);
  const ranges = useMemo(() => Object.fromEntries(AFX_DETAIL_FEATURES.map(([k]) => [k, audioGenreRanges(tracks, k)])), [tracks]);
  const quadrants = useMemo(() => audioQuadrantMoods(tracks), [tracks]);
  const sources = useMemo(() => [...new Set(tracks.filter((t) => t.af).map((t) => t.af.source || "Source unavailable"))].sort(), [tracks]);
  const rated = useMemo(() => distributions[key].filter(isInWindow), [distributions, key, isInWindow]);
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
        <AfxExplainer distributions={distributions} sources={sources} quadrants={quadrants} />
        <p style={{ margin: "0 0 16px", fontSize: 12.5, lineHeight: 1.55, color: "var(--muted-s)", maxWidth: 640 }}>{desc}</p>
        <p className="afx-reading">% = position in your library.</p>
        <div className="afx-grid">
          <div>
            <div className="afx-col-title">Most {label.toLowerCase()}</div>
            <div className="afx-scroll"><AfxRows items={top} color={color} tail="top" feature={key} ranges={ranges} /></div>
          </div>
          <div>
            <div className="afx-col-title">Least {label.toLowerCase()}</div>
            <div className="afx-scroll"><AfxRows items={bottom} color={color} tail="bottom" feature={key} ranges={ranges} /></div>
          </div>
        </div>
      </div>
    </section>
  );
}

function genreListeningBaseline(tracks, playAll) {
  const moods = Object.create(null), genres = Object.create(null);
  let moodTotal = 0, genreTotal = 0;
  for (const track of tracks) {
    const plays = playAll(track);
    if (plays <= 0) continue;
    addPlayMass(moods, track.moods, plays);
    addPlayMass(genres, track.genres, plays);
    if (track.moods?.length) moodTotal += plays;
    if (track.genres?.length) genreTotal += plays;
  }
  return { moods, genres, moodTotal, genreTotal };
}

function GenresStat({ label, item, total, pastValue, pastTotal, color }) {
  const share = item.value / total * 100;
  const delta = pastTotal ? Math.round(share - (pastValue || 0) / pastTotal * 100) : null;
  const name = `${label} · ${item.key}`;
  const unit = label === "Top mood" ? "mood-tagged plays" : "genre-tagged plays";
  return (
    <div className="genres-stat" style={{ "--genres-color": color }}
         title={`${name}. Share of ${unit}. Deltas are percentage points vs all time.`}>
      <span className="genres-stat-label">{name}</span>
      <strong className="genres-stat-value num">{Math.round(share)}%</strong>
      {delta !== null && <span className="genres-stat-delta num">{delta > 0 ? "+" : ""}{delta} pts vs all time</span>}
    </div>
  );
}

function GenresPage({ agg, tracks, playOf, playAll, timeframe, label, colors, filters, onFilter }) {
  const { moods, taggedPlays, moodCoverage, genresTop, genreTotal, genreCount } = agg;
  const compare = timeframe !== "all";
  const baseline = useMemo(() => compare ? genreListeningBaseline(tracks, playAll) : null, [compare, tracks, playAll]);
  const tags = useMemo(() => {
    const counts = Object.create(null);
    for (const t of tracks) addPlayMass(counts, [...(t.tags || []), ...(t.styles || [])], playOf(t));
    return topEntries(counts, 24);
  }, [tracks, playOf]);
  const mood = moods[0];
  const genre = genresTop.find((g) => g.key !== "Other");
  const moodTint = moodColor(mood?.key);
  const genreTint = colors[genre?.key] || "var(--accent)";

  return (
    <div className="genres-page" style={{ "--genres-mood": moodTint, "--genres-genre": genreTint }}>
      <Reveal className="card genres-hero">
        <div className="genres-period">{label}</div>
        <h2 className="genres-headline" title="Leading mood and genre by play share">
          {mood && <strong>{mood.key}</strong>}
          {mood && genre && <span> &amp; </span>}
          {genre && <strong>{genre.key}</strong>}
          {!mood && !genre && "None"}
        </h2>
        {(mood || genre) && (
          <div className="genres-stats">
            {mood && <GenresStat label="Top mood" item={mood} total={taggedPlays} color={moodTint}
              pastValue={baseline?.moods[mood.key]} pastTotal={baseline?.moodTotal} />}
            {genre && <GenresStat label="Top genre" item={genre} total={genreTotal} color={genreTint}
              pastValue={baseline?.genres[genre.key]} pastTotal={baseline?.genreTotal} />}
          </div>
        )}
      </Reveal>
      <div className="genres-grid">
        <Reveal className="card genres-card">
          <div className="card-head">
            <h3 className="card-title">Mood spectrum</h3>
            <span className="card-meta" title="Share of plays with a mood label">{Math.round(moodCoverage * 100)}% tagged</span>
          </div>
          <MoodBars items={moods} total={taggedPlays} timeframe={timeframe}
            activeKey={filters.mood} onPick={(key) => onFilter("mood", key)} />
          {moods.length > 0 && (
            <div className="genres-mood-key" title="Solid for curated mood labels. Hatched for classifier labels.">
              <span><i aria-hidden="true" /> Curated</span>
              <span><i className="genres-hatch" aria-hidden="true" /> Inferred</span>
            </div>
          )}
        </Reveal>
        <div className="genres-side">
          <Reveal className="card genres-card">
            <div className="card-head">
              <h3 className="card-title">Genre balance</h3>
              <span className="card-meta" title="Share of plays with a genre label, split across the track's genres">Play share</span>
            </div>
            <GenreDonut items={genresTop} total={genreTotal} count={genreCount} colors={colors} timeframe={timeframe}
              activeKey={filters.genre} onPick={(key) => onFilter("genre", key)} />
          </Reveal>
          <Reveal className="card genres-card genres-tags">
            <div className="card-head">
              <h3 className="card-title">Tags &amp; styles</h3>
              <span className="card-meta" title="Plays split across Last.fm tags and Discogs styles">Play weighted</span>
            </div>
            {tags.length ? <TagCloud items={tags} activeKey={filters.tag} as="button"
              onPick={(key) => onFilter("tag", key)} /> : <div className="genres-empty">None</div>}
          </Reveal>
        </div>
      </div>
    </div>
  );
}

function MoodBars({ items, total, timeframe, activeKey, onPick }) {
  const ref = useFlipRows(items.map((m) => m.key).join("|"));
  if (!items.length) return <div className="genres-empty">None</div>;
  const max = items[0].value;
  return (
    <div className="genres-moods" ref={ref} role="group" aria-label="Mood share of mood-tagged plays"
         title="Bar lengths relative to the top mood">
      {items.map((m, i) => {
        const share = Math.round(m.value / total * 100);
        const owned = (m.owned ?? m.value) / m.value * 100;
        const inferred = Math.round(100 - owned);
        return (
          <button
            type="button"
            key={m.key}
            data-flip-key={m.key}
            className="genres-mood-row"
            style={{ "--genres-color": moodColor(m.key), "--genres-delay": Math.min(i, 8) * 18 + "ms" }}
            onClick={() => onPick(m.key)}
            aria-pressed={activeKey === m.key}
            aria-label={`${m.key}, ${share}% of mood-tagged plays, ${inferred}% inferred`}
            title={`${m.key} · ${Math.round(m.value).toLocaleString()} weighted plays · ${inferred}% inferred`}
          >
            <span className="genres-name">{m.key}</span>
            <span className="genres-bar" aria-hidden="true">
              <span className="genres-bar-grow" key={timeframe}>
                <span className="genres-bar-fill" style={{ width: m.value / max * 100 + "%" }}>
                  <span style={{ width: owned + "%" }} />
                  <span className="genres-hatch" />
                </span>
              </span>
            </span>
            <span className="genres-share num">{share}%</span>
          </button>
        );
      })}
    </div>
  );
}

function GenreDonut({ items, total, count, colors, timeframe, activeKey, onPick }) {
  const legendRef = useFlipRows(items.map((it) => it.key).join("|"));
  const sweepId = "genres-sweep-" + React.useId();
  if (!items.length) return <div className="genres-empty">None</div>;
  let offset = 0;
  const segs = items.map((it) => {
    const share = it.value / total * 100;
    const gap = items.length > 1 ? Math.min(0.55, share / 3) : 0;
    const color = colors[it.key] || "var(--accent)";
    const seg = { ...it, share, dash: share - gap, offset, color };
    offset += share;
    return seg;
  });
  return (
    <div className="genres-balance">
      <div className="genres-donut">
        <svg viewBox="0 0 200 200" role="img"
             aria-label={`Genre share of genre-tagged plays (${count} genres): ` + segs.map((s) => `${s.key} ${Math.round(s.share)}%`).join(", ")}>
          <defs>
            <mask id={sweepId} maskUnits="userSpaceOnUse" x="0" y="0" width="200" height="200">
              <circle key={timeframe} className="genres-sweep" cx="100" cy="100" r="82" pathLength="100"
                fill="none" stroke="white" strokeWidth="32" strokeDasharray="100 100" />
            </mask>
          </defs>
          <circle cx="100" cy="100" r="82" fill="none" stroke="var(--track-bg)" strokeWidth="22" />
          <circle cx="100" cy="100" r="64" fill="none" stroke="var(--line)" />
          <g mask={`url(#${sweepId})`}>
            {segs.map((s) => (
              <circle key={s.key} className="genres-segment" cx="100" cy="100" r="82" pathLength="100" fill="none"
                stroke={s.color} strokeWidth={activeKey === s.key ? 26 : 22}
                strokeDasharray={`${s.dash} 100`} strokeDashoffset={-s.offset}
                opacity={activeKey && activeKey !== s.key ? 0.4 : 1}
                style={{ cursor: s.key === "Other" ? undefined : "pointer" }}
                onClick={s.key === "Other" ? undefined : () => onPick(s.key)} />
            ))}
          </g>
        </svg>
        <div className="genres-donut-center" aria-hidden="true">
          <strong className="num">{count}</strong>
          <span>{count === 1 ? "genre" : "genres"}</span>
        </div>
      </div>
      <div className="genres-legend" ref={legendRef} role="group" aria-label="Genre filters">
        {segs.map((s) => {
          const Row = s.key === "Other" ? "div" : "button";
          const share = Math.round(s.share) + "%";
          return (
            <Row key={s.key} data-flip-key={s.key} className="genres-genre-row" title={`${s.key} · ${share}`}
                 {...(Row === "button" && { type: "button", onClick: () => onPick(s.key), "aria-pressed": activeKey === s.key })}>
              <span className="genres-swatch" style={{ background: s.color }} aria-hidden="true" />
              <span className="genres-name">{s.key}</span>
              <span className="genres-share num">{share}</span>
            </Row>
          );
        })}
      </div>
    </div>
  );
}

/* ── Tag cloud (ranked chips) ── */
function TagCloud({ items, activeKey, onPick, as: Chip = "div" }) {
  const ref = useFlipRows(items.map((t) => t.key).join("|"));
  return (
    <div className="tagcloud" ref={ref}>
      {items.map((t) => (
        <Chip key={t.key} data-flip-key={t.key} className={"tagchip" + (activeKey === t.key ? " active" : "")}
              {...(Chip === "button"
                ? { type: "button", onClick: () => onPick(t.key), "aria-pressed": activeKey === t.key }
                : onPick && pressable(() => onPick(t.key), { pressed: activeKey === t.key }))}>
          {t.key}<span className="tc-n num">{Math.round(t.value).toLocaleString()}</span>
        </Chip>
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
            <div className="cov-track">
              {r.parts
                ? r.parts.map((p, i) => <div key={p.label} className="cov-fill cov-part" title={`${p.label}: ${p.value.toLocaleString()}`}
                    style={{ width: (total ? (p.value / total) * 100 : 0) + "%", background: color, opacity: [1, 0.6, 0.32][i] }}></div>)
                : <div className="cov-fill" style={{ width: pct + "%", background: color }}></div>}
            </div>
            {r.parts && (
              <div className="cov-parts num">
                {r.parts.map((p, i) => <span key={p.label}><i style={{ background: color, opacity: [1, 0.6, 0.32][i] }} />{p.label} {p.value.toLocaleString()}</span>)}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

Object.assign(window, { MOOD_COLORS, moodColor, pressable, HBars, TrackList, HourChart, DowChart, Seasons, GenresPage, MoodBars, GenreDonut, TagCloud, CoverageBars, DrillPanel });
