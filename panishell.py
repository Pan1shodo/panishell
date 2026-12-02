#!/usr/bin/env python3
"""Panishell: streaming-style library for local anime/movies/series, MAL + IMDb metadata, Haruna playback.

Usage: panishell.py [--browser]   (own window by default; options: cog in the UI, ~/.config/panishell/config.json)
"""
import difflib, functools, hashlib, html, json, shutil, os, re, sqlite3, struct, subprocess, sys, threading, time, webbrowser
import urllib.error, urllib.parse, urllib.request
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path

VIDEO = {".mkv", ".mp4", ".avi", ".webm", ".m4v", ".mov", ".wmv", ".ts"}
HARUNA_DB = Path("~/.local/share/haruna/haruna.db").expanduser()
STATE_FILE = Path("~/.local/share/panishell/state.json").expanduser()
CONFIG_FILE = Path("~/.config/panishell/config.json").expanduser()
COVERS = STATE_FILE.parent / "covers"
COVER_NAME = re.compile(r"[0-9a-f]{40}\.(jpe?g|png|webp|gif|avif)")
DIST = Path(__file__).parent / "dist"  # the React UI, built by `npm run build`
ASSET_NAME = re.compile(r"[\w.-]+\.(js|css)")
ASSET_TYPES = {"js": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8"}
IMG_TYPES = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp", "gif": "image/gif", "avif": "image/avif"}
SUB_EXT = (".srt", ".ass", ".ssa", ".vtt", ".sub")
PORT = 8765
UA = {"User-Agent": "panishell/1.0"}

lock = threading.Lock()
state = {"watched": {}, "matches": {}, "meta": {}, "dur": {}, "last": {}, "subcat": {}}
if STATE_FILE.exists():
    state.update(json.loads(STATE_FILE.read_text()))
if "mal" in state:  # v1 state: MAL-only. Keep MAL matches, retry unmatched (IMDb may have them).
    state.pop("mal")
    state["matches"] = {k: f"mal:{v}" for k, v in state["matches"].items() if v}
library = {}  # key -> {"title","season","year","episodic","files":[...]}


def config():
    """Re-read every time so editing the file needs no restart."""
    return json.loads(CONFIG_FILE.read_text()) if CONFIG_FILE.exists() else {}


def save_config(updates):
    cfg = config() | updates
    CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_FILE.touch(exist_ok=True)
    CONFIG_FILE.chmod(0o600)  # holds the OpenSubtitles key/password, even if the file was created by hand
    CONFIG_FILE.write_text(json.dumps(cfg, indent=2))


def subcats(cfg):
    """Defined sub-categories, plus any name still assigned to a show (e.g. typed before they were defined)."""
    cats = list(cfg.get("subcats", []))
    for n in sorted(set(state["subcat"].values()) - {c["name"] for c in cats}):
        cats.append({"name": n, "image": None})
    return cats


def load_roots():
    return [Path(p).expanduser() for p in config().get("folders") or ["~/Videos", "~/Downloads"]]


ROOTS = load_roots()
wake = threading.Event()  # set -> worker rescans now instead of in 60 s


def save():
    STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = STATE_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state))
    tmp.replace(STATE_FILE)  # atomic, no half-written state on crash


# ---------- filename parsing ----------
JUNK = re.compile(r"\b(2160p|1080p|720p|480p|bluray|blu-ray|bdrip|bd|web-?dl|webrip|web|hevc|x26[45]|h ?26[45]"
                  r"|10 ?bit|aac|flac|dual[ -]audio|multi[ -]subs|repack|proper|amzn|uncensored)\b.*", re.I)
EP_PATTERNS = [
    re.compile(r"\bS(\d{1,2})\s?E(\d{1,4})(?:v\d)?\b", re.I),
    re.compile(r"\b()(?:EP?|Episode)\s?(\d{1,4})\b", re.I),
    re.compile(r"\s-\s()(\d{1,4})(?:v\d)?\b"),
]


