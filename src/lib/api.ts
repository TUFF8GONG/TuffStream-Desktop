import { invoke } from '@tauri-apps/api/core';

export type Account = { id: string; name: string; server: string; user: string; pass: string };
export type Kind = 'live' | 'movie' | 'series';

/** Tarayıcı diline göre Türkçe / İngilizce. */
export const t = (tr: string, en: string) =>
  navigator.language.toLowerCase().startsWith('tr') ? tr : en;

export function origin(server: string): string {
  const s = server.trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(s) ? s : `http://${s}`;
}

export function call(acc: Account, action?: string, params?: Record<string, string>) {
  return invoke<any>('xtream_call', {
    server: acc.server, user: acc.user, pass: acc.pass, action, params
  });
}

let base: string | null = null;
/** Yerel (127.0.0.1) ara sunucu: CORS ve karışık içerik (http) engelini aşar. */
export async function proxyBase(): Promise<string> {
  return (base ??= await invoke<string>('proxy_base'));
}
export const viaProxy = (b: string, url: string) => `${b}/p?u=${encodeURIComponent(url)}`;

const enc = encodeURIComponent;
export const liveUrl = (a: Account, id: string | number, ext = 'm3u8') =>
  `${origin(a.server)}/live/${enc(a.user)}/${enc(a.pass)}/${id}.${ext}`;
export const movieUrl = (a: Account, id: string | number, ext?: string) =>
  `${origin(a.server)}/movie/${enc(a.user)}/${enc(a.pass)}/${id}.${ext || 'mp4'}`;

export const episodeUrl = (a: Account, id: string | number, ext?: string) =>
  `${origin(a.server)}/series/${enc(a.user)}/${enc(a.pass)}/${id}.${ext || 'mp4'}`;

export async function checkLogin(acc: Account): Promise<void> {
  const r = await call(acc);
  const auth = r?.user_info?.auth;
  if (auth !== 1 && auth !== '1') throw new Error(t('Kullanıcı adı veya şifre hatalı', 'Wrong username or password'));
}
