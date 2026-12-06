<script lang="ts">
  import { onMount } from 'svelte';
  import { app, persist } from './store.svelte';
  import { call, liveUrl, movieUrl, proxyBase, viaProxy, t, type Account, type Kind } from './api';
  import Player from './Player.svelte';
  import SeriesDetail from './SeriesDetail.svelte';

  let { acc, onadd, onremove }: { acc: Account; onadd: () => void; onremove: () => void } = $props();

  type Cat = { category_id: string; category_name: string };
  let kind = $state<Kind>('live');
  let cats = $state<Cat[]>([]);
  let items = $state<any[]>([]);
  let catId = $state<string>('');
  let query = $state('');
  let limit = $state(120);
  let loading = $state(false);
  let error = $state('');
  let base = $state('');
  let playing = $state<{ title: string; url: string; kind: Kind } | null>(null);
  let menu = $state(false);
  let openSeries = $state<any | null>(null);
  let sentinel: HTMLElement | undefined = $state();

  const cache = new Map<string, { cats: Cat[]; items: any[] }>();

  async function load(k: Kind) {
    kind = k;
    catId = '';
    query = '';
    limit = 120;
    error = '';
    const key = `${acc.id}:${k}`;
    const hit = cache.get(key);
    if (hit) { cats = hit.cats; items = hit.items; return; }
    loading = true;
    try {
      const act = { live: ['get_live_categories', 'get_live_streams'],
        movie: ['get_vod_categories', 'get_vod_streams'],
        series: ['get_series_categories', 'get_series'] }[k];
      const [c, s] = await Promise.all([call(acc, act[0]), call(acc, act[1])]);
      cats = Array.isArray(c) ? c : [];
      items = Array.isArray(s) ? s : [];
      cache.set(key, { cats, items });
    } catch (e) {
      error = String(e);
      cats = []; items = [];
    } finally {
      loading = false;
    }
  }

  let shown = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return items.filter(
      (i) =>
        (!catId || String(i.category_id) === catId) &&
        (!q || String(i.name ?? '').toLowerCase().includes(q))
    );
  });

  function play(i: any) {
    if (kind === 'series') { openSeries = i; return; }
    const url = kind === 'live' ? liveUrl(acc, i.stream_id) : movieUrl(acc, i.stream_id, i.container_extension);
    playing = { title: String(i.name ?? ''), url, kind };
  }

  onMount(() => {
    proxyBase().then((b) => (base = b));
    load('live');
  });

  // Aşağı kaydırdıkça listeyi uzat (binlerce satırı birden çizmemek için)
  $effect(() => {
    if (!sentinel) return;
    const io = new IntersectionObserver((e) => {
      if (e[0].isIntersecting && limit < shown.length) limit += 120;
    });
    io.observe(sentinel);
    return () => io.disconnect();
  });
  $effect(() => { shown; limit = 120; });

  const themes = [['purple', '#a78bfa'], ['red', '#fb7185'], ['gold', '#fbbf24']];
</script>

