<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Hls from 'hls.js';
  import mpegts from 'mpegts.js';
  import { proxyBase, viaProxy, fileUrl, t, type Kind } from './api';

  let { title, url, kind, local = false, onclose }: { title: string; url: string; kind: Kind; local?: boolean; onclose: () => void } = $props();

  type Mode = 'hls' | 'ts';
  let video: HTMLVideoElement | undefined = $state();
  let error = $state('');
  let detail = $state('');
  let buffering = $state(true);
  let mode = $state<Mode>('hls');
  let hls: Hls | null = null;
  let ts: any = null;
  let playingOk = false;
  let startTimer: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setInterval> | undefined;
  let lastTime = -1;
  let stalledMs = 0;
  /** Canlı yayında ardışık başarısız deneme sayısı ve (aynı biçimde) art arda hata */
  let fails = 0;
  let modeFails = 0;
  let healthyMs = 0;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let status = $state('');
  let lastTick = Date.now();
  let pausedAt = 0;
  let worker: Worker | null = null;
  let codecTimer: ReturnType<typeof setTimeout> | undefined;
  let codecWarn = $state(false);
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
      const r = await fetch(local ? fileUrl(b, url) : viaProxy(b, url), { headers: { Range: 'bytes=0-1' }, signal: ac.signal });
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

  /** Canlı yayında vazgeçilmez: hata/donma olunca yeniden bağlanır (önce hızlı, sonra 10 sn aralıkla, uzun kopmada 30 sn). */
  function failover() {
    if (kind === 'live') scheduleRestart(detail);
    else fail();
  }

  function scheduleRestart(reason: string) {
    if (kind !== 'live' || restartTimer) return;
    clearTimeout(startTimer);
    if (reason) detail = reason;
    const delay = fails === 0 ? 1500 : fails < 12 ? 10000 : 30000;
    fails++;
    modeFails++;
    buffering = true;
    error = '';
    status = t('Yeniden bağlanılıyor…', 'Reconnecting…') + ` (${fails})`;
    restartTimer = setTimeout(() => {
      restartTimer = undefined;
      if (modeFails > 2) { mode = mode === 'hls' ? 'ts' : 'hls'; modeFails = 1; }   // 2 denemede olmadıysa diğer biçim
      void start(mode);
    }, delay);
  }

  /** Kullanıcı HLS/TS düğmesine bastı. */
  function manual(m: Mode) {
    clearTimeout(restartTimer); restartTimer = undefined;
    fails = 0; modeFails = 0; status = '';
    void start(m);
  }

  async function start(m: Mode) {
    if (!video) return;
    stop();
    codecWarn = false;
    mode = m;
    error = '';
    if (kind !== 'live') detail = '';
    buffering = true;
    playingOk = false;
    stalledMs = 0; healthyMs = 0; lastTime = -1; lastTick = Date.now();
    const b = await proxyBase();
    if (kind === 'live') startTimer = setTimeout(() => { if (!playingOk) scheduleRestart('start-timeout'); }, 15000);
    try {
      const isHls = !local && /\.m3u8(\?|$)/i.test(url);
      if (kind !== 'live' && !isHls) {
        video.src = local ? fileUrl(b, url) : viaProxy(b, url);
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
        ts.on(mpegts.Events.LOADING_COMPLETE, () => scheduleRestart('ended'));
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
            backBufferLength: 30,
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

  function reconnectOrFail() {
    if (kind !== 'live') return fail();
    scheduleRestart(detail);
  }

  /** Film/bölümde ses var ama görüntü çözülemiyorsa (ör. HEVC codec'i yüklü değil) kullanıcıyı bilgilendirir. */
  function checkFrames() {
    if (kind === 'live' || !video || video.paused) return;
    const q = video.getVideoPlaybackQuality?.();
    const noPicture = video.videoWidth === 0 || (q ? q.totalVideoFrames === 0 : false);
    codecWarn = noPicture && video.currentTime > 1;
  }

  function onPlaying() {
    clearTimeout(codecTimer);
    if (kind !== 'live') codecTimer = setTimeout(checkFrames, 4000);
    playingOk = true;
    buffering = false;
    clearTimeout(startTimer);
    error = '';
    status = '';
  }

  /** Her ~2 sn: canlı yayında görüntü 10 sn ilerlemediyse (donma, kick, kopma, uyku sonrası) yayını yeniler. */
  function tick() {
    const now = Date.now();
    const dt = Math.min(now - lastTick, 10 * 60 * 1000);
    lastTick = now;
    if (kind !== 'live' || !video || restartTimer) return;
    if (video.paused) { stalledMs = 0; return; }       // kullanıcı duraklattı
    if (!playingOk) return;                             // başlangıç zaman aşımı ayrıca izleniyor
    if (video.currentTime === lastTime) {
      stalledMs += dt;
      healthyMs = 0;
    } else {
      stalledMs = 0; lastTime = video.currentTime;
      healthyMs += dt;
      if (healthyMs >= 20000 && fails > 0) { fails = 0; modeFails = 0; }   // 20 sn kesintisiz aktı: sayaçlar sıfırlanır
      if (healthyMs >= 20000) fmtSet(mode);
    }
    if (stalledMs >= 10000) { stalledMs = 0; scheduleRestart('stall'); }
  }

  /** Uzun duraklatmadan sonra devam: yayın eskimiştir, canlıya döner. */
  function onPlay() {
    if (kind === 'live' && pausedAt && Date.now() - pausedAt > 15000 && !restartTimer) { pausedAt = 0; void start(mode); }
    pausedAt = 0;
  }

  onMount(() => {
    loadVol();
    const first: Mode = kind === 'live' ? (fmtGet() ?? 'hls') : 'hls';
    start(first);
    // Pencere arka plandayken sayfa zamanlayıcıları kısıldığı için sayaç bir Worker'da çalışır
    try {
      const url = URL.createObjectURL(new Blob(['setInterval(()=>postMessage(0),2000)'], { type: 'text/javascript' }));
      worker = new Worker(url);
      worker.onmessage = tick;
    } catch { watchdog = setInterval(tick, 2000); }
    const wake = () => { if (document.visibilityState === 'visible') tick(); };
    const online = () => { if (kind === 'live' && !restartTimer && !playingOk) { fails = 0; void start(mode); } else if (kind === 'live') stalledMs = Math.max(stalledMs, 6000); };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', online);
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !document.fullscreenElement && onclose();
    window.addEventListener('keydown', k);
    return () => {
      window.removeEventListener('keydown', k);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', online);
    };
  });
  // Tam ekran: <video> yerine kapsayıcı (stage) tam ekran yapılır; 4K'da donanım video katmanı
  // sistem imlecinin üstüne çıktığı için imleci kendimiz (yazılım imleci) çiziyoruz.
  let stage = $state<HTMLDivElement>();
  let isFs = $state(false);
  let cx = $state(-100), cy = $state(-100);
  function toggleFs() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stage?.requestFullscreen?.().catch(() => {});
  }
  $effect(() => {
    const f = () => { isFs = !!document.fullscreenElement; };
    document.addEventListener('fullscreenchange', f);
    return () => { document.removeEventListener('fullscreenchange', f); if (document.fullscreenElement) void document.exitFullscreen(); };
  });
  onDestroy(() => { clearInterval(watchdog); clearTimeout(restartTimer); clearTimeout(codecTimer); worker?.terminate(); stop(); });
</script>

<div class="back" role="presentation" onkeydown={() => {}} onclick={onclose}>
  <div class="glass box" role="dialog" tabindex="-1" onkeydown={() => {}} onclick={(e) => e.stopPropagation()}>
    <div class="top">
      <span class="title">{title}</span>
      {#if kind === 'live'}
        <button class="btn pill small" class:primary={mode === 'hls'} onclick={() => manual('hls')}>HLS</button>
        <button class="btn pill small" class:primary={mode === 'ts'} onclick={() => manual('ts')}>TS</button>
      {/if}
      <button class="btn pill small" onclick={toggleFs}>⛶</button>
      <button class="btn pill small" onclick={onclose}>✕</button>
    </div>
    <div class="stage" class:fs={isFs} bind:this={stage} role="presentation" onmousemove={(e) => { if (isFs) { cx = e.clientX; cy = e.clientY; } }} ondblclick={toggleFs}>
      <!-- svelte-ignore a11y_media_has_caption -->
      <video bind:this={video} controlslist="nofullscreen" disablepictureinpicture controls={!buffering || !!error} autoplay playsinline onplaying={onPlaying} onwaiting={() => (buffering = true)} onseeking={() => (buffering = true)} onseeked={() => (buffering = false)} oncanplay={() => (buffering = false)} onvolumechange={saveVol} onpause={() => (pausedAt = Date.now())} onplay={onPlay}
        onerror={() => { if (kind === 'live' && video?.currentSrc) scheduleRestart('media-error'); }}
        onended={() => kind === 'live' && reconnectOrFail()}></video>
      {#if buffering && !error}<div class="buf"><span class="ring big"></span></div>{/if}
      {#if codecWarn}<div class="warn glass">{t('Video codec\'i (muhtemelen HEVC/H.265) bu sistemde desteklenmiyor, bu yüzden yalnızca ses çalıyor. Windows\'ta Microsoft Store\'dan "HEVC Video Uzantıları"nı yükleyip uygulamayı yeniden başlat.', 'The video codec (likely HEVC/H.265) is not supported on this system, so only audio plays. On Windows, install "HEVC Video Extensions" from the Microsoft Store and restart the app.')}</div>{/if}
      {#if status}<div class="rec glass">{status}{detail ? ` [${detail}]` : ''}</div>{/if}
      {#if error}<div class="err glass">{error}</div>{/if}
      {#if isFs}<svg class="cur" style="transform: translate({cx}px, {cy}px)" width="22" height="22" viewBox="0 0 22 22"><path d="M2 1 L2 17 L6.5 13 L9.5 20 L12.5 18.7 L9.6 12 L15.5 12 Z" fill="#fff" stroke="#000" stroke-width="1.4" stroke-linejoin="round"/></svg>{/if}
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
  .stage.fs { max-height: none; aspect-ratio: auto; border-radius: 0; width: 100vw; height: 100vh; cursor: none; }
  .stage.fs :global(video) { cursor: none; }
  .cur { position: fixed; left: 0; top: 0; pointer-events: none; z-index: 2147483647; will-change: transform; }
  video { width: 100%; height: 100%; display: block; background: #000; object-fit: contain; }
  .buf { position: absolute; inset: 0; display: grid; place-items: center; pointer-events: none; }
  .big { width: 46px; height: 46px; border-width: 4px; }
  .rec { position: absolute; left: 50%; top: 12px; transform: translateX(-50%); padding: 6px 14px; border-radius: 999px; font-size: 13px; font-weight: 700; max-width: calc(100% - 24px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; pointer-events: none; }
  .warn { position: absolute; left: 12px; right: 12px; top: 12px; padding: 10px 14px; font-size: 14px; font-weight: 600; background: color-mix(in srgb, var(--solid) 92%, transparent); }
  .err { position: absolute; left: 12px; right: 12px; bottom: 56px; padding: 12px 14px; font-size: 14px; }
</style>
