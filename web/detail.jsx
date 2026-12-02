/* Track / album detail (#140): one sheet, opened from search, Albums, Tracks
   and Forgotten. It always shows the full history: the question it answers is
   "when was I into this?", which a "This week" window would hide. */
const { useEffect, useRef, useState } = React;

function _ago(days) {
  if (days == null) return "";
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 60) return `${days} days ago`;
  if (days < 730) return `${Math.round(days / 30)} months ago`;
  return `${Math.round(days / 365)} years ago`;
}

function historyDate(stamp) {
  if (!stamp) return "—";
  const d = new Date(stamp);
  return isNaN(d) ? "—" : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function DetailStat({ label, val, sub, fullDate }) {
  return (
    <div className="detail-stat">
      <span className="detail-stat-label">{label}</span>
      <span className={"detail-stat-val num" + (fullDate ? " detail-date" : "")}>{val}</span>
      {sub ? <span className="detail-stat-sub">{sub}</span> : null}
    </div>
  );
}

/* Plays per month. The peak year is shaded; opened from Forgotten, so is the
   recent window the fade is measured against. */
function HistoryLine({ monthly, peakYear, recent }) {
  const ref = useRef(null);
  const chart = useEChart(ref);
  useEffect(() => {
    if (!chart.current) return;
    if (!monthly?.length) { chart.current.clear(); return; }
    chart.current.resize();
    const c = themeVars();
    const months = monthly.map((m) => m[0]);
    const span = (from, to, name, opacity) => {
      const inRange = months.filter((m) => m >= from && m <= to);
      return inRange.length
        ? [{ xAxis: inRange[0], name, itemStyle: { color: c.accent, opacity } }, { xAxis: inRange[inRange.length - 1] }]
        : null;
    };
    const areas = [
      peakYear && span(`${peakYear}-01`, `${peakYear}-12`, `peak ${peakYear}`, 0.14),
      recent && span(`${recent.start}-01`, `${recent.end}-12`, "recent", 0.06),
    ].filter(Boolean);
    chart.current.setOption({
      backgroundColor: "transparent",
      grid: { top: 40, bottom: 26, left: 34, right: 10 },
      tooltip: { trigger: "axis", backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.text },
        formatter: (p) => `${escapeHtml(p[0].axisValue)}: ${p[0].data} play${p[0].data === 1 ? "" : "s"}` },
      xAxis: { type: "category", data: months, boundaryGap: false,
        axisLine: { lineStyle: { color: c.line } }, axisTick: { show: false },
        axisLabel: { color: c.muted, fontSize: 10, interval: (i, v) => i === 0 || v.endsWith("-01"), formatter: (v) => v.slice(0, 4) } },
      yAxis: { type: "value", minInterval: 1, axisLabel: { color: c.muted, fontSize: 10 },
        splitLine: { lineStyle: { color: c.line, type: "dashed" } } },
      series: [{ type: "line", data: monthly.map((m) => m[1]), smooth: 0.25, symbol: "none",
        lineStyle: { color: c.accent, width: 2 }, areaStyle: { color: c.accent, opacity: 0.12 },
        markArea: areas.length ? { silent: true, data: areas, label: { color: c.muted, fontSize: 10, distance: 16 } /* clear of the y-axis max label */ } : undefined }],
    }, true);
  }, [monthly, peakYear, recent, chart.current]);
  return <div ref={ref} className="detail-chart" role="img" aria-label="Plays per month" />;
}

