import { invoke } from '@tauri-apps/api/core';

export type Kind = 'live' | 'movie' | 'series';
export type Account = {
  id: string;
  name: string;
  type?: 'xtream' | 'jellyfin';
  server: string;
  user: string;
  pass: string;
  token?: string;
  userId?: string;
};

export { t } from './i18n';
import { t } from './i18n';

export function origin(server: string): string {
  const s = server.trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(s) ? s : `http://${s}`;
}

/** Girilen adrese göre denenecek adresler: https çalışmazsa aynı sunucu/port http ile, şema yoksa http sonra https. */
export function candidates(server: string, httpsFirst = false): string[] {
  const s = server.trim().replace(/\/+$/, '');
  if (/^https:\/\//i.test(s)) return [s, s.replace(/^https:\/\//i, 'http://')];
  if (/^http:\/\//i.test(s)) return [s];
  return httpsFirst ? [`https://${s}`, `http://${s}`] : [`http://${s}`, `https://${s}`];
}

export function call(acc: Account, action?: string, params?: Record<string, string>) {
  return invoke<any>('xtream_call', {
    server: acc.server, user: acc.user, pass: acc.pass, action, params
  });
}

export function httpJson(method: string, url: string, headers?: Record<string, string>, body?: unknown) {
  return invoke<any>('http_json', { method, url, headers, body });
}

let base: string | null = null;
/** Yerel (127.0.0.1) ara sunucu: CORS ve karışık içerik (http) engelini aşar. */
export async function proxyBase(): Promise<string> {
  return (base ??= await invoke<string>('proxy_base'));
}
export const viaProxy = (b: string, url: string) => `${b}/p?u=${encodeURIComponent(url)}`;
/** İndirilmiş yerel video dosyası (yerel ara sunucudan, Range destekli). */
export const fileUrl = (b: string, path: string) => `${b}/f?p=${encodeURIComponent(path)}`;

const enc = encodeURIComponent;
export const liveUrl = (a: Account, id: string | number, ext = 'm3u8') =>
  `${origin(a.server)}/live/${enc(a.user)}/${enc(a.pass)}/${id}.${ext}`;
export const movieUrl = (a: Account, id: string | number, ext?: string) =>
  `${origin(a.server)}/movie/${enc(a.user)}/${enc(a.pass)}/${id}.${ext || 'mp4'}`;
export const episodeUrl = (a: Account, id: string | number, ext?: string) =>
  `${origin(a.server)}/series/${enc(a.user)}/${enc(a.pass)}/${id}.${ext || 'mp4'}`;

/** Sunucuya ulaşıldı ama giriş reddedildi: başka adres denemenin anlamı yok. */
class Reached extends Error {}
const reached = (e: unknown) => e instanceof Reached || /^HTTP \d+/.test(String(e instanceof Error ? e.message : e));

async function tryHosts<T>(server: string, fn: (base: string) => Promise<T>, httpsFirst = false): Promise<{ base: string; value: T }> {
  let last: unknown;
  for (const b of candidates(server, httpsFirst)) {
    try {
      return { base: b, value: await fn(b) };
    } catch (e) {
      last = e;
      if (reached(e)) throw e;
    }
  }
  throw last;
}

const wrongLogin = () => new Reached(t('Kullanıcı adı veya şifre hatalı', 'Wrong username or password'));

/** Xtream girişi: https olmuyorsa http dener. Çalışan adresle güncellenmiş hesabı döndürür. */
export async function loginXtream(acc: Account): Promise<Account> {
  const { base: b } = await tryHosts(acc.server, async (b) => {
    const r = await call({ ...acc, server: b });
    const auth = r?.user_info?.auth;
    if (auth !== 1 && auth !== '1') throw wrongLogin();
  });
  return { ...acc, type: 'xtream', server: b };
}

export function deviceId(): string {
  try {
    let d = localStorage.getItem('devid');
    if (!d) { d = crypto.randomUUID(); localStorage.setItem('devid', d); }
    return d;
  } catch { return 'tuffstream-desktop'; }
}

export function jfHeaders(token?: string, variant: 'emby' | 'auth' | 'both' = 'both'): Record<string, string> {
  const v =
    `MediaBrowser Client="TuffStream Desktop", Device="Desktop", DeviceId="${deviceId()}", Version="0.1.16"` +
    (token ? `, Token="${token}"` : '');
  if (variant === 'auth') return { Authorization: v };
  if (variant === 'emby') return { 'X-Emby-Authorization': v };
  return { 'X-Emby-Authorization': v, Authorization: v };
}

/** Jellyfin girişi (kullanıcı adı + parola). Adres: https/http ikisi de olur; başlık biçimi 400 verirse diğeri denenir. */
export async function loginJellyfin(acc: Account): Promise<Account> {
  const body = { Username: acc.user, Pw: acc.pass, Password: acc.pass };
  const { base: b, value } = await tryHosts(acc.server, async (b) => {
    let err: unknown;
    for (const variant of ['emby', 'auth'] as const) {
      try {
        return await httpJson('POST', `${b}/Users/AuthenticateByName`, jfHeaders(undefined, variant), body);
      } catch (e) {
        err = e;
        if (/^HTTP 401/.test(String(e))) throw wrongLogin();
        if (!/^HTTP 400/.test(String(e))) throw e;
      }
    }
    throw err;
  }, true);
  if (!value?.AccessToken || !value?.User?.Id) throw new Error(t('Giriş yanıtı geçersiz', 'Invalid sign-in response'));
  return { ...acc, type: 'jellyfin', server: b, token: value.AccessToken, userId: value.User.Id };
}