<div class="app">
  <header class="glass bar">
    <div class="tabs">
      <button class="tab" class:on={kind === 'live'} onclick={() => load('live')}>{t('Canlı TV', 'Live TV')}</button>
      <button class="tab" class:on={kind === 'movie'} onclick={() => load('movie')}>{t('Filmler', 'Movies')}</button>
      <button class="tab" class:on={kind === 'series'} onclick={() => load('series')}>{t('Diziler', 'Series')}</button>
    </div>
    <input class="search pill" placeholder={t('Ara…', 'Search…')} bind:value={query} />
    <div class="acct">
      <button class="btn pill" onclick={() => (menu = !menu)}>{acc.name} ▾</button>
      {#if menu}
        <div class="glass menu">
          <div class="muted small">{t('Tema', 'Theme')}</div>
          <div class="dots">
            {#each themes as [n, c]}
              <button class="dot" class:on={app.theme === n} style="background:{c}" aria-label={n}
                onclick={() => { app.theme = n; persist(); }}></button>
            {/each}
          </div>
          <label class="chk">
            <input type="checkbox" bind:checked={app.reduceGlass} />
            {t('Cam efektini azalt (daha hafif)', 'Reduce glass (lighter)')}
          </label>
          <hr />
          {#each app.accounts as a}
            <button class="item" class:on={a.id === acc.id}
              onclick={() => { app.activeId = a.id; persist(); menu = false; cache.clear(); load(kind); }}>{a.name}</button>
          {/each}
          <button class="item" onclick={() => { menu = false; onadd(); }}>＋ {t('Hesap ekle', 'Add account')}</button>
          <button class="item danger" onclick={() => { menu = false; onremove(); }}>{t('Bu hesabı sil', 'Remove this account')}</button>
        </div>
      {/if}
    </div>
  </header>

  <main>
    <aside class="glass cats">
      <button class="cat" class:on={catId === ''} onclick={() => (catId = '')}>{t('Tümü', 'All')}</button>
      {#each cats as c}
        <button class="cat" class:on={catId === String(c.category_id)} onclick={() => (catId = String(c.category_id))}>
          {c.category_name}
        </button>
      {/each}
    </aside>

    <section class="list">
      {#if loading}
        <div class="muted pad">{t('Yükleniyor…', 'Loading…')}</div>
      {:else if error}
        <div class="pad err">{error}</div>
      {:else if shown.length === 0}
        <div class="muted pad">{t('Sonuç yok', 'No results')}</div>
      {:else}
        <div class="grid" class:posters={kind !== 'live'}>
          {#each shown.slice(0, limit) as i (i.stream_id ?? i.series_id)}
            <button class="glass row" onclick={() => play(i)}>
              {#if (i.stream_icon || i.cover) && base}
                <img loading="lazy" alt="" src={viaProxy(base, i.stream_icon || i.cover)}
                  onerror={(e) => ((e.currentTarget as HTMLImageElement).style.visibility = 'hidden')} />
              {:else}
                <span class="ph"></span>
              {/if}
              <span class="name">{i.name}</span>
            </button>
          {/each}
        </div>
        <div bind:this={sentinel} style="height:1px"></div>
      {/if}
    </section>
  </main>
</div>

{#if openSeries}
  <SeriesDetail {acc} item={openSeries} onclose={() => (openSeries = null)}
    onplay={(title, url) => (playing = { title, url, kind: 'movie' })} />
{/if}

{#if playing}
  <Player title={playing.title} url={playing.url} kind={playing.kind} onclose={() => (playing = null)} />
{/if}

<style>
  .app { height: 100%; display: flex; flex-direction: column; padding: 14px; gap: 12px; }
  .bar { display: flex; align-items: center; gap: 14px; padding: 8px 12px; position: relative; z-index: 5; }
  .tabs { display: flex; gap: 4px; }
  .tab { padding: 8px 16px; border-radius: 999px; color: var(--muted); font-weight: 700; }
  .tab.on { background: color-mix(in srgb, var(--accent) 45%, transparent); color: var(--text); box-shadow: inset 0 1px 0 rgba(255,255,255,.3); }
    .search { max-width: 420px; flex: 1; }
  .acct { margin-left: auto; position: relative; }
  .menu { position: absolute; right: 0; top: 46px; width: 270px; padding: 12px; display: flex; flex-direction: column; gap: 8px; z-index: 10; background: color-mix(in srgb, var(--solid) 97%, transparent); backdrop-filter: blur(28px) saturate(1.4); -webkit-backdrop-filter: blur(28px) saturate(1.4); }
  .small { font-size: 12px; }
  .dots { display: flex; gap: 10px; }
  .dot { width: 22px; height: 22px; border-radius: 50%; border: 2px solid transparent; }
  .dot.on { border-color: #fff; }
  .chk { display: flex; gap: 8px; align-items: center; font-size: 14px; }
  .chk input { width: auto; }
  hr { border: 0; border-top: 1px solid rgba(255,255,255,.14); width: 100%; margin: 2px 0; }
  .item { text-align: left; padding: 8px 10px; border-radius: 10px; }
  .item:hover { background: rgba(255,255,255,.1); }
  .item.on { color: var(--accent); font-weight: 600; }
  .danger { color: #fca5a5; }
  main { flex: 1; min-height: 0; display: flex; gap: 12px; }
  .cats { width: 230px; padding: 8px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
  .cat { text-align: left; padding: 8px 12px; border-radius: 10px; color: var(--text); opacity: .88; }
  .cat:hover, .cat.on { opacity: 1; }
  .cat:hover { background: rgba(255,255,255,.08); }
  .cat.on { background: color-mix(in srgb, var(--accent) 40%, transparent); color: var(--text); }
  .list { flex: 1; overflow-y: auto; padding-right: 4px; }
  .pad { padding: 24px; }
  .err { color: #fca5a5; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 10px; }
  .grid.posters { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
  .row { display: flex; align-items: center; gap: 12px; padding: 10px 12px; text-align: left; border-radius: 14px; backdrop-filter: none; -webkit-backdrop-filter: none; }
  .row:hover { background: rgba(255,255,255,.14); }
  .row img, .ph { width: 44px; height: 44px; border-radius: 10px; object-fit: contain; background: rgba(255,255,255,.06); flex: none; }
  .posters .row { flex-direction: column; align-items: stretch; text-align: center; }
  .posters .row img, .posters .ph { width: 100%; height: 190px; object-fit: cover; }
  .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
  .posters .name { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; }
</style>
