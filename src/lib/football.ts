import { proxyBase, viaProxy } from './api';
import { langCode } from './i18n';

/** Günün maçları. Veri: ESPN'in herkese açık (resmi olmayan) skor servisi; EuroLeague için resmi Euroleague yayın servisi.
 *  İstekler uygulamanın yerel ara sunucusundan geçer (CORS yok). Android uygulamasındaki mantığın aynısıdır. */

export type Match = {
  id: string; timeMs: number; home: string; away: string;
  homeLogo?: string; awayLogo?: string; homeScore?: string; awayScore?: string;
  /** pre | in | post */
  state: 'pre' | 'in' | 'post'; clock: string; leagueName: string; channels: string[];
  /** Kullanıcının seçtiği ana lig mi (tüm maçlar gösterilir) */
  isMain: boolean;
  /** Çok günlü etkinlikler için bitiş zamanı */
  endMs: number;
};
export type FbLeague = { slug: string; name: string };
export type Club = { label: string; keys: string[]; exact?: boolean };
export type Sport = { key: string; path: string; name: string; single?: boolean; custom?: boolean };
type Src = { slug: string; name: string };

export const leagues: FbLeague[] = [
  { slug: 'tur.1', name: 'Trendyol Süper Lig' }, { slug: 'eng.1', name: 'Premier League' },
  { slug: 'esp.1', name: 'LaLiga' }, { slug: 'ger.1', name: 'Bundesliga' }, { slug: 'ita.1', name: 'Serie A' },
  { slug: 'fra.1', name: 'Ligue 1' }, { slug: 'ned.1', name: 'Eredivisie' }, { slug: 'por.1', name: 'Primeira Liga' },
  { slug: 'sco.1', name: 'Scottish Premiership' }, { slug: 'bel.1', name: 'Belgian Pro League' },
  { slug: 'bra.1', name: 'Brasileirão' }, { slug: 'arg.1', name: 'Liga Profesional' },
  { slug: 'usa.1', name: 'MLS' }, { slug: 'mex.1', name: 'Liga MX' }
];

const cups: Src[] = [
  { slug: 'uefa.champions', name: 'UEFA Champions League' }, { slug: 'uefa.europa', name: 'UEFA Europa League' },
  { slug: 'uefa.europa.conf', name: 'UEFA Conference League' }, { slug: 'eng.fa', name: 'FA Cup' },
  { slug: 'eng.league_cup', name: 'EFL Cup' }, { slug: 'esp.copa_del_rey', name: 'Copa del Rey' },
  { slug: 'ger.dfb_pokal', name: 'DFB-Pokal' }, { slug: 'ita.coppa_italia', name: 'Coppa Italia' },
  { slug: 'fra.coupe_de_france', name: 'Coupe de France' }
];

export const presetClubs: Club[] = [
  { label: 'Real Madrid', keys: ['real madrid'] }, { label: 'Barcelona', keys: ['barcelona'] },
  { label: 'Manchester United', keys: ['manchester united'] }, { label: 'Manchester City', keys: ['manchester city'] },
  { label: 'Bayern Munich', keys: ['bayern'] }, { label: 'Liverpool', keys: ['liverpool'] },
  { label: 'AC Milan', keys: ['ac milan', 'milan'], exact: true },
  { label: 'Inter Milan', keys: ['inter milan', 'internazionale', 'inter'], exact: true },
  { label: 'Arsenal', keys: ['arsenal'] },
  { label: 'Paris Saint-Germain', keys: ['paris saint-germain', 'paris saint germain', 'psg'] },
  { label: 'Galatasaray', keys: ['galatasaray'] }, { label: 'Fenerbahçe', keys: ['fenerbah'] },
  { label: 'Beşiktaş', keys: ['beşiktaş', 'besiktas'] }, { label: 'Trabzonspor', keys: ['trabzonspor'] },
  { label: 'Chelsea', keys: ['chelsea'] }, { label: 'Tottenham', keys: ['tottenham'] },
  { label: 'Juventus', keys: ['juventus'] }, { label: 'Napoli', keys: ['napoli'] },
  { label: 'Atlético Madrid', keys: ['atlético madrid', 'atletico madrid'] },
  { label: 'Borussia Dortmund', keys: ['borussia dortmund', 'dortmund'] },
  { label: 'Bayer Leverkusen', keys: ['leverkusen'] }, { label: 'Ajax', keys: ['ajax'] },
  { label: 'Benfica', keys: ['benfica'] }, { label: 'Porto', keys: ['porto'], exact: true }
];
export const defaultClubs = presetClubs.slice(0, 10).map((c) => c.label);