def parse(stem):
    """'[Grp] Show Name S2 - 05 [1080p]' -> ('Show Name', season, ep, year)"""
    s = re.sub(r"\[.*?\]|\{.*?\}", " ", stem)
    s = re.sub(r"^\s*www\.\S+\s*-\s*", "", s, flags=re.I)
    if s.count(" ") < 2:
        s = s.replace(".", " ").replace("_", " ")
    season, ep = 1, None
    for p in EP_PATTERNS:
        if m := p.search(s):
            season, ep, s = int(m[1] or 1), int(m[2]), s[: m.start()]
            break
    year = None
    if (m := re.search(r"(?<=.)\(?\b((?:19|20)\d{2})\b\)?", s)):  # not at start: '2001 Nights' stays
        year, s = int(m[1]), s[: m.start()]
    s = JUNK.sub("", re.sub(r"\(.*?\)", " ", s))
    if (m := re.search(r"\b(?:Season\s?(\d+)|S(\d+)|(\d+)(?:st|nd|rd|th) Season)\s*$", s.strip(" -"), re.I)):
        season, s = int(next(g for g in m.groups() if g)), s.strip(" -")[: m.start()]
    return re.sub(r"\s+", " ", s).strip(" -._"), season, ep, year


def scan():
    lib = {}
    for root in ROOTS:
        for dirpath, _, files in os.walk(root):
            for f in files:
                p = Path(dirpath, f)
                if p.suffix.lower() not in VIDEO or "sample" in f.lower():
                    continue
                title, season, ep, year = parse(p.stem)
                if not title:
                    continue
                if not year and p.parent not in ROOTS:  # '[Grp] Show (2026) (Season 01)/' carries the year
                    year = parse(p.parent.name)[3]
                key = f"{title.lower()}|s{season}" if ep is not None else f"{title.lower()}|{year}"
                g = lib.setdefault(key, {"title": title, "season": season, "year": year,
                                         "episodic": ep is not None, "files": []})
                g["year"] = g["year"] or year
                g["files"].append({"path": str(p), "ep": ep, "name": p.stem})
    for g in lib.values():
        g["files"].sort(key=lambda e: (e["ep"] is None, e["ep"] or 0, e["name"]))
    return lib


def probe(path):
    """(duration, embedded subtitle tracks [{lang, title}]), cached per file mtime."""
    mtime = os.path.getmtime(path)
    cached = state["dur"].get(path)
    if cached and cached[0] == mtime and len(cached) == 3:  # len 2 = cached before sub detection existed
        return cached[1], cached[2]
    try:
        out = json.loads(subprocess.run(["ffprobe", "-v", "error", "-of", "json", "-show_entries",
                                         "format=duration:stream=codec_type:stream_tags=language,title", path],
                                        capture_output=True, text=True, timeout=20).stdout)
        d = float(out["format"]["duration"])
        subs = [{"lang": (t := st.get("tags", {})).get("language", "und"), "title": t.get("title", "")}
                for st in out.get("streams", []) if st.get("codec_type") == "subtitle"]
    except (ValueError, KeyError, subprocess.TimeoutExpired):
        d, subs = None, []
    state["dur"][path] = [mtime, d, subs]
    return d, subs


def duration(path):
    return probe(path)[0]


def positions():
    """Haruna's own resume points: {local path: seconds}."""
    try:
        con = sqlite3.connect(f"file:{HARUNA_DB}?mode=ro", uri=True, timeout=2)
        rows = con.execute("SELECT path, position FROM playback_position").fetchall()
        con.close()
    except sqlite3.Error:
        return {}
    return {urllib.parse.unquote(u.removeprefix("file://")): pos for u, pos in rows}


# ---------- metadata: MyAnimeList + IMDb ----------
def fetch(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=20) as r:
        return r.read().decode()


