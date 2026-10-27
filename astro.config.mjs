// @ts-check
import { defineConfig } from 'astro/config';

import cloudflare from '@astrojs/cloudflare';

// https://astro.build/config
export default defineConfig({
  adapter: cloudflare({
    // The hosted garden builds from an untracked owner config that pins its
    // account and existing session namespace. Everyone else uses wrangler.jsonc.
    ...(process.env.GARDEN_PRODUCTION_PREFLIGHT === '1'
      ? { configPath: './wrangler.production-preflight.jsonc' }
      : {}),
    remoteBindings: false
  })
});
