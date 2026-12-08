<script lang="ts">
  import { t } from './api';
  import { upd, installUpdate } from './updater.svelte';
</script>

{#if (upd.state === 'available' && !upd.dismissed) || upd.state === 'downloading' || upd.state === 'error'}
  <div class="glass upd" role="status">
    {#if upd.state === 'available'}
      <span>⬆ {t('Yeni sürüm var: v{0}', 'Update available: v{0}', upd.version)}</span>
      <button class="btn pill sm primary" onclick={installUpdate}>{t('Şimdi güncelle', 'Update now')}</button>
      <button class="btn pill sm" onclick={() => (upd.dismissed = true)}>{t('Sonra', 'Later')}</button>
    {:else if upd.state === 'downloading'}
      <span class="ring"></span><span>{t('Güncelleme indiriliyor… {0}%', 'Downloading update… {0}%', upd.pct)}</span>
    {:else}
      <span class="e">{t('Güncelleme başarısız', 'Update failed')}{upd.error ? `: ${upd.error}` : ''}</span>
      <button class="btn pill sm" onclick={() => (upd.state = 'idle')}>✕</button>
    {/if}
  </div>
{/if}

<style>
  .upd { position: fixed; top: 12px; left: 50%; transform: translateX(-50%); z-index: 80; display: flex; align-items: center; gap: 10px;
    padding: 8px 14px; border-radius: 999px; font-weight: 700; font-size: 14px; max-width: calc(100% - 24px); background: color-mix(in srgb, var(--solid) 94%, transparent); }
  .btn.sm { padding: 5px 12px; font-size: 13px; }
  .e { color: #fca5a5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