@functools.lru_cache(maxsize=None)  # candidates get fetched repeatedly during matching
def mal_meta(mal_id):
    if (k := f"mal:{mal_id}") in state["meta"]:
        return state["meta"][k]
    t = fetch(f"https://myanimelist.net/anime/{mal_id}")
    g = lambda pat: (m := re.search(pat, t)) and html.unescape(m[1].strip())
    aired, typ = g(r"Aired:</span>\s*([^<]*?)\s*<") or "", g(r"Type:</span>\s*(?:<a[^>]*>)?([^<]*?)\s*<")
    return {"key": k, "src": "MAL", "url": f"https://myanimelist.net/anime/{mal_id}",
            "name": g(r'og:title" content="([^"]*)'), "alt": g(r"English:</span>\s*([^<]*?)\s*<"),
            "image": g(r'og:image" content="([^"]*)'), "synopsis": g(r'og:description" content="([^"]*)'),
            "type": typ, "episodic": typ != "Movie", "episodes": g(r"Episodes:</span>\s*([^<]*?)\s*<"),
            "score": g(r'ratingValue"[^>]*>([^<]*)'), "year": (m := re.search(r"(19|20)\d{2}", aired)) and int(m[0])}


def mal_search(query, year, episodic):
    q = urllib.parse.urlencode({"type": "anime", "keyword": query[:100], "v": 1})
    cats = json.loads(fetch(f"https://myanimelist.net/search/prefix.json?{q}"))["categories"]
    items = cats[0]["items"] if cats else []
    score = lambda i: 2 * (i["payload"].get("start_year") == year) + ((i["payload"].get("media_type") == "Movie") != episodic)
    items = sorted(items, key=score, reverse=True)[:4]  # stable: MAL's relevance order on ties
    return [mal_meta(i["id"]) for i in items]  # page fetch each: we need the English title to compare


IMDB_TYPES = {"movie": "Movie", "tvMovie": "TV Movie", "tvSeries": "TV Series", "tvMiniSeries": "Mini-Series",
              "tvSpecial": "TV Special", "video": "Video"}


def imdb_search(query):
    """IMDb's public suggestion endpoint. No plot/rating: title pages are bot-walled, the real API needs a key."""
    d = json.loads(fetch(f"https://v3.sg.media-imdb.com/suggestion/x/{urllib.parse.quote(query[:100])}.json")).get("d", [])
    return [{"key": f"imdb:{i['id']}", "src": "IMDb", "url": f"https://www.imdb.com/title/{i['id']}/",
             "name": i["l"], "type": IMDB_TYPES[i["qid"]], "episodic": i["qid"] in ("tvSeries", "tvMiniSeries"),
             "year": i.get("y"), "cast": i.get("s"),
             "image": (i.get("i") or {}).get("imageUrl", "").replace("._V1_.", "._V1_UX400_.") or None}
            for i in d if i.get("qid") in IMDB_TYPES]


def sim(a, b):
    norm = lambda x: re.sub(r"[^a-z0-9]+", " ", (x or "").lower()).strip()
    return difflib.SequenceMatcher(None, norm(a), norm(b)).ratio()


def pick(query, year, episodic, cands):
    """A solid MAL hit (English or Japanese title matches, year agrees) always wins: it's probably anime.
    Otherwise best overall on title similarity + year + movie/series."""
    title_sim = lambda m: max(sim(query, m["name"]), sim(query, m.get("alt")))
    score = lambda m: (title_sim(m) + 0.3 * (bool(year) and m["year"] == year)
                       + 0.1 * (m["episodic"] == episodic) + 0.15 * (m["src"] == "MAL"))
    solid = [m for m in cands if m["src"] == "MAL" and title_sim(m) >= 0.85
             and not (year and m["year"] and abs(m["year"] - year) > 1)]
    return max(solid or cands, key=score, default=None)  # stable: MAL first on ties


def best(query, year, episodic, sources=("mal", "imdb")):
    cands = (mal_search(query, year, episodic) if "mal" in sources else []) + (imdb_search(query) if "imdb" in sources else [])
    return pick(query, year, episodic, cands)


