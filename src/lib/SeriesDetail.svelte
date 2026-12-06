<script lang="ts">
  import { onMount } from 'svelte';
  import { call, episodeUrl, proxyBase, viaProxy, t, type Account } from './api';

  let { acc, item, onplay, onclose }: {
    acc: Account; item: any; onplay: (title: string, url: string) => void; onclose: () => void;
  } = $props();

  let loading = $state(true);
  let error = $state('');
  let info = $state<any>({});
  let seasons = $state<{ key: string; eps: any[] }[]>([]);
  let season = $state('');
  let base = $state('');

  onMount(async () => {
    base = await proxyBase();
    try {
      const r = await call(acc, 'get_series_info', { series_id: String(item.series_id) });
      info = r?.info ?? {};
      const e = r?.episodes ?? {};
      const groups: { key: string; eps: any[] }[] = Array.isArray(e)
        ? e.map((eps: any, i: number) => ({ key: String(i + 1), eps: Array.isArray(eps) ? eps : [] }))
        : Object.keys(e).map((k) => ({ key: k, eps: Array.isArray(e[k]) ? e[k] : [] }));
      groups.sort((a, b) => Number(a.key) - Number(b.key));
      seasons = groups.filter((g) => g.eps.length);
      season = seasons[0]?.key ?? '';
      if (!seasons.length) error = t('Bölüm bulunamadı', 'No episodes found');
    } catch (err) {
      error = String(err);
    } finally {
      loading = false;
    }
  });

  let eps = $derived(seasons.find((s) => s.key === season)?.eps ?? []);
  const cover = $derived(item.cover || info.cover);

  function play(ep: any) {
    const n = ep.episode_num ?? '';
    const title = `${item.name} · S${season}E${n}${ep.title ? ' · ' + ep.title : ''}`;
    onplay(title, episodeUrl(acc, ep.id, ep.container_extension));
  }
</script>

<div class="back" role="presentation" onkeydown={() => {}} onclick={onclose}>
  <div class="glass box" role="dialog" tabindex="-1" onkeydown={() => {}} onclick={(e) => e.stopPropagation()}>
    <div class="head">
      {#if cover && base}<img alt="" src={viaProxy(base, cover)} onerror={(e) => ((e.currentTarget as HTMLImageElement).style.display = 'none')} />{/if}
      <div class="meta">
        <h2>{item.name}</h2>
        {#if info.plot}<p class="plot">{info.plot}</p>{/if}
        {#if info.genre || info.releaseDate}<p class="muted">{[info.genre, info.releaseDate].filter(Boolean).join(' · ')}</p>{/if}
      </div>
      <button class="btn pill" onclick={onclose}>✕</button>
    </div>

    {#if loading}
      <div class="pad">{t('Yükleniyor…', 'Loading…')}</div>
    {:else if error}
      <div class="pad err">{error}</div>
    {:else}
      <div class="seasons">
        {#each seasons as s}
          <button class="tab" class:on={season === s.key} onclick={() => (season = s.key)}>
            {t('Sezon', 'Season')} {s.key}
          </button>
        {/each}
      </div>
      <div class="eps">
        {#each eps as ep (ep.id)}
          <button class="ep" onclick={() => play(ep)}>
            <span class="num">{ep.episode_num}</span>
            <span class="t">{ep.title || `${t('Bölüm', 'Episode')} ${ep.episode_num}`}</span>
            {#if ep.info?.duration}<span class="muted">{ep.info.duration}</span>{/if}
          </button>
        {/each}
      </div>
    {/if}
  </div>
</div>

<style>
  .back { position: fixed; inset: 0; background: rgba(0,0,0,.6); display: grid; place-items: center; padding: 24px; z-index: 40; }
  .box { width: min(860px, 100%); max-height: 100%; display: flex; flex-direction: column; gap: 12px; padding: 16px;
    background: color-mix(in srgb, var(--solid) 96%, transparent); }
  .head { display: flex; gap: 14px; align-items: flex-start; }
  .head img { width: 110px; height: 160px; object-fit: cover; border-radius: 12px; flex: none; }
  .meta { flex: 1; min-width: 0; }
  h2 { margin: 0 0 6px; font-size: 22px; }
  .plot { margin: 0 0 6px; display: -webkit-box; -webkit-line-clamp: 4; line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
  p { margin: 0; }
  .seasons { display: flex; gap: 6px; flex-wrap: wrap; }
  .tab { padding: 7px 14px; border-radius: 999px; color: var(--muted); font-weight: 700; background: rgba(255,255,255,.07); }
  .tab.on { background: color-mix(in srgb, var(--accent) 50%, transparent); color: var(--text); }
  .eps { overflow-y: auto; display: flex; flex-direction: column; gap: 6px; min-height: 0; }
  .ep { display: flex; gap: 12px; align-items: center; padding: 10px 12px; border-radius: 12px; text-align: left; background: rgba(255,255,255,.07); }
  .ep:hover { background: rgba(255,255,255,.15); }
  .num { width: 30px; text-align: center; color: var(--accent); font-weight: 700; }
  .t { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
  .pad { padding: 20px; }
  .err { color: #fca5a5; }
</style>
