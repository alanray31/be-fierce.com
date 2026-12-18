import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { emblem } from './src/partials/emblem';
import { pollySvg } from './src/partials/polly.svg';

const partial = (name: string) => readFileSync(resolve(__dirname, 'src/partials', name), 'utf8');

// Build-time includes, so navigation and footer are plain HTML (they work without
// JavaScript and are indexable). Pages mark their route with <body data-route="...">.
function partials(): Plugin {
  return {
    name: 'bf-partials',
    transformIndexHtml(html) {
      const route = /<body[^>]*data-route="([a-z-]+)"/.exec(html)?.[1] ?? '';
      let nav = partial('nav.html');
      if (route) nav = nav.replace(`data-route="${route}"`, `data-route="${route}" aria-current="page"`);
      return html
        .replace('<!--@nav-->', nav)
        .replace('<!--@footer-->', partial('footer.html'))
        .replace('<!--@polly-->', pollySvg)
        .replace(/<!--@emblem:([a-z0-9]+)(?::([a-z0-9 -]+))?-->/g, (_m, p: string, c?: string) => emblem(p, c ?? ''));
    },
  };
}

// Preloads the two brand fonts so text doesn't shift when they arrive (layout shift).
function preloadFonts(): Plugin {
  return {
    name: 'bf-preload-fonts',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const files = Object.keys(ctx.bundle ?? {}).filter((f) => /(bebas-neue-latin-400-normal|inter-latin-wght-normal)-[\w-]+\.woff2$/.test(f)).sort();
        const links = files.map((f) => `<link rel="preload" href="/${f}" as="font" type="font/woff2" crossorigin>`).join('\n');
        return html.replace('</title>', `</title>\n${links}`);
      },
    },
  };
}

// Multi-page static build. Each route is its own HTML entry so the homepage never
// stays light. /fierce-polly/ is now a redirect to keytouch.me/polly/.
export default defineConfig({
  base: '/',
  // The shop reads its price list from ../backend/piper-shop/catalog.json (the server's copy).
  server: { fs: { allow: ['..'] } },
  plugins: [partials(), preloadFonts()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    assetsDir: 'static',
    rollupOptions: {
      input: {
        home: resolve(__dirname, 'index.html'),
        about: resolve(__dirname, 'about/index.html'),
        privacy: resolve(__dirname, 'privacy/index.html'),
        accessibility: resolve(__dirname, 'accessibility/index.html'),
        polly: resolve(__dirname, 'fierce-polly/index.html'),
        piper: resolve(__dirname, 'piper-sandwich/index.html'),
        piperRecipe: resolve(__dirname, 'piper-sandwich/recipe/index.html'),
        piperShop: resolve(__dirname, 'piper-sandwich/shop/index.html'),
        piperOrder: resolve(__dirname, 'piper-sandwich/order/index.html'),
      },
    },
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
});