def match(key, query=None):
    """query: None = auto, 'none' = unmatch, MAL/IMDb id or url, 'mal: text' / 'imdb: text', or search text."""
    g = library[key]
    q = (query or "").strip()
    if q.lower() == "none":
        meta = None
    elif m := re.search(r"\btt\d+", q):
        meta = next((x for x in imdb_search(m[0]) if x["key"] == f"imdb:{m[0]}"), None)
        if not meta:
            raise ValueError(f"IMDb id {m[0]} not found")
    elif q.isdigit() or (m := re.search(r"anime/(\d+)", q)):
        meta = mal_meta(int(q if q.isdigit() else m[1]))
    else:
        src = re.match(r"(mal|imdb):\s*", q, re.I)
        text = q[src.end():] if src else q or g["title"] + (f" season {g['season']}" if g["season"] > 1 else "")
        meta = best(text, None if q else g["year"], g["episodic"], (src[1].lower(),) if src else ("mal", "imdb"))
        if q and not meta:
            raise ValueError(f"nothing found for {text!r}")
    with lock:
        if meta:
            state["meta"][meta["key"]] = meta
        state["matches"][key] = meta and meta["key"]
        save()


def worker():
    global library
    while True:
        library = scan()
        for key in list(library):
            mk = state["matches"].get(key)
            if key in state["matches"] and (not mk or mk in state["meta"]):
                continue
            try:
                if mk:  # matched but metadata missing (migrated v1 state)
                    with lock:
                        state["meta"][mk] = mal_meta(int(mk[4:]))
                else:
                    match(key)
            except Exception as e:  # network down etc: retry next round
                print("lookup failed:", key, e, file=sys.stderr)
            time.sleep(1)  # be polite to MAL/IMDb
        with lock:
            for g in library.values():
                for f in g["files"]:
                    duration(f["path"])
            save()
        wake.wait(60)
        wake.clear()


# ---------- playback ----------
def play(key, path):
    with lock:
        state["last"][key] = time.time()
        save()
    t0 = time.time()
    subprocess.run(["haruna", path])
    elapsed, pos, dur = time.time() - t0, positions().get(path), duration(path)
    # Haruna drops/zeroes the resume point near the end, so: far in, or session lasted most of the runtime.
    # ponytail: if Haruna is already running it hands the file over and exits instantly -> no auto-mark, use the ✓ button
    if dur and ((pos or 0) >= 0.9 * dur or (not pos and elapsed >= 0.8 * dur)):
        with lock:
            state["watched"][path] = True
            save()


# ---------- subtitles: OpenSubtitles.com ----------
OS_API = "https://api.opensubtitles.com/api/v1"
os_token = None


def os_config():
    cfg = config()
    if not cfg.get("opensubtitles_api_key"):
        raise ValueError("Add your OpenSubtitles API key in Options (⚙ → Subtitles). "
                         "Free: opensubtitles.com → profile → API consumers")
    return cfg


def os_request(cfg, method, path, params=None, body=None):
    global os_token
    # their API wants params sorted + lowercase, or it redirects
    qs = "?" + urllib.parse.urlencode(sorted((k, str(v).lower()) for k, v in params.items())) if params else ""
    headers = {"Api-Key": cfg["opensubtitles_api_key"], "User-Agent": "Panishell v1.0",
               "Content-Type": "application/json", "Accept": "application/json"}
    if os_token:
        headers["Authorization"] = f"Bearer {os_token}"
    req = urllib.request.Request(OS_API + path + qs, method=method, headers=headers,
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:300]
        raise ValueError(f"OpenSubtitles {e.code}: {detail}") from None