export const sports: Sport[] = [
  { key: 'nfl', path: 'football/nfl', name: 'NFL' }, { key: 'nba', path: 'basketball/nba', name: 'NBA' },
  { key: 'euroleague', path: '', name: 'EuroLeague', custom: true }, { key: 'mlb', path: 'baseball/mlb', name: 'MLB' },
  { key: 'nhl', path: 'hockey/nhl', name: 'NHL' }, { key: 'ncaaf', path: 'football/college-football', name: 'College Football' },
  { key: 'f1', path: 'racing/f1', name: 'Formula 1', single: true },
  { key: 'atp', path: 'tennis/atp', name: 'Tennis · ATP', single: true },
  { key: 'wta', path: 'tennis/wta', name: 'Tennis · WTA', single: true },
  { key: 'cricket', path: 'cricket', name: 'Cricket' }
];
export const defaultSports = sports.map((s) => s.key);

/** Bölge: tarayıcı dili/bölgesinden ("tr-TR" -> TR); yoksa dile göre tahmin. */
export function detectCountry(): string {
  // Saat dilimi Türkiye ise (Windows dili İngilizce olsa bile) bölge TR
  try { if (Intl.DateTimeFormat().resolvedOptions().timeZone === 'Europe/Istanbul') return 'TR'; } catch { /* yoksay */ }
  const parts = (navigator.language || '').split('-');
  if (parts.length > 1 && parts[1].length === 2) return parts[1].toUpperCase();
  const m: Record<string, string> = { tr: 'TR', es: 'ES', de: 'DE', fr: 'FR', it: 'IT', pt: 'PT', nl: 'NL', ja: 'JP', ko: 'KR', ar: 'SA', ru: 'RU', en: 'GB' };
  return m[langCode()] ?? '';
}

export function defaultLeague(country: string): string {
  const m: Record<string, string> = { TR: 'tur.1', GB: 'eng.1', ES: 'esp.1', DE: 'ger.1', IT: 'ita.1', FR: 'fra.1', NL: 'ned.1', PT: 'por.1', BE: 'bel.1', BR: 'bra.1', AR: 'arg.1', US: 'usa.1', MX: 'mex.1' };
  return m[country] ?? 'tur.1';
}

/** Türkiye 2026-27 yayın hakları (lig bazında) */
function turkeyChannel(slug: string): string | null {
  if (['tur.1', 'eng.1', 'fra.1'].includes(slug)) return 'beIN Sports';
  if (['esp.1', 'ger.1', 'ita.1'].includes(slug)) return 'S Sport';
  if (['uefa.champions', 'uefa.europa', 'uefa.europa.conf'].includes(slug)) return 'TRT / tabii';
  return null;
}

