// @ts-check
import { defineConfig } from 'astro/config';

import cloudflare from '@astrojs/cloudflare';

// https://astro.build/config
export default defineConfig({
  // `remoteBindings` tells the Astro Cloudflare adapter whether to proxy
  // bindings declared as `"remote": true` in wrangler.jsonc straight through
  // to Cloudflare's real services during local development (instead of trying
  // to emulate them locally). Workers AI has no local emulator — if you set
  // this `false`, `env.AI.run(...)` errors with "Binding AI needs to be run
  // remotely" from Vite.
  adapter: cloudflare({
    // The hosted garden builds from an untracked owner config that pins its
    // account and existing session namespace. Everyone else uses wrangler.jsonc.
    ...(process.env.GARDEN_PRODUCTION_PREFLIGHT === '1'
      ? { configPath: './wrangler.production-preflight.jsonc' }
      : {}),
    // `npm run build` sets CLOUDFLARE_VITE_FORCE_LOCAL=true so builds never
    // open a remote proxy session or need Cloudflare credentials.
    remoteBindings: process.env.CLOUDFLARE_VITE_FORCE_LOCAL !== 'true'
  })
});
