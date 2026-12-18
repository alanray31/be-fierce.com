// Recipe page: the ingredient checklist (saved in this browser only) and the print button.
import { initSite } from '../shared/site';

const KEY = 'piper.checklist';

function store(): Storage | null { try { return window.localStorage; } catch { return null; } }

function initChecklist(): void {
  const list = document.querySelector<HTMLElement>('[data-checklist]');
  if (!list) return;
  const boxes = [...list.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
  const status = document.querySelector<HTMLElement>('[data-checklist-status]')!;
  let saved: string[] = [];
  try { saved = JSON.parse(store()?.getItem(KEY) ?? '[]') as string[]; } catch { saved = []; }
  boxes.forEach((b) => { b.checked = Array.isArray(saved) && saved.includes(b.value); });

  const update = () => {
    const done = boxes.filter((b) => b.checked);
    status.textContent = done.length === boxes.length ? 'Everything is ready. Time to make it!' : `${done.length} of ${boxes.length} ready`;
    store()?.setItem(KEY, JSON.stringify(done.map((b) => b.value)));
  };
  list.addEventListener('change', update);
  document.querySelector('[data-checklist-reset]')?.addEventListener('click', () => {
    boxes.forEach((b) => { b.checked = false; });
    update();
  });
  update();
}

initSite();
initChecklist();
document.querySelectorAll('[data-print]').forEach((b) => b.addEventListener('click', () => window.print()));
