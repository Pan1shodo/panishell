// Pani Shell front end. Talks to panishell.py over /api/*; the server owns all state.
import { StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { CATS, VIEWS, allWatched, bg, done, getJSON, inProgress, name, nextEp, plural, post,
         type Config, type Show, type Subcat, type View } from "./lib";
import Detail from "./Detail";
import Options from "./Options";
import "./style.css";

function savedView(): View {
  try {
    const v = localStorage.getItem("view");
    if (v && v in CATS) return v as View;
  } catch {}
  return "All";
}

function App() {
  const [lib, setLib] = useState<Show[]>([]);
  const [cfg, setCfg] = useState<Config | null>(null);
  const [view, setViewState] = useState<View>(savedView);
  const [folder, setFolder] = useState<string | null>(null);  // open sub-category
  const [openKey, setOpenKey] = useState<string | null>(null);  // show in the detail view
  const [q, setQ] = useState("");
  const [optsOpen, setOptsOpen] = useState(false);
  const [spinning, setSpinning] = useState(false);
  const search = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => setLib(await getJSON<Show[]>("/api/library")), []);
  const loadConfig = useCallback(async () => setCfg(await getJSON<Config>("/api/config")), []);

  useEffect(() => {
    loadConfig().then(load);
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load, loadConfig]);

  async function refresh() {  // rescan folders on the server, then reload settings + library
    if (spinning) return;
    setSpinning(true);
    try {
      await post("/api/rescan", {});
      await loadConfig();
      await load();
    } finally {
      setSpinning(false);
    }
  }

  function setView(v: View) {
    setViewState(v);
    setFolder(null);
    try { localStorage.setItem("view", v); } catch {}
  }

  useEffect(() => {
    function onKey(ev: KeyboardEvent) {
      const t = ev.target as HTMLElement;
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "f") {  // our search, not the browser's
        ev.preventDefault();
        search.current?.focus();
        search.current?.select();
      } else if (optsOpen) {
        return;  // the dialog handles its own Escape; F5/1-4 wait until it's closed
      } else if (ev.key === "F5") {  // our refresh instead of reloading the page
        ev.preventDefault();
        refresh();
      } else if (!ev.ctrlKey && !ev.metaKey && !ev.altKey && !t.matches("input, textarea, select") && /^[1-4]$/.test(ev.key)) {
        setView(VIEWS[+ev.key - 1]);
      } else if (ev.key === "Escape") {
        if (openKey) setOpenKey(null);
        else setFolder(null);
      } else if (ev.key === "Enter" && t.classList.contains("card")) {
        t.click();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const ql = q.toLowerCase();
  const matches = (s: Show) => !ql || [name(s), s.meta?.name, s.title].some(t => t?.toLowerCase().includes(ql));
  const shown = lib.filter(CATS[view]).filter(matches);
  const cont = shown.filter(inProgress).sort((a, b) => b.last - a.last);
  const useFolders = cfg?.subcategories && view !== "All" && !q;  // searching flattens folders
  const open = lib.find(s => s.key === openKey);
  const card = (s: Show) => <Card key={s.key} s={s} onOpen={() => setOpenKey(s.key)} />;

  let body;
  if (!useFolders) {
    body = <><h2>{view === "All" ? "Library" : view}</h2><Grid>{shown.map(card)}</Grid></>;
  } else if (folder) {
    const sc = cfg.subcats.find(c => c.name === folder);
    const shows = shown.filter(s => s.subcat === folder);
    const crumb = <h2><button className="crumb" onClick={() => setFolder(null)}>{view}</button> › {folder}</h2>;
    body = <>
      {sc?.image
        ? <div className="hero-banner" style={bg(sc.image)}><div>{crumb}<p>{plural(shows.length, "title")}</p></div></div>
        : crumb}
      <Grid>{shows.map(card)}</Grid>
    </>;
  } else {  // folders in the order set in Options (empty ones hidden), then loose titles
    const folders = cfg.subcats
      .map(sc => [sc, shown.filter(s => s.subcat === sc.name)] as const)
      .filter(([, shows]) => shows.length)
      .map(([sc, shows]) => <FolderCard key={"/" + sc.name} sc={sc} shows={shows} onOpen={() => setFolder(sc.name)} />);
    body = <><h2>{view}</h2><Grid>{[...folders, ...shown.filter(s => !s.subcat).map(card)]}</Grid></>;
  }

  return <>
    <header>
      <h1>Pani Shell</h1>
      <div className="seg" role="group" aria-label="Library view">
        {VIEWS.map((v, i) =>
          <button key={v} title={String(i + 1)} aria-pressed={v === view} onClick={() => setView(v)}>{v}</button>)}
      </div>
      <div className="right">
        <input ref={search} value={q} onChange={e => setQ(e.target.value)}
               placeholder="Search library… (Ctrl+F)" aria-label="Search library" />
        <button className={"icon" + (spinning ? " spin" : "")} onClick={refresh}
                title="Refresh library (F5)" aria-label="Refresh library">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
               strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="23 4 23 10 17 10" />
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
          </svg>
        </button>
        <button className="icon" onClick={() => cfg && setOptsOpen(true)} title="Options" aria-label="Options">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
               strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>
    </header>

    {cont.length > 0 && <section><h2>Continue watching</h2><div className="row">{cont.map(card)}</div></section>}
    {body}

    {open && cfg && <Detail s={open} cfg={cfg} onClose={() => setOpenKey(null)} reload={load} />}
    {optsOpen && cfg && <Options cfg={cfg} onClose={() => setOptsOpen(false)}
                                 onSaved={async () => { await loadConfig(); load(); }} />}
  </>;
}

const Grid = ({ children }: { children: React.ReactNode[] }) =>
  children.length ? <div className="grid">{children}</div> : <p className="empty">Nothing here yet.</p>;

function Card({ s, onOpen }: { s: Show; onOpen: () => void }) {
  const n = nextEp(s), img = s.meta?.image;
  const pct = s.episodic ? done(s) / s.episodes.length : (n.dur ? n.pos / n.dur : 0);
  const sub = !s.episodic ? (s.meta?.type || "Movie")
            : inProgress(s) ? `Next: ep ${n.ep ?? "?"}`
            : plural(s.episodes.length, "episode");
  return (
    <div className="card" tabIndex={0} onClick={onOpen}>
      <div className="poster" style={bg(img)}>
        {!img && name(s)}
        {s.episodic && allWatched(s) && <span className="badge">✓ Watched</span>}
        <div className="bar"><i style={{ width: `${pct * 100}%` }} /></div>
      </div>
      <div className="t">{name(s)}</div>
      <div className="s">{sub}</div>
    </div>
  );
}

function FolderCard({ sc, shows, onOpen }: { sc: Subcat; shows: Show[]; onOpen: () => void }) {
  const tiles = [0, 1, 2, 3].map(i => <span key={i} style={bg(shows[i]?.meta?.image)} />);  // 2x2 mosaic fallback
  return (
    <div className="card folder" tabIndex={0} onClick={onOpen}>
      <div className={"poster" + (sc.image ? " cover" : "")} style={bg(sc.image)}>
        {!sc.image && tiles}
        <div className="fname">{sc.name}</div>
      </div>
      <div className="t">{sc.name}</div>
      <div className="s">{plural(shows.length, "title")}</div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
