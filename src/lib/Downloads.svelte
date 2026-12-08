<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from './api';
  import { dls, chooseDir, resetDir, openFolder, pause, resume, remove, show, verify, fmtBytes, ensureDir, type DlItem } from './downloads.svelte';

  let { onclose, onplay }: { onclose: () => void; onplay: (it: DlItem) => void } = $props();

  onMount(() => {
    void ensureDir();
    void verify();
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onclose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const pct = (it: DlItem) => (it.total > 0 ? Math.min(100, Math.round((it.done / it.total) * 100)) : 0);
  const statusText = (it: DlItem) => {
    switch (it.status) {
      case 'queued': return t('Sırada', 'Queued');
      case 'downloading': return it.total > 0 ? `${pct(it)}% · ${fmtBytes(it.done)} / ${fmtBytes(it.total)}` : `${fmtBytes(it.done)}`;
      case 'paused': return `${t('Duraklatıldı', 'Paused')}${it.total > 0 ? ` · ${pct(it)}%` : ''}`;
      case 'error': return `${t('Başarısız', 'Failed')}${it.error ? ` · ${it.error}` : ''}`;
      default: return it.missing ? t('Dosya bulunamadı', 'File not found') : `${t('Tamamlandı', 'Completed')} · ${fmtBytes(it.total || it.done)}`;
    }
  };
</script>

<div class="dl" role="presentation">
  <header class="glass top">
    <button class="btn pill" onclick={onclose}>← {t('Geri', 'Back')}</button>
    <span class="title">⬇ {t('İndirmeler', 'Downloads')}</span>
  </header>

  <div class="glass folder">
    <div class="fl">
      <span class="muted sm">{t('İndirme klasörü', 'Download folder')}</span>
      <span class="path" title={dls.dir}>{dls.dir}</span>
    </div>
    <button class="btn pill" onclick={chooseDir}>{t('Değiştir…', 'Change…')}</button>
    <button class="btn pill" onclick={resetDir}>{t('Varsayılan', 'Default')}</button>
    <button class="btn pill" onclick={openFolder}>📂 {t('Klasörü göster', 'Show in folder')}</button>
  </div>

  <div class="scroll">
    {#if dls.items.length === 0}
      <div class="center muted">{t('Henüz indirme yok', 'No downloads yet')}</div>
    {:else}
      <div class="list">
        {#each dls.items as it (it.id)}
          <div class="glass card">
            <div class="row1">
              <span class="name" title={it.title}>{it.title}</span>
              <span class="st" class:err={it.status === 'error' || it.missing}>{statusText(it)}</span>
            </div>
            {#if it.status !== 'done'}
              <div class="bar"><div class="fill" class:ind={it.status === 'downloading' && !it.total} style:width={it.total ? pct(it) + '%' : '30%'}></div></div>
            {/if}
            <div class="acts">
              {#if it.status === 'downloading'}
                <button class="btn pill sm" onclick={() => pause(it.id)}>⏸ {t('Duraklat', 'Pause')}</button>
              {:else if it.status === 'paused' || it.status === 'error'}
                <button class="btn pill sm" onclick={() => resume(it.id)}>▶ {t('Devam et', 'Resume')}</button>
              {/if}
              {#if it.status === 'done' && !it.missing}
                <button class="btn pill sm primary" onclick={() => onplay(it)}>▶ {t('Oynat', 'Play')}</button>
                <button class="btn pill sm" onclick={() => show(it)}>📂 {t('Klasörde göster', 'Show in folder')}</button>
                <button class="btn pill sm" onclick={() => remove(it.id, false)}>{t('Listeden kaldır', 'Remove from list')}</button>
                <button class="btn pill sm danger" onclick={() => remove(it.id, true)}>🗑 {t('Dosyayı sil', 'Delete file')}</button>
              {:else if it.status === 'done'}
                <button class="btn pill sm" onclick={() => remove(it.id, false)}>{t('Listeden kaldır', 'Remove from list')}</button>
              {:else}
                <button class="btn pill sm danger" onclick={() => remove(it.id, true)}>✕ {t('İptal et', 'Cancel')}</button>
              {/if}
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>
</div>

<style>
  .dl { position: fixed; inset: 0; z-index: 40; display: flex; flex-direction: column; gap: 10px; padding: 14px;
    background: radial-gradient(60vmax 60vmax at 12% 8%, var(--orb1), transparent 60%), radial-gradient(50vmax 50vmax at 90% 92%, var(--orb2), transparent 60%), linear-gradient(160deg, var(--bg1), var(--bg2)); }
  .top { display: flex; gap: 12px; align-items: center; padding: 8px 12px; }
  .title { font-weight: 700; font-size: 18px; }
  .folder { display: flex; gap: 8px; align-items: center; padding: 10px 14px; flex-wrap: wrap; }
  .fl { flex: 1; min-width: 200px; display: flex; flex-direction: column; }
  .sm { font-size: 12px; }
  .path { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .scroll { flex: 1; min-height: 0; overflow-y: auto; }
  .center { height: 100%; display: grid; place-items: center; }
  .list { display: flex; flex-direction: column; gap: 10px; max-width: 860px; margin: 0 auto; padding-bottom: 24px; }
  .card { padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; border-radius: 16px; }
  .row1 { display: flex; gap: 12px; align-items: baseline; }
  .name { flex: 1; min-width: 0; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .st { font-size: 13px; opacity: .9; white-space: nowrap; max-width: 55%; overflow: hidden; text-overflow: ellipsis; }
  .st.err { color: #fca5a5; }
  .bar { height: 6px; border-radius: 999px; background: rgba(255,255,255,.12); overflow: hidden; }
  .fill { height: 100%; background: var(--accent); border-radius: 999px; transition: width .25s linear; }
  .fill.ind { animation: slide 1.2s ease-in-out infinite alternate; }
  @keyframes slide { from { margin-left: 0; } to { margin-left: 70%; } }
  .acts { display: flex; gap: 6px; flex-wrap: wrap; }
  .sm.btn, .btn.sm { padding: 5px 12px; font-size: 13px; }
  .danger { color: #fca5a5; }
</style>
