import type { Plugin } from 'vite'

/**
 * The React dev preamble is an inline script, and the dev server injects CSS as inline <style> elements; the strict CSP in
 * index.html forbids both. This plugin relaxes the script and style policy for the dev server only; built output keeps the
 * strict CSP.
 * Add it to `renderer.plugins` in electron.vite.config.ts so `npm run dev` works inside Electron too.
 */
export function relaxDevCsp(): Plugin {
  return {
    name: 'forgeloop:relax-dev-csp',
    apply: 'serve',
    transformIndexHtml: (html) =>
      html
        .replace("default-src 'self';", "default-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self' ws:;")
        .replace(/style-src 'self'(?! 'unsafe-inline')/, "style-src 'self' 'unsafe-inline'")
  }
}
