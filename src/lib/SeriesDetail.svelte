<script lang="ts">
  import { onMount } from 'svelte';
  import { proxyBase, viaProxy, t } from './api';
  import type { Item, Provider, SeriesData, Source } from './providers';
  import Imdb from './Imdb.svelte';

  let { provider, item, onplay, ondl, onclose }: {
    provider: Provider; item: Item; onplay: (title: string, url: Source, m?: { season: string; ep: string }) => void;
    ondl: (list: { title: string; url: string; stem: string }[]) => void; onclose: () => void;
  } = $props();

  let loading = $state(true);
  let error = $state('');
  let data = $state<SeriesData>({ seasons: [] });
  let season = $state('');
  let base = $state('');

  onMount(async () => {
    base = await proxyBase();
    try {
      data = await provider.series(item);
      season = data.seasons[0]?.key ?? '';
      if (!data.seasons.length) error = t('Bölüm bulunamadı', 'No episodes found');
    } catch (err) {
      error = String(err);
    } finally {
      loading = false;
    }
  });

  let eps = $derived(data.seasons.find((s) => s.key === season)?.eps ?? []);
  const cover = $derived(item.image || data.cover);

  const p2 = (s: string) => s.padStart(2, '0');
  const dlEntry = (ep: { num: string; title: string; dl?: string }) =>
    ep.dl ? { title: `${item.name} · S${season}E${ep.num}${ep.title ? ' · ' + ep.title : ''}`, url: ep.dl, stem: `${item.name} S${p2(season)}E${p2(ep.num)}${ep.title ? ' - ' + ep.title : ''}` } : null;
  const dlOne = (ep: { num: string; title: string; dl?: string }) => { const e = dlEntry(ep); if (e) ondl([e]); };
  const dlSeason = () => ondl(eps.map(dlEntry).filter((e): e is NonNullable<typeof e> => !!e));

  function play(ep: { num: string; title: string; url: Source }) {
    onplay(`${item.name} · S${season}E${ep.num}${ep.title ? ' · ' + ep.title : ''}`, ep.url, { season, ep: ep.num });
  }
</script>

<div class="back" role="presentation" onkeydown={() => {}} onclick={onclose}>
  <div class="glass box" role="dialog" tabindex="-1" onkeydown={() => {}} onclick={(e) => e.stopPropagation()}>
    <div class="head">
      {#if cover && base}<img alt="" src={viaProxy(base, cover)} onerror={(e) => ((e.currentTarget as HTMLImageElement).style.display = 'none')} />{/if}
      <div class="meta">
        <h2>{item.name} <Imdb {item} kind="series" big /></h2>
        {#if data.plot}<p class="plot">{data.plot}</p>{/if}
        {#if data.meta}<p class="muted">{data.meta}</p>{/if}
      </div>
      <button class="btn pill" onclick={onclose}>✕</button>
    </div>

    {#if loading}
      <div class="pad load"><span class="ring"></span> {t('Yükleniyor…', 'Loading…')}</div>
    {:else if error}
      <div class="pad err">{error}</div>
    {:else}
      <div class="seasons">
        {#each data.seasons as s}
          <button class="tab" class:on={season === s.key} onclick={() => (season = s.key)}>
            {s.key === '0' ? t('Özel', 'Specials') : `${t('Sezon', 'Season')} ${s.key}`}
          </button>
        {/each}
      </div>
      {#if eps.some((e) => e.dl)}
        <div class="seasonact"><button class="btn pill sm" onclick={dlSeason}>⬇ {t('Sezonu indir', 'Download season')}</button></div>
      {/if}
      <div class="eps">
        {#each eps as ep (ep.id)}
          <div class="ep" role="button" tabindex="0" onclick={() => play(ep)} onkeydown={(e) => e.key === 'Enter' && play(ep)}>
            <span class="num">{ep.num}</span>
            <span class="t">{ep.title || `${t('Bölüm', 'Episode')} ${ep.num}`}</span>
            {#if ep.duration}<span class="muted">{ep.duration}</span>{/if}
            {#if ep.dl}<button class="epdl" title={t('İndir', 'Download')} aria-label={t('İndir', 'Download')} onclick={(e) => { e.stopPropagation(); dlOne(ep); }}>⬇</button>{/if}
          </div>
        {/each}
      </div>
    {/if}
  </div>
</div>

<style>
  .back { position: fixed; inset: 0; background: rgba(0,0,0,.6); display: flex; align-items: center; justify-content: center; padding: 24px; z-index: 40; }
  .box { width: min(860px, 100%); max-height: calc(100dvh - 48px); min-height: 0; display: flex; flex-direction: column; gap: 12px; padding: 16px;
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
  .eps { overflow-y: auto; display: flex; flex-direction: column; gap: 6px; min-height: 0; flex: 1 1 auto; }
  .head, .seasons { flex: none; }
  .load { display: flex; align-items: center; gap: 12px; }
  .seasonact { flex: none; }
  .btn.sm { padding: 6px 14px; font-size: 13px; }
  .epdl { width: 30px; height: 30px; border-radius: 50%; background: rgba(255,255,255,.1); }
  .epdl:hover { background: var(--accent); color: #111; }
  .ep { cursor: pointer; display: flex; gap: 12px; align-items: center; padding: 10px 12px; border-radius: 12px; text-align: left; background: rgba(255,255,255,.07); }
  .ep:hover { background: rgba(255,255,255,.15); }
  .num { width: 30px; text-align: center; color: var(--accent); font-weight: 700; }
  .t { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
  .pad { padding: 20px; }
  .err { color: #fca5a5; }
</style>
