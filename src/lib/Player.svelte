<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Hls from 'hls.js';
  import mpegts from 'mpegts.js';
  import Slider from './Slider.svelte';
  import { getCurrentWindow, currentMonitor, PhysicalPosition, PhysicalSize } from '@tauri-apps/api/window';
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
    const k = (e: KeyboardEvent) => e.key === 'Escape' && (isFs ? void exitFs() : onclose());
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
  let paused = $state(false), curT = $state(0), durT = $state(0), vol = $state(1), muted = $state(false), ui = $state(true);
  let uiTimer: ReturnType<typeof setTimeout> | undefined;
  function poke() {
    ui = true; clearTimeout(uiTimer);
    uiTimer = setTimeout(() => { if (!paused) ui = false; }, 2800);
  }
  function fmtT(x: number) {
    if (!Number.isFinite(x) || x < 0) return '0:00';
    const h = Math.floor(x / 3600), m = Math.floor((x % 3600) / 60), sec = Math.floor(x % 60);
    return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(sec).padStart(2, '0');
  }
  function togglePlay() { if (!video) return; if (video.paused) void video.play().catch(() => {}); else video.pause(); }
  $effect(() => {
    const v = video; if (!v) return;
    const sync = () => { paused = v.paused; curT = v.currentTime; durT = v.duration; vol = v.volume; muted = v.muted; };
    const evs = ['timeupdate', 'durationchange', 'play', 'pause', 'volumechange', 'loadedmetadata'];
    evs.forEach((e) => v.addEventListener(e, sync)); sync();
    return () => evs.forEach((e) => v.removeEventListener(e, sync));
  });
  onDestroy(() => { clearTimeout(uiTimer); if (isFs) void exitFs(); });
  let isFs = $state(false);
  /* Tam ekran: sistem imlecini bozmamak için tarayıcının tam ekranı yerine pencereyi kendimiz büyütüyoruz.
     Windows'ta pencere ekrandan 1 piksel kısa tutulur; böylece DWM "doğrudan çevirme/video katmanı" yoluna girmez
     ve normal Windows imleci takılmadan çalışır. Diğer sistemlerde standart pencere tam ekranı kullanılır. */
  const isWin = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
  let prevWin: { x: number; y: number; w: number; h: number; max: boolean } | null = null;
  async function enterFs() {
    try {
      const w = getCurrentWindow();
      if (isWin) {
        const mon = await currentMonitor();
        if (!mon) { await w.setFullscreen(true); isFs = true; return; }
        const max = await w.isMaximized();
        const pos = await w.outerPosition(), size = await w.outerSize();
        prevWin = { x: pos.x, y: pos.y, w: size.width, h: size.height, max };
        if (max) await w.unmaximize();
        await w.setDecorations(false);
        await w.setAlwaysOnTop(true);
        await w.setPosition(new PhysicalPosition(mon.position.x, mon.position.y));
        await w.setSize(new PhysicalSize(mon.size.width, mon.size.height - 1));
      } else {
        await w.setFullscreen(true);
      }
      isFs = true; poke();
    } catch { isFs = false; }
  }
  async function exitFs() {
    isFs = false;
    try {
      const w = getCurrentWindow();
      if (isWin && prevWin) {
        const p = prevWin; prevWin = null;
        await w.setAlwaysOnTop(false);
        await w.setDecorations(true);
        await w.setSize(new PhysicalSize(p.w, p.h));
        await w.setPosition(new PhysicalPosition(p.x, p.y));
        if (p.max) await w.maximize();
      } else {
        await w.setFullscreen(false);
      }
    } catch {}
  }
  function toggleFs() { if (isFs) void exitFs(); else void enterFs(); }
  onDestroy(() => { clearInterval(watchdog); clearTimeout(restartTimer); clearTimeout(codecTimer); worker?.terminate(); stop(); });
</script>