/** Kanal adından canlı TV kategorisi aramak için anahtar kelimeler */
export function channelKeywords(channel: string): string[] {
  const out: string[] = [];
  for (const part of channel.split('/').map((s) => s.trim()).filter(Boolean)) {
    const low = part.toLowerCase();
    if (low.includes('bein')) out.push('bein');
    else if (low === 's sport' || low === 'ssport') out.push('s sport', 'ssport');
    else out.push(low);
  }
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Kanalın bulunduğu kategoriyi bulur (yoksa undefined). Türkçe/TR kategoriler öne alınır. */
export function findChannelCategory<T extends { name: string }>(cats: T[], keywords: string[]): T | undefined {
  const keys = keywords.map(norm).filter(Boolean);
  const hits = cats.filter((c) => { const n = norm(c.name); return keys.some((k) => n.includes(k)); });
  const trish = (c: T) => { const up = c.name.toUpperCase(); return up.startsWith('TR') || up.includes('TURK') || up.includes('TÜRK') ? 0 : 1; };
  return hits.sort((a, b) => trish(a) - trish(b) || a.name.length - b.name.length)[0];
}

function clubFor(label: string): Club {
  return presetClubs.find((c) => c.label === label) ?? { label, keys: [label.toLowerCase().trim()] };
}
function isSelected(team: string, clubs: string[]): boolean {
  const n = team.toLowerCase().trim();
  return clubs.some((lb) => { const c = clubFor(lb); return c.keys.some((k) => (c.exact ? n === k : n.includes(k))); });
}

async function getText(url: string): Promise<string> {
  const b = await proxyBase();
  const ac = new AbortController();
  const to = setTimeout(() => ac.abort(), 20000);
  try {
    const r = await fetch(viaProxy(b, url), { signal: ac.signal, headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.text();
  } finally { clearTimeout(to); }
}
const getJson = async (url: string) => JSON.parse(await getText(url));

const ymd = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
function ymdNY(ms: number) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  return p.replace(/-/g, '');
}
const parseDate = (s: string): number => { const t = Date.parse(s); return Number.isNaN(t) ? 0 : t; };

/** ESPN yayıncı bilgisi (varsa) */
function espnBroadcasts(comp: any): string[] {
  const names = new Set<string>();
  for (const b of comp?.broadcasts ?? []) for (const n of b?.names ?? []) if (n) names.add(String(n));
  for (const g of comp?.geoBroadcasts ?? []) { const s = g?.media?.shortName; if (s) names.add(String(s)); }
  return [...names].slice(0, 2);
}

/** offset: 0 = bugün, 1 = yarın, -1 = dün */
export async function fetchDay(offset: number, mainSlug: string, clubs: string[], country: string): Promise<Match[]> {
  const d = new Date(); d.setDate(d.getDate() + offset);
  const date = ymd(d);
  const sources: Src[] = [...leagues, ...cups];
  const results = await Promise.allSettled(sources.map((s) => fetchLeague(s, s.slug === mainSlug, clubs, country, date)));
  if (results.every((r) => r.status === 'rejected')) throw (results[0] as PromiseRejectedResult).reason ?? new Error('No data');
  return results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    .sort((a, b) => a.timeMs - b.timeMs || a.home.localeCompare(b.home));
}

async function fetchLeague(src: Src, isMain: boolean, clubs: string[], country: string, date: string): Promise<Match[]> {
  const j = await getJson(`https://site.api.espn.com/apis/site/v2/sports/soccer/${src.slug}/scoreboard?dates=${date}`);
  const out: Match[] = [];
  for (const e of j?.events ?? []) {
    const comp = e?.competitions?.[0];
    if (!comp) continue;
    let home = '', away = '', hl: string | undefined, al: string | undefined, hs: string | undefined, as: string | undefined;
    for (const c of comp.competitors ?? []) {
      const nm = c?.team?.displayName ?? '';
      const logo = c?.team?.logo || undefined;
      const score = c?.score != null && c.score !== '' ? String(c.score) : undefined;
      if (c?.homeAway === 'away') { away = nm; al = logo; as = score; } else { home = nm; hl = logo; hs = score; }
    }
    if (!home || !away) continue;
    if (!isMain && !isSelected(home, clubs) && !isSelected(away, clubs)) continue;
    const status = e.status ?? comp.status;
    const state = ((status?.type?.state as string) || 'pre') as Match['state'];
    out.push({
      id: `${src.slug}:${e.id}`, timeMs: parseDate(e.date || comp.date || ''), home, away, homeLogo: hl, awayLogo: al,
      homeScore: state === 'pre' ? undefined : hs, awayScore: state === 'pre' ? undefined : as,
      state, clock: status?.displayClock ?? '', leagueName: src.name,
      channels: country === 'TR' ? [turkeyChannel(src.slug)].filter((x): x is string => !!x) : espnBroadcasts(comp),
      isMain, endMs: 0
    });
  }
  return out;
}

/** Seçili günün (yerel saate göre) diğer spor etkinlikleri. ESPN tarihleri ABD saatine göre olduğundan iki gün sorgulanır. */
export async function fetchOther(offset: number, keys: string[], country: string): Promise<Match[]> {
  const c = new Date(); c.setDate(c.getDate() + offset); c.setHours(0, 0, 0, 0);
  const start = c.getTime(), end = start + 24 * 3600 * 1000;
  const dates = [...new Set([ymdNY(start), ymdNY(end - 1)])];
  const chosen = sports.filter((s) => keys.includes(s.key));
  const jobs = chosen.flatMap((sp) => (sp.custom ? [fetchEuroleague(sp, start, end)] : dates.map((d) => fetchSport(sp, d, country))));
  const res = await Promise.allSettled(jobs);
  const order = chosen.map((s) => s.name);
  const seen = new Set<string>();
  return res.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    .filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)))
    .filter((m) => (m.endMs > 0 ? m.timeMs < end && m.endMs >= start : m.timeMs >= start && m.timeMs < end))
    .sort((a, b) => order.indexOf(a.leagueName) - order.indexOf(b.leagueName) || a.timeMs - b.timeMs);
}