def moviehash(path):
    """OpenSubtitles hash: file size + sum of first and last 64 KiB as little-endian uint64s."""
    size = h = os.path.getsize(path)
    with open(path, "rb") as f:
        for off in (0, max(0, size - 65536)):
            f.seek(off)
            buf = f.read(65536)
            h += sum(struct.unpack(f"<{len(buf) // 8}Q", buf[: len(buf) // 8 * 8]))
    return f"{h & 0xFFFFFFFFFFFFFFFF:016x}"


def download_subs(key, path):
    cfg = os_config()
    lang = cfg.get("language", "en")
    g = next(library[k] for k in members(key) if any(f["path"] == path for f in library[k]["files"]))
    ep = next(f["ep"] for f in g["files"] if f["path"] == path)
    meta = state["meta"].get(state["matches"].get(key)) or {}
    params = {"languages": lang, "moviehash": moviehash(path)}
    if meta.get("src") == "IMDb":
        params["parent_imdb_id" if ep is not None else "imdb_id"] = int(meta["key"].removeprefix("imdb:tt"))
    else:  # anime: OpenSubtitles knows them by English title
        params["query"] = meta.get("alt") or meta.get("name") or g["title"]
    if ep is not None:
        params |= {"season_number": g["season"], "episode_number": ep}
    results = os_request(cfg, "GET", "/subtitles", params)["data"]
    if not results:
        raise ValueError(f"No {lang} subtitles found on OpenSubtitles")
    # exact-file hash match = timed for this release; otherwise most downloaded
    a = max(results, key=lambda r: (r["attributes"].get("moviehash_match", False), r["attributes"]["download_count"]))["attributes"]
    global os_token
    if cfg.get("username") and not os_token:  # optional login: bigger daily download quota
        os_token = os_request(cfg, "POST", "/login", body={"username": cfg["username"], "password": cfg["password"]})["token"]
    dl = os_request(cfg, "POST", "/download", body={"file_id": a["files"][0]["file_id"]})
    with urllib.request.urlopen(urllib.request.Request(dl["link"], headers=UA), timeout=30) as r:
        data = r.read()
    dest = Path(path).with_suffix(f".{lang}.srt")  # mpv/Haruna auto-load '<video name>.<lang>.srt'
    dest.write_bytes(data)
    return {"file": dest.name, "release": a.get("release"), "hash_match": a.get("moviehash_match", False),
            "remaining": dl.get("remaining")}


# MKV tags use ISO 639-2 ('eng'), config uses 639-1 ('en'); most share a prefix, these don't.
# ponytail: partial table, add a language here if yours isn't detected
LANG3 = {"de": ("ger", "deu"), "es": ("spa",), "ja": ("jpn",), "nl": ("dut", "nld"), "zh": ("chi", "zho"),
         "el": ("gre", "ell"), "cs": ("cze", "ces"), "sv": ("swe",), "da": ("dan",), "pt": ("por",), "ko": ("kor",)}


def full_track(t, lang):
    """Embedded track in our language that isn't signs/songs-only. Untagged tracks get the benefit of the doubt."""
    l = t["lang"].lower()
    ok = l in ("und", "") or l.startswith(lang[:2]) or l in LANG3.get(lang[:2], ())
    return ok and not re.search(r"sign|song|forced", t["title"], re.I)


def has_subs(path, listing, lang):
    d, stem = os.path.dirname(path), Path(path).stem
    if d not in listing:
        listing[d] = os.listdir(d)
    external = any(n.startswith(stem + ".") and n.lower().endswith(SUB_EXT) for n in listing[d])
    cached = state["dur"].get(path) or []
    tracks = cached[2] if len(cached) == 3 else []  # not probed yet -> none
    return external, any(full_track(t, lang) for t in tracks), [t["lang"] for t in tracks]


def sid(key):
    """Stable id for per-show settings: the MAL/IMDb match (shared by merged folders), else the folder key."""
    return state["matches"].get(key) or key


def members(key):
    """Library groups shown as one show: everything matched to the same MAL/IMDb entry (e.g. two folders, two names)."""
    mk = state["matches"].get(key)
    return [k for k in library if mk and state["matches"].get(k) == mk] or [key]


def library_json():
    pos = positions()
    out, seen, listing = [], set(), {}
    try:
        lang = config().get("language", "en")
    except ValueError:  # broken config JSON shouldn't take the library down
        lang = "en"
    for key in library:
        if key in seen:
            continue
        ms = members(key)
        seen.update(ms)
        best_copy = {}
        for k in ms:
            for f in library[k]["files"]:
                ext, emb, emb_langs = has_subs(f["path"], listing, lang)
                e = {**f, "pos": pos.get(f["path"], 0), "dur": (state["dur"].get(f["path"]) or [0, None])[1],
                     "watched": state["watched"].get(f["path"], False), "subs": ext or emb,
                     "ext_subs": ext, "emb_subs": emb_langs}
                # same episode in two folders: show the copy you've gotten furthest in
                slot = e["ep"] if e["ep"] is not None else e["path"]
                if slot not in best_copy or (e["watched"], e["pos"]) > (best_copy[slot]["watched"], best_copy[slot]["pos"]):
                    best_copy[slot] = e
        eps = sorted(best_copy.values(), key=lambda e: (e["ep"] is None, e["ep"] or 0, e["name"]))
        g = library[key]
        title = g["title"] + (f" Season {g['season']}" if g["season"] > 1 else "")
        out.append({"key": key, "title": title, "episodic": any(library[k]["episodic"] for k in ms),
                    "meta": state["meta"].get(state["matches"].get(key)),
                    "last": max(state["last"].get(k, 0) for k in ms), "subcat": state["subcat"].get(sid(key)),
                    "episodes": eps})
    return sorted(out, key=lambda s: (lambda m: m.get("alt") or m.get("name"))(s["meta"] or {}) or s["title"])


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, body, ctype="application/json", code=200):
        body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/":
            index = DIST / "index.html"
            self.send(index.read_text() if index.exists() else "Run <code>npm install && npm run build</code> first.",
                      "text/html; charset=utf-8")
        elif self.path.startswith("/assets/") and ASSET_NAME.fullmatch(name := self.path[8:]) and (DIST / "assets" / name).exists():
            self.send_response(200)  # name has a content hash: cache forever
            body = (DIST / "assets" / name).read_bytes()
            self.send_header("Content-Type", ASSET_TYPES[name.rsplit(".", 1)[1]])
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "max-age=31536000, immutable")
            self.end_headers()
            self.wfile.write(body)
        elif self.path == "/api/library":
            self.send(json.dumps(library_json()))
        elif self.path == "/api/config":
            cfg = config()
            self.send(json.dumps({"folders": [str(p) for p in ROOTS], "subcategories": bool(cfg.get("subcategories")),
                                  "subcats": subcats(cfg),
                                  # secrets never leave the server: the page only learns whether they're set
                                  "subtitles": {"has_key": bool(cfg.get("opensubtitles_api_key")),
                                                "has_password": bool(cfg.get("password")),
                                                "username": cfg.get("username", ""), "language": cfg.get("language", "en")}}))
        elif self.path.startswith("/covers/") and COVER_NAME.fullmatch(name := self.path[8:]) and (COVERS / name).exists():
            body = (COVERS / name).read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", IMG_TYPES[name.rsplit(".", 1)[1]])
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "max-age=31536000, immutable")  # name = content hash
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send("{}", code=404)

    def set_config(self, data):
        global ROOTS, library
        folders = []
        for f in data.get("folders", []):
            p = Path(str(f)).expanduser().resolve()
            if not p.is_dir():
                return self.send(json.dumps({"error": f"Not a folder: {f}"}), code=400)
            if str(p) not in folders:
                folders.append(str(p))
        if not folders:
            return self.send(json.dumps({"error": "Add at least one folder"}), code=400)
        updates = {}
        if (st := data.get("subtitles")) is not None:  # api_key/password: None = keep, "" = remove, text = set
            lang = str(st.get("language") or "en").strip().lower()
            if not re.fullmatch(r"[a-z]{2,3}(-[a-z]{2})?", lang):
                return self.send(json.dumps({"error": f"Subtitle language should be a code like en, ja or pt-br, not {lang!r}"}), code=400)
            updates |= {"language": lang, "username": str(st.get("username") or "").strip()}
            if st.get("api_key") is not None:
                updates["opensubtitles_api_key"] = str(st["api_key"]).strip()
            if st.get("password") is not None:
                updates["password"] = str(st["password"])
            global os_token
            os_token = None  # credentials may have changed: log in again next download
        cats, renames = [], {}
        for c in data.get("subcats", []):
            name, img = str(c.get("name") or "").strip()[:60], c.get("image")
            if not name or name in (x["name"] for x in cats):
                return self.send(json.dumps({"error": f"Sub-category names must be unique and non-empty: {name!r}"}), code=400)
            if img and not (re.fullmatch(r"/covers/" + COVER_NAME.pattern, img) or re.match(r"https?://", img)):
                return self.send(json.dumps({"error": f"Bad image for {name}"}), code=400)
            cats.append({"name": name, "image": img or None})
            if c.get("orig") and c["orig"] != name:
                renames[c["orig"]] = name
        names = {c["name"] for c in cats}
        with lock:  # renamed -> follow, deleted -> uncategorized
            for k, v in list(state["subcat"].items()):
                v = renames.get(v, v)
                if v in names:
                    state["subcat"][k] = v
                else:
                    del state["subcat"][k]
            save()
        save_config(updates | {"folders": folders, "subcategories": bool(data.get("subcategories")), "subcats": cats})
        ROOTS = load_roots()
        library = scan()
        wake.set()  # match new titles now
        self.send("{}")

    def do_POST(self):
        if self.headers.get("Origin") not in (None, f"http://localhost:{PORT}", f"http://127.0.0.1:{PORT}"):
            return self.send("{}", code=403)  # other websites can't make your PC launch things
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/api/config":
            return self.set_config(data)
        if self.path == "/api/rescan":  # refresh button / F5: pick up new files now, not on the next 60 s pass
            global library
            library = scan()
            wake.set()  # worker matches new titles + probes new files
            return self.send("{}")
        if self.path == "/api/pickimage":
            r = subprocess.run(["kdialog", "--getopenfilename", str(Path.home()), "Images (*.jpg *.jpeg *.png *.webp *.gif *.avif)",
                                "--title", "Cover image"], capture_output=True, text=True)
            src = Path(r.stdout.strip()) if r.stdout.strip() else None
            ext = src and src.suffix.lower().lstrip(".")
            if not src or ext not in IMG_TYPES:
                return self.send(json.dumps({"image": None}))
            # copy in, named by content hash: the page can only ever load covers you picked, not any file on disk
            name = f"{hashlib.sha1(src.read_bytes()).hexdigest()}.{ext}"
            COVERS.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, COVERS / name)
            return self.send(json.dumps({"image": f"/covers/{name}"}))
        if self.path == "/api/pickfolder":  # native KDE dialog: browsers can't hand out real folder paths
            r = subprocess.run(["kdialog", "--getexistingdirectory", str(Path.home()), "--title", "Add folder to Pani Shell"],
                               capture_output=True, text=True)
            return self.send(json.dumps({"path": r.stdout.strip() or None}))
        if data.get("key") not in library:
            return self.send("{}", code=404)
        ms = members(data["key"])
        files = {f["path"] for k in ms for f in library[k]["files"]}
        path = data.get("path")
        if path and path not in files:  # only play files we scanned
            return self.send("{}", code=403)
        if self.path == "/api/play":
            # non-daemon: closing the window still waits for Haruna, so the watched check runs
            threading.Thread(target=play, args=(data["key"], path)).start()
        elif self.path == "/api/watched":
            with lock:
                for p in ([path] if path else files):  # "all" includes hidden duplicate copies
                    state["watched"][p] = data["watched"]
                save()
        elif self.path == "/api/match":
            try:
                for k in ms:  # merged show moves together
                    match(k, data["query"])
            except Exception as e:
                return self.send(json.dumps({"error": str(e)}), code=502)
        elif self.path == "/api/subcat":
            name = str(data.get("subcat") or "").strip()[:60]
            with lock:
                if name:
                    state["subcat"][sid(data["key"])] = name
                else:
                    state["subcat"].pop(sid(data["key"]), None)
                save()
        elif self.path == "/api/subs":
            try:
                return self.send(json.dumps(download_subs(data["key"], path)))
            except Exception as e:
                return self.send(json.dumps({"error": str(e)}), code=502)
        self.send("{}")


