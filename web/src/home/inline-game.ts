// Plays Fierce Polly right on the homepage. The 3D engine loads only when someone
// presses Play, inside a frame of the game page in embed mode, so the homepage stays light.
export function initInlineGame(): void {
  const stage = document.querySelector<HTMLElement>('[data-polly-stage]');
  const buttons = document.querySelectorAll<HTMLElement>('[data-play-inline]');
  if (!stage || !buttons.length) return;
  let frame: HTMLIFrameElement | null = null;

  const open = () => {
    if (!frame) {
      frame = document.createElement('iframe');
      frame.src = '/fierce-polly/?embed=1';
      frame.title = 'Fierce Polly game';
      frame.className = 'inline-game';
      frame.allow = 'fullscreen; autoplay; gamepad';
      frame.setAttribute('allowfullscreen', '');
      stage.replaceChildren(frame);
      stage.classList.add('playing');
      buttons.forEach((b) => { b.textContent = 'Playing below'; b.setAttribute('aria-disabled', 'true'); });
    }
    stage.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
    frame.addEventListener('load', () => frame?.focus(), { once: true });
    frame.focus();
  };
  buttons.forEach((b) => b.addEventListener('click', open));
  // "Play Fierce Polly" in the hero jumps to the section and starts the game there.
  document.querySelectorAll<HTMLAnchorElement>('[data-play-link]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); open(); }));
  if (location.hash === '#play') open();
}
