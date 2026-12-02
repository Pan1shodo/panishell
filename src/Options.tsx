// Options dialog. Mounted only while open; edits live in local state until Save.
import { useEffect, useRef, useState } from "react";
import { bg, post, type Config, type Subcat } from "./lib";

type Props = { cfg: Config; onClose: () => void; onSaved: () => void };

export default function Options({ cfg, onClose, onSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [folders, setFolders] = useState(cfg.folders);
  const [newFolder, setNewFolder] = useState("");
  const [useCats, setUseCats] = useState(cfg.subcategories);
  // orig: lets a rename carry its shows along
  const [cats, setCats] = useState<(Subcat & { orig?: string })[]>(() => cfg.subcats.map(c => ({ ...c, orig: c.name })));
  const [newCat, setNewCat] = useState("");
  // the server never sends the key/password back, only whether they're set
  const st = cfg.subtitles;
  const [apiKey, setApiKey] = useState("");
  const [forgetKey, setForgetKey] = useState(false);
  const [lang, setLang] = useState(st.language);
  const [user, setUser] = useState(st.username);
  const [pass, setPass] = useState("");

  useEffect(() => { dialog.current?.showModal(); }, []);
  const close = () => dialog.current?.close();  // fires onClose

  function addFolder(f?: string | null) {
    f = f?.trim();
    if (f && !folders.includes(f)) setFolders([...folders, f]);
  }

  function addCat() {
    const n = newCat.trim();
    if (n && !cats.some(c => c.name === n)) setCats([...cats, { name: n, image: null }]);
    setNewCat("");
  }

  const setCat = (i: number, patch: Partial<Subcat>) => setCats(cats.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  async function pickImage(i: number) {
    const { image } = await (await post("/api/pickimage", {})).json();
    if (image) setCats(cs => cs.map((c, j) => (j === i ? { ...c, image } : c)));
  }

  async function save() {
    const keep = (v: string) => (v === "" ? null : v);  // blank = keep what's saved
    const subtitles = {
      language: lang,
      username: user,
      api_key: forgetKey ? "" : keep(apiKey.trim()),
      password: user.trim() ? keep(pass) : "",  // no username = no login
    };
    const r = await post("/api/config", { folders, subcategories: useCats, subcats: cats, subtitles });
    if (!r.ok) return alert((await r.json()).error);
    close();
    onSaved();
  }

  const saved = "Saved · leave blank to keep";
  return (
    // a click on the dialog element itself = on the backdrop
    <dialog ref={dialog} aria-labelledby="opts-h" onClose={onClose}
            onClick={e => e.target === dialog.current && close()}>
      <h3 id="opts-h">Options</h3>

      <h4>Scanned folders</h4>
      <ul>
        {folders.map((f, i) =>
          <li key={f}><span>{f}</span>
            <button className="icon" title="Remove" aria-label={`Remove ${f}`}
                    onClick={() => setFolders(folders.filter((_, j) => j !== i))}>✕</button>
          </li>)}
        {!folders.length && <li className="none">No folders yet</li>}
      </ul>
      <div className="addrow">
        <input className="field" placeholder="/path/to/folder" aria-label="Folder path" value={newFolder}
               onChange={e => setNewFolder(e.target.value)}
               onKeyDown={e => { if (e.key === "Enter") { addFolder(newFolder); setNewFolder(""); } }} />
        <button onClick={() => { addFolder(newFolder); setNewFolder(""); }}>Add</button>
        <button onClick={async () => addFolder((await (await post("/api/pickfolder", {})).json()).path)}>Browse…</button>
      </div>

      <h4>Library</h4>
      <label><input type="checkbox" checked={useCats} onChange={e => setUseCats(e.target.checked)} /> Custom sub-categories</label>
      <div className="hint">Group entries into your own folders inside each category, e.g. Anime → Action. Assign one from a show's detail view.</div>

      <div className={useCats ? "" : "disabled"}>
        <h4>Sub-categories</h4>
        <ul>
          {cats.map((c, i) =>
            <li className="sc" key={i}>
              <span className="thumb" style={bg(c.image)} />
              <input className="field" value={c.name} aria-label="Sub-category name"
                     onChange={e => setCat(i, { name: e.target.value })} />
              <button onClick={() => pickImage(i)}>{c.image ? "Change image" : "Add image"}</button>
              {c.image && <button aria-label={`Remove image of ${c.name}`} onClick={() => setCat(i, { image: null })}>No image</button>}
              <button className="icon" title="Delete" aria-label={`Delete ${c.name}`}
                      onClick={() => setCats(cats.filter((_, j) => j !== i))}>✕</button>
            </li>)}
          {!cats.length && <li className="none">None yet</li>}
        </ul>
        <div className="addrow">
          <input className="field" placeholder="New sub-category, e.g. Action" aria-label="New sub-category" value={newCat}
                 onChange={e => setNewCat(e.target.value)} onKeyDown={e => e.key === "Enter" && addCat()} />
          <button onClick={addCat}>Add</button>
        </div>
      </div>

      <h4>Subtitles (OpenSubtitles)</h4>
      <div className="form">
        <label htmlFor="oskey">API key</label>
        <div className="with-btn">
          <input className="field" id="oskey" type="password" autoComplete="off" value={apiKey}
                 onChange={e => setApiKey(e.target.value)}
                 placeholder={forgetKey ? "Will be removed on Save" : st.has_key ? saved : "Paste your API key"} />
          {st.has_key && !forgetKey && <button onClick={() => { setForgetKey(true); setApiKey(""); }}>Remove</button>}
        </div>
        <div className="hint">Free: <a className="plain" href="https://www.opensubtitles.com/en/consumers" target="_blank">opensubtitles.com → profile → API consumers</a></div>

        <label htmlFor="oslang">Language</label>
        <input className="field short" id="oslang" placeholder="en" autoComplete="off" value={lang} onChange={e => setLang(e.target.value)} />

        <label htmlFor="osuser">Username</label>
        <input className="field" id="osuser" autoComplete="off" placeholder="optional" value={user} onChange={e => setUser(e.target.value)} />

        <label htmlFor="ospass">Password</label>
        <input className="field" id="ospass" type="password" autoComplete="new-password" value={pass}
               onChange={e => setPass(e.target.value)} placeholder={st.has_password ? saved : "optional"} />
        <div className="hint">Login is optional; it raises the daily download limit.</div>
      </div>

      <div className="foot">
        <button onClick={close}>Cancel</button>
        <button className="primary" onClick={save}>Save</button>
      </div>
    </dialog>
  );
}
