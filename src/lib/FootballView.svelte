<script lang="ts">
  import { onMount } from 'svelte';
  import { proxyBase, viaProxy, t } from './api';
  import { langCode } from './i18n';
  import * as fb from './football';
  import type { Match } from './football';

  let { onclose, onchannel }: { onclose: () => void; onchannel: ((ch: string) => void) | null } = $props();

  let cfg = $state({ league: fb.settings.league, clubs: [...fb.settings.clubs], sports: [...fb.settings.sports] });
  let country = $state(fb.settings.country);
  let region = $state(fb.settings.region);
  let offset = $state(0);
  let matches = $state<Match[]>([]);
  let other = $state<Match[]>([]);
  let loading = $state(true);
  let otherLoading = $state(false);
  let error = $state('');
  let settingsOpen = $state(false);
  let base = $state('');
  let custom = $state('');
  let scroller: HTMLElement | undefined = $state();
  let seq = 0;

  let mainName = $derived(fb.leagues.find((l) => l.slug === cfg.league)?.name ?? 'League');
  let mainMatches = $derived(matches.filter((m) => m.isMain));
  let selMatches = $derived(matches.filter((m) => !m.isMain));
  let otherGroups = $derived.by(() => {
    const g = new Map<string, Match[]>();
    for (const m of other) { if (!g.has(m.leagueName)) g.set(m.leagueName, []); g.get(m.leagueName)!.push(m); }
    return [...g.entries()];
  });
  let elNote = $derived(
    cfg.sports.includes('euroleague') && fb.elStatus && !other.some((m) => m.leagueName === 'EuroLeague') && !fb.elStatus.endsWith('games loaded')
      ? 'EuroLeague: ' + fb.elStatus : ''
  );

  async function loadDay(off: number) {
    offset = off;
    const my = ++seq;
    loading = true; error = ''; matches = []; other = []; otherLoading = true;
    fb.fetchOther(off, cfg.sports, country)
      .then((l) => { if (my === seq) other = l; })
      .catch(() => {})
      .finally(() => { if (my === seq) otherLoading = false; });
    try {
      const l = await fb.fetchDay(off, cfg.league, cfg.clubs, country);
      if (my === seq) matches = l;
    } catch (e) {
      if (my === seq) error = String(e instanceof Error ? e.message : e);
    } finally {
      if (my === seq) loading = false;
    }
    scroller?.scrollTo({ top: 0 });
  }

  function dayLabel(o: number) {
    return o === 0 ? t('Bugün', 'Today') : o === 1 ? t('Yarın', 'Tomorrow') : o === -1 ? t('Dün', 'Yesterday') : '';
  }
  function dateText(o: number) {
    const d = new Date(); d.setDate(d.getDate() + o);
    try { return d.toLocaleDateString(langCode(), { day: 'numeric', month: 'long', weekday: 'long' }); } catch { return d.toDateString(); }
  }
  const timeText = (ms: number) => (ms > 0 ? new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }) : '--:--');
  const regionName = () => { try { return new Intl.DisplayNames([langCode()], { type: 'region' }).of(country) ?? country; } catch { return country || '?'; } };
  const won = (m: Match, side: 'h' | 'a') => {
    if (m.state !== 'post') return false;
    const h = Number(m.homeScore) || 0, a = Number(m.awayScore) || 0;
    return side === 'h' ? h > a : a > h;
  };

  function setRegion(r: string) {
    region = r;
    fb.settings.region = r;
    country = r === 'auto' ? fb.detectCountry() : r;
    fb.settings.country = country;
    cfg.league = fb.defaultLeague(country);   // bölgeye uygun ana lig
  }
  const rname = (c: string) => { try { return new Intl.DisplayNames([langCode()], { type: 'region' }).of(c) ?? c; } catch { return c; } };
  function persistCfg() { fb.settings.league = cfg.league; fb.settings.clubs = [...cfg.clubs]; fb.settings.sports = [...cfg.sports]; fb.saveSettings(); }
  function toggle(list: string[], v: string) { return list.includes(v) ? list.filter((x) => x !== v) : [...list, v]; }
  function addClub() { const c = custom.trim(); if (c && !cfg.clubs.includes(c)) cfg.clubs = [...cfg.clubs, c]; custom = ''; }
  function resetCfg() { cfg.league = fb.defaultLeague(country); cfg.clubs = [...fb.defaultClubs]; cfg.sports = [...fb.defaultSports]; }
  function closeSettings() { persistCfg(); settingsOpen = false; void loadDay(offset); }

  onMount(() => {
    proxyBase().then((b) => (base = b));
    void loadDay(0);
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') (settingsOpen ? closeSettings() : onclose()); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });
</script>

{#snippet logo(src?: string)}
  {#if src && base}<img class="lg" alt="" loading="lazy" src={viaProxy(base, src)} onerror={(e) => ((e.currentTarget as HTMLImageElement).style.visibility = 'hidden')} />{:else}<span class="lg"></span>{/if}
{/snippet}

{#snippet card(m: Match)}
  <div class="glass mc">
    <div class="mr">
      <div class="when">
        {#if m.state === 'in'}
          <b class="live">{t('CANLI', 'LIVE')}</b>{#if m.clock}<span class="sm">{m.clock}</span>{/if}
        {:else if m.state === 'post'}
          <b class="ft">{t('Bitti', 'FT')}</b>
        {:else}
          <b class="tm">{timeText(m.timeMs)}</b>
        {/if}
      </div>
      <div class="sep"></div>
      <div class="teams">
        <div class="tl" class:w={won(m, 'h')}>{@render logo(m.homeLogo)}<span class="nm">{m.home}</span>{#if m.homeScore != null}<span class="sc">{m.homeScore}</span>{/if}</div>
        {#if m.away}<div class="tl" class:w={won(m, 'a')}>{@render logo(m.awayLogo)}<span class="nm">{m.away}</span>{#if m.awayScore != null}<span class="sc">{m.awayScore}</span>{/if}</div>{/if}
      </div>
    </div>
    <div class="mf">
      <span class="lgname">{m.leagueName}</span>
      {#each m.channels as ch}
        <button class="ch" disabled={!onchannel} onclick={() => onchannel?.(ch)}>📺 {ch}</button>
      {/each}
    </div>
  </div>
{/snippet}

<div class="fb" role="presentation">
  <header class="glass top">
    <button class="btn pill" onclick={onclose}>← {t('Geri', 'Back')}</button>
    <button class="title pill" onclick={() => { if (offset !== 0) void loadDay(0); else scroller?.scrollTo({ top: 0, behavior: 'smooth' }); }}>🏆 {t('Günün maçları', "Today's matches")}</button>
    <button class="btn pill" title={t('Maç ayarları', 'Match settings')} aria-label={t('Maç ayarları', 'Match settings')} onclick={() => (settingsOpen = true)}>⚙</button>
    <button class="btn pill" title={t('Yenile', 'Refresh')} aria-label={t('Yenile', 'Refresh')} onclick={() => loadDay(offset)}>⟳</button>
  </header>
  <div class="glass day">
    <button class="nav" aria-label={t('Önceki gün', 'Previous day')} onclick={() => loadDay(offset - 1)}>‹</button>
    <button class="mid" onclick={() => offset !== 0 && loadDay(0)}>
      {#if dayLabel(offset)}<b>{dayLabel(offset)}</b>{/if}
      <span class:sm={!!dayLabel(offset)}>{dateText(offset)}</span>
    </button>
    <button class="nav" aria-label={t('Sonraki gün', 'Next day')} onclick={() => loadDay(offset + 1)}>›</button>
  </div>

  <div class="scroll" bind:this={scroller}>
    {#if loading && matches.length === 0 && other.length === 0}
      <div class="center"><span class="ring big"></span></div>
    {:else if error && other.length === 0 && matches.length === 0}
      <div class="center col"><p class="err">{error}</p><button class="btn pill primary" onclick={() => loadDay(offset)}>{t('Tekrar dene', 'Retry')}</button></div>
    {:else if matches.length === 0 && other.length === 0 && !otherLoading}
      <div class="center">{t('Bu gün için gösterilecek maç yok.', 'No matches to show for this day.')}</div>
    {:else}
      <div class="list">
        {#if mainMatches.length}<h3>{mainName}</h3>{#each mainMatches as m (m.id)}{@render card(m)}{/each}{/if}
        {#if selMatches.length}<h3>{t('Seçili takımlar', 'Selected teams')}</h3>{#each selMatches as m (m.id)}{@render card(m)}{/each}{/if}
        {#if other.length || otherLoading}<h3>{t('Diğer sporlar', 'Other sports')}</h3>{/if}
        {#if other.length === 0 && otherLoading}<div class="center sm2"><span class="ring"></span></div>{/if}
        {#if elNote}<div class="sm muted">{elNote}</div>{/if}
        {#each otherGroups as [league, list] (league)}
          <h4>{league}</h4>
          {#each list as m (m.id)}{@render card(m)}{/each}
        {/each}
      </div>
    {/if}
  </div>
</div>

{#if settingsOpen}
  <div class="modal" role="presentation" onclick={closeSettings}>
    <div class="glass dlg" role="dialog" tabindex="-1" onclick={(e) => e.stopPropagation()} onkeydown={() => {}}>
      <h2>{t('Maç ayarları', 'Match settings')}</h2>
      <div class="body">
        <div class="muted sm">{t('Bölge: {0}', 'Region: {0}', regionName())}</div>
        <select value={region} onchange={(e) => setRegion(e.currentTarget.value)}>
          <option value="auto">{t('Sistem varsayılanı', 'System default')}</option>
          {#each fb.regions as r}<option value={r}>{rname(r)}</option>{/each}
        </select>
        <h5>{t('Ana lig', 'Main league')}</h5>
        {#each fb.leagues as l}
          <label class="rd"><input type="radio" name="lg" checked={cfg.league === l.slug} onchange={() => (cfg.league = l.slug)} /> {l.name}</label>
        {/each}
        <h5>{t('Kulüpler', 'Clubs')}</h5>
        <div class="chips">
          {#each fb.presetClubs as c}
            <button class="chip" class:on={cfg.clubs.includes(c.label)} onclick={() => (cfg.clubs = toggle(cfg.clubs, c.label))}>{c.label}</button>
          {/each}
          {#each cfg.clubs.filter((x) => !fb.presetClubs.some((p) => p.label === x)) as c}
            <button class="chip on" onclick={() => (cfg.clubs = toggle(cfg.clubs, c))}>{c} ✕</button>
          {/each}
        </div>
        <form class="add" onsubmit={(e) => { e.preventDefault(); addClub(); }}>
          <input placeholder={t('Kulüp ekle', 'Add a club')} bind:value={custom} />
          <button class="btn pill" type="submit" disabled={!custom.trim()}>{t('Ekle', 'Add')}</button>
        </form>
        <h5>{t('Sporlar', 'Sports')}</h5>
        <div class="chips">
          {#each fb.sports as s}
            <button class="chip" class:on={cfg.sports.includes(s.key)} onclick={() => (cfg.sports = toggle(cfg.sports, s.key))}>{s.name}</button>
          {/each}
        </div>
        <button class="btn pill reset" onclick={resetCfg}>{t('Varsayılana dön', 'Reset to default')}</button>
      </div>
      <button class="btn pill primary" onclick={closeSettings}>{t('Tamam', 'OK')}</button>
    </div>
  </div>
{/if}

<style>
  .fb { position: fixed; inset: 0; z-index: 40; display: flex; flex-direction: column; gap: 10px; padding: 14px;
    background: radial-gradient(60vmax 60vmax at 12% 8%, var(--orb1), transparent 60%), radial-gradient(50vmax 50vmax at 90% 92%, var(--orb2), transparent 60%), linear-gradient(160deg, var(--bg1), var(--bg2)); }
  .top { display: flex; gap: 8px; align-items: center; padding: 8px 12px; }
  .title { flex: 1; text-align: left; padding: 10px 16px; font-weight: 700; background: rgba(255,255,255,.08); }
  .day { display: flex; align-items: center; padding: 6px; border-radius: 999px; }
  .nav { width: 44px; height: 40px; border-radius: 50%; font-size: 24px; line-height: 1; }
  .nav:hover { background: rgba(255,255,255,.12); }
  .mid { flex: 1; display: flex; flex-direction: column; align-items: center; border-radius: 999px; padding: 2px 8px; }
  .sm { font-size: 12px; opacity: .85; }
  .scroll { flex: 1; min-height: 0; overflow-y: auto; }
  .list { display: flex; flex-direction: column; gap: 10px; max-width: 760px; margin: 0 auto; padding-bottom: 24px; }
  h3 { margin: 8px 4px 0; font-size: 18px; }
  h4 { margin: 4px 4px 0; font-size: 14px; color: var(--accent); }
  .center { height: 100%; display: grid; place-items: center; padding: 32px; text-align: center; }
  .center.col { display: flex; flex-direction: column; gap: 12px; align-items: center; justify-content: center; }
  .sm2 { height: auto; padding: 12px; }
  .big { width: 46px; height: 46px; border-width: 4px; }
  .err { color: #fca5a5; }
  .mc { padding: 14px; border-radius: 22px; }
  .mr { display: flex; align-items: center; gap: 12px; }
  .when { min-width: 58px; display: flex; flex-direction: column; align-items: center; white-space: nowrap; }
  .tm { font-size: 17px; } .live { color: #ff4d5e; } .ft { opacity: .8; }
  .sep { width: 1px; height: 44px; background: rgba(255,255,255,.14); }
  .teams { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
  .tl { display: flex; align-items: center; gap: 10px; }
  .tl.w .nm, .tl.w .sc { font-weight: 800; }
  .nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sc { font-weight: 700; font-size: 17px; }
  .lg { width: 24px; height: 24px; object-fit: contain; flex: none; }
  .mf { display: flex; align-items: center; gap: 6px; margin-top: 10px; }
  .lgname { flex: 1; font-size: 12px; opacity: .85; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ch { padding: 4px 10px; border-radius: 999px; font-size: 13px; font-weight: 700; background: color-mix(in srgb, var(--accent) 28%, transparent); }
  .ch:disabled { opacity: .7; cursor: default; }
  .modal { position: fixed; inset: 0; z-index: 60; background: rgba(0,0,0,.55); display: grid; place-items: center; padding: 20px; }
  .dlg { width: min(560px, 100%); max-height: calc(100dvh - 40px); display: flex; flex-direction: column; gap: 10px; padding: 18px; background: color-mix(in srgb, var(--solid) 96%, transparent); }
  .dlg h2 { margin: 0; font-size: 20px; }
  .body { overflow-y: auto; display: flex; flex-direction: column; gap: 6px; padding-right: 4px; }
  h5 { margin: 10px 0 2px; font-size: 14px; }
  .rd { display: flex; gap: 8px; align-items: center; padding: 4px 2px; }
  .rd input { width: auto; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .chip { padding: 5px 12px; border-radius: 999px; font-size: 13px; font-weight: 700; background: rgba(255,255,255,.08); }
  .chip.on { background: color-mix(in srgb, var(--accent) 50%, transparent); }
  .add { display: flex; gap: 8px; margin-top: 6px; }
  .reset { align-self: flex-start; margin-top: 8px; }
</style>
