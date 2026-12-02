// Pani Shell front end. Talks to panishell.py over /api/*; the server owns all state.

// ---------- State ----------
let lib = [];             // shows from /api/library
let cfg = { folders: [], subcategories: false, subcats: [], subtitles: {} };
let openKey = null;       // show open in the detail view
let folder = null;        // open sub-category folder
let view = "All";         // All | Anime | TV Shows | Movies

// MAL = anime (movies included); the rest split on series vs movie
const isAnime = s => s.meta?.src === "MAL";
const isSeries = s => s.meta ? s.meta.episodic : s.episodic;
const CATS = {
  "All": () => true,
  "Anime": isAnime,
  "TV Shows": s => !isAnime(s) && isSeries(s),
  "Movies": s => !isAnime(s) && !isSeries(s),
};

try { view = localStorage.getItem("view"); } catch {}
if (!CATS[view]) view = "All";


// ---------- Helpers ----------
const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const bg = url => url ? `style="background-image:url('${esc(url)}')"` : "";

function fmt(seconds) {  // 83 -> "1:23", 3723 -> "1:02:03"
  const s = Math.round(seconds || 0), h = s / 3600 | 0, m = (s % 3600) / 60 | 0, x = s % 60;
  const pad = n => String(n).padStart(2, "0");
  return (h ? `${h}:${pad(m)}` : m) + ":" + pad(x);
}

