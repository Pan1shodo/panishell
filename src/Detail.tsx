// Show/movie overlay: poster, facts, play/mark/subtitles/match buttons, episode list.
import { useState } from "react";
import { allWatched, bg, fmt, name, nextEp, plural, post, resumable, type Config, type Episode, type Show } from "./lib";

type Props = { s: Show; cfg: Config; onClose: () => void; reload: () => void };

export default function Detail({ s, cfg, onClose, reload }: Props) {
  const [busy, setBusy] = useState<Record<string, string>>({});  // button id -> label while it works
  const m = s.meta, n = nextEp(s), key = s.key;

  // run an action, then pull the fresh library
  const act = (fn: () => Promise<unknown>) => async (ev: React.MouseEvent) => {
    ev.stopPropagation();
    if ((await fn()) !== false) reload();
  };

  async function downloadSubs(id: string, eps: Episode[], showCount = false) {
    let got = 0, last: { remaining?: number } | null = null;
    try {
      for (const e of eps) {
        setBusy(b => ({ ...b, [id]: showCount ? `Subtitles ${got + 1}/${eps.length}…` : "…" }));
        const r = await post("/api/subs", { key, path: e.path }), j = await r.json();
        if (!r.ok) { alert(`Subtitles for ${e.name}:\n${j.error}`); break; }
        got++;
        last = j;
      }
    } finally {
      setBusy(({ [id]: _, ...b }) => b);
    }
    if (last?.remaining != null && last.remaining < 3) alert(`Downloaded. ${last.remaining} OpenSubtitles downloads left today.`);
  }

  async function fixMatch() {
    const q = prompt(`Find "${s.title}"\nSearch text (prefix "mal:" or "imdb:" to force a source),\n`
                   + `a MAL/IMDb link or id (tt…), or "none"`, s.title);
    if (!q) return false;
    const r = await post("/api/match", { key, query: q });
    if (!r.ok) alert("Lookup failed: " + ((await r.json()).error || r.status));
  }

  const play = (path: string) => act(() => post("/api/play", { key, path }));
  const playLabel = resumable(n)
    ? `▶ Resume${s.episodic ? ` ep ${n.ep ?? ""}` : ""} · ${fmt(n.pos)}`
    : `▶ ${s.episodic ? `Play ep ${n.ep ?? ""}` : "Play"}`;
  const facts = [m?.type, m?.year, m?.episodes && `${m.episodes} eps`, m?.score && `★ ${m.score}`,
                 `${plural(s.episodes.length, "file")} on disk`].filter(Boolean).join(" · ");

  return (
    <div id="detail" className="open" role="dialog" aria-modal="true" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="sheet">
        <button className="close" onClick={onClose} aria-label="Close">✕</button>
        <div className="hero">
          <div className="poster" style={bg(m?.image)}>{!m?.image && s.title}</div>
          <div>
            <h3>{name(s)}</h3>
            <div className="meta">
              {facts} · {m?.url ? <a className="plain" href={m.url} target="_blank">{m.src}</a> : "no match"}
            </div>
            <div className="syn">{m?.synopsis || (m?.cast ? `Starring ${m.cast}` : "")}</div>
            {cfg.subcategories &&
              <label className="subcat">Sub-category
                <select className="field" value={s.subcat ?? ""}
                        onChange={e => post("/api/subcat", { key, subcat: e.target.value }).then(reload)}>
                  <option value="">None</option>
                  {cfg.subcats.map(c => <option key={c.name}>{c.name}</option>)}
                </select>
                {!cfg.subcats.length && <span>· add some in Options ⚙</span>}
              </label>}
            <div className="btns">
              <button className="primary" onClick={play(n.path)}>{playLabel}</button>
              <button onClick={act(() => post("/api/watched", { key, watched: !allWatched(s) }))}>
                {allWatched(s) ? "Mark all unwatched" : "Mark all watched"}
              </button>
              <button disabled={!!busy.all} onClick={act(() => downloadSubs("all", s.episodes.filter(e => !e.subs), true))}>
                {busy.all || (s.episodes.every(e => e.subs) ? "Subtitles ✓" : "Download subtitles")}
              </button>
              <button onClick={act(fixMatch)}>Fix match</button>
            </div>
          </div>
        </div>

        {s.episodes.map(e => {
          const time = (resumable(e) ? `${fmt(e.pos)} / ` : "") + (e.dur ? fmt(e.dur) : "");
          return (
            <div key={e.path} className={`ep ${e.watched ? "watched" : ""} ${e === n ? "next" : ""}`} onClick={play(e.path)}>
              <div className="n">{e.ep ?? "–"}</div>
              <div className="name">
                <div title={e.name}>{e.name}</div>
                {resumable(e) && !!e.dur && <div className="pbar"><i style={{ width: `${e.pos / e.dur * 100}%` }} /></div>}
              </div>
              <div className="time">{time}</div>
              <button className={"cc" + (e.subs ? " has" : "")} disabled={!!busy[e.path]} title={subsTooltip(e)}
                      aria-label="Download subtitles" onClick={act(() => downloadSubs(e.path, [e]))}>
                {busy[e.path] || "CC"}
              </button>
              <button className="chk" aria-label="Toggle watched"
                      onClick={act(() => post("/api/watched", { key, path: e.path, watched: !e.watched }))}>
                {e.watched ? "✓" : "○"}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function subsTooltip(e: Episode) {
  const have = [e.ext_subs && "Subtitle file next to video",
                e.emb_subs.length > 0 && `Embedded: ${e.emb_subs.join(", ")}`].filter(Boolean).join(" · ");
  return (have || "No subtitles") + (e.subs ? " · click to download anyway" : " · click to download");
}
