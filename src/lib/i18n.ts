import { TRANSLATIONS } from './translations';

export type LangInfo = { code: string; native: string; rtl?: boolean };

/** Android uygulamasıyla aynı dil listesi (sıra ve adlar). */
export const LANGS: LangInfo[] = [
  { code: 'en', native: 'English' }, { code: 'tr', native: 'Türkçe' }, { code: 'zh', native: '中文' },
  { code: 'hi', native: 'हिन्दी' }, { code: 'es', native: 'Español' }, { code: 'fr', native: 'Français' },
  { code: 'ar', native: 'العربية', rtl: true }, { code: 'bn', native: 'বাংলা' }, { code: 'pt', native: 'Português' },
  { code: 'ru', native: 'Русский' }, { code: 'ur', native: 'اردو', rtl: true }, { code: 'id', native: 'Bahasa Indonesia' },
  { code: 'de', native: 'Deutsch' }, { code: 'ja', native: '日本語' }, { code: 'ko', native: '한국어' },
  { code: 'it', native: 'Italiano' }, { code: 'vi', native: 'Tiếng Việt' }
];

export function langPref(): string {
  try { return localStorage.getItem('lang') || 'system'; } catch { return 'system'; }
}

export function langCode(): string {
  const p = langPref();
  if (p !== 'system') return p;
  const sys = (navigator.language || 'en').toLowerCase().split('-')[0];
  const c = sys === 'in' ? 'id' : sys;
  return LANGS.some((l) => l.code === c) ? c : 'en';
}

const code = langCode();
export const isRtl = LANGS.find((l) => l.code === code)?.rtl === true;

/** Türkçe ve İngilizce metin çağrıda verilir; diğer diller İngilizce metin anahtarıyla tablodan bulunur. */
export function t(tr: string, en: string, ...args: unknown[]): string {
  const s = code === 'tr' ? tr : code === 'en' ? en : (TRANSLATIONS[code]?.[en] ?? en);
  return args.length ? args.reduce<string>((r, a, i) => r.replace(`{${i}}`, String(a)), s) : s;
}

/** Dili değiştirir; arayüz yeniden yüklenerek tüm metinler güncellenir. */
export function setLang(c: string) {
  try { localStorage.setItem('lang', c); } catch {}
  location.reload();
}

export function applyDir() {
  document.documentElement.lang = code;
  document.documentElement.dir = isRtl ? 'rtl' : 'ltr';
}
