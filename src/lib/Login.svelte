<script lang="ts">
  import { addAccount } from './store.svelte';
  import { loginJellyfin, loginXtream, t, type Account } from './api';
  import { LANGS, langPref, setLang } from './i18n';

  let { ondone, oncancel }: { ondone: () => void; oncancel?: () => void } = $props();
  let type = $state<'xtream' | 'jellyfin'>('xtream');
  let name = $state('');
  let server = $state('');
  let user = $state('');
  let pass = $state('');
  let busy = $state(false);
  let error = $state('');

  async function submit(e: Event) {
    e.preventDefault();
    error = '';
    busy = true;
    const acc: Account = {
      id: crypto.randomUUID(), type, name: name.trim() || server.trim(),
      server: server.trim(), user: user.trim(), pass
    };
    try {
      // https çalışmazsa otomatik http denenir; çalışan adres kaydedilir
      const ok = type === 'jellyfin' ? await loginJellyfin(acc) : await loginXtream(acc);
      addAccount(ok);
      ondone();
    } catch (err) {
      error = String(err instanceof Error ? err.message : err);
    } finally {
      busy = false;
    }
  }
</script>

<div class="wrap">
  <form class="glass card" onsubmit={submit}>
    <h1>TuffStream</h1>
    <select class="lang" value={langPref()} onchange={(e) => setLang(e.currentTarget.value)} aria-label={t('Dil', 'Language')}>
      <option value="system">{t('Sistem varsayılanı', 'System default')}</option>
      {#each LANGS as l}<option value={l.code}>{l.native}</option>{/each}
    </select>
    <div class="seg">
      <button type="button" class:on={type === 'xtream'} onclick={() => (type = 'xtream')}>Xtream</button>
      <button type="button" class:on={type === 'jellyfin'} onclick={() => (type = 'jellyfin')}>Jellyfin</button>
    </div>
    <input placeholder={t('Hesap adı (isteğe bağlı)', 'Account name (optional)')} bind:value={name} />
    <input
      placeholder={type === 'jellyfin' ? t('Sunucu adresi (http://alanadi:8096)', 'Server URL (http://host:8096)') : t('Sunucu adresi (http://alanadi:port)', 'Server URL (http://host:port)')}
      bind:value={server} required />
    <input placeholder={t('Kullanıcı adı', 'Username')} bind:value={user} required autocomplete="off" />
    <input type="password" placeholder={t('Şifre', 'Password')} bind:value={pass} required={type === 'xtream'} autocomplete="off" />
    {#if error}<div class="err">{error}</div>{/if}
    <div class="row">
      {#if oncancel}<button type="button" class="btn" onclick={oncancel}>{t('Vazgeç', 'Cancel')}</button>{/if}
      <button class="btn primary" disabled={busy}>{busy ? t('Bağlanıyor…', 'Connecting…') : t('Giriş', 'Sign in')}</button>
    </div>
  </form>
</div>

<style>
  .wrap { height: 100%; display: grid; place-items: center; padding: 24px; }
  .card { width: min(420px, 100%); padding: 28px; display: flex; flex-direction: column; gap: 12px; }
  h1 { margin: 0 0 4px; font-size: 28px; letter-spacing: 0.3px; }
  .seg { display: flex; gap: 4px; padding: 4px; border-radius: 999px; background: rgba(255,255,255,.08); }
  .seg button { flex: 1; padding: 8px; border-radius: 999px; font-weight: 700; color: var(--muted); }
  .seg button.on { background: color-mix(in srgb, var(--accent) 50%, transparent); color: var(--text); }
  .row { display: flex; gap: 10px; justify-content: flex-end; margin-top: 6px; }
  .err { color: #fca5a5; font-size: 14px; }
</style>
