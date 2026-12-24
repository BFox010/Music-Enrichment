/* Presentational chart components. All styling via themes.css classNames + CSS vars. */
const { useMemo, useState, useRef, useLayoutEffect, useEffect } = React;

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

/* ── Drill-down: top genres for a time slice (overview cards) ── */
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
function unlabelledPlays(plays, taggedPlays, label, playLabel = "plays") {
  if (!plays) return "No plays.";
  const missing = plays - taggedPlays;
  const pct = Math.round(100 * missing / plays);
  const share = pct === 0 && missing > 0 ? "<1%" : `${pct}%`;
  return `${share} of ${playLabel} have no ${label} label.`;
}
function DrillPanel({ label, slice, onClose, views }) {
  const [view, setView] = useState("tags"); // "tags" | "tracks"
  const genres = _topN(slice && slice.genres, 6);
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
            <button aria-pressed={view === "tags"} onClick={() => setView("tags")}>Genres</button>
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
        <>
          <p className="tag-caption">Each genre on a track counts the play in full.</p>
          <div className="drill-cols one">
            <div className="drill-col">
              <div className="drill-coltitle">Top genres</div>
              <p className="tag-caption">{unlabelledPlays(slice?.total, slice?.genreTaggedPlays, "genre")}</p>
              <DrillRows items={genres} accent="var(--accent)" />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/* ── Audio-feature extremes: top/bottom tracks per feature ──
   Front-end only: reads t.af off the normalized `tracks` array, so no extra
   endpoint. Colors mirror the Audio Features histograms. */
const AUDIO_FEATURES = [
  ["energy",       "Energy",       "#e040fb", "How intense and active a track feels — loud, fast, and noisy scores high; calm and mellow scores low."],
  ["valence",      "Valence",      "#40c4ff", "The audio model's guess at musical positivity. In tests it didn't match your own dark/bright labels, so read it loosely."],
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
        <p>0–1 model estimates ({sources.length ? sources.map(afxSource).join(", ") : "source unknown"}), not hand labels.</p>
      </div>
    </details>
  );
}
function AudioFeatureExtremes({ tracks, isInWindow = () => true, n = 100 }) {
  const [feat, setFeat] = useState("energy");
  const [key, label, color, desc] = AUDIO_FEATURES.find(([k]) => k === feat) || AUDIO_FEATURES[0];
  const distributions = useMemo(() => Object.fromEntries(AUDIO_FEATURES.map(([k]) => [k, audioFeatureDistribution(tracks, k)])), [tracks]);
  const ranges = useMemo(() => Object.fromEntries(AFX_DETAIL_FEATURES.map(([k]) => [k, audioGenreRanges(tracks, k)])), [tracks]);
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
        <AfxExplainer distributions={distributions} sources={sources} />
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

/* ── Energy rows: the average as a dot, the middle half of plays as a bar ── */
function EnergyRows({ items, activeKey, onPick }) {
  const ref = useFlipRows(items.map((r) => r.key).join("|"));
  const pc = (v) => Math.round(v * 100);
  if (!items.length) return <div className="dr-empty">Not enough measured plays</div>;
  return (
    <div className="nrg" ref={ref}>
      {items.map((r) => {
        const label = `${r.key}: average energy ${pc(r.mean)}, middle half ${pc(r.lo)} to ${pc(r.hi)}, ${r.measured.toLocaleString()} measured plays`;
        return (
          <div key={r.key} data-flip-key={r.key} title={label}
               className={"nrg-row" + (onPick ? " pick" : "") + (activeKey === r.key ? " active" : "")}
               {...(onPick ? pressable(() => onPick(r.key), { pressed: activeKey === r.key, label }) : {})}>
            <span className="nrg-name">{r.key}</span>
            <span className="nrg-track" aria-hidden="true">
              <i className="nrg-mid" style={{ left: r.lo * 100 + "%", width: (r.hi - r.lo) * 100 + "%" }} />
              <i className="nrg-dot" style={{ left: r.mean * 100 + "%" }} />
            </span>
            <span className="nrg-val num">{pc(r.mean)}</span>
          </div>
        );
      })}
      <div className="nrg-row nrg-axis" aria-hidden="true"><span /><span className="nrg-ends"><span>calmer</span><span>more intense</span></span><span /></div>
    </div>
  );
}

/* ── Genre donut (SVG) + legend ── */
function GenreDonut({ items, total, colors, activeKey, onPick, size = 132, active = true }) {
  const legendRef = useFlipRows(items.map((it) => it.key).join("|"));
  const [hover, setHover] = useState(null);
  // Waits for the page to be shown: the page stays mounted under display:none.
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    if (!active || drawn || !items.length) return;
    const id = requestAnimationFrame(() => setDrawn(true));
    return () => cancelAnimationFrame(id);
  }, [active, drawn, items.length]);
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
             aria-label={"Genre share of labelled plays: " + segs.map((s) => `${s.key} ${Math.round(s.frac * 100)}%`).join(", ")}>
          <circle cx={r} cy={r} r={radius} fill="none" stroke="var(--track-bg)" strokeWidth={stroke} />
          {segs.map((s) => (
            <circle
              key={s.key}
              cx={r} cy={r} r={radius} fill="none"
              stroke={colors[s.key] || "var(--accent)"}
              strokeWidth={activeKey === s.key ? stroke + 3 : stroke}
              strokeDasharray={`${drawn ? Math.max(s.dash - 1.5, 0) : 0} ${circ}`}
              strokeDashoffset={drawn ? -s.offset : 0}
              style={{ transition: "stroke-width .2s, stroke-dasharray .9s cubic-bezier(.3,.7,.2,1), stroke-dashoffset .9s cubic-bezier(.3,.7,.2,1), opacity .2s", cursor: "pointer",
                opacity: (hover || activeKey) && (hover || activeKey) !== s.key ? 0.35 : 1 }}
              onClick={() => onPick && onPick(s.key)}
              onMouseEnter={() => setHover(s.key)} onMouseLeave={() => setHover(null)}
            />
          ))}
        </svg>
        <div className="donut-center">
          {(() => {
            const c = segs.find((s) => s.key === (hover || activeKey)) || segs[0];
            if (!c) return <><div className="dc-num num">0</div><div className="dc-lab">genres</div></>;
            return <><div className="dc-num num">{Math.round(c.frac * 100)}%</div><div className="dc-lab" style={{ color: colors[c.key] }}>{c.key}</div></>;
          })()}
        </div>
      </div>
      <div className="donut-legend" ref={legendRef}>
        {segs.map((s) => (
          <div key={s.key} data-flip-key={s.key} className={"glegend" + (activeKey === s.key ? " active" : "")}
               onMouseEnter={() => setHover(s.key)} onMouseLeave={() => setHover(null)}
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

/* ── Genre & Energy story ── */
const _andList = (xs) => (xs.length < 2 ? xs : [...xs.slice(0, -1).flatMap((x, i) => (i ? [", ", x] : [x])), " and ", xs[xs.length - 1]]);
const _pts = (lift) => (lift > 0 ? "+" : "−") + Math.abs(lift * 100).toFixed(1);

/* Headline from the donut's top genre; the sentences and the shift chart from
   soundStory(): focus is the timeframe, or the anchor year when the timeframe is all time. */
function SoundHero({ tfLabel, topGenre, story, focusLabel, versus, restPhrase, genreColors, onGenre }) {
  const colorOf = (key) => genreColors[key] || "var(--accent)";
  const tag = ({ key }) => (
    <b key={key} className="snd-tag" style={{ "--c": colorOf(key) }} {...pressable(() => onGenre(key), { label: "Filter by " + key })}>{key}</b>
  );
  const compared = !!story && story.genreCompared;
  const ups = story ? story.genreShift.up : [], downs = story ? story.genreShift.down : [];
  const rows = [...ups, ...downs].sort((a, b) => b.lift - a.lift);
  const energy = story && story.energy;
  const word = energy && energyWord(energy.focus - energy.rest);
  const sentence = ups.length && downs.length
    ? <>{focusLabel} leans toward {_andList(ups.map(tag))} {versus}, with less {_andList(downs.map(tag))}.</>
    : ups.length ? <>{focusLabel} leans toward {_andList(ups.map(tag))} {versus}.</>
    : downs.length ? <>{focusLabel} has less {_andList(downs.map(tag))} {versus}.</>
    : <>{focusLabel} sounds much like {restPhrase}.</>;
  return (
    <section className="block card snd-hero">
      <div className="snd-grid">
        <div className="tx-hero-text">
          <span className="season-kicker">Your sound · {tfLabel}</span>
          <h2 className="season-headline snd-head">
            {topGenre ? <>Mostly {tag({ key: topGenre })}</> : "Your sound"}
          </h2>
          {compared && <p className="season-vibe">{sentence}</p>}
          {energy && (
            <p className="season-vibe">{focusLabel} averages {Math.round(energy.focus * 100)} out of 100 for energy, {word ? `${word} than` : "about the same as"} {restPhrase} ({Math.round(energy.rest * 100)}).</p>
          )}
        </div>
        {compared && rows.length > 0 && (
          <figure className="snd-shift" aria-label={`What moved: ${focusLabel} against ${restPhrase}`}>
            <figcaption className="snd-shift-cap">What moved · share of plays, points</figcaption>
            {(() => {
              const top = Math.max(...rows.map((r) => Math.abs(r.lift)));
              return rows.map((r, i) => (
                <div key={r.key} className={"snd-row " + (r.lift > 0 ? "up" : "down")} style={{ "--c": colorOf(r.key), "--w": Math.abs(r.lift) / top, "--i": i }}
                     {...pressable(() => onGenre(r.key), { label: `Filter by ${r.key}, ${_pts(r.lift)} points` })}>
                  <span className="snd-name">{r.key}</span>
                  <span className="snd-bar"><i /></span>
                  <span className="snd-val num">{_pts(r.lift)}</span>
                </div>
              ));
            })()}
          </figure>
        )}
      </div>
    </section>
  );
}

/* Two 100% bars: genre shares of the focus period over the rest. Both bars use one set of seven
   genres (largest on either side), so a genre keeps its colour and place; the rest fold into Other. */
function GenreCompare({ story, colors, focusLabel, restLabel, activeKey, onPick }) {
  if (!story || !story.genreCompared) return null;
  const keys = story.genres.filter((r) => r.key !== "Other").sort((a, b) => Math.max(b.share, b.rest) - Math.max(a.share, a.rest)).slice(0, 7).map((r) => r.key);
  const segs = keys.map((key) => story.genres.find((r) => r.key === key));
  const others = story.genres.filter((r) => !keys.includes(r.key));
  const other = { key: "Other", share: others.reduce((s, r) => s + r.share, 0), rest: others.reduce((s, r) => s + r.rest, 0) };
  if (other.share > 0.001 || other.rest > 0.001) segs.push(other);
  const pc = (v) => Math.round(v * 100) + "%";
  const bar = (label, field) => (
    <div className="gc-row">
      <span className="gc-label">{label}</span>
      <div className="gc-bar">
        {segs.filter((s) => s[field] >= 0.001).map((s) => (
          <span key={s.key} className={"gc-seg" + (s.key === "Other" ? " other" : "") + (activeKey && activeKey !== s.key ? " dim" : "")}
                style={{ width: s[field] * 100 + "%", background: colors[s.key] || "var(--accent)" }}
                title={`${s.key} ${pc(s[field])}`}
                {...(s.key !== "Other" ? pressable(() => onPick(s.key), { label: `Filter by ${s.key}, ${pc(s[field])} ${label}` }) : {})}>
            {s[field] >= 0.09 ? pc(s[field]) : ""}
          </span>
        ))}
      </div>
    </div>
  );
  return (
    <div className="gc">
      {bar(focusLabel, "share")}
      {bar(restLabel, "rest")}
      <ul className="gc-key" aria-label={`Genre shares, ${focusLabel} then ${restLabel}`}>
        {segs.map((s) => (
          <li key={s.key}><i style={{ background: colors[s.key] || "var(--accent)" }}></i>{s.key} <span className="num">{pc(s.share)} · {pc(s.rest)}</span></li>
        ))}
      </ul>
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

Object.assign(window, { pressable, HBars, TrackList, HourChart, DowChart, Seasons, EnergyRows, GenreDonut, SoundHero, GenreCompare, TagCloud, CoverageBars, DrillPanel });
