<script lang="ts">
  import { addAccount } from './store.svelte';
  import { checkLogin, t, type Account } from './api';

  let { ondone, oncancel }: { ondone: () => void; oncancel?: () => void } = $props();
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
      id: crypto.randomUUID(), name: name.trim() || server.trim(),
      server: server.trim(), user: user.trim(), pass
    };
    try {
      await checkLogin(acc);
      addAccount(acc);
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
    <p class="muted">{t('Xtream hesabını ekle', 'Add your Xtream account')}</p>
    <input placeholder={t('Hesap adı (isteğe bağlı)', 'Account name (optional)')} bind:value={name} />
    <input placeholder={t('Sunucu adresi (http://alanadi:port)', 'Server URL (http://host:port)')} bind:value={server} required />
    <input placeholder={t('Kullanıcı adı', 'Username')} bind:value={user} required autocomplete="off" />
    <input type="password" placeholder={t('Şifre', 'Password')} bind:value={pass} required autocomplete="off" />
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
  h1 { margin: 0; font-size: 28px; letter-spacing: 0.3px; }
  p { margin: 0 0 6px; }
  .row { display: flex; gap: 10px; justify-content: flex-end; margin-top: 6px; }
  .err { color: #fca5a5; font-size: 14px; }
</style>