async function fetchSport(sp: Sport, date: string, country: string): Promise<Match[]> {
  const j = await getJson(`https://site.api.espn.com/apis/site/v2/sports/${sp.path}/scoreboard?dates=${date}`);
  const out: Match[] = [];
  for (const e of j?.events ?? []) {
    const comp = e?.competitions?.[0];
    const status = e.status ?? comp?.status;
    const state = ((status?.type?.state as string) || 'pre') as Match['state'];
    const clock = status?.displayClock ?? '';
    const start = parseDate(e.date ?? '');
    const endMs = parseDate(e.endDate ?? '');
    const id = `${sp.key}:${e.id}`;
    const channels = country === 'TR' || !comp ? [] : espnBroadcasts(comp);
    if (sp.single) {
      const name = e.shortName || e.name || '';
      if (!name) continue;
      out.push({ id, timeMs: start, home: name, away: '', state, clock: '', leagueName: sp.name, channels, isMain: false, endMs });
      continue;
    }
    if (!comp?.competitors) continue;
    let home = '', away = '', hl: string | undefined, al: string | undefined, hs: string | undefined, as: string | undefined;
    for (const c of comp.competitors) {
      const nm = c?.team?.displayName || c?.athlete?.displayName || '';
      const logo = c?.team?.logo || undefined;
      const score = c?.score != null && c.score !== '' ? String(c.score) : undefined;
      if (c?.homeAway === 'away') { away = nm; al = logo; as = score; } else { home = nm; hl = logo; hs = score; }
    }
    if (!home || !away) continue;
    out.push({
      id, timeMs: start, home, away, homeLogo: hl, awayLogo: al,
      homeScore: state === 'pre' ? undefined : hs, awayScore: state === 'pre' ? undefined : as,
      state, clock, leagueName: sp.name, channels, isMain: false, endMs: 0
    });
  }
  return out;
}

/* ---- EuroLeague (erkekler): resmi Euroleague yayın servisi (ESPN'de yok). Alan adları esnek okunur. ---- */
let elCache: { at: number; list: Match[] } | null = null;
export let elStatus = '';

const firstStr = (o: any, ...keys: string[]): string => {
  if (!o) return '';
  for (const k of keys) {
    const v = o[k];
    if (v == null || typeof v === 'object') continue;
    const s = String(v);
    if (s.trim() && s !== 'null') return s;
  }
  return '';
};
const isoRe = /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?/;
function parseIso(s: string): number {
  const m = isoRe.exec(s);
  if (!m) return parseDate(s);
  let ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
  const z = m[7];
  if (z && z !== 'Z') {
    const d = z.slice(1).replace(':', '');
    const off = (+d.slice(0, 2) * 60 + +d.slice(2, 4)) * 60000;
    ms -= z[0] === '+' ? off : -off;
  }
  return ms;
}
function teamName(o: any): string {
  if (!o) return '';
  const n = firstStr(o, 'name', 'teamName', 'clubName', 'abbreviatedName', 'shortName', 'tvCode', 'code', 'alias');
  return n || teamName(o.club ?? o.team);
}
const teamObj = (g: any, ...keys: string[]) => { for (const k of keys) if (g?.[k] && typeof g[k] === 'object') return g[k]; return null; };