const post = (url, body) => fetch(url, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const name = s => s.meta?.alt || s.meta?.name || s.title;  // MAL: English title first
const done = s => s.episodes.filter(e => e.watched).length;
const allWatched = s => done(s) === s.episodes.length;
const inProgress = s => s.last && !allWatched(s);
const resumable = e => e.pos > 5 && !e.watched;

function nextEp(s) {  // first unwatched after the last watched one, else first unwatched, else the first
  const eps = s.episodes, lastWatched = eps.findLastIndex(e => e.watched);
  return eps.find((e, i) => !e.watched && i > lastWatched) || eps.find(e => !e.watched) || eps[0];
}


// ---------- Cards ----------
function card(s) {
  const n = nextEp(s);
  const pct = s.episodic ? done(s) / s.episodes.length : (n.dur ? n.pos / n.dur : 0);
  const sub = !s.episodic ? (s.meta?.type || "Movie")
            : inProgress(s) ? `Next: ep ${n.ep ?? "?"}`
            : plural(s.episodes.length, "episode");
  const img = s.meta?.image;
  return `
    <div class="card" tabindex="0" data-key="${esc(s.key)}">
      <div class="poster" ${bg(img)}>
        ${img ? "" : esc(name(s))}
        ${s.episodic && allWatched(s) ? '<span class="badge">✓ Watched</span>' : ""}
        <div class="bar"><i style="width:${pct * 100}%"></i></div>
      </div>
      <div class="t">${esc(name(s))}</div>
      <div class="s">${esc(sub)}</div>
    </div>`;
}

function folderCard(sc, shows) {
  let art;
  if (sc.image) {
    art = `<div class="poster cover" ${bg(sc.image)}>`;
  } else {  // 2x2 mosaic of the first posters inside
    const tiles = shows.slice(0, 4).map(s => `<span ${bg(s.meta?.image)}></span>`);
    while (tiles.length < 4) tiles.push("<span></span>");
    art = `<div class="poster">${tiles.join("")}`;
  }
  return `
    <div class="card folder" tabindex="0" data-folder="${esc(sc.name)}">
      ${art}<div class="fname">${esc(sc.name)}</div></div>
      <div class="t">${esc(sc.name)}</div>
      <div class="s">${plural(shows.length, "title")}</div>
    </div>`;
}

const grid = cards => cards.length ? `<div class="grid">${cards.join("")}</div>` : `<p class="empty">Nothing here yet.</p>`;


// ---------- Library view ----------
function render() {
  const q = $("#q").value.toLowerCase();
  const matches = s => !q || [name(s), s.meta?.name, s.title].some(t => t?.toLowerCase().includes(q));
  const shown = lib.filter(CATS[view]).filter(matches);

  const cont = shown.filter(inProgress).sort((a, b) => b.last - a.last);
  $("#cont").innerHTML = cont.length ? `<h2>Continue watching</h2><div class="row">${cont.map(card).join("")}</div>` : "";

  const useFolders = cfg.subcategories && view !== "All" && !q;  // searching flattens folders
  $("#lib").innerHTML = !useFolders ? `<h2>${view === "All" ? "Library" : esc(view)}</h2>` + grid(shown.map(card))
                      : folder      ? folderView(shown)
                      : categoryView(shown);

  document.querySelectorAll(".seg button").forEach(b => b.setAttribute("aria-pressed", b.dataset.view === view));
  if (openKey && document.activeElement?.id !== "subcat") renderDetail();  // don't reset the dropdown mid-choice
}

function categoryView(shown) {  // folders in the order set in Options (empty ones hidden), then loose titles
  const folders = cfg.subcats
    .map(sc => [sc, shown.filter(s => s.subcat === sc.name)])
    .filter(([, shows]) => shows.length)
    .map(([sc, shows]) => folderCard(sc, shows));
  const loose = shown.filter(s => !s.subcat).map(card);
  return `<h2>${esc(view)}</h2>` + grid(folders.concat(loose));
}

function folderView(shown) {
  const sc = cfg.subcats.find(c => c.name === folder);
  const shows = shown.filter(s => s.subcat === folder);
  const crumb = `<button class="crumb" data-act="up">${esc(view)}</button> › ${esc(folder)}`;
  const head = sc?.image
    ? `<div class="hero-banner" ${bg(sc.image)}><div><h2>${crumb}</h2><p>${plural(shows.length, "title")}</p></div></div>`
    : `<h2>${crumb}</h2>`;
  return head + grid(shows.map(card));
}


// ---------- Detail view ----------
function renderDetail() {
  const s = lib.find(x => x.key === openKey);
  if (!s) return;
  const m = s.meta || {}, n = nextEp(s);

  const playLabel = resumable(n)
    ? `▶ Resume${s.episodic ? ` ep ${n.ep ?? ""}` : ""} · ${fmt(n.pos)}`
    : `▶ ${s.episodic ? `Play ep ${n.ep ?? ""}` : "Play"}`;
  const facts = [m.type, m.year, m.episodes && `${m.episodes} eps`, m.score && `★ ${m.score}`,
                 `${plural(s.episodes.length, "file")} on disk`].filter(Boolean).map(esc).join(" · ");
  const source = m.url ? ` · <a class="plain" href="${esc(m.url)}" target="_blank">${esc(m.src)}</a>` : " · no match";

  $("#detail").innerHTML = `
    <div class="sheet">
      <button class="close" data-act="close" aria-label="Close">✕</button>
      <div class="hero">
        <div class="poster" ${bg(m.image)}>${m.image ? "" : esc(s.title)}</div>
        <div>
          <h3>${esc(name(s))}</h3>
          <div class="meta">${facts}${source}</div>
          <div class="syn">${esc(m.synopsis || (m.cast ? `Starring ${m.cast}` : ""))}</div>
          ${cfg.subcategories ? subcatPicker(s) : ""}
          <div class="btns">
            <button class="primary" data-act="play" data-path="${esc(n.path)}">${playLabel}</button>
            <button data-act="all">${allWatched(s) ? "Mark all unwatched" : "Mark all watched"}</button>
            <button data-act="allsubs">${s.episodes.every(e => e.subs) ? "Subtitles ✓" : "Download subtitles"}</button>
            <button data-act="match">Fix match</button>
          </div>
        </div>
      </div>
      ${s.episodes.map(e => episodeRow(e, e === n)).join("")}
    </div>`;
  $("#detail").classList.add("open");
}

function subcatPicker(s) {
  const options = cfg.subcats.map(c => `<option ${c.name === s.subcat ? "selected" : ""}>${esc(c.name)}</option>`).join("");
  return `
    <label class="subcat">Sub-category
      <select class="field" id="subcat" data-key="${esc(s.key)}"><option value="">None</option>${options}</select>
      ${cfg.subcats.length ? "" : "<span>· add some in Options ⚙</span>"}
    </label>`;
}

function episodeRow(e, isNext) {
  const path = esc(e.path);
  const progress = resumable(e) && e.dur ? `<div class="pbar"><i style="width:${e.pos / e.dur * 100}%"></i></div>` : "";
  const time = (resumable(e) ? `${fmt(e.pos)} / ` : "") + (e.dur ? fmt(e.dur) : "");
  return `
    <div class="ep ${e.watched ? "watched" : ""} ${isNext ? "next" : ""}" data-act="play" data-path="${path}">
      <div class="n">${e.ep ?? "–"}</div>
      <div class="name"><div title="${esc(e.name)}">${esc(e.name)}</div>${progress}</div>
      <div class="time">${time}</div>
      <button class="cc ${e.subs ? "has" : ""}" data-act="subs" data-path="${path}"
              title="${esc(subsTooltip(e))}" aria-label="Download subtitles">CC</button>
      <button class="chk" data-act="toggle" data-path="${path}" aria-label="Toggle watched">${e.watched ? "✓" : "○"}</button>
    </div>`;
}

function subsTooltip(e) {
  const have = [e.ext_subs && "Subtitle file next to video",
                e.emb_subs.length && `Embedded: ${e.emb_subs.join(", ")}`].filter(Boolean).join(" · ");
  return (have || "No subtitles") + (e.subs ? " · click to download anyway" : " · click to download");
}

function closeDetail() {
  openKey = null;
  $("#detail").classList.remove("open");
}


// ---------- Actions (clicks on cards, buttons, episode rows) ----------
document.addEventListener("click", async ev => {
  const c = ev.target.closest(".card");
  if (c?.dataset.folder) { folder = c.dataset.folder; return render(); }
  if (c) { openKey = c.dataset.key; return renderDetail(); }
  if (ev.target.id === "detail") return closeDetail();  // click outside the sheet

  const a = ev.target.closest("[data-act]");
  if (!a) return;
  ev.stopPropagation();
  const key = openKey, s = lib.find(x => x.key === key), path = a.dataset.path;

  switch (a.dataset.act) {
    case "close": return closeDetail();
    case "up": folder = null; return render();
    case "play": await post("/api/play", { key, path }); break;
    case "toggle": {
      const e = s.episodes.find(e => e.path === path);
      await post("/api/watched", { key, path, watched: !e.watched });
      break;
    }
    case "all": await post("/api/watched", { key, watched: !allWatched(s) }); break;
    case "subs": await downloadSubs(a, key, [s.episodes.find(e => e.path === path)]); break;
    case "allsubs": await downloadSubs(a, key, s.episodes.filter(e => !e.subs), true); break;
    case "match": if (!(await fixMatch(key, s))) return; break;
  }
  load();
});

async function downloadSubs(button, key, eps, showCount = false) {
  button.disabled = true;
  button.textContent = "…";
  let got = 0, last = null;
  for (const e of eps) {
    if (showCount) button.textContent = `Subtitles ${got + 1}/${eps.length}…`;
    const r = await post("/api/subs", { key, path: e.path }), j = await r.json();
    if (!r.ok) { alert(`Subtitles for ${e.name}:\n${j.error}`); break; }
    got++;
    last = j;
  }
  if (last?.remaining != null && last.remaining < 3) alert(`Downloaded. ${last.remaining} OpenSubtitles downloads left today.`);
}

async function fixMatch(key, s) {
  const q = prompt(`Find "${s.title}"\nSearch text (prefix "mal:" or "imdb:" to force a source),\n`
                 + `a MAL/IMDb link or id (tt…), or "none"`, s.title);
  if (!q) return false;
  const r = await post("/api/match", { key, query: q });
  if (!r.ok) alert("Lookup failed: " + ((await r.json()).error || r.status));
  return true;
}

document.addEventListener("change", async ev => {  // sub-category dropdown in the detail view
  if (ev.target.id !== "subcat") return;
  await post("/api/subcat", { key: ev.target.dataset.key, subcat: ev.target.value });
  load();
});


// ---------- Refresh ----------
async function refresh() {  // rescan folders on the server, then reload settings + library
  const b = $("#refresh");
  if (b.classList.contains("spin")) return;
  b.classList.add("spin");
  try {
    await post("/api/rescan", {});
    await loadConfig();
    await load();
  } finally {
    b.classList.remove("spin");
  }
}

$("#refresh").addEventListener("click", ev => { ev.stopPropagation(); refresh(); });


// ---------- Categories, search, keyboard ----------
function setView(v) {
  view = v;
  folder = null;
  try { localStorage.setItem("view", view); } catch {}
  render();
}

$(".seg").addEventListener("click", ev => {
  const b = ev.target.closest("[data-view]");
  if (!b) return;
  ev.stopPropagation();
  setView(b.dataset.view);
});

$("#q").addEventListener("input", render);

document.addEventListener("keydown", ev => {
  const mod = ev.ctrlKey || ev.metaKey || ev.altKey;
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "f") {  // Ctrl+F: our search, not the browser's
    ev.preventDefault();
    $("#q").focus();
    $("#q").select();
    return;
  }
  if (ev.key === "F5" && !$("#opts").open) {  // our refresh instead of reloading the page
    ev.preventDefault();
    return refresh();
  }
  if (!mod && !ev.target.matches("input, textarea") && ["1", "2", "3", "4"].includes(ev.key)) {
    return setView(Object.keys(CATS)[ev.key - 1]);
  }
  if (ev.key === "Escape" && !$("#opts").open) {  // the dialog handles its own Escape
    if (openKey) closeDetail();
    else if (folder) { folder = null; render(); }
  }
  if (ev.key === "Enter" && ev.target.classList.contains("card")) ev.target.click();
});


