<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { app, persist } from './store.svelte';
  import { proxyBase, viaProxy, t, type Account, type Kind } from './api';
  import { makeProvider, type Cat, type Item, type Resolved, type Source } from './providers';
  import Player from './Player.svelte';
  import type { PlayMeta } from './subs';
  import SeriesDetail from './SeriesDetail.svelte';
  import Loading from './Loading.svelte';
  import { smooth } from './smooth';
  import { playback } from './session';
  import { LANGS, langPref, setLang } from './i18n';
  import FootballView from './FootballView.svelte';
  import Downloads from './Downloads.svelte';
  import Imdb from './Imdb.svelte';
  import { upd, checkUpdate } from './updater.svelte';
  import { dls, enqueue, activeCount, type DlItem } from './dlstore.svelte';
  import { channelKeywords, findChannelCategory } from './football';

  let { acc, onadd, onremove, onexpired }: { acc: Account; onadd: () => void; onremove: () => void; onexpired: () => void } = $props();

  // Hesap değişince App.svelte bu bileşeni yeniden kurar ({#key}); ilk değer yeterli
  // svelte-ignore state_referenced_locally
  const provider = makeProvider(acc);
  // svelte-ignore state_referenced_locally
  const saved = app.defTab[acc.id] as Kind | undefined;
  let kind = $state<Kind>(saved && provider.tabs.includes(saved) ? saved : provider.tabs[0]);
  let cats = $state<Cat[]>([]);
  let items = $state<Item[]>([]);
  let catId = $state<string>('');
  let query = $state('');
  let limit = $state(120);
  let loading = $state(false);
  let error = $state('');
  let base = $state('');
  let playing = $state<{ title: string; url: string; kind: Kind; local?: boolean; stop?: () => Promise<void> | void; res?: Resolved; meta?: PlayMeta } | null>(null);
  let busy = $state(false);
  let menu = $state(false);
  let showFootball = $state(false);
  let showDownloads = $state(false);
  let toast = $state('');
  let toastT: ReturnType<typeof setTimeout> | undefined;
  const flash = (m: string) => { toast = m; clearTimeout(toastT); toastT = setTimeout(() => (toast = ''), 2500); };
  let dlActive = $derived(dls.items.filter((i) => i.status === 'downloading' || i.status === 'queued').length);
  let openSeries = $state<Item | null>(null);
  let sentinel: HTMLElement | undefined = $state();

  // Aynı sekme için tek istek: hızlı sekme değişiminde yarım kalan yükleme tekrar başlatılmaz
  const pend = new Map<Kind, Promise<{ cats: Cat[]; items: Item[] }>>();
  function fetchKind(k: Kind) {
    let p = pend.get(k);
    if (!p) { p = provider.load(k); pend.set(k, p); p.catch(() => pend.delete(k)); }
    return p;
  }
  let seq = 0;
  const label: Record<Kind, string> = {
    live: t('Canlı TV', 'Live TV'), movie: t('Filmler', 'Movies'), series: t('Diziler', 'Series')
  };
  const themes = [['purple', '#a78bfa'], ['red', '#fb7185'], ['gold', '#fbbf24'], ['dark', '#64748b']];

  async function load(k: Kind, keepCat = false) {
    const prevCat = catId;
    kind = k;
    catId = '';
    query = '';
    limit = 120;
    error = '';
    const my = ++seq;
    cats = []; items = [];   // önceki sekmenin listesi asla görünmesin
    loading = true;
    try {
      const r = await fetchKind(k);
      if (my !== seq) return;   // bu arada başka sekmeye geçildi
      cats = r.cats; items = r.items;
      // Önce (yenilemede) seçili kategori, yoksa o sekme için ayarlanan varsayılan kategori
      const want = (keepCat && prevCat) || app.defCat[`${acc.id}:${k}`] || '';
      catId = want && r.cats.some((c) => c.id === want) ? want : '';
    } catch (e) {
      if (my !== seq) return;
      error = String(e instanceof Error ? e.message : e);
      // Jellyfin anahtarı geçersizse (başka yerden çıkış yapıldı) otomatik yeniden giriş
      if (acc.type === 'jellyfin' && /HTTP 401/.test(error)) onexpired();
    } finally {
      if (my === seq) loading = false;
    }
  }

  /* ---- Sabitlenen kategoriler (en üstte) ---- */
  const pinKey = () => `${acc.id}:${kind}`;
  let pinned = $derived(app.pins[`${acc.id}:${kind}`] ?? []);
  let sortedCats = $derived.by(() => {
    const p = pinned;
    const top = p.map((id) => cats.find((c) => c.id === id)).filter((c): c is Cat => !!c);
    return [...top, ...cats.filter((c) => !p.includes(c.id))];
  });
  function togglePin(id: string) {
    const cur = app.pins[pinKey()] ?? [];
    app.pins[pinKey()] = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    persist();
  }
  function refresh() { pend.delete(kind); void load(kind, true); }
  let defCatId = $derived(app.defCat[`${acc.id}:${kind}`] ?? '');
  function toggleDefCat(id: string) {
    const key = `${acc.id}:${kind}`;
    if (app.defCat[key] === id) delete app.defCat[key]; else app.defCat[key] = id;
    persist();
  }
  /** Maç kartındaki kanala tıklanınca: Canlı TV'de o kanalın kategorisini açar. */
  async function jumpToChannel(ch: string) {
    const kw = channelKeywords(ch);
    if (!kw.length || !provider.tabs.includes('live')) return;
    showFootball = false;
    await load('live');
    const hit = findChannelCategory(cats, kw);
    if (hit) catId = hit.id;
  }
  function setDefault(k: Kind) { app.defTab[acc.id] = k; persist(); }
  function setSort(s: 'az' | 'new') { app.sort = app.sort === s ? '' : s; persist(); }

  let shown = $derived.by(() => {
    const q = query.trim().toLowerCase();
    const f = items.filter((i) => (!catId || i.cats.includes(catId)) && (!q || i.name.toLowerCase().includes(q)));
    if (kind === 'live') return f;   // Canlı TV'de sağlayıcının kendi sırası
    if (app.sort === 'az') return [...f].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    if (app.sort === 'new') return [...f].sort((a, b) => (b.added - a.added) || ((Number(b.id) || 0) - (Number(a.id) || 0)));
    return f;
  });

  /** Kaynağı hazırlar (Jellyfin'de sunucudan oynatma bilgisi alınır) ve oynatıcıyı açar. */
  async function begin(title: string, src: Source, k: Kind, meta?: PlayMeta) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      const r = typeof src === 'string' ? { url: src } : await src();
      closePlayer();
      playing = { title, url: r.url, kind: k, stop: (r as { stop?: () => Promise<void> | void }).stop, res: r as Resolved, meta };
      playback.stop = playing.stop ?? null;
    } catch (e) {
      error = String(e instanceof Error ? e.message : e);
    } finally {
      busy = false;
    }
  }

  /** Oynatıcıyı kapatır; Jellyfin'e "durdu" bildirilir ve dönüştürme sonlandırılır. */
  function closePlayer() {
    try { void playing?.stop?.(); } catch {}
    playing = null;
    playback.stop = null;
  }

  /** Filmi indirme sırasına ekler. */
  async function download(i: Item) {
    const url = provider.dl?.(kind, i);
    if (!url) return;
    flash((await enqueue(i.name, url, i.name)) ? t('İndirmeye eklendi', 'Added to downloads') : t('Zaten indirmelerde', 'Already in downloads'));
  }
  /** Dizi bölümlerini (tek ya da bir sezon) sıraya ekler. */
  async function downloadMany(list: { title: string; url: string; stem: string }[]) {
    let added = 0;
    for (const e of list) if (await enqueue(e.title, e.url, e.stem)) added++;
    flash(added ? t('İndirmeye eklendi', 'Added to downloads') : t('Zaten indirmelerde', 'Already in downloads'));
  }
  /** İndirilmiş dosyayı uygulama içinde oynatır. */
  function playLocal(it: DlItem) {
    if (!it.path) return;
    closePlayer();
    playing = { title: it.title, url: it.path, kind: 'movie', local: true };
  }

  function play(i: Item) {
    if (kind === 'series') { openSeries = i; return; }
    begin(i.name, provider.url(kind, i), kind, { kind, item: i });
  }

  onDestroy(() => { try { void playing?.stop?.(); } catch {} });

  onMount(() => {
    proxyBase().then((b) => (base = b));
    load(kind);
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
</script>

<div class="app">
  <header class="glass bar">
    <div class="tabs">
      {#each provider.tabs as k}
        <button class="tab" class:on={kind === k} onclick={() => load(k)}>{label[k]}</button>
      {/each}
    </div>
    <button class="btn pill refresh dlbtn" title={t('İndirmeler', 'Downloads')} aria-label={t('İndirmeler', 'Downloads')} onclick={() => (showDownloads = true)}>⬇{#if dlActive}<span class="badge">{dlActive}</span>{/if}</button>
    <button class="btn pill refresh" title={t('Maçlar', 'Matches')} aria-label={t('Maçlar', 'Matches')} onclick={() => (showFootball = true)}>🏆</button>
    <button class="btn pill refresh" title={t('Yenile', 'Refresh')} aria-label={t('Yenile', 'Refresh')} disabled={loading} onclick={refresh}>⟳</button>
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
          <div class="muted small">{t('Açılış sekmesi', 'Start tab')}</div>
          <div class="defs">
            {#each provider.tabs as k}
              <button class="chip" class:on={(app.defTab[acc.id] ?? provider.tabs[0]) === k} onclick={() => setDefault(k)}>{label[k]}</button>
            {/each}
          </div>
          <button class="chip updchk" disabled={upd.state === 'checking'} onclick={() => checkUpdate(false)}>
            ⟳ {upd.state === 'checking' ? t('Denetleniyor…', 'Checking…') : t('Güncellemeleri denetle', 'Check for updates')}
          </button>
          {#if upd.state === 'uptodate'}<div class="muted small">{t('En güncel sürümü kullanıyorsun', 'You are on the latest version')}</div>{/if}
          <div class="muted small">{t('Dil', 'Language')}</div>
          <select class="lang" value={langPref()} onchange={(e) => setLang(e.currentTarget.value)}>
            <option value="system">{t('Sistem varsayılanı', 'System default')}</option>
            {#each LANGS as l}<option value={l.code}>{l.native}</option>{/each}
          </select>
          <hr />
          {#each app.accounts as a}
            <button class="item" class:on={a.id === acc.id}
              onclick={() => { app.activeId = a.id; persist(); menu = false; }}>
              {a.name} <span class="muted small">{a.type === 'jellyfin' ? 'Jellyfin' : 'Xtream'}</span>
            </button>
          {/each}
          <button class="item" onclick={() => { menu = false; onadd(); }}>＋ {t('Hesap ekle', 'Add account')}</button>
          <button class="item danger" onclick={() => { menu = false; provider.logout?.().catch(() => {}); onremove(); }}>{t('Bu hesabı sil', 'Remove this account')}</button>
        </div>
      {/if}
    </div>
  </header>

  <main>
    <aside class="glass cats" use:smooth>
      <button class="cat" class:on={catId === ''} onclick={() => (catId = '')}>{t('Tümü', 'All')}</button>
      {#each sortedCats as c (c.id)}
        <div class="catrow" class:on={catId === c.id}>
          <button class="cat" onclick={() => (catId = c.id)}>{c.name}</button>
          <button class="pin def" class:pinned={defCatId === c.id} aria-label={t('Varsayılan kategori', 'Default category')}
            title={defCatId === c.id ? t('Varsayılan kategoriyi kaldır', 'Remove default category') : t('Varsayılan kategori yap', 'Set as default category')}
            onclick={() => toggleDefCat(c.id)}>{defCatId === c.id ? '◉' : '○'}</button>
          <button class="pin" class:pinned={pinned.includes(c.id)} aria-label={t('Sabitle', 'Pin')}
            title={pinned.includes(c.id) ? t('Sabitlemeyi kaldır', 'Unpin') : t('En üste sabitle', 'Pin to top')}
            onclick={() => togglePin(c.id)}>{pinned.includes(c.id) ? '★' : '☆'}</button>
        </div>
      {/each}
    </aside>

    <div class="right">
    {#if kind !== 'live'}
    <div class="tools">
      <button class="chip" class:on={app.sort === 'az'} onclick={() => setSort('az')}>A–Z</button>
      <button class="chip" class:on={app.sort === 'new'} onclick={() => setSort('new')}>{t('Yeni', 'New')}</button>
    </div>
    {/if}
    <section class="list" use:smooth>
      {#if loading}
        <Loading posters={kind !== 'live'} />
      {:else if error}
        <div class="pad err">{error}</div>
      {:else if shown.length === 0}
        <div class="muted pad">{t('Sonuç yok', 'No results')}</div>
      {:else}
        <div class="grid fade-in" class:posters={kind !== 'live'}>
          {#each shown.slice(0, limit) as i (i.id)}
            <div class="glass row" role="button" tabindex="0" onclick={() => play(i)} onkeydown={(e) => e.key === 'Enter' && play(i)}>
              {#if i.image && base}
                <img loading="lazy" alt="" src={viaProxy(base, i.image)}
                  onerror={(e) => ((e.currentTarget as HTMLImageElement).style.visibility = 'hidden')} />
              {:else}
                <span class="ph"></span>
              {/if}
              <span class="name">{i.name}</span>
              {#if kind !== 'live'}
                <span class="imdbpos"><Imdb item={i} {kind} /></span>
                {#if kind === 'movie' && provider.dl}
                  <button class="dlb" title={t('İndir', 'Download')} aria-label={t('İndir', 'Download')} onclick={(e) => { e.stopPropagation(); void download(i); }}>⬇</button>
                {/if}
              {/if}
            </div>
          {/each}
        </div>
        <div bind:this={sentinel} style="height:1px"></div>
      {/if}
    </section>
    </div>
  </main>
</div>

{#if busy}
  <div class="glass busy"><span class="ring"></span> {t('Hazırlanıyor…', 'Preparing…')}</div>
{/if}

{#if showFootball}
  <FootballView onclose={() => (showFootball = false)} onchannel={provider.tabs.includes('live') ? jumpToChannel : null} />
{/if}

{#if showDownloads}
  <Downloads onclose={() => (showDownloads = false)} onplay={(it) => { showDownloads = false; playLocal(it); }} />
{/if}

{#if toast}<div class="glass toast">{toast}</div>{/if}

{#if openSeries}
  <SeriesDetail {provider} item={openSeries} ondl={downloadMany} onclose={() => (openSeries = null)}
    onplay={(title, url, m) => begin(title, url, 'movie', { kind: 'series', item: openSeries!, season: m?.season, ep: m?.ep })} />
{/if}

{#if playing}
  <Player title={playing.title} url={playing.url} kind={playing.kind} local={playing.local} res={playing.res} meta={playing.meta} onclose={closePlayer} />
{/if}

<style>
  .dlbtn { position: relative; }
  .badge { position: absolute; top: -4px; right: -4px; min-width: 18px; height: 18px; padding: 0 4px; border-radius: 999px; background: var(--accent); color: #111; font-size: 11px; font-weight: 800; display: grid; place-items: center; }
  .toast { position: fixed; left: 50%; bottom: 36px; transform: translateX(-50%); z-index: 70; padding: 10px 20px; border-radius: 999px; font-weight: 700; background: color-mix(in srgb, var(--solid) 94%, transparent); }
  .row { position: relative; cursor: pointer; }
  .imdbpos { position: absolute; top: 18px; left: 18px; }
  .dlb { position: absolute; right: 16px; bottom: 56px; width: 32px; height: 32px; border-radius: 50%; background: rgba(0,0,0,.6); font-size: 15px; opacity: 0; transition: opacity .15s; }
  .row:hover .dlb, .dlb:focus-visible { opacity: 1; }
  .dlb:hover { background: var(--accent); color: #111; }
  .busy { position: fixed; left: 50%; bottom: 36px; transform: translateX(-50%); z-index: 60; display: flex; align-items: center; gap: 12px; padding: 12px 22px; border-radius: 999px; font-weight: 700; background: color-mix(in srgb, var(--solid) 92%, transparent); }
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
  .catrow { display: flex; align-items: center; border-radius: 10px; }
  .catrow:hover { background: rgba(255,255,255,.08); }
  .catrow.on { background: color-mix(in srgb, var(--accent) 40%, transparent); }
  .cat { flex: 1; min-width: 0; text-align: left; padding: 8px 4px 8px 12px; color: var(--text); opacity: .88; }
  .catrow:hover .cat, .catrow.on .cat { opacity: 1; }
  .refresh { padding: 8px 14px; font-size: 18px; line-height: 1; }
  .lang { width: 100%; }
  .updchk { align-self: flex-start; }
  .pin.def { padding-right: 2px; }
  .catrow:hover .pin.def, .pin.def.pinned { color: var(--accent); }
  .pin { padding: 4px 8px; color: var(--muted); opacity: 0; font-size: 15px; }
  .catrow:hover .pin, .pin.pinned { opacity: 1; }
  .pin.pinned { color: #fbbf24; }
  .right { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
  .tools { display: flex; gap: 6px; }
  .defs { display: flex; gap: 6px; flex-wrap: wrap; }
  .chip { padding: 5px 14px; border-radius: 999px; font-weight: 700; font-size: 13px; color: var(--text); background: rgba(255,255,255,.08); }
  .chip:hover { background: rgba(255,255,255,.16); }
  .chip.on { background: color-mix(in srgb, var(--accent) 50%, transparent); box-shadow: inset 0 1px 0 rgba(255,255,255,.3); }
  .list { flex: 1; min-height: 0; overflow-y: auto; padding-right: 4px; }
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
