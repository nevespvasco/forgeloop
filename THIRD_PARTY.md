# Third-party code

Forgeloop is MIT licensed (see `LICENSE`). Two kinds of code in the renderer are not part of that licence.

## Component kit

The renderer's shared components are built on [`aifactory-ui`](https://www.npmjs.com/package/aifactory-ui), a separate
package published on npm under the MIT licence (earlier releases used the same kit as `@nevespvasco/dark-ui-kit`).
It is installed from the registry, not copied into this repository, and its components are bundled, minified, into the
renderer of released builds. See [ADR-0086](docs/adr/0086-renderer-ui-kit.md).

## Open-source dependencies

Every other dependency keeps its own licence; `package-lock.json` lists them. The kit itself depends on
`radix-ui`, `motion`, `lucide-react`, `clsx` and `tailwind-merge`, all permissively licensed.
