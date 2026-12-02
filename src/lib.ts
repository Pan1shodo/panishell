// Shapes of what panishell.py sends, plus the small helpers every view shares.

export type Meta = {
  src: "MAL" | "IMDb";
  name: string | null;
  alt?: string | null;
  url?: string;
  image?: string | null;
  synopsis?: string | null;
  cast?: string | null;
  type?: string | null;
  episodic: boolean;
  episodes?: string | null;
  score?: string | null;
  year?: number | null;
};

export type Episode = {
  path: string;
  name: string;
  ep: number | null;
  pos: number;
  dur: number | null;
  watched: boolean;
  subs: boolean;
  ext_subs: boolean;
  emb_subs: string[];
};

export type Show = {
  key: string;
  title: string;
  episodic: boolean;
  meta: Meta | null;
  last: number;
  subcat: string | null;
  episodes: Episode[];
};

export type Subcat = { name: string; image: string | null };

export type Config = {
  folders: string[];
  subcategories: boolean;
  subcats: Subcat[];
  subtitles: { has_key: boolean; has_password: boolean; username: string; language: string };
};

// MAL = anime (movies included); the rest split on series vs movie
const isAnime = (s: Show) => s.meta?.src === "MAL";
const isSeries = (s: Show) => (s.meta ? s.meta.episodic : s.episodic);
export const CATS = {
  "All": () => true,
  "Anime": isAnime,
  "TV Shows": (s: Show) => !isAnime(s) && isSeries(s),
  "Movies": (s: Show) => !isAnime(s) && !isSeries(s),
} satisfies Record<string, (s: Show) => boolean>;
export type View = keyof typeof CATS;
export const VIEWS = Object.keys(CATS) as View[];

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
export const bg = (url?: string | null) => (url ? { backgroundImage: `url(${JSON.stringify(url)})` } : undefined);

export function fmt(seconds: number | null) {  // 83 -> "1:23", 3723 -> "1:02:03"
  const s = Math.round(seconds || 0), h = (s / 3600) | 0, m = ((s % 3600) / 60) | 0, x = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return (h ? `${h}:${pad(m)}` : m) + ":" + pad(x);
}

export const post = (url: string, body: unknown) => fetch(url, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
export const getJSON = async <T,>(url: string): Promise<T> => (await fetch(url)).json();

export const name = (s: Show) => s.meta?.alt || s.meta?.name || s.title;  // MAL: English title first
export const done = (s: Show) => s.episodes.filter(e => e.watched).length;
export const allWatched = (s: Show) => done(s) === s.episodes.length;
export const inProgress = (s: Show) => !!s.last && !allWatched(s);
export const resumable = (e: Episode) => e.pos > 5 && !e.watched;

export function nextEp(s: Show) {  // first unwatched after the last watched one, else first unwatched, else the first
  const eps = s.episodes, lastWatched = eps.findLastIndex(e => e.watched);
  return eps.find((e, i) => !e.watched && i > lastWatched) || eps.find(e => !e.watched) || eps[0];
}