// ---------- Options dialog ----------
// Edits happen on copies; nothing is saved until Save.
let optFolders = [], optCats = [], forgetKey = false;

function openOptions() {
  optFolders = [...cfg.folders];
  renderFolders();
  $("#subcats").checked = cfg.subcategories;
  optCats = cfg.subcats.map(c => ({ ...c, orig: c.name }));  // orig: lets a rename carry its shows along
  renderCats();

  const st = cfg.subtitles;  // the server never sends the key/password back, only whether they're set
  forgetKey = false;
  $("#oskey").value = "";
  $("#oskey").placeholder = st.has_key ? "Saved · leave blank to keep" : "Paste your API key";
  $("#osforget").hidden = !st.has_key;
  $("#oslang").value = st.language;
  $("#osuser").value = st.username;
  $("#ospass").value = "";
  $("#ospass").placeholder = st.has_password ? "Saved · leave blank to keep" : "optional";

  $("#opts").showModal();
}

async function saveOptions() {
  const keep = v => v === "" ? null : v;  // blank = keep what's saved
  const subtitles = {
    language: $("#oslang").value,
    username: $("#osuser").value,
    api_key: forgetKey ? "" : keep($("#oskey").value.trim()),
    password: $("#osuser").value.trim() ? keep($("#ospass").value) : "",  // no username = no login
  };
  const r = await post("/api/config", { folders: optFolders, subcategories: $("#subcats").checked, subcats: optCats, subtitles });
  if (!r.ok) return alert((await r.json()).error);
  $("#opts").close();
  await loadConfig();
  load();
}

