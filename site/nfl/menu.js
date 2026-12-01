'use strict';
// Header drop-down menus: one open at a time; Escape, an outside click or choosing a link closes them.
(() => {
  const menus = [...document.querySelectorAll('.top details.menu')];
  const closeAll = (except) => menus.forEach((m) => { if (m !== except) m.open = false; });
  menus.forEach((m) => m.addEventListener('toggle', () => { if (m.open) closeAll(m); }));
  document.addEventListener('click', (e) => {
    if (e.target.closest('.menu-list a')) closeAll();
    else closeAll(e.target.closest('details.menu'));
  });
  document.addEventListener('keydown', (e) => {
    const open = menus.find((m) => m.open);
    if (e.key !== 'Escape' || !open) return;
    open.open = false;
    open.querySelector('summary').focus();
  });
})();
