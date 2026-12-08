<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { app, active, persist, removeAccount } from './lib/store.svelte';
  import { t, loginJellyfin, type Account } from './lib/api';
  import { installCloseHandler } from './lib/session';
  import { initDownloads } from './lib/downloads.svelte';
  import { checkUpdate } from './lib/updater.svelte';
  import UpdateBanner from './lib/UpdateBanner.svelte';
  import { applyDir } from './lib/i18n';
  import Login from './lib/Login.svelte';
  import Library from './lib/Library.svelte';
  import Loading from './lib/Loading.svelte';

  let adding = $state(false);
  let acc = $derived(active());
  let signing = $state(false);
  let signErr = $state('');
  let lastRelogin = 0;

  applyDir();
  onMount(() => {
    installCloseHandler();
    void initDownloads();
    const tm = setTimeout(() => void checkUpdate(true), 4000);   // açılışta sessiz denetim
    return () => clearTimeout(tm);
  });

  $effect(() => {
    document.documentElement.dataset.theme = app.theme;
    document.documentElement.classList.toggle('reduce', app.reduceGlass);
    persist();
  });

  /** Jellyfin hesabında anahtar yoksa (çıkışta silinir) kayıtlı bilgilerle sessizce yeniden giriş yapar. */
  async function sign(a: Account) {
    signing = true; signErr = '';
    try {
      const r = await loginJellyfin(a);
      const i = app.accounts.findIndex((x) => x.id === a.id);
      if (i >= 0) app.accounts[i] = { ...app.accounts[i], server: r.server, token: r.token, userId: r.userId };
      persist();
    } catch (e) {
      signErr = String(e instanceof Error ? e.message : e);
    } finally {
      signing = false;
    }
  }

  $effect(() => {
    const a = acc;
    if (a && a.type === 'jellyfin' && !a.token && !adding) untrack(() => { if (!signing && !signErr) void sign({ ...a }); });
  });

  function expired() {
    if (!acc || Date.now() - lastRelogin < 30000) return;   // döngüye girmesin
    lastRelogin = Date.now();
    const i = app.accounts.findIndex((x) => x.id === acc!.id);
    if (i >= 0) app.accounts[i].token = undefined;
    signErr = '';
  }
</script>

<UpdateBanner />

{#if !acc || adding}
  <Login oncancel={acc ? () => (adding = false) : undefined} ondone={() => (adding = false)} />
{:else if acc.type === 'jellyfin' && !acc.token}
  <div class="signin">
    {#if signErr}
      <div class="glass box">
        <p class="err">{signErr}</p>
        <button class="btn pill primary" onclick={() => { signErr = ''; }}>{t('Tekrar dene', 'Retry')}</button>
        <button class="btn pill" onclick={() => (adding = true)}>{t('Hesaplar', 'Accounts')}</button>
        <button class="btn pill" onclick={() => removeAccount(acc!.id)}>{t('Bu hesabı sil', 'Remove this account')}</button>
      </div>
    {:else}
      <div class="glass box"><span class="ring"></span> {t('Giriş yapılıyor…', 'Signing in…')}</div>
    {/if}
  </div>
{:else}
  {#key acc.id}
    <Library {acc} onadd={() => (adding = true)} onremove={() => removeAccount(acc.id)} onexpired={expired} />
  {/key}
{/if}

<style>
  .signin { height: 100%; display: grid; place-items: center; padding: 24px; }
  .box { display: flex; align-items: center; gap: 12px; padding: 18px 24px; flex-wrap: wrap; max-width: 560px; justify-content: center; }
  .err { color: #fca5a5; width: 100%; text-align: center; margin: 0; }
</style>
