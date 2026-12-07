<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Hls from 'hls.js';
  import mpegts from 'mpegts.js';
  import { proxyBase, viaProxy, t, type Kind } from './api';

  let { title, url, kind, onclose }: { title: string; url: string; kind: Kind; onclose: () => void } = $props();

  type Mode = 'hls' | 'ts';
  let video: HTMLVideoElement | undefined = $state();
  let error = $state('');
  let detail = $state('');
  let buffering = $state(true);
  let mode = $state<Mode>('hls');
  let hls: Hls | null = null;
  let ts: any = null;
  let playingOk = false;
  let tried = new Set<Mode>();
  let startTimer: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setInterval> | undefined;
  let lastTime = -1;
  let stalled = 0;
  let retries = 0;
  let netRetries = 0;
  let mediaRetries = 0;

  /* ---- Ses seviyesi: son ayar hatırlanır ---- */
  function loadVol() {
    if (!video) return;
    try {
      const v = parseFloat(localStorage.getItem('vol') ?? '');
      if (!Number.isNaN(v)) video.volume = Math.min(1, Math.max(0, v));
      video.muted = localStorage.getItem('muted') === '1';
    } catch {}
  }
  function saveVol() {
    if (!video) return;
    try {
      localStorage.setItem('vol', String(video.volume));
      localStorage.setItem('muted', video.muted ? '1' : '0');
    } catch {}
  }

  /* ---- Canlı yayında hangi biçimin çalıştığı hatırlanır (kanal başına) ---- */
  const fmtGet = (): Mode | null => {
    try { return (JSON.parse(localStorage.getItem('livefmt') ?? '{}')[url] as Mode) ?? null; } catch { return null; }
  };
  const fmtSet = (m: Mode) => {
    try {
      const o = JSON.parse(localStorage.getItem('livefmt') ?? '{}');
      o[url] = m;
      const keys = Object.keys(o);
      if (keys.length > 500) delete o[keys[0]];
      localStorage.setItem('livefmt', JSON.stringify(o));
    } catch {}
  };

  function stop() {
    clearTimeout(startTimer);
    hls?.destroy(); hls = null;
    if (ts) { try { ts.destroy(); } catch {} ts = null; }
    if (video) { video.removeAttribute('src'); video.load(); }
  }

  /** Dosya akışı oynamıyorsa nedenini toplar: tarayıcı durumu + sunucunun verdiği yanıt başlıkları. */
  async function diagnose(b: string) {
    if (!video) return;
    const parts: string[] = [];
    const ext = (url.split('?')[0].match(/\.([a-z0-9]{2,4})$/i) || [])[1] || '?';
    parts.push(`.${ext}`);
    parts.push(`rs${video.readyState}/ns${video.networkState}`);
    if (video.error) parts.push(`err${video.error.code}`);
    if (video.readyState >= 1) parts.push(`${video.videoWidth}x${video.videoHeight}`);
    try {
      const ac = new AbortController();
      const to = setTimeout(() => ac.abort(), 6000);
      const r = await fetch(viaProxy(b, url), { headers: { Range: 'bytes=0-1' }, signal: ac.signal });
      clearTimeout(to);
      parts.push(`HTTP ${r.status}`, (r.headers.get('content-type') ?? '?').split(';')[0],
        r.headers.get('content-range') ? 'range✓' : 'range✗');
      r.body?.cancel();
    } catch { parts.push('probe✗'); }
    if (video.readyState >= 1 && video.videoWidth === 0) parts.push('video-codec?');
    detail = parts.join(' ');
  }

  function fail() {
    clearTimeout(startTimer);
    error = t(
      'Bu akış oynatılamadı. Sunucu yanıt vermiyor ya da biçim (codec) bu sistemde desteklenmiyor olabilir.',
      'This stream could not be played. The server may not respond, or the codec is not supported on this system.'
    ) + (detail ? `  [${detail}]` : '');
  }

  /** Canlı yayında bu biçim olmadıysa diğerini dener; ikisi de olmazsa hata gösterir. */
  function failover() {
    clearTimeout(startTimer);
    tried.add(mode);
    const other: Mode = mode === 'hls' ? 'ts' : 'hls';
    if (kind === 'live' && !tried.has(other)) start(other);
    else fail();
  }

  async function start(m: Mode) {
    if (!video) return;
    stop();
    mode = m;
    error = '';
    detail = '';
    buffering = true;
    playingOk = false;
    stalled = 0; lastTime = -1;
    const b = await proxyBase();
    if (kind === 'live') startTimer = setTimeout(() => { if (!playingOk) failover(); }, 15000);
    try {
      const isHls = /\.m3u8(\?|$)/i.test(url);
      if (kind !== 'live' && !isHls) {
        video.src = viaProxy(b, url);
        video.onerror = async () => { await diagnose(b); fail(); };
        // Dosya (film/bölüm) açılmazsa sonsuz dönmesin: 20 sn içinde oynamazsa nedenini göster
        startTimer = setTimeout(async () => { if (!playingOk) { await diagnose(b); fail(); } }, 20000);
        await video.play().catch(() => {});
        return;
      }
      if (kind === 'live' && m === 'ts') {
        const src = url.replace(/\.m3u8(\?.*)?$/i, '.ts');
        if (!mpegts.isSupported()) return failover();
        ts = mpegts.createPlayer(
          { type: 'mpegts', isLive: true, url: viaProxy(b, src) },
          {
            enableWorker: true,
            liveBufferLatencyChasing: true,
            liveBufferLatencyMaxLatency: 6,
            liveBufferLatencyMinRemain: 1,
            autoCleanupSourceBuffer: true,
            autoCleanupMaxBackwardDuration: 30,
            autoCleanupMinBackwardDuration: 15,
            lazyLoad: false
          }
        );
        ts.attachMediaElement(video);
        ts.on(mpegts.Events.ERROR, (type: string, det: string) => { detail = `${type}/${det}`; reconnectOrFail(); });
        ts.load();
        await ts.play();
      } else {
        const src = viaProxy(b, url);
        if (!Hls.isSupported() && video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = src; video.onerror = () => failover();
          await video.play().catch(() => {});
        } else if (Hls.isSupported()) {
          netRetries = 0; mediaRetries = 0;
          hls = new Hls({
            lowLatencyMode: false,
            // Jellyfin dönüştürmeyi başlatana kadar bekleyebilir
            manifestLoadingTimeOut: 60000, levelLoadingTimeOut: 60000, fragLoadingTimeOut: 60000
          });
          hls.on(Hls.Events.ERROR, (_e, d) => {
            if (!d.fatal) return;
            detail = `${d.type}/${d.details}${d.response?.code ? ' ' + d.response.code : ''}`;
            if (d.type === Hls.ErrorTypes.NETWORK_ERROR && netRetries++ < 2) hls?.startLoad();
            else if (d.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries++ < 1) hls?.recoverMediaError();
            else failover();
          });
          hls.loadSource(src);
          hls.attachMedia(video);
          video.play().catch(() => {});
        } else failover();
      }
    } catch { failover(); }
  }

  /** Canlı yayın koptuysa aynı biçimle yeniden bağlanır; tekrar tekrar olursa diğer biçime geçer. */
  function reconnectOrFail() {
    if (kind !== 'live') return fail();
    if (retries++ < 4) start(mode);
    else { retries = 0; failover(); }
  }

  function onPlaying() {
    playingOk = true;
    buffering = false;
    clearTimeout(startTimer);
    error = '';
    if (kind === 'live') fmtSet(mode);
  }

  /** Canlı yayında görüntü ~8 sn ilerlemezse (donma, "videoymuş gibi bitme") yayın yeniden açılır. */
  function tick() {
    if (kind !== 'live' || !video || video.paused || !playingOk) return;
    if (video.currentTime === lastTime) stalled += 2; else { stalled = 0; lastTime = video.currentTime; retries = Math.min(retries, 1); }
    if (stalled >= 8) { stalled = 0; reconnectOrFail(); }
  }

  onMount(() => {
    loadVol();
    const first: Mode = kind === 'live' ? (fmtGet() ?? 'hls') : 'hls';
    start(first);
    watchdog = setInterval(tick, 2000);
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onclose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });
  onDestroy(() => { clearInterval(watchdog); stop(); });