// folders
function renderFolders() {
  $("#folders").innerHTML = optFolders.map((f, i) => `
    <li><span>${esc(f)}</span>
      <button class="icon" data-i="${i}" title="Remove" aria-label="Remove ${esc(f)}">✕</button></li>`).join("")
    || `<li class="none">No folders yet</li>`;
}

function addFolder(f) {
  f = f?.trim();
  if (f && !optFolders.includes(f)) optFolders.push(f);
  renderFolders();
}

// sub-categories
function renderCats() {
  $("#sclist").innerHTML = optCats.map((c, i) => `
    <li class="sc">
      <span class="thumb" ${bg(c.image)}></span>
      <input class="field" data-ci="${i}" value="${esc(c.name)}" aria-label="Sub-category name">
      <button data-img="${i}">${c.image ? "Change image" : "Add image"}</button>
      ${c.image ? `<button data-noimg="${i}" aria-label="Remove image of ${esc(c.name)}">No image</button>` : ""}
      <button class="icon" data-rmc="${i}" title="Delete" aria-label="Delete ${esc(c.name)}">✕</button>
    </li>`).join("")
    || `<li class="none">None yet</li>`;
  $("#scbox").classList.toggle("disabled", !$("#subcats").checked);
}

function addCat() {
  const n = $("#newsc").value.trim();
  if (n && !optCats.some(c => c.name === n)) optCats.push({ name: n, image: null });
  $("#newsc").value = "";
  renderCats();
}

// wiring
$("#cog").addEventListener("click", ev => { ev.stopPropagation(); openOptions(); });
$("#optsave").onclick = saveOptions;
$("#optcancel").onclick = () => $("#opts").close();

$("#opts").addEventListener("click", ev => {
  ev.stopPropagation();  // keep the page-level click handler out of the dialog
  if (ev.target === $("#opts")) $("#opts").close();  // backdrop click
  const rm = ev.target.closest("[data-i]");
  if (rm) { optFolders.splice(+rm.dataset.i, 1); renderFolders(); }
});

$("#addfolder").onclick = () => { addFolder($("#newfolder").value); $("#newfolder").value = ""; };
$("#newfolder").addEventListener("keydown", ev => { if (ev.key === "Enter") $("#addfolder").click(); });
$("#browse").onclick = async () => addFolder((await (await post("/api/pickfolder", {})).json()).path);

$("#subcats").addEventListener("change", renderCats);
$("#addsc").onclick = addCat;
$("#newsc").addEventListener("keydown", ev => { if (ev.key === "Enter") addCat(); });
$("#sclist").addEventListener("input", ev => {
  if (ev.target.dataset.ci) optCats[ev.target.dataset.ci].name = ev.target.value;
});
$("#sclist").addEventListener("click", async ev => {
  const b = ev.target.closest("button");
  if (!b) return;
  if (b.dataset.rmc) optCats.splice(+b.dataset.rmc, 1);
  if (b.dataset.noimg) optCats[b.dataset.noimg].image = null;
  if (b.dataset.img) {
    const { image } = await (await post("/api/pickimage", {})).json();
    if (image) optCats[b.dataset.img].image = image;
  }
  renderCats();
});

$("#osforget").onclick = () => {
  forgetKey = true;
  $("#oskey").value = "";
  $("#oskey").placeholder = "Will be removed on Save";
  $("#osforget").hidden = true;
};


// ---------- Start ----------
async function load() { lib = await (await fetch("/api/library")).json(); render(); }
async function loadConfig() { cfg = await (await fetch("/api/config")).json(); }

loadConfig().then(load);
setInterval(load, 5000);
