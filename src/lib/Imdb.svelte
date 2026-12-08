<script lang="ts">
  import { onMount } from 'svelte';
  import type { Item } from './providers';
  import type { Kind } from './api';
  import { peek, fetchRating } from './imdb';

  let { item, kind, big = false }: { item: Item; kind: Kind; big?: boolean } = $props();
  // svelte-ignore state_referenced_locally
  let rating = $state<string | null>(peek(kind, item) || null);
  let el: HTMLElement | undefined = $state();

  onMount(() => {
    if (peek(kind, item) !== undefined || !el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Yalnızca ekrandayken ve 400 ms durduktan sonra istek gider (hızlı kaydırmada iptal olur)
    const io = new IntersectionObserver((e) => {
      clearTimeout(timer);
      if (e[0].isIntersecting) timer = setTimeout(async () => { rating = await fetchRating(kind, item); if (rating !== null) io.disconnect(); }, 400);
    });
    io.observe(el);
    return () => { clearTimeout(timer); io.disconnect(); };
  });
</script>

<span class="slot" bind:this={el}>
  {#if rating}<span class="imdb" class:big><b>IMDb</b><i>{rating}</i></span>{/if}
</span>

<style>
  .slot { display: inline-block; min-width: 1px; min-height: 1px; }
  .imdb { display: inline-flex; align-items: center; gap: 4px; padding: 2px 5px; border-radius: 6px; background: rgba(0,0,0,.66); font-size: 11px; line-height: 1.2; }
  .imdb.big { font-size: 13px; padding: 3px 7px; }
  b { background: #f5c518; color: #000; border-radius: 3px; padding: 0 3px; font-weight: 800; }
  i { font-style: normal; font-weight: 700; color: #fff; }
</style>
