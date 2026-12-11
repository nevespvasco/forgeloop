# Third-party code

Forgeloop is MIT licensed (see `LICENSE`). Two kinds of code in the renderer are not part of that licence.

## Component kit

The renderer's shared components are built on `@nevespvasco/dark-ui-kit`, a privately published package that is
**not** covered by this repository's licence. Its components are bundled, minified, into the renderer of
released builds. Nothing from the kit's source, stories or assets is in this repository. See
[ADR-0086](docs/adr/0086-renderer-ui-kit.md).

## Open-source dependencies

Every other dependency keeps its own licence; `package-lock.json` lists them. The kit itself depends on
`radix-ui`, `motion`, `lucide-react`, `clsx` and `tailwind-merge`, all permissively licensed.
