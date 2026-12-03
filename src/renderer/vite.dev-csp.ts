import type { Plugin } from 'vite'

/**
 * The React dev preamble is an inline script, which the strict CSP in index.html forbids.
 * This plugin relaxes the script policy for the dev server only; built output keeps the strict CSP.
 * Add it to `renderer.plugins` in electron.vite.config.ts so `npm run dev` works inside Electron too.
 */
export function relaxDevCsp(): Plugin {
  return {
    name: 'forgeloop:relax-dev-csp',
    apply: 'serve',
    transformIndexHtml: (html) =>
      html.replace(
        "default-src 'self';",
        "default-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self' ws:;"
      )
  }
}
