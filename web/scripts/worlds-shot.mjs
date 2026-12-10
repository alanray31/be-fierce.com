// Captures one screenshot per world for visual review (software WebGL).
import { chromium } from '@playwright/test';
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: 960, height: 540 } });
await p.goto('http://localhost:4173/fierce-polly/?test=1&seed=11', { waitUntil: 'networkidle' });
await p.waitForSelector('[data-act="play"]:not([disabled])');
await p.click('[data-act="play"]');
await p.evaluate(() => __polly.game.setGod(true));
for (let w = 0; w < 7; w++) {
  if (w > 0) { for (let i = 0; i < 40; i++) { const d = await p.evaluate(() => __polly.debug()); if (Math.floor(d.z / 450) >= w) break; await p.evaluate(() => __polly.game.skipAhead(1)); } }
  await p.evaluate(() => __polly.game.skipAhead(1));
  await p.keyboard.down('KeyW'); await p.waitForTimeout(3400); await p.keyboard.up('KeyW');
  await p.screenshot({ path: `/tmp/shots/world-${w}.png` });
  console.log(w, JSON.stringify(await p.evaluate(() => { const d = __polly.debug(); return { world: d.world, z: Math.round(d.z), calls: d.calls, tris: d.triangles }; })));
}
await b.close();
