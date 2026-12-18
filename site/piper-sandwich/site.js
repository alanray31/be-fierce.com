// Piper Sandwich: shared page behavior (reveal on scroll, recipe checklist).
(() => {
  'use strict';

  // Reveal cards as they scroll into view; everything shows at once without IntersectionObserver.
  const items = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
    }, { rootMargin: '0px 0px -8% 0px' });
    items.forEach((el) => io.observe(el));
  } else {
    items.forEach((el) => el.classList.add('in'));
  }

  // Ingredient checklist: progress bar, remembered on this device only.
  const list = document.querySelector('[data-checklist]');
  if (list) {
    const key = 'piper.checklist.v1';
    const boxes = [...list.querySelectorAll('input[type=checkbox]')];
    const bar = document.querySelector('[data-progress] span');
    const out = document.querySelector('[data-progress-text]');
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(key) || '{}'); } catch { saved = {}; }
    const update = () => {
      const done = boxes.filter((b) => b.checked).length;
      if (bar) bar.style.width = `${Math.round((done / boxes.length) * 100)}%`;
      if (out) out.textContent = done === boxes.length ? 'Everything is ready. Wash your hands and start!' : `${done} of ${boxes.length} ready`;
      try { localStorage.setItem(key, JSON.stringify(Object.fromEntries(boxes.map((b) => [b.value, b.checked])))); } catch { /* private mode */ }
    };
    boxes.forEach((b) => { b.checked = Boolean(saved[b.value]); b.addEventListener('change', update); });
    const reset = document.querySelector('[data-checklist-reset]');
    if (reset) reset.addEventListener('click', () => { boxes.forEach((b) => { b.checked = false; }); update(); });
    update();
  }

  const print = document.querySelector('[data-print]');
  if (print) print.addEventListener('click', () => window.print());
})();
