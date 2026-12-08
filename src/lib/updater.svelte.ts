import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';

export type UpdState = 'idle' | 'checking' | 'uptodate' | 'available' | 'downloading' | 'error';
export const upd = $state({ state: 'idle' as UpdState, version: '', pct: 0, error: '', dismissed: false });

let pending: Update | null = null;

/** Güncelleme var mı bakar. `silent`: açılıştaki sessiz denetim (hata/güncel mesajı göstermez). */
export async function checkUpdate(silent = false): Promise<void> {
  if (upd.state === 'checking' || upd.state === 'downloading') return;
  upd.state = 'checking'; upd.error = '';
  try {
    const u = await check();
    if (u) { pending = u; upd.version = u.version; upd.state = 'available'; upd.dismissed = false; }
    else upd.state = silent ? 'idle' : 'uptodate';
  } catch (e) {
    if (silent) upd.state = 'idle';
    else { upd.state = 'error'; upd.error = String(e instanceof Error ? e.message : e); }
  }
}

/** İndirir, kurar ve uygulamayı yeniden başlatır (Windows MSI'da kurulum sırasında uygulama kapanır). */
export async function installUpdate(): Promise<void> {
  if (!pending) return;
  upd.state = 'downloading'; upd.pct = 0;
  let total = 0, got = 0;
  try {
    await pending.downloadAndInstall((ev) => {
      if (ev.event === 'Started') total = ev.data.contentLength ?? 0;
      else if (ev.event === 'Progress') { got += ev.data.chunkLength; if (total) upd.pct = Math.min(100, Math.round((got / total) * 100)); }
      else if (ev.event === 'Finished') upd.pct = 100;
    });
    await relaunch();
  } catch (e) {
    upd.state = 'error'; upd.error = String(e instanceof Error ? e.message : e);
  }
}
