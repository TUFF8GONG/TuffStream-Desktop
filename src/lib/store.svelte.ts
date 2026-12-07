import type { Account } from './api';

function load<T>(key: string, def: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : def;
  } catch {
    return def;
  }
}

export const app = $state({
  accounts: load<Account[]>('accounts', []),
  activeId: load<string | null>('active', null),
  theme: load<string>('theme', 'purple'),
  reduceGlass: load<boolean>('reduce', false),
  /** Sabitlenen kategoriler: "hesapId:sekme" -> kategori kimlikleri */
  pins: load<Record<string, string[]>>('pins', {}),
  /** Hesap başına açılış sekmesi */
  defTab: load<Record<string, string>>('deftab', {}),
  sort: load<'' | 'az' | 'new'>('sort', ''),
  /** Varsayılan kategori: "hesapId:sekme" -> kategori kimliği */
  defCat: load<Record<string, string>>('defcat', {})
});

export function persist() {
  try {
    localStorage.setItem('accounts', JSON.stringify(app.accounts));
    localStorage.setItem('active', JSON.stringify(app.activeId));
    localStorage.setItem('theme', JSON.stringify(app.theme));
    localStorage.setItem('reduce', JSON.stringify(app.reduceGlass));
    localStorage.setItem('pins', JSON.stringify(app.pins));
    localStorage.setItem('deftab', JSON.stringify(app.defTab));
    localStorage.setItem('sort', JSON.stringify(app.sort));
    localStorage.setItem('defcat', JSON.stringify(app.defCat));
  } catch {}
}

export function active(): Account | undefined {
  return app.accounts.find((a) => a.id === app.activeId);
}

export function addAccount(a: Account) {
  app.accounts.push(a);
  app.activeId = a.id;
  persist();
}

export function removeAccount(id: string) {
  app.accounts = app.accounts.filter((a) => a.id !== id);
  if (app.activeId === id) app.activeId = app.accounts[0]?.id ?? null;
  persist();
}
