import { getCurrentWindow } from '@tauri-apps/api/window';
import { app, persist } from './store.svelte';
import { httpJson, jfHeaders, origin } from './api';

/** Açık oynatmanın temizliği (Jellyfin'e "durdu" bildirimi, dönüştürmeyi sonlandırma). */
export const playback = { stop: null as null | (() => Promise<void> | void) };

/** Çıkışta: oynatmayı kapatır, tüm Jellyfin oturumlarını sunucuda kapatır. Anahtarlar yerelde de silinir; sonraki açılışta otomatik yeniden giriş yapılır. */
export async function logoutAll() {
  const live = app.accounts.filter((a) => a.type === 'jellyfin' && a.token).map((a) => ({ server: a.server, token: a.token! }));
  try { await playback.stop?.(); } catch {}
  for (const a of app.accounts) if (a.type === 'jellyfin') a.token = undefined;
  persist();
  await Promise.allSettled(live.map((a) => httpJson('POST', `${origin(a.server)}/Sessions/Logout`, jfHeaders(a.token))));
}

/** Pencere kapatılırken (çarpı, Alt+F4) en fazla 3 sn temizlik yapıp kapanır. */
export function installCloseHandler() {
  try {
    const win = getCurrentWindow();
    void win.onCloseRequested(async (ev) => {
      ev.preventDefault();
      await Promise.race([logoutAll(), new Promise((r) => setTimeout(r, 3000))]);
      await win.destroy();
    });
  } catch { /* tarayıcıda (Tauri dışı) çalışmaz */ }
}