def selftest():
    assert parse("[Judas] Koukaku Kidoutai - S01E07v2")[2] == 7
    assert parse("[Judas] Nama-Anaru - S01E03") == ("Nama-Anaru", 1, 3, None)
    assert parse("THE GHOST IN THE SHELL - S01E01 - EPISODE 01 - PROLOGUE") == ("THE GHOST IN THE SHELL", 1, 1, None)
    assert parse("[SubsPlease] Frieren S2 - 05 (1080p) [ABCD1234]") == ("Frieren", 2, 5, None)
    assert parse("Sword of the Stranger (2007) [1080p x265 HEVC 10bit BluRay Dual Audio AAC] [Prof]") == ("Sword of the Stranger", 1, None, 2007)
    assert parse("[naiyas] Vampire Hunter D - Bloodlust (2000) (BD1080p HEVC-10 FLAC 5.1 Dual Audio)") == ("Vampire Hunter D - Bloodlust", 1, None, 2000)
    assert parse("Primetime.2026.1080p.WEBRip.10Bit.DDP5.1.x265-NeoNoir") == ("Primetime", 1, None, 2026)
    assert parse("[Judas] Koukaku Kidoutai (2026) (The Ghost in the Shell) (Season 01) [1080p]")[3] == 2026
    mal = lambda n, alt, y, ep=False: {"src": "MAL", "name": n, "alt": alt, "year": y, "episodic": ep}
    imdb = lambda n, y, ep=False: {"src": "IMDb", "name": n, "year": y, "episodic": ep}
    # English title on MAL matches -> MAL even though IMDb's title is an exact hit
    assert pick("Sword of the Stranger", 2007, False, [mal("Stranger: Mukou Hadan", "Sword of the Stranger", 2007),
                imdb("Sword of the Stranger", 2007)])["src"] == "MAL"
    # look-alike anime from another year -> IMDb
    assert pick("Drive My Car", 2021, False, [mal("Drive Car", None, 2003), imdb("Drive My Car", 2021)])["src"] == "IMDb"
    # no year: series beats the same-named movie
    assert pick("The Ghost in the Shell", None, True, [mal("Koukaku Kidoutai", "Ghost in the Shell", 1995),
                mal("Koukaku Kidoutai (TV)", "The Ghost in the Shell", 2026, True),
                imdb("The Ghost in the Shell", 2026, True)])["year"] == 2026
    import tempfile
    with tempfile.NamedTemporaryFile() as f:
        f.write(b"\x00" * 131072 + b"\x01")  # size 131073, last 64 KiB ends in 0x01 at offset 65535 -> uint64 0x01 << 56
        f.flush()
        assert moviehash(f.name) == f"{(131073 + (1 << 56)):016x}", moviehash(f.name)
    assert full_track({"lang": "eng", "title": "English"}, "en")
    assert not full_track({"lang": "eng", "title": "English [Signs]"}, "en")
    assert not full_track({"lang": "fre", "title": "French"}, "en")
    assert full_track({"lang": "jpn", "title": ""}, "ja") and full_track({"lang": "und", "title": ""}, "en")
    print("selftest ok")


if __name__ == "__main__":
    if "--selftest" in sys.argv:
        sys.exit(selftest())
    url = f"http://localhost:{PORT}/"
    try:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:  # already running: just open another window onto it
        server = None
    if server:
        library = scan()
        threading.Thread(target=worker, daemon=True).start()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        print("Panishell on", url, "scanning", *ROOTS)
    if "--browser" in sys.argv or not shutil.which("qml6"):
        webbrowser.open(url)
        if server:
            threading.Event().wait()  # browser mode: serve until killed
    else:
        # own window (Qt WebEngine); closing it quits Panishell
        # qml6 pushes its own QML logo as the title-bar icon; with that protocol off, KWin uses the icon
        # from panishell.qml6.desktop (matched by app id, see window.qml) for title bar and taskbar alike.
        env = os.environ | {"QT_WAYLAND_DISABLED_INTERFACES": "xdg_toplevel_icon_manager_v1"}
        subprocess.run(["qml6", str(Path(__file__).with_name("window.qml"))], env=env)
