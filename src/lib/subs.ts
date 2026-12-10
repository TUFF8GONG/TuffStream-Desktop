import { proxyBase, viaProxy } from './api';
import { clean, similar } from './imdb';
import type { Item } from './providers';
import type { Kind } from './api';

/** Çevrimiçi altyazı (anahtarsız, Stremio'nun OpenSubtitles eklentisi) ve dosyadan yükleme yardımcıları. */
export type PlayMeta = { kind: Kind; item: Item; season?: string; ep?: string };
export type ExtSub = { id: string; url: string; lang: string; label: string };

const idCache = new Map<string, string | null>();

/** Öğenin IMDb kimliği: Jellyfin'de hazır, IPTV'de Cinemeta'dan ada (ve yıla) göre aranır. */
export async function imdbId(kind: 'movie' | 'series', item: Item): Promise<string | null> {
  if (item.imdb) return item.imdb;
  const q = clean(item.name);
  const ck = `${kind}:${q.title}:${q.year ?? ''}`;
  if (idCache.has(ck)) return idCache.get(ck) ?? null;
  let id: string | null = null;
  try {
    const b = await proxyBase();
    const r = await fetch(viaProxy(b, `https://v3-cinemeta.strem.io/catalog/${kind}/top/search=${encodeURIComponent(q.title)}.json`));
    if (r.ok) {
      const arr: any[] = (await r.json())?.metas ?? [];
      for (const o of arr.slice(0, 8)) {
        if (!similar(String(o.name ?? ''), q.title)) continue;
        const yr = Number(String(o.releaseInfo ?? '').slice(0, 4)) || Number(String(o.year ?? '').slice(0, 4)) || undefined;
        if (q.year && yr && Math.abs(yr - q.year) > 1) continue;
        if (String(o.imdb_id ?? '').startsWith('tt')) { id = String(o.imdb_id); break; }
      }
    }
  } catch { return null; }
  idCache.set(ck, id);
  return id;
}

function langName(code: string): string {
  try {
    const n = new Intl.DisplayNames([navigator.language || 'en'], { type: 'language' }).of(code);
    if (n && n.toLowerCase() !== code.toLowerCase()) return n;
  } catch { /* yoksay */ }
  return code.toUpperCase();
}

/** Altyazı listesi: kullanıcının dili ve İngilizce öne alınır, dil başına en çok 3 kayıt. */
export async function findSubs(kind: Kind, item: Item, season?: string, ep?: string): Promise<ExtSub[]> {
  const ck: 'movie' | 'series' = kind === 'series' ? 'series' : 'movie';
  const id = await imdbId(ck, item);
  if (!id) return [];
  const path = ck === 'series' ? `series/${id}:${Number(season) || 1}:${Number(ep) || 1}` : `movie/${id}`;
  const b = await proxyBase();
  const r = await fetch(viaProxy(b, `https://opensubtitles-v3.strem.io/subtitles/${path}.json`));
  if (!r.ok) return [];
  const arr: any[] = (await r.json())?.subtitles ?? [];
  const per = new Map<string, number>();
  const out: ExtSub[] = [];
  for (const s of arr) {
    const lang = String(s.lang ?? '').toLowerCase();
    if (!s.url || !lang) continue;
    const n = (per.get(lang) ?? 0) + 1;
    if (n > 3) continue;
    per.set(lang, n);
    out.push({ id: String(s.id ?? s.url), url: String(s.url), lang, label: langName(lang) + (n > 1 ? ` ${n}` : '') });
  }
  const mine = (navigator.language || 'en').slice(0, 2).toLowerCase();
  const rank = (l: string) => (l.startsWith(mine) || (mine === 'tr' && l === 'tur') ? 0 : l === 'eng' ? 1 : 2);
  return out.sort((a, b) => rank(a.lang) - rank(b.lang)).slice(0, 60);
}

/** Bayt dizisini metne çevirir: UTF-8 değilse Türkçe/Latin-5 (ANSI) dosyalar için windows-1254. */
export function decode(buf: ArrayBuffer): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { return new TextDecoder('windows-1254').decode(buf); }
}

export function srtToVtt(text: string): string {
  const t = text.replace(/^﻿/, '').replace(/\r+/g, '');
  if (/^WEBVTT/.test(t)) return t;
  return 'WEBVTT\n\n' + t.replace(/(\d+:\d+:\d+),(\d+)/g, '$1.$2');
}

/** Çevrimiçi altyazıyı indirip tarayıcının okuyacağı blob adresine çevirir. */
export async function subBlobUrl(url: string): Promise<string> {
  const b = await proxyBase();
  const r = await fetch(viaProxy(b, url));
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return URL.createObjectURL(new Blob([srtToVtt(decode(await r.arrayBuffer()))], { type: 'text/vtt' }));
}
export async function fileBlobUrl(f: File): Promise<string> {
  return URL.createObjectURL(new Blob([srtToVtt(decode(await f.arrayBuffer()))], { type: 'text/vtt' }));
}
