<script lang="ts">
  // Kendi kaydırıcımız: yerel <input type=range> bazı WebView2 ayarlarında görsel konumla
  // değer arasında kayma yapıyordu. Burada değer doğrudan izin gösterici konumundan hesaplanır.
  let { value = 0, onchange, label = '' }: { value?: number; onchange: (v: number) => void; label?: string } = $props();
  let el = $state<HTMLDivElement>();
  let drag = false;
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  function at(e: PointerEvent) {
    if (!el) return;
    const r = el.getBoundingClientRect();
    onchange(clamp((e.clientX - r.left) / r.width));
  }
  function down(e: PointerEvent) { drag = true; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); at(e); e.stopPropagation(); }
  function move(e: PointerEvent) { if (drag) at(e); }
  function up() { drag = false; }
  function key(e: KeyboardEvent) {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 0.05 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -0.05 : 0;
    if (d) { e.preventDefault(); e.stopPropagation(); onchange(clamp(value + d)); }
  }
  const p = $derived(clamp(value));
</script>

<div class="hit" role="slider" tabindex="0" aria-label={label} aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(p * 100)}
  onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up} onkeydown={key} ondblclick={(e) => e.stopPropagation()}>
  <div class="track" bind:this={el}>
    <div class="fill" style="width:{p * 100}%"></div>
    <div class="thumb" style="left:{p * 100}%"></div>
  </div>
</div>

<style>
  .hit { flex: 1; min-width: 60px; height: 24px; padding: 0 8px; display: flex; align-items: center; touch-action: none; user-select: none; outline: none; }
  .track { position: relative; width: 100%; height: 5px; border-radius: 3px; background: rgba(255,255,255,.28); }
  .fill { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 3px; background: #fff; }
  .thumb { position: absolute; top: 50%; width: 14px; height: 14px; margin: -7px 0 0 -7px; border-radius: 50%; background: #fff; box-shadow: 0 0 0 1px rgba(0,0,0,.35); }
  .hit:focus-visible .thumb { box-shadow: 0 0 0 3px rgba(255,255,255,.5); }
</style>