</script>

<div class="back" role="presentation" onkeydown={() => {}} onclick={onclose}>
  <div class="glass box" role="dialog" tabindex="-1" onkeydown={() => {}} onclick={(e) => e.stopPropagation()}>
    <div class="top">
      <span class="title">{title}</span>
      {#if kind === 'live'}
        <button class="btn pill small" class:primary={mode === 'hls'} onclick={() => { tried.clear(); retries = 0; start('hls'); }}>HLS</button>
        <button class="btn pill small" class:primary={mode === 'ts'} onclick={() => { tried.clear(); retries = 0; start('ts'); }}>TS</button>
      {/if}
      <button class="btn pill small" onclick={onclose}>✕</button>
    </div>
    <div class="stage">
      <!-- svelte-ignore a11y_media_has_caption -->
      <video bind:this={video} controls={!buffering || !!error} autoplay playsinline onplaying={onPlaying} onwaiting={() => (buffering = true)} onseeking={() => (buffering = true)} onseeked={() => (buffering = false)} oncanplay={() => (buffering = false)} onvolumechange={saveVol}
        onended={() => kind === 'live' && reconnectOrFail()}></video>
      {#if buffering && !error}<div class="buf"><span class="ring big"></span></div>{/if}
      {#if error}<div class="err glass">{error}</div>{/if}
    </div>
  </div>
</div>

<style>
  .back { position: fixed; inset: 0; background: rgba(0,0,0,.55); display: flex; align-items: center; justify-content: center; padding: 24px; z-index: 50; }
  .box { width: min(1100px, 100%); max-height: calc(100dvh - 48px); padding: 12px; display: flex; flex-direction: column; gap: 10px;
    background: color-mix(in srgb, var(--solid) 94%, transparent); }
  .top { display: flex; align-items: center; gap: 8px; }
  .title { flex: 1; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .small { padding: 6px 14px; }
  .stage { position: relative; background: #000; border-radius: 12px; overflow: hidden; aspect-ratio: 16 / 9; width: 100%; max-height: calc(100dvh - 130px); min-height: 0; }
  video { width: 100%; height: 100%; display: block; background: #000; object-fit: contain; }
  .buf { position: absolute; inset: 0; display: grid; place-items: center; pointer-events: none; }
  .big { width: 46px; height: 46px; border-width: 4px; }
  .err { position: absolute; left: 12px; right: 12px; bottom: 56px; padding: 12px 14px; font-size: 14px; }
</style>