function gamesArray(text: string): { arr: any[]; total: number } | null {
  const j = JSON.parse(text);
  if (Array.isArray(j)) return { arr: j, total: j.length };
  for (const k of Object.keys(j)) {
    const v = j[k];
    if (Array.isArray(v) && v.length > 0 && typeof v[0] === 'object') return { arr: v, total: Number(j.total) || v.length };
  }
  return null;
}

/** Eski ama kararlı Euroleague v1 XML programı (yedek kaynak). Saatler Avrupa/Berlin. */
async function fetchElV1(sp: Sport, year: number): Promise<Match[]> {
  const xml = await getText(`https://api-live.euroleague.net/v1/schedules?seasonCode=E${year}`);
  const tag = (b: string, n: string) => new RegExp(`<${n}>([\\s\\S]*?)</${n}>`).exec(b)?.[1]?.trim() ?? '';
  const mon: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
  /** Berlin yerel saatini UTC ms'e çevirir (yaz/kış saati dahil) */
  const berlin = (y: number, mo: number, d: number, h: number, mi: number) => {
    const guess = Date.UTC(y, mo, d, h, mi);
    const f = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Berlin', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(guess));
    const g = (t: string) => +f.find((p) => p.type === t)!.value;
    const asUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'));
    return guess - (asUtc - guess);
  };
  const out: Match[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const b = m[1];
    const dm = /(\w{3})\w*\s+(\d{1,2}),\s*(\d{4})/.exec(tag(b, 'date'));
    const tm = /(\d{1,2}):(\d{2})/.exec(tag(b, 'startime') || '20:00');
    const hn = tag(b, 'hometeam'), an = tag(b, 'awayteam');
    if (!dm || !tm || !hn || !an || mon[dm[1]] === undefined) continue;
    const t = berlin(+dm[3], mon[dm[1]], +dm[2], +tm[1], +tm[2]);
    const played = tag(b, 'played').toLowerCase() === 'true';
    const hs = played ? tag(b, 'homescore') || undefined : undefined;
    const as = played ? tag(b, 'awayscore') || undefined : undefined;
    out.push({ id: `euroleague:v1:${tag(b, 'gamecode') || out.length}`, timeMs: t, home: hn, away: an, homeScore: hs, awayScore: as, state: played ? 'post' : 'pre', clock: '', leagueName: sp.name, channels: [], isMain: false, endMs: 0 });
  }
  return out;
}

