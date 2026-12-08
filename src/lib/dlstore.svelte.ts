import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { downloadDir, join } from '@tauri-apps/api/path';
import { open as pickFolder } from '@tauri-apps/plugin-dialog';

export type DlStatus = 'queued' | 'downloading' | 'paused' | 'done' | 'error';
export type DlItem = {
  id: string; title: string; url: string; stem: string; dir: string; path?: string;
  status: DlStatus; done: number; total: number; error?: string; added: number; missing?: boolean;
};
type DlEvent = { id: string; kind: 'path' | 'progress' | 'done' | 'paused' | 'error'; path?: string; done: number; total: number; message?: string };

const MAX_PARALLEL = 2;

function load<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : d; } catch { return d; } }

export const dls = $state({
  items: load<DlItem[]>('dls', []),
  /** Varsayılan indirme klasörü ("" = henüz belirlenmedi: Downloads/TuffStream) */
  dir: load<string>('dldir', '')
});

let lastSave = 0;
function save(force = true) {
  const now = Date.now();
  if (!force && now - lastSave < 3000) return;
  lastSave = now;
  try {
    localStorage.setItem('dls', JSON.stringify($state.snapshot(dls.items)));
    localStorage.setItem('dldir', JSON.stringify(dls.dir));
  } catch { /* yoksay */ }
}

const find = (id: string) => dls.items.find((i) => i.id === id);
export const activeCount = () => dls.items.filter((i) => i.status === 'downloading' || i.status === 'queued').length;

export async function defaultDir(): Promise<string> {
  try { return await join(await downloadDir(), 'TuffStream'); } catch { return 'TuffStream'; }
}

export async function ensureDir(): Promise<string> {
  if (!dls.dir) { dls.dir = await defaultDir(); save(); }
  return dls.dir;
}

/** Klasör seçtirir; seçilirse yeni indirmeler oraya gider. */
export async function chooseDir(): Promise<void> {
  try {
    const r = await pickFolder({ directory: true, multiple: false, defaultPath: dls.dir || undefined });
    if (typeof r === 'string' && r) { dls.dir = r; save(); }
  } catch { /* iptal */ }
}
export async function resetDir() { dls.dir = await defaultDir(); save(); }

function pump() {
  let running = dls.items.filter((i) => i.status === 'downloading').length;
  for (const it of dls.items) {
    if (running >= MAX_PARALLEL) break;
    if (it.status !== 'queued') continue;
    it.status = 'downloading'; it.error = undefined; running++;
    void invoke('dl_start', { id: it.id, url: it.url, dir: it.dir, stem: it.stem, resumePath: it.path ?? null })
      .catch((e) => { it.status = 'error'; it.error = String(e); save(); pump(); });
  }
  save();
}

/** Sıraya ekler; aynı içerik zaten listedeyse (bitmiş ya da sürüyorsa) tekrar eklemez. Eklendiyse true. */
export async function enqueue(title: string, url: string, stem: string): Promise<boolean> {
  const dup = dls.items.find((i) => i.url === url && i.status !== 'error');
  if (dup && !(dup.status === 'done' && dup.missing)) return false;
  if (dup) dls.items = dls.items.filter((i) => i.id !== dup.id);
  const dir = await ensureDir();
  dls.items.unshift({ id: crypto.randomUUID(), title, url, stem, dir, status: 'queued', done: 0, total: 0, added: Date.now() });
  pump();
  return true;
}

export function pause(id: string) { void invoke('dl_pause', { id }); }
export function resume(id: string) { const it = find(id); if (it && (it.status === 'paused' || it.status === 'error')) { it.status = 'queued'; pump(); } }

/** İptal (yarım dosya silinir) ya da bitmiş indirmeyi listeden kaldırma; `deleteFile` ile dosya da silinir. */
export function remove(id: string, deleteFile: boolean) {
  const it = find(id);
  if (!it) return;
  if (it.status === 'downloading') pause(id);
  const wipe = deleteFile || it.status !== 'done';
  const drop = () => { if (wipe && it.path) void invoke('dl_delete', { path: it.path }); };
  // çalışan indirme önce durmalı ki dosya kilitli kalmasın
  if (it.status === 'downloading') setTimeout(drop, 600); else drop();
  dls.items = dls.items.filter((x) => x.id !== id);
  save();
  pump();
}

export function show(it: DlItem) { if (it.path) void invoke('dl_open', { path: it.path, reveal: true }); }
export function openFolder() { if (dls.dir) void invoke('dl_open', { path: dls.dir, reveal: true }); }

/** Bitmiş indirmelerin dosyası hâlâ var mı? (panel açılınca) */
export async function verify() {
  for (const it of dls.items) {
    if (it.status !== 'done' || !it.path) continue;
    const n = await invoke<number | null>('dl_stat', { path: it.path }).catch(() => null);
    it.missing = n == null;
  }
}

let started = false;
export async function initDownloads() {
  if (started) return;
  started = true;
  // Uygulama kapanınca yarım kalanlar duraklatılmış sayılır
  for (const it of dls.items) if (it.status === 'downloading') it.status = 'paused';
  try {
    await listen<DlEvent>('dl', (e) => {
      const ev = e.payload;
      const it = find(ev.id);
      if (!it) return;
      if (ev.kind === 'path' && ev.path) it.path = ev.path;
      else if (ev.kind === 'progress') { it.done = ev.done; it.total = ev.total; save(false); }
      else if (ev.kind === 'done') { it.status = 'done'; if (it.total) it.done = it.total; it.missing = false; save(); pump(); }
      else if (ev.kind === 'paused') { if (it.status === 'downloading') it.status = 'paused'; save(); pump(); }
      else if (ev.kind === 'error') { it.status = 'error'; it.error = ev.message; save(); pump(); }
    });
  } catch { /* tarayıcıda (Tauri dışı) çalışmaz */ }
  pump();
}

export function fmtBytes(n: number): string {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i >= 2 ? 1 : 0)} ${u[i]}`;
}
