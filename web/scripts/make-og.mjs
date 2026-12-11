// Renders the 1200x630 social preview images from the site's own SVG artwork and fonts.
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
const emblemSrc = readFileSync('public/brand/emblem.svg', 'utf8');
const pollyTs = readFileSync('src/partials/polly.svg.ts', 'utf8');
const polly = pollyTs.slice(pollyTs.indexOf('<svg'), pollyTs.lastIndexOf('</svg>') + 6);
const fontB = readFileSync('node_modules/@fontsource/bebas-neue/files/bebas-neue-latin-400-normal.woff2').toString('base64');
const base = `<style>@font-face{font-family:B;src:url(data:font/woff2;base64,${fontB})}
body{margin:0;width:1200px;height:630px;overflow:hidden;font-family:B,Impact,sans-serif;color:#fff;
background:radial-gradient(800px 420px at 50% 20%,rgba(211,47,58,.45),transparent 60%),radial-gradient(600px 300px at 85% 90%,rgba(255,106,26,.3),transparent 60%),#07070a}
.f{background:linear-gradient(180deg,#ffd3b0,#ff6a1a 30%,#d32f3a 62%,#6e121a);-webkit-background-clip:text;color:transparent}
.s{background:linear-gradient(180deg,#fff,#c9ccd3 50%,#8f929c);-webkit-background-clip:text;color:transparent}</style>`;
const pages = {
  'og-home': `${base}<div style="display:flex;align-items:center;gap:56px;padding:0 90px;height:100%">
    <div style="width:250px">${emblemSrc}</div>
    <div><div class="s" style="font-size:70px;letter-spacing:.3em">BE</div><div class="f" style="font-size:230px;line-height:.82">FIERCE</div>
    <div style="font-size:46px;letter-spacing:.06em;margin-top:18px">BE BOLD. PLAY HARD. <span style="color:#ff6a1a">BE FIERCE.</span></div></div></div>`,
  'og-polly': `${base}<body style="background:radial-gradient(700px 400px at 70% 40%,rgba(120,200,255,.35),transparent 60%),linear-gradient(180deg,#141032,#2a1a4d 70%,#07070a)">
    <div style="display:flex;align-items:center;justify-content:space-between;padding:0 90px;height:100%">
    <div><div style="font-size:40px;letter-spacing:.3em;color:#ff8a47">BE FIERCE PRESENTS</div>
    <div style="font-size:190px;line-height:.85">FIERCE<br><span style="background:linear-gradient(180deg,#ffe38a,#ff9a3a 50%,#ff4a2a);-webkit-background-clip:text;color:transparent">POLLY</span></div>
    <div style="font-size:44px;letter-spacing:.08em;color:#ffd45c;margin-top:14px">RUN. JUMP. EXPLORE. NEVER STOP.</div></div>
    <div style="width:380px">${polly}</div></div></body>`,
};
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome' });
const p = await b.newPage({ viewport: { width: 1200, height: 630 } });
for (const [name, html] of Object.entries(pages)) {
  await p.setContent(`<!doctype html><html><head><meta charset="utf-8"></head><body>${html}</body></html>`);
  await p.waitForTimeout(300);
  writeFileSync(`public/img/${name}.png`, await p.screenshot({ type: 'png' }));
  console.log('wrote', name);
}
await b.close();