async function fetchEuroleague(sp: Sport, start: number, end: number): Promise<Match[]> {
  const now = Date.now();
  const inDay = (l: Match[]) => l.filter((m) => m.timeMs >= start && m.timeMs < end);
  if (elCache && now - elCache.at < 5 * 60000) return inDay(elCache.list);
  const c = new Date();
  const year = c.getMonth() >= 7 ? c.getFullYear() : c.getFullYear() - 1;
  const urls = [
    `https://feeds.incrowdsports.com/provider/euroleague-feeds/v2/competitions/E/seasons/E${year}/games?limit=1000`,
    `https://api-live.euroleague.net/v2/competitions/E/seasons/E${year}/games?limit=1000`,
    `https://feeds.incrowdsports.com/provider/euroleague-feeds/v2/competitions/E/seasons/E${year}/games`,
    `https://api-live.euroleague.net/v2/competitions/E/seasons/E${year}/games`
  ];
  let found: { arr: any[]; total: number } | null = null, baseUrl = '', lastErr = '';
  for (const u of urls) {
    try {
      const text = await getText(u);
      const a = gamesArray(text);
      if (a) { found = a; baseUrl = u.split('?')[0]; break; }
      lastErr = 'no games array: ' + text.slice(0, 120).replace(/\n/g, ' ');
    } catch (e) { lastErr = e instanceof Error ? e.message : String(e); }
  }
  const viaV1 = async (): Promise<Match[] | null> => {
    try { const v1 = await fetchElV1(sp, year); if (v1.length) { elStatus = `${v1.length} games loaded (v1)`; elCache = { at: now, list: v1 }; return inDay(v1); } }
    catch (e) { lastErr += ' | v1: ' + (e instanceof Error ? e.message : String(e)); }
    return null;
  };
  if (!found) { const r = await viaV1(); if (r) return r; elStatus = lastErr; return []; }
  let arr = found.arr;
  if (found.total > arr.length) {
    try { const more = gamesArray(await getText(`${baseUrl}?limit=${found.total}`)); if (more) arr = more.arr; } catch { /* ilk sayfa yeter */ }
  }
  const out: Match[] = [];
  let noDate = 0, noTeam = 0, sampleKeys = '';
  arr.forEach((g, i) => {
    if (!g || typeof g !== 'object') return;
    if (i === 0) sampleKeys = Object.keys(g).slice(0, 14).join(',');
    let ds = firstStr(g, 'date', 'startDate', 'utcDate', 'gameDate', 'localDate', 'start', 'dateTime');
    if (ds.length <= 10) { const tm = firstStr(g, 'time', 'startTime', 'localTime', 'startime'); if (ds && tm) ds = `${ds}T${tm}`; }
    const t = parseIso(ds);
    if (!t) { noDate++; return; }
    const h = teamObj(g, 'home', 'homeTeam', 'local', 'homeClub', 'localClub');
    const a = teamObj(g, 'away', 'awayTeam', 'road', 'awayClub', 'roadClub');
    const hn = h ? teamName(h) : firstStr(g, 'homeName', 'homeTeamName', 'hometeam');
    const an = a ? teamName(a) : firstStr(g, 'awayName', 'awayTeamName', 'awayteam');
    if (!hn || !an) { noTeam++; return; }
    const logo = (o: any): string | undefined => (o ? (firstStr(o.images, 'crest', 'logo') || firstStr(o, 'logo', 'crest', 'image', 'imageUrl')) : '') || undefined;
    const status = firstStr(g, 'status', 'gameStatus').toLowerCase();
    const live = g.live === true || status === 'live' || status === 'inprogress';
    const played = g.played === true || ['result', 'finished', 'final', 'played', 'closed'].includes(status);
    const state: Match['state'] = live ? 'in' : played ? 'post' : 'pre';
    const hs = (h ? firstStr(h, 'score', 'points', 'finalScore') : firstStr(g, 'homeScore', 'homePoints', 'homescore')) || undefined;
    const as = (a ? firstStr(a, 'score', 'points', 'finalScore') : firstStr(g, 'awayScore', 'awayPoints', 'awayscore')) || undefined;
    out.push({
      id: `euroleague:${firstStr(g, 'id', 'identifier', 'gameCode', 'code') || i}`, timeMs: t, home: hn, away: an,
      homeLogo: logo(h), awayLogo: logo(a), homeScore: state === 'pre' ? undefined : hs, awayScore: state === 'pre' ? undefined : as,
      state, clock: '', leagueName: sp.name, channels: [], isMain: false, endMs: 0
    });
  });
  if (!out.length) { const r = await viaV1(); if (r) return r; }
  elStatus = out.length ? `${out.length} games loaded` : `0/${arr.length} games parsed (noDate=${noDate}, noTeam=${noTeam}; keys: ${sampleKeys})`;
  elCache = { at: now, list: out };
  return inDay(out);
}

/* ---- Ayarlar (yerel kayıt) ---- */
function ls<T>(k: string, def: T): T { try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : def; } catch { return def; } }
/** Seçilebilir bölgeler (yayıncı eşlemesi ve varsayılan lig için) */
export const regions = ['TR', 'GB', 'ES', 'DE', 'IT', 'FR', 'NL', 'PT', 'BE', 'BR', 'AR', 'US', 'MX'];
const regionPref = ls<string>('fb_region', 'auto');
export const settings = {
  region: regionPref,
  country: regionPref !== 'auto' ? regionPref : detectCountry(),
  league: ls<string | null>('fb_league', null) ?? defaultLeague(regionPref !== 'auto' ? regionPref : detectCountry()),
  clubs: ls<string[]>('fb_clubs', defaultClubs),
  sports: ls<string[]>('fb_sports', defaultSports)
};
export function saveSettings() {
  try {
    localStorage.setItem('fb_region', JSON.stringify(settings.region));
    localStorage.setItem('fb_league', JSON.stringify(settings.league));
    localStorage.setItem('fb_clubs', JSON.stringify(settings.clubs));
    localStorage.setItem('fb_sports', JSON.stringify(settings.sports));
  } catch { /* yoksay */ }
}