/* target: { kind: "track" | "album", id, title?, artist?, recent?: { start, end } } */
function DetailSheet({ target, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const ref = useRef(null);
  const album = target.kind === "album";

  useEffect(() => {
    setData(null);
    setError(null);
    let stale = false;
    fetch(`/api/${album ? "album" : "track"}-history?id=${encodeURIComponent(target.id)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status === 404 ? "Not in the library any more." : r.statusText)))
      .then((d) => { if (!stale) setData(d); })
      .catch((e) => { if (!stale) setError(String(e)); });
    return () => { stale = true; };
  }, [target.kind, target.id]);

  useEffect(() => {
    ref.current?.focus();
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const title = data ? (album ? data.album : data.track) : target.title || "";
  const artist = data ? data.artist : target.artist || "";
  const albumName = album ? title : data?.album || target.album;
  const recent = target.recent || null;
  const recentPlays = data && recent
    ? Object.entries(data.yearly || {}).reduce((n, [y, c]) => (+y >= recent.start && +y <= recent.end ? n + c : n), 0)
    : 0;
  const maxTrack = data && data.tracks && data.tracks.length ? data.tracks[0].plays || 1 : 1;

  // Portalled to <body>: .main-content's view-transition-name makes it a stacking
  // context, so a sheet rendered inside it sits under the sticky app bar.
  return ReactDOM.createPortal(
    <div className="modal-scrim detail-scrim" onClick={onClose}>
      <div className="modal detail" ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="detail-title"
           onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="detail-heading">
            <AlbumArt album={albumName || title} src={data?.artwork_url || target.artwork || (album ? null : artSrc(data?.artist || target.artist, title))} />
            <div className="detail-heading-text">
              <h3 className="card-title detail-title" id="detail-title">{title || "…"}</h3>
              <div className="detail-sub">
                {artist}{!album && albumName ? ` · ${albumName}` : ""}{album ? " · album" : ""}
              </div>
            </div>
          </div>
          <button className="modal-x" onClick={onClose} aria-label="Close">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M18 6L6 18M6 6l12 12" /></svg>
          </button>
        </div>
        <div className="modal-body">
          {error ? (
            <div className="empty"><div className="big">Couldn't load this</div><div>{error}</div></div>
          ) : !data ? (
            <ChartLoading height={260} />
          ) : (
            <>
              <div className="detail-stats">
                <DetailStat label="Plays" val={data.total.toLocaleString()} />
                {!album && data.listeners != null && <DetailStat label="Global listeners" val={formatCompactCount(data.listeners)} />}
                <DetailStat label="Peak year" val={data.peak.period || "—"} sub={data.peak.plays ? `${data.peak.plays} plays` : ""} />
                {recent
                  ? <DetailStat label="Then vs now" val={`${data.peak.plays} → ${recentPlays}`}
                      sub={`${data.peak.period} vs ${recent.start === recent.end ? recent.start : `${recent.start}–${recent.end}`}`} />
                  : album
                    ? <DetailStat label="Spread" val={`${Math.round((data.spread || 0) * 100)}%`} sub="evenness across its tracks" />
                    : null}
                <DetailStat label="First heard" val={historyDate(data.first)} fullDate />
                <DetailStat label="Last played" val={historyDate(data.last)} sub={_ago(data.days_since_last)} fullDate />
              </div>
              <HistoryLine monthly={data.monthly} peakYear={data.peak.period} recent={recent} />
              {album && data.tracks && (
                <div className="detail-tracks">
                  {data.tracks.map((t) => (
                    <div className="detail-track" key={t.id}>
                      <span className="detail-track-name" title={t.track}>{t.track}</span>
                      <span className="mini"><span style={{ width: (t.plays / maxTrack) * 100 + "%" }}></span></span>
                      <span className="pc num">{t.plays}</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
          <div className="detail-note">Full history, whatever the timeframe · months in UTC</div>
        </div>
      </div>
    </div>,
    document.body
  );
}

/* The app-bar search. Typing still filters the track table; it also offers
   matching tracks and albums, and picking one opens its detail. */
function SearchBox({ value, onChange, onOpen }) {
  const [response, setResponse] = useState(null);
  const [open, setOpen] = useState(false);
  const boxRef = useRef(null);
  const q = value.trim();
  const results = response?.query === q ? response.results : null;

  useEffect(() => {
    setResponse(null);
    if (q.length < 2) return;
    let stale = false;
    const t = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(q)}&limit=5`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (!stale) setResponse(d ? { query: q, results: d } : null); })
        .catch(() => { if (!stale) setResponse(null); });
    }, 180);
    return () => { stale = true; clearTimeout(t); };
  }, [q]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const pick = (target) => { setOpen(false); onOpen(target); };
  const has = results && (results.tracks.length || results.albums.length);
  return (
    <div className="search" ref={boxRef}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></svg>
      <input value={value} onChange={(e) => { onChange(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
             onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}
             placeholder="Search a song, album or artist…" aria-label="Search a song, album or artist" />
      {open && q.length >= 2 && results && (
        <div className="search-pop" role="listbox" aria-label="Search results">
          {!has && <div className="search-empty">No matches</div>}
          {results.tracks.length > 0 && <div className="search-group">Tracks</div>}
          {results.tracks.map((t) => (
            <button key={"t" + t.id} className="search-hit" role="option" aria-selected="false"
                    onClick={() => pick({ kind: "track", id: t.id, title: t.track, artist: t.artist, album: t.album, artwork: t.artwork_url })}>
              <AlbumArt album={t.album || t.track} src={t.artwork_url || artSrc(t.artist, t.track)} size={30} />
              <span className="search-hit-main">{t.track}</span>
              <span className="search-hit-sub">{t.artist}</span>
              <span className="search-hit-n num">{t.plays}</span>
            </button>
          ))}
          {results.albums.length > 0 && <div className="search-group">Albums</div>}
          {results.albums.map((a) => (
            <button key={"a" + a.id} className="search-hit" role="option" aria-selected="false"
                    onClick={() => pick({ kind: "album", id: a.id, title: a.album, artist: a.artist, artwork: a.artwork_url })}>
              <AlbumArt album={a.album} src={a.artwork_url} size={30} />
              <span className="search-hit-main">{a.album}</span>
              <span className="search-hit-sub">{a.artist} · {a.track_count} tracks</span>
              <span className="search-hit-n num">{a.plays}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
