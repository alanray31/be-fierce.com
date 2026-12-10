import { defineConfig, devices } from '@playwright/test';

// End-to-end tests run against the whole site/ folder (the files that get deployed),
// served by `vite preview`, so the NFL Predictor and classic Polly pages are included.
// CHROME can point at a local Chrome when Playwright's own browsers are unavailable.
const chrome = process.env.CHROME;
const gl = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4173',
    launchOptions: { executablePath: chrome || undefined, args: gl },
  },
  webServer: {
    command: 'npx vite preview --port 4173 --strictPort --outDir ../site',
    url: 'http://localhost:4173',
    reuseExistingServer: true,
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 820 } } },
    { name: 'mobile', use: { ...devices['Pixel 7'], browserName: 'chromium' } },
  ],
});
