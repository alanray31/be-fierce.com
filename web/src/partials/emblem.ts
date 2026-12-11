// Inline emblem markup. Each copy gets its own id prefix so gradient ids stay unique
// when the emblem appears more than once on a page.
export function emblem(prefix: string, className = '', label = ''): string {
  const a11y = label ? `role="img" aria-label="${label}"` : 'aria-hidden="true" focusable="false"';
  return `<svg class="${className}" viewBox="0 0 64 64" ${a11y}><defs>`
    + `<linearGradient id="${prefix}-fill" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff6a1a"/><stop offset=".5" stop-color="#d32f3a"/><stop offset="1" stop-color="#6e121a"/></linearGradient>`
    + `<linearGradient id="${prefix}-rim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset=".5" stop-color="#c9ccd3"/><stop offset="1" stop-color="#6f7380"/></linearGradient></defs>`
    + `<path d="M32 3 57 12v18c0 15-11 26-25 31C18 56 7 45 7 30V12Z" fill="url(#${prefix}-fill)" stroke="url(#${prefix}-rim)" stroke-width="3" stroke-linejoin="round"/>`
    + `<path d="M32 7.5 53 15v15c0 12.5-9 21.8-21 26.4" fill="none" stroke="#fff" stroke-opacity=".22" stroke-width="1.5"/>`
    + `<path d="M23 17h21l-3 7.5h-10v5h9l-2.6 7.2H31V47l-8 4.2Z" fill="url(#${prefix}-rim)"/></svg>`;
}
