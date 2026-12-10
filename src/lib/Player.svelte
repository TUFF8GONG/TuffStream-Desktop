<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Hls from 'hls.js';
  import mpegts from 'mpegts.js';
  import Slider from './Slider.svelte';
  import { proxyBase, viaProxy, fileUrl, t, type Kind } from './api';
  import type { Resolved, Track } from './providers';
  import { findSubs, subBlobUrl, fileBlobUrl, type ExtSub, type PlayMeta } from './subs';

  let { title, url, kind, local = false, res, meta, onclose }: { title: string; url: string; kind: Kind; local?: boolean; res?: Resolved; meta?: PlayMeta; onclose: () => void } = $props();
  // svelte-ignore state_referenced_locally
  let curUrl = url;       // ses değişince yeni oynatma adresiyle güncellenir
  let startAt = 0;        // yeniden başlatmada kaldığı saniye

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
      const isHls = !local && /\.m3u8(\?|$)/i.test(curUrl);
      if (kind !== 'live' && !isHls) {
        video.src = local ? fileUrl(b, curUrl) : viaProxy(b, curUrl);
        if (startAt > 0) { const at = startAt; startAt = 0; video.addEventListener('loadedmetadata', () => { try { video!.currentTime = at; } catch {} }, { once: true }); }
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
        const src = viaProxy(b, curUrl);
        if (!Hls.isSupported() && video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = src; video.onerror = () => failover();
          await video.play().catch(() => {});
        } else if (Hls.isSupported()) {
          netRetries = 0; mediaRetries = 0; subInit = false;
          hls = new Hls({
            lowLatencyMode: false,
            backBufferLength: 30,
            startPosition: startAt > 0 ? startAt : -1,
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
          startAt = 0;
          hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, syncHlsTracks);
          hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, syncHlsTracks);
          hls.on(Hls.Events.MANIFEST_PARSED, syncHlsTracks);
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
  /* ---- Ses ve altyazı seçimi ---- */
  let ttList = $state<{ i: number; label: string }[]>([]);
  let ttSel = $state(-1);
  let menuOpen = $state(false);
  let hlsAudio = $state<Track[]>([]), hlsSubs = $state<Track[]>([]);
  let hlsAudioSel = $state(0), hlsSubSel = $state(-1);
  // svelte-ignore state_referenced_locally
  let jfAudioSel = $state<number | undefined>(res?.audioSel);
  let subSel = $state(-1);                      // Jellyfin altyazısı: akış indeksi, -1 = kapalı
  let trackEl: HTMLTrackElement | null = null;
  const audioList = $derived<Track[]>(res?.audio?.length ? res.audio : hlsAudio);
  const subList = $derived<Track[]>(res?.subs?.length ? res.subs : hlsSubs);
  const audioActive = $derived(res?.audio?.length ? jfAudioSel : hlsAudioSel);
  const subActive = $derived(res?.subs?.length ? subSel : hlsSubSel);
  const hasMenu = $derived((kind !== 'live' && !local) || audioList.length > 1 || subList.length > 0 || ttList.length > 0);
  let subInit = false;
  function syncHlsTracks() {
    if (!hls) return;
    if (!subInit) { subInit = true; hls.subtitleTrack = -1; hls.subtitleDisplay = false; }
    hlsAudio = hls.audioTracks.map((x, i) => ({ id: i, label: x.name || x.lang || `#${i + 1}` }));
    hlsSubs = hls.subtitleTracks.map((x, i) => ({ id: i, label: x.name || x.lang || `#${i + 1}` }));
    hlsAudioSel = hls.audioTrack;
    hlsSubSel = hls.subtitleTrack;
  }
  async function pickAudio(id: number) {
    menuOpen = false;
    if (res?.audio?.length && res.reselect) {
      if (id === jfAudioSel || !video) return;
      try {
        buffering = true;
        const r = await res.reselect(id);
        jfAudioSel = id; curUrl = r.url;
        startAt = video.currentTime || 0;
        void start(mode);
      } catch { buffering = false; }
    } else if (hls) { hls.audioTrack = id; hlsAudioSel = id; }
  }
  /* Akışın içinden gelen metin izleri (ör. CEA-608/708 gömülü altyazı): varsayılan kapalı, menüden açılır/kapanır */
  function ownTrack(tt: TextTrack) { return !!trackEl && trackEl.track === tt; }
  function syncTT() {
    const v = video; if (!v) return;
    const list: { i: number; label: string }[] = [];
    for (let i = 0; i < v.textTracks.length; i++) {
      const tt = v.textTracks[i];
      if (ownTrack(tt) || (tt.kind !== 'subtitles' && tt.kind !== 'captions')) continue;
      if (res?.subs?.length) continue;               // Jellyfin altyazıları kendi listesinden yönetilir
      if (hls && hls.subtitleTracks.length) continue; // hls.js kendi altyazı izlerini yönetir
      if (i !== ttSel && tt.mode !== 'disabled') tt.mode = 'disabled';
      list.push({ i, label: tt.label || tt.language || `CC ${list.length + 1}` });
    }
    ttList = list;
  }
  function pickTT(i: number) {
    menuOpen = false;
    const v = video; if (!v) return;
    ttSel = i;
    if (i >= 0) { trackEl?.remove(); trackEl = null; clearExt(); }
    for (let k = 0; k < v.textTracks.length; k++) {
      const tt = v.textTracks[k];
      if (ownTrack(tt)) continue;
      if (tt.kind === 'subtitles' || tt.kind === 'captions') tt.mode = k === i ? 'showing' : 'disabled';
    }
  }
  $effect(() => {
    const v = video; if (!v) return;
    v.textTracks.addEventListener('addtrack', syncTT);
    v.textTracks.addEventListener('removetrack', syncTT);
    syncTT();
    return () => { v.textTracks.removeEventListener('addtrack', syncTT); v.textTracks.removeEventListener('removetrack', syncTT); };
  });
  function attachTrack(src: string) {
    if (!video) return;
    trackEl?.remove(); trackEl = null;
    const el = document.createElement('track');
    el.kind = 'subtitles'; el.label = 'sub'; el.default = true; el.src = src;
    video.appendChild(el);
    el.track.mode = 'showing';
    trackEl = el;
  }
  function clearExt() {
    if (extBlob) { URL.revokeObjectURL(extBlob); extBlob = ''; }
    extSel = '';
  }
  async function pickSub(id: number) {
    menuOpen = false;
    if (id < 0) { trackEl?.remove(); trackEl = null; clearExt(); }
    if (res?.subs?.length && res.subUrl) {
      subSel = id;
      if (id < 0 || !video) return;
      clearExt();
      const b = await proxyBase();
      attachTrack(viaProxy(b, res.subUrl(id)));
    } else if (hls) {
      hls.subtitleTrack = id; hls.subtitleDisplay = id >= 0; hlsSubSel = id;
    }
  }
  /* Harici altyazı: çevrimiçi arama (IMDb kimliği + OpenSubtitles) ya da dosyadan */
  let extList = $state<ExtSub[] | null>(null);
  let extBusy = $state(false), extErr = $state('');
  let extSel = $state('');
  let extBlob = '';
  let fileIn = $state<HTMLInputElement>();
  async function searchExt() {
    if (!meta || extBusy) return;
    extBusy = true; extErr = '';
    try {
      extList = await findSubs(meta.kind, meta.item, meta.season, meta.ep);
      if (!extList.length) extErr = t('Altyazı bulunamadı', 'No subtitles found');
    } catch { extErr = t('Altyazı aranamadı', 'Subtitle search failed'); }
    extBusy = false;
  }
  async function useExt(s: ExtSub) {
    extBusy = true; extErr = '';
    try {
      const u = await subBlobUrl(s.url);
      clearExt(); subSel = -1; hlsSubSel = -1;
      extBlob = u; extSel = s.id;
      attachTrack(u);
      menuOpen = false;
    } catch { extErr = t('Altyazı indirilemedi', 'Could not download subtitle'); }
    extBusy = false;
  }
  async function useFile(e: Event) {
    const f = (e.currentTarget as HTMLInputElement).files?.[0];
    (e.currentTarget as HTMLInputElement).value = '';
    if (!f) return;
    try {
      const u = await fileBlobUrl(f);
      clearExt(); subSel = -1; hlsSubSel = -1;
      extBlob = u; extSel = 'file';
      attachTrack(u);
      menuOpen = false;
    } catch { extErr = t('Altyazı dosyası okunamadı', 'Could not read subtitle file'); }
  }
  function togglePlay() { if (!video) return; if (video.paused) void video.play().catch(() => {}); else video.pause(); }
  $effect(() => {
    const v = video; if (!v) return;
    const sync = () => { paused = v.paused; curT = v.currentTime; durT = v.duration; vol = v.volume; muted = v.muted; };
    const evs = ['timeupdate', 'durationchange', 'play', 'pause', 'volumechange', 'loadedmetadata'];
    evs.forEach((e) => v.addEventListener(e, sync)); sync();
    return () => evs.forEach((e) => v.removeEventListener(e, sync));
  });
  onDestroy(() => { clearTimeout(uiTimer); if (extBlob) URL.revokeObjectURL(extBlob); });
  let isFs = $state(false);
  /* Tam ekran: kapsayıcı (stage) tarayıcı tam ekranına alınır. 4K videoda Windows'un video katmanı sistem
     imlecini gizleyebildiği için tam ekranda Windows imleci biçiminde hafif bir yazılım imleci çizilir
     (konumu doğrudan DOM'a yazılır, ek GPU yükü yok). */
  const swc = true;
  let curEl = $state<SVGSVGElement>();
  function toggleFs() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stage?.requestFullscreen?.().catch(() => {});
  }
  $effect(() => {
    const f = () => { isFs = !!document.fullscreenElement; if (isFs) poke(); };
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
    <div class="stage" class:fs={isFs} class:idle={isFs && !ui} class:sw={swc} bind:this={stage} role="presentation" onmousemove={(e) => { poke(); if (curEl) curEl.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`; }} ondblclick={toggleFs}>
      <!-- svelte-ignore a11y_media_has_caption -->
      <video bind:this={video} onclick={togglePlay} autoplay playsinline onplaying={onPlaying} onwaiting={() => (buffering = true)} onseeking={() => (buffering = true)} onseeked={() => (buffering = false)} oncanplay={() => (buffering = false)} onvolumechange={saveVol} onpause={() => (pausedAt = Date.now())} onplay={onPlay}
        onerror={() => { if (kind === 'live' && video?.currentSrc) scheduleRestart('media-error'); }}
        onended={() => kind === 'live' && reconnectOrFail()}></video>
      {#if buffering && !error}<div class="buf"><span class="ring big"></span></div>{/if}
      {#if codecWarn}<div class="warn glass">{t('Video codec\'i (muhtemelen HEVC/H.265) bu sistemde desteklenmiyor, bu yüzden yalnızca ses çalıyor. Windows\'ta Microsoft Store\'dan "HEVC Video Uzantıları"nı yükleyip uygulamayı yeniden başlat.', 'The video codec (likely HEVC/H.265) is not supported on this system, so only audio plays. On Windows, install "HEVC Video Extensions" from the Microsoft Store and restart the app.')}</div>{/if}
      {#if status}<div class="rec glass">{status}{detail ? ` [${detail}]` : ''}</div>{/if}
      {#if error}<div class="err glass">{error}</div>{/if}
      {#if isFs && swc}<svg class="cur" bind:this={curEl} class:off={!ui} width="12" height="19" viewBox="0 0 12 19"><path d="M0.5 0.5 V15.6 L4.1 12.3 L6.7 18.4 L9.1 17.4 L6.5 11.4 H11.3 Z" fill="#fff" stroke="#000" stroke-width="1"/></svg>{/if}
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
        {#if hasMenu}
          <span class="menuw">
            <button class="cb" onclick={() => (menuOpen = !menuOpen)} title={t('Ses ve altyazı', 'Audio & subtitles')}>💬</button>
            {#if menuOpen}
              <div class="menu glass" role="menu" tabindex="-1" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()}>
                {#if audioList.length > 1}
                  <div class="mh">{t('Ses', 'Audio')}</div>
                  {#each audioList as a (a.id)}
                    <button class="mi" class:on={audioActive === a.id} onclick={() => pickAudio(a.id)}>{a.label}</button>
                  {/each}
                {/if}
                {#if subList.length}
                  <div class="mh">{t('Altyazı', 'Subtitles')}</div>
                  <button class="mi" class:on={subActive === -1 && !extSel} onclick={() => pickSub(-1)}>{t('Kapalı', 'Off')}</button>
                  {#each subList as sbt (sbt.id)}
                    <button class="mi" class:on={subActive === sbt.id} onclick={() => pickSub(sbt.id)}>{sbt.label}</button>
                  {/each}
                {/if}
                {#if ttList.length}
                  <div class="mh">{t('Altyazı', 'Subtitles')}</div>
                  <button class="mi" class:on={ttSel === -1 && !extSel} onclick={() => pickTT(-1)}>{t('Kapalı', 'Off')}</button>
                  {#each ttList as tt (tt.i)}
                    <button class="mi" class:on={ttSel === tt.i} onclick={() => pickTT(tt.i)}>{tt.label}</button>
                  {/each}
                {/if}
                {#if kind !== 'live'}<div class="mh">{t('Harici altyazı', 'External subtitles')}</div>
                {#if extSel}<button class="mi" onclick={() => pickSub(-1)}>{t('Kapalı', 'Off')}</button>{/if}
                <button class="mi" onclick={() => fileIn?.click()}>{t('Dosyadan yükle…', 'Load from file…')}</button>
                {#if meta}
                  {#if extList === null}
                    <button class="mi" disabled={extBusy} onclick={searchExt}>{extBusy ? t('Aranıyor…', 'Searching…') : t('Çevrimiçi ara', 'Search online')}</button>
                  {:else}
                    {#each extList as es (es.id)}
                      <button class="mi" class:on={extSel === es.id} onclick={() => useExt(es)}>{es.label}</button>
                    {/each}
                  {/if}
                {/if}
                {#if extErr}<div class="mh">{extErr}</div>{/if}
                <input bind:this={fileIn} type="file" accept=".srt,.vtt,.txt" hidden onchange={useFile} />{/if}
              </div>
            {/if}
          </span>
        {/if}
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
  .cur { position: fixed; left: 0; top: 0; pointer-events: none; z-index: 2147483647; will-change: transform; }
  .cur.off { opacity: 0; }
  .menuw { position: relative; flex: none; }
  .menu { position: absolute; right: 0; bottom: 40px; min-width: 220px; max-width: 340px; max-height: 50vh; overflow-y: auto; padding: 8px; border-radius: 14px; display: flex; flex-direction: column; gap: 2px; background: rgba(20,22,28,.94); }
  .mh { font-size: 11px; font-weight: 700; opacity: .65; padding: 6px 10px 2px; text-transform: uppercase; letter-spacing: .04em; }
  .mi { color: #fff; text-align: left; padding: 7px 10px; border-radius: 8px; font-size: 13px; }
  .mi:hover { background: rgba(255,255,255,.14); }
  .mi.on { background: rgba(255,255,255,.24); font-weight: 700; }
  :global(video::cue) { font-size: 1.15em; background: rgba(0,0,0,.65); }
  .pct { width: 38px; text-align: right; }
  .volw { width: 110px; flex: none; display: flex; }
  .stage.fs { max-height: none; aspect-ratio: auto; border-radius: 0; width: 100vw; height: 100vh; }
  .stage.fs.sw, .stage.fs.sw :global(video), .stage.fs.sw .bar, .stage.fs.sw .bar :global(*) { cursor: none; }
  video { width: 100%; height: 100%; display: block; background: #000; object-fit: contain; }
  .buf { position: absolute; inset: 0; display: grid; place-items: center; pointer-events: none; }
  .big { width: 46px; height: 46px; border-width: 4px; }
  .rec { position: absolute; left: 50%; top: 12px; transform: translateX(-50%); padding: 6px 14px; border-radius: 999px; font-size: 13px; font-weight: 700; max-width: calc(100% - 24px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; pointer-events: none; }
  .warn { position: absolute; left: 12px; right: 12px; top: 12px; padding: 10px 14px; font-size: 14px; font-weight: 600; background: color-mix(in srgb, var(--solid) 92%, transparent); }
  .err { position: absolute; left: 12px; right: 12px; bottom: 56px; padding: 12px 14px; font-size: 14px; }
</style>
