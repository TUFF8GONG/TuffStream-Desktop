<script lang="ts">
  import { t } from './api';
  let { posters = false }: { posters?: boolean } = $props();
</script>

<div class="wrap">
  <div class="grid" class:posters>
    {#each Array(posters ? 18 : 14) as _, i}
      <div class="skel" style="animation-delay:{(i % 6) * 90}ms"></div>
    {/each}
  </div>
  <div class="glass center">
    <span class="ring"></span>
    <span>{t('Yükleniyor…', 'Loading…')}</span>
  </div>
</div>

<style>
  .wrap { position: relative; min-height: 320px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 10px; animation: fade .25s ease-out; }
  .grid.posters { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
  .skel { height: 64px; }
  .posters .skel { height: 250px; }
  .center { position: absolute; left: 50%; top: 90px; transform: translateX(-50%); display: flex; align-items: center; gap: 12px;
    padding: 12px 20px; border-radius: 999px; font-weight: 700;
    background: color-mix(in srgb, var(--solid) 88%, transparent); }
</style>
