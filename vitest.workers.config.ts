import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './test/workers/wrangler.toml' },
    }),
  ],
  test: {
    include: ['test/workers/**/*.test.ts'],
  },
});
