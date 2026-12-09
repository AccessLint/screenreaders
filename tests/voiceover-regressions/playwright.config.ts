import { defineConfig } from '@playwright/test';

export default defineConfig({
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  projects: [
    { name: 'unit', testDir: './tests/unit' },
    { name: 'safari-app', testDir: './tests/safari-app', timeout: 180_000 },
    { name: 'safari-webdriver', testDir: './tests/safari-webdriver', timeout: 180_000 },
  ],
});
