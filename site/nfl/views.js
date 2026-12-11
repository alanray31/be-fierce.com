'use strict';
// One section group at a time: a "Show" drop-down (and chips on wide screens) switches between
// picks, schedule, scorecard, teams, how it works and the Fierce Baller game. Links to any section
// (#matchups, #standings, #game-...) open the group that holds it. The choice is remembered.
(() => {
  const groups = [...document.querySelectorAll('.view-group')];
  const pick = document.getElementById('view-pick');
  const chips = [...document.querySelectorAll('.view-chips [data-view]')];
  if (!groups.length || !pick) return;
  const KEY = 'bf.nfl.view';
  const names = groups.map((g) => g.dataset.group);
  const store = (v) => { try { localStorage.setItem(KEY, v); } catch { /* private mode */ } };
  const saved = () => { try { return localStorage.getItem(KEY); } catch { return null; } };

  function show(name, { remember = true } = {}) {
    if (!names.includes(name)) name = 'picks';
    for (const g of groups) g.classList.toggle('is-on', g.dataset.group === name);
    pick.value = name;
    for (const c of chips) c.setAttribute('aria-pressed', String(c.dataset.view === name));
    document.body.dataset.view = name;
    if (remember) store(name);
    document.dispatchEvent(new CustomEvent('bf:view', { detail: name }));
  }

  // Which group holds an element id (game cards are rendered later, so #game-* means picks).
  function groupFor(id) {
    if (!id) return null;
    if (id.startsWith('game-')) return 'picks';
    const el = document.getElementById(id);
    const g = el && el.closest('.view-group');
    return g ? g.dataset.group : null;
  }

  function fromHash(scroll) {
    const id = decodeURIComponent(location.hash.slice(1));
    const g = groupFor(id);
    if (!g) return false;
    show(g);
    if (scroll) requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView());
    return true;
  }

  const bar = document.getElementById('viewbar');
  // Sit just under the site header, which is also sticky.
  const head = document.querySelector('.top');
  const fit = () => { if (head && getComputedStyle(head).position !== 'static') document.documentElement.style.setProperty('--top-h', `${head.offsetHeight}px`); if (bar) document.documentElement.style.setProperty('--bar-h', `${bar.offsetHeight}px`); };
  fit();
  window.addEventListener('resize', fit, { passive: true });
  const goTop = () => { if (bar && bar.getBoundingClientRect().top < 0) bar.scrollIntoView(); };
  pick.addEventListener('change', () => { show(pick.value); history.replaceState(null, '', location.pathname + location.search); goTop(); });
  chips.forEach((c) => c.addEventListener('click', () => { show(c.dataset.view); history.replaceState(null, '', location.pathname + location.search); goTop(); }));
  window.addEventListener('hashchange', () => fromHash(true));
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#"], a[href^="/nfl/#"]');
    if (a && a.hash === location.hash) fromHash(true);
  });

  if (!fromHash(false)) show(saved() || 'picks', { remember: false });
})();
