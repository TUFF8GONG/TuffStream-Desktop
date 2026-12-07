/** Fare tekerleği için yumuşak (eğrisel) kaydırma. Dokunmatik yüzey (ince, sık delta) olduğu gibi bırakılır. */
export function smooth(node: HTMLElement) {
  let target = 0;
  let raf = 0;

  const step = () => {
    const d = target - node.scrollTop;
    if (Math.abs(d) < 1) { node.scrollTop = target; raf = 0; return; }
    const before = node.scrollTop;
    node.scrollTop = before + Math.sign(d) * Math.max(1, Math.abs(d) * 0.16);
    if (node.scrollTop === before) { raf = 0; return; } // uca dayandı
    raf = requestAnimationFrame(step);
  };

  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const wheel = e.deltaMode === 1 || (Number.isInteger(e.deltaY) && Math.abs(e.deltaY) >= 50);
    if (!wheel) return;
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 48 : e.deltaY;
    if (!raf) target = node.scrollTop;
    target = Math.min(node.scrollHeight - node.clientHeight, Math.max(0, target + dy));
    if (!raf) raf = requestAnimationFrame(step);
  };

  node.addEventListener('wheel', onWheel, { passive: false });
  return { destroy() { node.removeEventListener('wheel', onWheel); cancelAnimationFrame(raf); } };
}