<div class="back" class:fsb={isFs} role="presentation" onkeydown={() => {}} onclick={onclose}>
  <div class="glass box" class:fsb={isFs} role="dialog" tabindex="-1" onkeydown={() => {}} onclick={(e) => e.stopPropagation()}>
    <div class="top" class:gone={isFs}>
      <span class="title">{title}</span>
      {#if kind === 'live'}
        <button class="btn pill small" class:primary={mode === 'hls'} onclick={() => manual('hls')}>HLS</button>
        <button class="btn pill small" class:primary={mode === 'ts'} onclick={() => manual('ts')}>TS</button>
      {/if}
      <button class="btn pill small" onclick={toggleFs}>⛶</button>
      <button class="btn pill small" onclick={onclose}>✕</button>
    </div>
    <div class="stage" class:fs={isFs} class:idle={isFs && !ui} bind:this={stage} role="presentation" onmousemove={poke} ondblclick={toggleFs}>
      <!-- svelte-ignore a11y_media_has_caption -->
      <video bind:this={video} onclick={togglePlay} autoplay playsinline onplaying={onPlaying} onwaiting={() => (buffering = true)} onseeking={() => (buffering = true)} onseeked={() => (buffering = false)} oncanplay={() => (buffering = false)} onvolumechange={saveVol} onpause={() => (pausedAt = Date.now())} onplay={onPlay}
        onerror={() => { if (kind === 'live' && video?.currentSrc) scheduleRestart('media-error'); }}
        onended={() => kind === 'live' && reconnectOrFail()}></video>
      {#if buffering && !error}<div class="buf"><span class="ring big"></span></div>{/if}
      {#if codecWarn}<div class="warn glass">{t('Video codec\'i (muhtemelen HEVC/H.265) bu sistemde desteklenmiyor, bu yüzden yalnızca ses çalıyor. Windows\'ta Microsoft Store\'dan "HEVC Video Uzantıları"nı yükleyip uygulamayı yeniden başlat.', 'The video codec (likely HEVC/H.265) is not supported on this system, so only audio plays. On Windows, install "HEVC Video Extensions" from the Microsoft Store and restart the app.')}</div>{/if}
      {#if status}<div class="rec glass">{status}{detail ? ` [${detail}]` : ''}</div>{/if}
      {#if error}<div class="err glass">{error}</div>{/if}
      <div class="bar" class:hide={!ui && !paused} role="presentation" onclick={(e) => e.stopPropagation()} ondblclick={(e) => e.stopPropagation()}>
        <button class="cb" onclick={togglePlay}>{paused ? '▶' : '❚❚'}</button>
        {#if kind === 'live'}
          <span class="live">● LIVE</span><span class="sp"></span>
        {:else}
          <span class="tm">{fmtT(curT)}</span>
          <Slider label="seek" value={durT > 0 && Number.isFinite(durT) ? curT / durT : 0} onchange={(f) => { if (video && durT > 0 && Number.isFinite(durT)) video.currentTime = f * durT; }} />
          <span class="tm">{fmtT(durT)}</span>
        {/if}
        <button class="cb" onclick={() => { if (video) video.muted = !video.muted; }}>{muted || vol === 0 ? '🔇' : '🔊'}</button>
        <span class="volw"><Slider label="volume" value={muted ? 0 : vol} onchange={(f) => { if (video) { video.muted = f === 0; video.volume = f; } }} /></span><span class="tm pct">{Math.round((muted ? 0 : vol) * 100)}%</span>
        <button class="cb" onclick={toggleFs}>⛶</button>
      </div>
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
  .stage.idle, .stage.idle :global(video) { cursor: none; }
  .bar { position: absolute; left: 0; right: 0; bottom: 0; display: flex; align-items: center; gap: 10px; padding: 26px 14px 10px; color: #fff; background: linear-gradient(transparent, rgba(0,0,0,.75)); z-index: 3; transition: opacity .2s; }
  .bar.hide { opacity: 0; pointer-events: none; }
  .cb { color: #fff; font-size: 16px; width: 34px; height: 30px; border-radius: 8px; flex: none; }
  .cb:hover { background: rgba(255,255,255,.18); }
  .tm, .live { font-size: 13px; font-variant-numeric: tabular-nums; flex: none; }
  .live { font-weight: 700; color: #ff5d5d; }
  .sp { flex: 1; }
  .pct { width: 38px; text-align: right; }
  .volw { width: 110px; flex: none; display: flex; }
  .back.fsb { padding: 0; background: #000; }
  .box.fsb { width: 100%; height: 100%; max-height: none; padding: 0; gap: 0; border-radius: 0; border: 0; background: #000; backdrop-filter: none; -webkit-backdrop-filter: none; box-shadow: none; }
  .top.gone { display: none; }
  .stage.fs { max-height: none; aspect-ratio: auto; border-radius: 0; width: 100%; height: 100%; flex: 1; }
  .stage.fs :global(video), .stage.fs .bar, .stage.fs .bar :global(*) { cursor: none; }
  video { width: 100%; height: 100%; display: block; background: #000; object-fit: contain; }
  .buf { position: absolute; inset: 0; display: grid; place-items: center; pointer-events: none; }
  .big { width: 46px; height: 46px; border-width: 4px; }
  .rec { position: absolute; left: 50%; top: 12px; transform: translateX(-50%); padding: 6px 14px; border-radius: 999px; font-size: 13px; font-weight: 700; max-width: calc(100% - 24px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; pointer-events: none; }
  .warn { position: absolute; left: 12px; right: 12px; top: 12px; padding: 10px 14px; font-size: 14px; font-weight: 600; background: color-mix(in srgb, var(--solid) 92%, transparent); }
  .err { position: absolute; left: 12px; right: 12px; bottom: 56px; padding: 12px 14px; font-size: 14px; }
</style>
