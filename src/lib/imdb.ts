import { proxyBase, viaProxy } from './api';
import type { Item } from './providers';
import type { Kind } from './api';

/** IMDb puanı (anahtarsız, Cinemeta kataloğu). Jellyfin'de IMDb kimliği varsa doğrudan, yoksa ada göre aranır.
 *  Hız kuralları: yalnızca ekrandaki öğe, 400 ms bekleme (Imdb.svelte), en çok 3 eşzamanlı istek,
 *  kalıcı önbellek (bulunamadı da saklanır), ağ hatasında önbelleğe yazılmaz. */

const mem = new Map<string, string>();   // anahtar -> puan ("" = yok)
try {
  const o = JSON.parse(localStorage.getItem('ratings') ?? '{}') as Record<string, string>;
  for (const k of Object.keys(o)) mem.set(k, o[k] === '-' ? '' : o[k]);
} catch { /* yoksay */ }
let saveT: ReturnType<typeof setTimeout> | undefined;
function save() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    try {
      let e = [...mem.entries()];
      if (e.length > 6000) e = e.slice(e.length - 6000);
      localStorage.setItem('ratings', JSON.stringify(Object.fromEntries(e.map(([k, v]) => [k, v || '-']))));
    } catch { /* yoksay */ }
  }, 1500);
}

const rePrefix = /^\s*(\[[^\]]*\]|\([^)]*\)|[A-Za-z]{2,3}\s*[|:]\s*)+/;
const reYear = /[(\[]((?:19|20)\d{2})[)\]]/;
const reLang = /\b[A-Z]{2}-[A-Z]{2}\b.*$/;   // "TR-EN" gibi dil etiketleri
const reJunk = /\b(s\d{1,2}\s*e\d{1,3}|\d{3,4}p|4k|uhd|fhd|hdrip|webrip|web-dl|bluray|brrip|dvdrip|x26[45]|hevc|multi|dual|dublaj\w*|altyaz\w*|t[üu]rk[çc]e|vod)\b.*$/i;

export function clean(raw: string): { title: string; year?: number } {
  let t = raw.replace(rePrefix, '');
  let year: number | undefined;
  const y = reYear.exec(t);
  if (y) { year = Number(y[1]); t = t.replace(y[0], ' '); }
  t = t.replace(reLang, '').replace(reJunk, '');
  t = t.replace(/[._]+/g, ' ').replace(/^[\s\-|:]+|[\s\-|:]+$/g, '');
  return { title: t, year };
}
export function norm(s: string): string {
  return s.toLowerCase().replace(/ı/g, 'i').normalize('NFD').replace(/\p{M}+/gu, '').replace(/[^a-z0-9]+/g, '');
}
export function similar(a: string, b: string): boolean {
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const s = Math.min(x.length, y.length), l = Math.max(x.length, y.length);
  return (x.includes(y) || y.includes(x)) && s / l >= 0.7;
}

function key(kind: Kind, item: Item): string | null {
  if (item.imdb) return `i:${item.imdb}`;
  const q = clean(item.name);
  const n = norm(q.title);
  if (n.length < 2) return null;
  return `${kind === 'movie' ? 'm' : 's'}:${n}:${q.year ?? ''}`;
}

/** Bellekte varsa puan ("" = yok), yoksa undefined. */
export function peek(kind: Kind, item: Item): string | undefined {
  const k = key(kind, item);
  return k ? mem.get(k) : undefined;
}

let running = 0;
const waiters: (() => void)[] = [];
async function permit<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 3) await new Promise<void>((r) => waiters.push(r));
  running++;
  try { return await fn(); } finally { running--; waiters.shift()?.(); }
}

async function get(url: string): Promise<any | null> {
  const b = await proxyBase();
  const r = await fetch(viaProxy(b, url), { headers: { Accept: 'application/json' } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
const fmt = (s: unknown) => { const v = String(s ?? '').trim(); return v && !Number.isNaN(Number(v)) ? v : null; };

async function byId(kind: string, id: string) {
  const j = await get(`https://v3-cinemeta.strem.io/meta/${kind}/${id}.json`);
  return fmt(j?.meta?.imdbRating);
}
async function search(kind: string, title: string, year?: number) {
  const j = await get(`https://v3-cinemeta.strem.io/catalog/${kind}/top/search=${encodeURIComponent(title)}.json`);
  const arr: any[] = j?.metas ?? [];
  for (const o of arr.slice(0, 8)) {
    if (!similar(String(o.name ?? ''), title)) continue;
    const yr = Number(String(o.releaseInfo ?? '').slice(0, 4)) || Number(String(o.year ?? '').slice(0, 4)) || undefined;
    if (year && yr && Math.abs(yr - year) > 1) continue;
    const r = fmt(o.imdbRating) ?? (String(o.imdb_id ?? '').startsWith('tt') ? await byId(kind, o.imdb_id) : null);
    if (r) return r;
  }
  return null;
}

/** Puanı getirir (yoksa null). Ağ hatasında null döner ama önbelleğe yazmaz. */
export async function fetchRating(kind: Kind, item: Item): Promise<string | null> {
  if (kind !== 'movie' && kind !== 'series') return null;
  const k = key(kind, item);
  if (!k) return null;
  const hit = mem.get(k);
  if (hit !== undefined) return hit || null;
  const ck = kind === 'movie' ? 'movie' : 'series';
  let result: string | null = null;
  try {
    result = await permit(() => (item.imdb ? byId(ck, item.imdb) : (() => { const q = clean(item.name); return search(ck, q.title, q.year); })()));
  } catch { return null; }
  mem.set(k, result ?? '');
  save();
  return result;
}
