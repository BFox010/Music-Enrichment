const { useState, useMemo, useCallback, useEffect } = React;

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
  return (
    <div className="filterbar explorer-filters">
      <div className="fb-row">
        <span className="fb-label">Filters</span>
        <div className="fb-chips">
          {entries.length === 0 && <span className="explorer-none">None</span>}
          {entries.map(([kind, val]) => (
            <button type="button" className="fchip explorer-filter-chip" key={kind} onClick={() => onRemove(kind)}
                    aria-label={`Remove ${FB_KIND_LABEL[kind] || kind} filter: ${fmtVal(kind, val)}`} title={fmtVal(kind, val)}>
              <span className="fc-kind">{FB_KIND_LABEL[kind] || kind}</span>
              <span className="explorer-filter-value">{fmtVal(kind, val)}</span>
              <svg className="x" aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M18 6L6 18M6 6l12 12" /></svg>
            </button>
          ))}
        </div>
        {entries.length > 0 && <button className="fb-clear" onClick={onClear}>Clear all</button>}
        <div className="fb-sort">
          <span className="fb-label">Sort</span>
          <select value={sort} onChange={(e) => onSort(e.target.value)} aria-label="Sort tracks">
            {/* Keep the options in sync with the header and Shuffle actions. */}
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
        <div className="fb-row fb-controls">
          {decadeList.length > 0 && (
            <div className="fb-control">
              <span className="fb-label">Decade</span>
              <div className="seg seg-sm" role="group" aria-label="Release decade">
                {decadeList.map((d) => (
                  <button key={d} aria-label={d + "s"} aria-pressed={String(filters.decade) === String(d)} onClick={() => onToggle("decade", String(d))}>{String(d).slice(2)}s</button>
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
                <button className={"fb-quick" + (newThisYear ? " active" : "")} aria-pressed={newThisYear} onClick={toggleNew} title={`First scrobbled in ${curYear}`}>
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

/* Keep the Data column and legend in the same source order. */
const COV_SOURCES = [
  { key: "tags",   color: "oklch(0.70 0.17 25)",  label: "Last.fm tags",  note: "Community genre and style tags",
    state: (t) => (t.tags && t.tags.length ? "on" : "") },
  { key: "mbid",   color: "oklch(0.76 0.14 60)",  label: "MusicBrainz ID", note: "Canonical recording identifier",
    state: (t) => (t.mbid ? "on" : "") },
  { key: "styles", color: "oklch(0.78 0.14 130)", label: "Discogs styles", note: "Release styles from Discogs",
    state: (t) => (t.styles && t.styles.length ? "on" : "") },
  { key: "af",     color: "oklch(0.75 0.13 200)", label: "Audio features", note: "danceability, energy, valence, tempo…",
    state: (t) => (t.af ? "on" : "") },
  { key: "apple",  color: "oklch(0.70 0.14 285)", label: "Apple Music",    note: "Confirmed on Apple Music",
    state: (t) => (t.apple ? "on" : "") },
  { key: "moods",  color: "oklch(0.72 0.17 340)", label: "Mood tags",      note: "Hand-labelled or classified moods",
    state: (t) => (t.moods && t.moods.length ? (t.mood_source === "centroid" ? "warn" : "on") : "") },
];

const EXPLORER_COV_LABELS = { on: "Present", warn: "Inferred", "": "Missing" };

function CovDots({ track }) {
  const sources = COV_SOURCES.map((source) => {
    const state = source.state(track);
    return { ...source, state, title: `${source.label}: ${EXPLORER_COV_LABELS[state]}` };
  });
  return (
    <span className="covdots explorer-dots" role="img" aria-label={sources.map((source) => source.title).join(", ")}>
      {sources.map(({ key, color, state, title }) => (
        <span key={key} className={`covdot ${state}`} style={{ "--cov": color }} title={title} aria-hidden="true" />
      ))}
    </span>
  );
}

function ExplorerLegend() {
  return (
    <div className="modal-body explorer-legend">
      <section className="legend-group">
        <h4 className="legend-gtitle">Data coverage</h4>
        <ul className="explorer-legend-list">
          {COV_SOURCES.map(({ key, color, label, note }) => (
            <li key={key} title={note}>
              <span className="covdot on" style={{ "--cov": color }} aria-hidden="true" />
              {label}
            </li>
          ))}
        </ul>
        <ul className="explorer-legend-states">
          {Object.entries(EXPLORER_COV_LABELS).map(([state, label]) => (
            <li key={label} title={state === "warn" ? "Centroid-inferred mood" : undefined}>
              <span className={`covdot ${state}`} style={{ "--cov": "var(--muted-s)" }} aria-hidden="true" />
              {label}
            </li>
          ))}
        </ul>
      </section>
      <section className="legend-group">
        <h4 className="legend-gtitle">Mood sources</h4>
        <div className="explorer-source-key">
          <span className="msrc audit" title="Human-reviewed mood tags">audit</span>
          <span className="msrc claude_batch" title="Batch-classified from tags, lyrics and audio features">claude</span>
          <span className="msrc centroid" title="Inferred by audio-feature similarity">centroid</span>
        </div>
      </section>
      <section className="legend-group">
        <h4 className="legend-gtitle" title="Warm: energy · Blue: low · Green: bright">Moods</h4>
        <div className="mood-key">
          {Object.keys(MOOD_COLORS).map((m) => (
            <span className="minimood" key={m} style={{ "--mood": MOOD_COLORS[m] }}>{m}</span>
          ))}
        </div>
      </section>
    </div>
  );
}

function ExplorerSummary({ rows, curYear }) {
  const { artists, decade, unplayed } = useMemo(() => {
    const artists = new Set();
    const decades = new Map();
    let known = 0, missed = 0;
    for (const t of rows) {
      if (!t.artistMissing && t.artist) artists.add(t.artist);
      const year = Number(t.release_year);
      if (year > 0) {
        const decade = Math.floor(year / 10) * 10;
        decades.set(decade, (decades.get(decade) || 0) + 1);
      }
      const lastYear = Number(t.last?.slice(0, 4));
      if (lastYear === curYear || t.py?.[curYear] > 0) {
        known++;
      } else if ((lastYear > 0 && lastYear < curYear) || t.py) {
        known++;
        missed++;
      }
    }
    const [topDecade] = [...decades].sort(([a, ac], [b, bc]) => bc - ac || b - a);
    return { artists: artists.size, decade: topDecade?.[0], unplayed: known ? Math.round(missed * 100 / known) : null };
  }, [rows, curYear]);

  if (!rows.length) return null;
  return (
    <dl className="explorer-summary" aria-label="Track summary">
      <div><dt>Tracks</dt><dd>{rows.length.toLocaleString()}</dd></div>
      <div><dt>Artists</dt><dd>{artists.toLocaleString()}</dd></div>
      <div title="Most common release decade"><dt>Top decade</dt><dd>{decade ? `${decade}s` : "None"}</dd></div>
      <div title={`Share without a scrobble in ${curYear} among tracks with known play history`}>
        <dt>{curYear} unplayed</dt><dd>{unplayed == null ? "None" : `${unplayed}%`}</dd>
      </div>
    </dl>
  );
}

function explorerVisibleRows(body) {
  const scroller = body.closest(".explorer-scroll");
  const clip = scroller.getBoundingClientRect();
  const viewport = window.visualViewport;
  const viewportTop = viewport?.offsetTop || 0;
  const top = Math.max(clip.top, viewportTop);
  const bottom = Math.min(clip.bottom, viewportTop + (viewport?.height || window.innerHeight));
  if (bottom <= top) return [];

  // offsetTop is relative to the positioned table and ignores in-flight FLIP transforms.
  const origin = body.parentElement.getBoundingClientRect().top;
  const { rows } = body;
  let start = 0, end = rows.length;
  while (start < end) {
    const mid = Math.floor((start + end) / 2);
    const row = rows[mid];
    if (origin + row.offsetTop + row.offsetHeight <= top) start = mid + 1;
    else end = mid;
  }
  const visible = [];
  for (let i = start; i < rows.length && origin + rows[i].offsetTop < bottom; i++) {
    visible.push(rows[i]);
  }
  return visible;
}

/* ── Track explorer table ── */
function TrackTable({ rows, sort, onSort, onPickArtist, artistFilter, playOf, onOpen, active = true }) {
  const [limit, setLimit] = useState(60);
  const shown = useMemo(() => rows.slice(0, limit), [rows, limit]);
  const signature = useMemo(() => shown.map((t) => t.i).join("|"), [shown]);
  const flipRef = useFlipRows(active ? signature : null);
  const setBody = useCallback((body) => {
    // The shared FLIP helper measures and animates only the rows this ref exposes.
    flipRef.current = body?.rows ? { querySelectorAll: () => explorerVisibleRows(body), body } : null;
  }, [flipRef]);
  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const stop = (event) => {
      if (!event.matches) return;
      for (const animation of flipRef.current?.body.getAnimations?.({ subtree: true }) || []) {
        if (animation.id === "flip") animation.cancel();
      }
    };
    media?.addEventListener?.("change", stop);
    return () => media?.removeEventListener?.("change", stop);
  }, [flipRef]);
  const pf = playOf || ((t) => t.play);

  const th = (key, label, cls) => {
    const active = sort.startsWith(key);
    // The caret is visible only on the active aria-sort column.
    const dir = (sort === "plays" || sort.endsWith("_desc")) ? "descending" : "ascending";
    return (
      <th scope="col" className={cls} aria-sort={active ? dir : undefined}>
        <button type="button" className="explorer-sort" onClick={() => onSort(key)}>
          {label}<span className="sortcaret" aria-hidden="true">{dir === "ascending" ? "▲" : "▼"}</span>
        </button>
      </th>
    );
  };

  if (!shown.length) return <div className="empty" role="status">None</div>;

  return (
    <>
      <div className="tablewrap explorer-scroll" role="region" aria-label="Track results" tabIndex={0}>
        <table className="tracks explorer-table" aria-label="Tracks">
          <thead>
            <tr>
              <th scope="col" className="r explorer-rank">#</th>
              {th("track", "Track")}
              {th("artist", "Artist", "col-artist explorer-artist-column")}
              {th("plays", "Plays", "r explorer-plays-column")}
              <th scope="col" className="explorer-moods-column">Moods</th>
              <th scope="col" className="explorer-genres-column">Genres</th>
              {th("year", "Year", "r explorer-year-column")}
              <th scope="col" className="r explorer-data-column" title={COV_SOURCES.map((source) => source.label).join(" · ")}>Data</th>
            </tr>
          </thead>
          <tbody ref={setBody}>
            {shown.map((t, i) => {
              const cover = t.art || artSrc(t.artist, t.track);
              const artistButton = (className) => (
                <button type="button" className={className} onClick={() => onPickArtist(t.artist)} aria-label={`Filter by ${t.artist}`}
                        aria-pressed={artistFilter === t.artist} title={t.artist}>{t.artist}</button>
              );
              return (
                <tr key={t.i} data-flip-key={t.i}>
                  <td className="td-year r">{i + 1}</td>
                  <td className="td-track">
                    <div className="explorer-track">
                      <AlbumArt album={t.album || t.track} src={cover} size={36} />
                      <div className="explorer-track-name">
                        {onOpen && t.cid
                          ? <button type="button" className="explorer-title-button" title={t.track} aria-label={"Open history for " + t.track}
                                    onClick={() => onOpen({ kind: "track", id: t.cid, title: t.track, artist: t.artist, album: t.album, artwork: cover })}>{t.track}</button>
                          : <span className="explorer-track-title" title={t.track}>{t.track}</span>}
                        {artistButton("explorer-artist-button td-sub")}
                      </div>
                    </div>
                  </td>
                  <td className="td-artist col-artist">{artistButton("explorer-artist-button")}</td>
                  <td className="td-plays">{(pf(t) ?? 0).toLocaleString()}</td>
                  <td>
                    <div className="cellmoods" title={t.moods?.join(", ")}>
                      {(t.moods || []).slice(0, 3).map((m) => <span className="minimood" key={m} style={{ "--mood": moodColor(m) }}>{m}</span>)}
                      {!t.moods?.length && <span className="explorer-none">None</span>}
                    </div>
                    {t.moods?.length > 0 && t.mood_source && <span className={`msrc ${t.mood_source} explorer-mood-source`}>{t.mood_source === "claude_batch" ? "claude" : t.mood_source}</span>}
                  </td>
                  <td className="td-artist explorer-genres">{t.genres?.slice(0, 2).join(", ") || <span className="explorer-none">None</span>}</td>
                  <td className="td-year r">{t.release_year || "None"}</td>
                  <td className="r"><CovDots track={t} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="tablefoot">
        <span>Showing {shown.length.toLocaleString()} of {rows.length.toLocaleString()} tracks</span>
        {limit < rows.length && <button className="linkbtn" onClick={() => setLimit((n) => n + 80)}>Load more ↓</button>}
      </div>
    </>
  );
}

Object.assign(window, { COV_SOURCES, CovDots, FilterBar, ExplorerLegend, ExplorerSummary, TrackTable });
