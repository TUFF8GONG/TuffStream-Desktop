<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Hls from 'hls.js';
  import mpegts from 'mpegts.js';
  import { proxyBase, viaProxy, t, type Kind } from './api';

  let { title, url, kind, onclose }: { title: string; url: string; kind: Kind; onclose: () => void } = $props();

  let video: HTMLVideoElement | undefined = $state();
  let error = $state('');
  let mode = $state<'hls' | 'ts'>('hls');
  let hls: Hls | null = null;
  let ts: any = null;

  function stop() {
    hls?.destroy(); hls = null;
    if (ts) { try { ts.destroy(); } catch {} ts = null; }
    if (video) { video.removeAttribute('src'); video.load(); }
  }

  async function start() {
    if (!video) return;
    stop();
    error = '';
    const b = await proxyBase();
    const fail = () => (error = t(
      'Bu akış oynatılamadı. Sunucu yanıt vermiyor ya da biçim (codec) bu sistemde desteklenmiyor olabilir.',
      'This stream could not be played. The server may not respond, or the codec is not supported on this system.'
    ));
    try {
      if (kind === 'movie') {
        video.src = viaProxy(b, url);
        video.onerror = fail;
        await video.play().catch(() => {});
        return;
      }
      if (mode === 'ts') {
        const src = url.replace(/\.m3u8(\?.*)?$/i, '.ts');
        if (!mpegts.isSupported()) return fail();
        ts = mpegts.createPlayer({ type: 'mpegts', isLive: true, url: viaProxy(b, src) });
        ts.attachMediaElement(video);
        ts.on(mpegts.Events.ERROR, fail);
        ts.load();
        await ts.play();
      } else {
        const src = viaProxy(b, url);
        if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = src; video.onerror = fail;
          await video.play().catch(() => {});
        } else if (Hls.isSupported()) {
          hls = new Hls({ lowLatencyMode: false });
          hls.on(Hls.Events.ERROR, (_e, d) => { if (d.fatal) fail(); });
          hls.loadSource(src);
          hls.attachMedia(video);
          video.play().catch(() => {});
        } else fail();
      }
    } catch { fail(); }
  }

  onMount(() => {
    start();
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onclose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });
  onDestroy(stop);
</script>

<div class="back" role="presentation" onkeydown={() => {}} onclick={onclose}>
  <div class="glass box" role="dialog" tabindex="-1" onkeydown={() => {}} onclick={(e) => e.stopPropagation()}>
    <div class="top">
      <span class="title">{title}</span>
      {#if kind === 'live'}
        <button class="btn pill small" class:primary={mode === 'hls'} onclick={() => { mode = 'hls'; start(); }}>HLS</button>
        <button class="btn pill small" class:primary={mode === 'ts'} onclick={() => { mode = 'ts'; start(); }}>TS</button>
      {/if}
      <button class="btn pill small" onclick={onclose}>✕</button>
    </div>
    <div class="stage">
      <!-- svelte-ignore a11y_media_has_caption -->
      <video bind:this={video} controls autoplay playsinline></video>
      {#if error}<div class="err glass">{error}</div>{/if}
    </div>
  </div>
</div>

<style>
  .back { position: fixed; inset: 0; background: rgba(0,0,0,.55); display: grid; place-items: center; padding: 24px; z-index: 50; }
  .box { width: min(1100px, 100%); padding: 12px; display: flex; flex-direction: column; gap: 10px; }
  .top { display: flex; align-items: center; gap: 8px; }
  .title { flex: 1; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .small { padding: 6px 14px; }
  .stage { position: relative; background: #000; border-radius: 12px; overflow: hidden; aspect-ratio: 16 / 9; }
  video { width: 100%; height: 100%; display: block; background: #000; }
  .err { position: absolute; left: 12px; right: 12px; bottom: 56px; padding: 12px 14px; font-size: 14px; }
</style>
