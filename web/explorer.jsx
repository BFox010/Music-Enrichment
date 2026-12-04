/* FilterBar + TrackTable */
const { useState: useStateX, useMemo: useMemoX, useRef: useRefX, useLayoutEffect: useLayoutEffectX } = React;

/* ── Active filter bar + slicers ── */
const FB_KIND_LABEL = { genre: "genre", mood: "mood", tag: "tag", decade: "decade", artist: "artist", firstFrom: "heard ≥", firstTo: "heard ≤" };
function FilterBar({ filters, onRemove, onClear, sort, onSort, onToggle, onRange, decades, years, curYear }) {
  const entries = Object.entries(filters).filter(([, v]) => v);
  const decadeList = decades || [];
  const yearList = years || [];
  const fmtVal = (k, v) => (k === "decade" ? v + "s" : v);
  const newThisYear = curYear != null && String(filters.firstFrom) === String(curYear) && String(filters.firstTo) === String(curYear);
  const toggleNew = () => {
    if (newThisYear) { onRange("firstFrom", ""); onRange("firstTo", ""); }
    else { onRange("firstFrom", String(curYear)); onRange("firstTo", String(curYear)); }
  };
  const [more, setMore] = useStateX(false);
  const ranged = ["decade", "firstFrom", "firstTo"].filter((k) => filters[k]).length;
  return (
    <div className="filterbar">
      <div className="fb-row">
        <span className="fb-label">Filters</span>
        <div className="fb-chips">
          {entries.length === 0 && <span style={{ color: "var(--muted-s)", fontSize: 12.5 }}>None</span>}
          {entries.map(([kind, val]) => (
            <span className="fchip" key={kind}>
              <span className="fc-kind">{FB_KIND_LABEL[kind] || kind}</span>{fmtVal(kind, val)}
              <span className="x" {...pressable(() => onRemove(kind), { label: "Remove " + (FB_KIND_LABEL[kind] || kind) + " filter" })} title="Remove">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M18 6L6 18M6 6l12 12" /></svg>
              </span>
            </span>
          ))}
        </div>
        {entries.length > 0 && <button className="fb-clear" onClick={onClear}>Clear all</button>}
        {(decadeList.length > 0 || yearList.length > 0) && (
          <button className="fb-more" aria-expanded={more} aria-controls="fb-ranges" onClick={() => setMore(!more)}>
            Decade &amp; year{ranged ? <b>{ranged}</b> : null}
          </button>
        )}
        <div className="fb-sort">
          <span className="fb-label">Sort</span>
          <select value={sort} onChange={(e) => onSort(e.target.value)} aria-label="Sort tracks">
            {/* Every value a header click or Shuffle can set needs an option, or
                the select falls back to showing "Most played" (#120). */}
            <option value="plays">Most played</option>
            <option value="plays_asc">Least played</option>
            <option value="artist">Artist A–Z</option>
            <option value="artist_desc">Artist Z–A</option>
            <option value="track">Title A–Z</option>
            <option value="track_desc">Title Z–A</option>
            <option value="year_desc">Newest release</option>
            <option value="year_asc">Oldest release</option>
            <option value="recent">Recently played</option>
            <option value="shuffle">Shuffle</option>
          </select>
        </div>
      </div>
      {(decadeList.length > 0 || yearList.length > 0) && (
        <div className={"fb-row fb-controls" + (more ? " open" : "")} id="fb-ranges">
          {decadeList.length > 0 && (
            <div className="fb-control">
              <span className="fb-label">Decade</span>
              <div className="seg seg-sm" role="group" aria-label="Release decade">
                {decadeList.map((d) => (
                  <button key={d} aria-pressed={String(filters.decade) === String(d)} onClick={() => onToggle("decade", String(d))}>{String(d).slice(2)}s</button>
                ))}
              </div>
            </div>
          )}
          {yearList.length > 0 && (
            <div className="fb-control">
              <span className="fb-label">First heard</span>
              <select className="fb-yr" value={filters.firstFrom || ""} onChange={(e) => onRange("firstFrom", e.target.value)} aria-label="First heard from">
                <option value="">From…</option>
                {yearList.map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
              <span className="fb-dash">–</span>
              <select className="fb-yr" value={filters.firstTo || ""} onChange={(e) => onRange("firstTo", e.target.value)} aria-label="First heard to">
                <option value="">To…</option>
                {yearList.map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
              {curYear != null && (
                <button className={"fb-quick" + (newThisYear ? " active" : "")} onClick={toggleNew} title={`First scrobbled in ${curYear}`}>
                  New this year
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ── Data-coverage dots ──
   One definition, two consumers: the "Data" cell on every row and the legend
   in dashboard.jsx. Keep it single, so the legend's colours stay the row's.
   Hue answers "which source"; fill answers "how confident". A hollow dot is a
   source present but lower-confidence (today only a centroid mood). */
const COV_SOURCES = [
  { key: "tags",   color: "oklch(0.70 0.17 25)",  label: "Last.fm tags",  note: "community genre/style tags.",
    state: (t) => (t.tags && t.tags.length ? "on" : "") },
  { key: "mbid",   color: "oklch(0.76 0.14 60)",  label: "MusicBrainz ID", note: "canonical recording identifier.",
    state: (t) => (t.mbid ? "on" : "") },
  { key: "styles", color: "oklch(0.78 0.14 130)", label: "Discogs styles", note: "release styles from Discogs.",
    state: (t) => (t.styles && t.styles.length ? "on" : "") },
  { key: "af",     color: "oklch(0.75 0.13 200)", label: "Audio features", note: "danceability, energy, valence, tempo…",
    state: (t) => (t.af ? "on" : "") },
  { key: "apple",  color: "oklch(0.70 0.14 285)", label: "Apple Music",    note: "confirmed available on Apple Music.",
    state: (t) => (t.apple ? "on" : "") },
  { key: "moods",  color: "oklch(0.72 0.17 340)", label: "Mood tags",      note: "hand-labelled or classified moods.",
    state: (t) => (t.moods && t.moods.length ? (t.mood_source === "centroid" ? "warn" : "on") : "") },
];

function CovDots({ track }) {
  return (
    <span className="covdots">
      {COV_SOURCES.map((c) => {
        const st = c.state(track);
        return <span key={c.key} className={"covdot" + (st ? " " + st : "")} style={{ "--cov": c.color }} title={c.label}></span>;
      })}
    </span>
  );
}

/* ── Story header: who carries the plays in the rows on screen ── */
const sharePct = (x) => (x < 0.01 ? "<1%" : Math.round(x * 100) + "%");

function TracksStory({ rows, playOf, tfLabel, narrowed, onOpen }) {
  const s = useMemoX(() => tracksStory(rows, playOf), [rows, playOf]);
  if (!s) return null;
  const pct = sharePct(s.halfShare);
  const t = s.top.track;
  const head = s.played < 4
    ? `${s.played} track${s.played === 1 ? "" : "s"} played`
    : `${s.half.toLocaleString()} ${s.half === 1 ? "song carries" : "songs carry"} half the plays`;
  const title = onOpen && t.cid
    ? <b className="linkish" {...pressable(() => onOpen({ kind: "track", id: t.cid, title: t.track, artist: t.artist, album: t.album, artwork: t.art }), { label: "Open history for " + t.track })}>{t.track}</b>
    : <b>{t.track}</b>;
  return (
    <section className="block card tx-hero">
      <div className="tx-hero-grid">
        <div className="tx-hero-text">
          <span className="season-kicker">{narrowed ? "These tracks" : "Your tracks"} · {tfLabel}</span>
          <h2 className="season-headline">{head}</h2>
          <p className="season-vibe">
            {s.played >= 4 && <>That's the top {pct === "<1%" ? "less than 1%" : pct} of the {s.played.toLocaleString()} you played. </>}
            {title} by {t.artist} leads with {s.top.plays.toLocaleString()} play{s.top.plays === 1 ? "" : "s"}.
          </p>
        </div>
        {s.played >= 4 && <TailCurve key={s.plays + ":" + s.played} curve={s.curve} half={s.halfShare} halfPlays={s.halfPlays} pct={pct} />}
      </div>
      <div className="sstats">
        <SeasonStat value={s.plays} label="plays" note={s.artists ? `across ${s.artists.toLocaleString()} artist${s.artists === 1 ? "" : "s"}` : "artist unknown"} />
        <SeasonStat value={s.played} label="tracks played" note={s.played < s.tracks ? `of ${s.tracks.toLocaleString()} listed` : narrowed ? "all that match" : "your whole library"} />
        <SeasonStat value={s.once} label="heard just once" note={`${Math.round((s.once / s.played) * 100)}% of tracks played`} />
        {s.decade && (
          <div className="sstat">
            <span className="sstat-val num">{s.decade.decade}s</span>
            <span className="sstat-label">top release decade</span>
            <span className="sstat-note">{Math.round(s.decade.share * 100)}% of plays with a year</span>
          </div>
        )}
      </div>
    </section>
  );
}

/* Cumulative share of plays against tracks ranked by plays; the marker sits on the curve at the
   first rank that reaches half the plays. SVG units: the plot spans x 0–W, y 0–H, top is 100%. */
function TailCurve({ curve, half, halfPlays, pct }) {
  const W = 260, H = 130;
  const pts = curve.map(([x, y]) => `${(x * W).toFixed(1)},${((1 - y) * H).toFixed(1)}`);
  const line = "M" + pts.join("L");
  const hx = half * W, hy = (1 - halfPlays) * H;
  return (
    <figure className="tx-curve">
      <svg viewBox={`-34 -8 ${W + 44} ${H + 30}`} role="img" aria-label={`Share of plays by track rank: the top ${pct === "<1%" ? "less than 1%" : pct} of tracks hold half the plays`}>
        <defs>
          <linearGradient id="tx-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--accent)" stopOpacity=".38" />
            <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <line className="tx-even" x1="0" y1={H} x2={W} y2="0" />
        <path className="tx-area" d={line + `L${W},${H}L0,${H}Z`} />
        <path className="tx-line" d={line} pathLength="1" />
        <path className="tx-guide" d={`M0,${hy}H${hx}V${H}`} />
        <circle className="tx-dot" cx={hx} cy={hy} r="4.5" />
        <text className="tx-lbl" x="-6" y={hy + 3} textAnchor="end">{Math.round(halfPlays * 100)}%</text>
        {hy > 18 && <text className="tx-lbl" x="-6" y="4" textAnchor="end">100%</text>}
        <text className="tx-lbl tx-lbl-hi" x={hx + 8} y={H - 6}>top {pct}</text>
        <text className="tx-lbl" x={W} y={H + 16} textAnchor="end">tracks, most played first →</text>
      </svg>
    </figure>
  );
}

/* FLIP for table rows. Measured: rows within a screen of the viewport, before and after; rows that
   end up on screen glide from where they were, or fade in when they come from further away. A hidden
   page (display:none, no offsetParent) does nothing. */
function rowsNearView(tbody) {
  if (!tbody || !tbody.offsetParent || (window.MOTION && window.MOTION.reduced)) return null;
  const vh = window.innerHeight;
  const out = [];
  for (const el of tbody.children) {
    const r = el.getBoundingClientRect();
    if (r.top > 2 * vh) break;
    if (r.bottom >= -vh) out.push([el, r.top, r.bottom]);
  }
  return out;
}

function captureRows(tbody) {
  const rows = rowsNearView(tbody);
  return rows && new Map(rows.map(([el, top]) => [el.dataset.flipKey, top]));
}

function flipRows(tbody, prev) {
  if (!prev) return;
  const rows = rowsNearView(tbody);
  if (!rows) return;
  const vh = window.innerHeight;
  let entered = 0;
  for (const [el, top, bottom] of rows) {
    for (const a of el.getAnimations()) if (a.id === "flip") a.cancel();
    if (bottom < 0 || top > vh) continue;
    const before = prev.get(el.dataset.flipKey);
    const dy = before != null ? before - top : null;
    let anim;
    if (dy == null || Math.abs(dy) > vh) {
      anim = el.animate([{ opacity: 0, translate: "0 8px" }, { opacity: 1, translate: "0 0" }],
        { duration: 320, delay: Math.min(entered++, 14) * 22, easing: "cubic-bezier(.2,.7,.2,1)", fill: "backwards" });
    } else if (Math.abs(dy) >= 0.5) {
      anim = el.animate([{ translate: `0 ${dy.toFixed(1)}px` }, { translate: "0 0" }],
        { duration: 380, easing: "cubic-bezier(.2,.7,.2,1)" });
    }
    if (anim) anim.id = "flip";
  }
}

/* ── Track explorer table ── */
function TrackTable({ rows, sort, onSort, onPickArtist, playOf, timeframe, onOpen }) {
  const [limit, setLimit] = useStateX(60);
  const [moodsOpen, setMoodsOpen] = useStateX(() => new Set());
  const toggleMoods = (i) => setMoodsOpen((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; });
  const shown = rows.slice(0, limit);
  const pf = playOf || ((t) => t.play);
  const maxPlay = useMemoX(() => rows.reduce((m, t) => Math.max(m, pf(t)), 0), [rows, pf]);

  // Rows are measured before React moves them, then glide in the layout effect.
  const bodyRef = useRefX(null);
  const rects = useRefX(null);
  const sig = shown.map((t) => t.i).join(",");
  const lastSig = useRefX(sig);
  if (sig !== lastSig.current) rects.current = captureRows(bodyRef.current);
  useLayoutEffectX(() => {
    if (sig === lastSig.current) return;
    lastSig.current = sig;
    flipRows(bodyRef.current, rects.current);
    rects.current = null;
  });

  const th = (key, label, cls) => {
    const active = sort.startsWith(key);
    // "plays" is most-first; "artist" and "track" are A–Z. Omitted means none,
    // and themes.css shows the caret on th[aria-sort], so don't write "none".
    const dir = (sort === "plays" || sort.endsWith("_desc")) ? "descending" : "ascending";
    return (
      <th className={cls} aria-sort={active ? dir : undefined} {...pressable(() => onSort(key), { role: null })}>
        {label}<span className="sortcaret">{active && sort.endsWith("_asc") ? "▲" : "▼"}</span>
      </th>
    );
  };

  return (
    <div>
      <div className="tablewrap">
        <table className="tracks">
          <thead>
            <tr>
              <th style={{ width: 34 }} className="r col-rank">#</th>
              {th("track", "Track")}
              {th("artist", "Artist", "col-artist")}
              <th>Moods</th>
              <th className="col-wide">Genres</th>
              {th("year", "Year", "r col-wide")}
              <th className="r col-wide" title="Mood source, then coverage: Last.fm · MusicBrainz · Discogs · Audio · Apple · Mood">Data</th>
              {th("plays", "Plays", "r")}
            </tr>
          </thead>
          <tbody ref={bodyRef}>
            {shown.map((t, i) => (
              <tr key={t.i} data-flip-key={t.i}>
                <td className="td-rank r col-rank">{i + 1}</td>
                <td className="td-track">
                  <div className="tt-cell">
                    <AlbumArt album={t.album || t.track} src={t.art || artSrc(t.artist, t.track)} size={36} />
                    <div className="tt-text">
                      {onOpen && t.cid
                        ? <span className="tt-title linkish" {...pressable(() => onOpen({ kind: "track", id: t.cid, title: t.track, artist: t.artist, album: t.album, artwork: t.art }), { label: "Open history for " + t.track })}>{t.track}</span>
                        : <span className="tt-title">{t.track}</span>}
                      <span className="td-sub" {...pressable((e) => {
                        e.stopPropagation();
                        onPickArtist(t.artist);
                      }, { label: "Filter by " + t.artist })}>{t.artist}</span>
                    </div>
                  </div>
                </td>
                {/* The span takes focus so the cell keeps its role. Don't give it an
                    onClick too: the click bubbles to the cell and toggles twice. */}
                <td className="td-artist col-artist" style={{ cursor: "pointer" }} onClick={() => onPickArtist(t.artist)}>
                  <span {...pressable(() => onPickArtist(t.artist), { label: "Filter by " + t.artist })} onClick={undefined}>{t.artist}</span>
                </td>
                <td>
                  <div className={"cellmoods" + (moodsOpen.has(t.i) ? " all" : "")}>
                    {/* Two chips, or one on a phone, until "+N" opens the rest; each width has its own "+N". */}
                    {(t.moods || []).map((m, k) => <span className={"minimood" + (k === 1 ? " m2" : k > 1 ? " m3" : "")} key={m} style={{ "--mood": moodColor(m) }}>{m}</span>)}
                    {t.moods && t.moods.length > 1 && [["more-wide", 2], ["more-narrow", 1]].map(([cls, at]) => t.moods.length > at && (
                      <button key={cls} className={"minimood more " + cls} aria-expanded={moodsOpen.has(t.i)} onClick={() => toggleMoods(t.i)}
                        aria-label={moodsOpen.has(t.i) ? "Show fewer moods" : "Show " + (t.moods.length - at) + " more moods: " + t.moods.slice(at).join(", ")}>
                        {moodsOpen.has(t.i) ? "−" : "+" + (t.moods.length - at)}
                      </button>
                    ))}
                    {t.mood_source && <span className={"msrc msrc-narrow " + t.mood_source}>{t.mood_source === "claude_batch" ? "claude" : t.mood_source}</span>}
                    {(!t.moods || t.moods.length === 0) && <span className="td-none">—</span>}
                  </div>
                </td>
                <td className="td-genre col-wide"><span title={(t.genres || []).join(", ")}>{(t.genres || []).slice(0, 2).join(", ")}</span></td>
                <td className="td-year r col-wide">{t.release_year || "—"}</td>
                <td className="r col-wide">
                  <span className="td-data">
                    {t.mood_source && <span className={"msrc " + t.mood_source}>{t.mood_source === "claude_batch" ? "claude" : t.mood_source}</span>}
                    <CovDots track={t} />
                  </span>
                </td>
                <td className="td-plays" style={{ "--pw": maxPlay ? pf(t) / maxPlay : 0 }}>
                  {pf(t)}<span className="pbar" aria-hidden="true">{pf(t) > 0 && <i />}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && (
          <div className="empty">
            <div className="big">No tracks match</div>
            <div>Try removing a filter or clearing your search.</div>
          </div>
        )}
      </div>
      {rows.length > 0 && (
        <div className="tablefoot">
          <span>Showing {shown.length.toLocaleString()} of {rows.length.toLocaleString()} tracks</span>
          {limit < rows.length && <button className="linkbtn" onClick={() => setLimit(limit + 80)}>Load more ↓</button>}
        </div>
      )}
    </div>
  );
}

Object.assign(window, { COV_SOURCES, CovDots, FilterBar, TrackTable, TracksStory });
