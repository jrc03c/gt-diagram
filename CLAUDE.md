# GuidedTrack Program Flow

Static, client-side site: drop a GuidedTrack "Package code" zip, get a Mermaid flowchart of `*program:` / `*switch:` references between programs. Design: `docs/superpowers/specs/2026-10-27-gt-program-flow-diagram-design.md`.

## Layout

- `res/js/src/` — pure modules (`zip-entries`, `program-name`, `parse`, `graph`, `mermaid`, `legend-layout`) plus the browser entry `main.mjs`. Keep the pure modules free of DOM access so `node --test` can import them.
- `res/js/bundle.js` — esbuild output, committed, about 5 MB because Mermaid is bundled. Rebuild with `pnpm build` before committing UI changes.
- `test/*.test.mjs` — `node --test`. The e2e test imports Playwright dynamically and skips if absent; never `npm install playwright` in the container.
- `.claude/skills/guidedtrack-builder/` — git submodule of GuidedTrack/GuidedTrackAICodingAgentSkill, the authority on GuidedTrack syntax. Run `git submodule update --init` after cloning. `AGENTS.md` points non-Claude agents here.
- Deployed by GitHub Pages from the `main` branch root (`.nojekyll` disables Jekyll), so `res/js/bundle.js` must be committed and current. Live site: https://jrc03c.github.io/gt-diagram/

## Facts that are easy to get wrong

- GuidedTrack zips store UTF-8 names without the UTF-8 flag; `fixZipName` in `zip-entries.mjs` repairs fflate's Latin-1 decoding. A `/` in a program name is U+2215 in the file name.
- Newer GuidedTrack zips put entry sizes in Zip64 extra fields (32-bit size fields are `0xFFFFFFFF`) with no Zip64 end record. fflate below 0.8.4 ignores those extras and tries to allocate 4 GiB per entry, which Chrome refuses and Firefox / Node tolerate, so a zip bug can pass `node --test` and still fail in Chrome.
- Mermaid 12.2 renders `#quot;`-style entity codes as garbage; labels use HTML entities (`&quot;`, `&lt;`, `&gt;`, `&amp;`) instead.
- Mermaid output must stay deterministic (ids in code-point order of name, nodes before edges) because tests compare exact strings.
- `sizeDiagram` in `main.mjs` sets the SVG's pixel size from the "Size" select (fit width, the default; fit height; fit window; actual size) and never enlarges past natural size. The diagram box has no height of its own, so "height" means what is left of the window after the toolbar and legend. It reruns on window resize and via a `ResizeObserver`.
- Exported SVG / PNG get the legend drawn underneath as native SVG (`buildLegend`), with its wording read from the `.legend` list in `index.html`. Style those elements through `style`, not presentation attributes, or Mermaid's embedded stylesheet can override them. The viewBox origin is not always `0 0`.
- Mermaid is initialised with top-level `htmlLabels: false` so labels are SVG `<text>` (one `tspan.row` per wrapped line), not HTML in `foreignObject`. HTML labels taint the canvas and break the PNG export. In text mode `&quot;` is not decoded, so `fixQuotes` patches the rendered text nodes.
- `*.zip` is gitignored on purpose: sample zips contain the user's program source.
- `*program:` / `*switch:` names are literal text: in the GuidedTrack compiler both nodes use `RawInlineText`, not the interpolating `InlineText`, so `{variable}` is never substituted. Do not add "dynamic target" handling; a braces name is just a missing program.
- GuidedTrack's "Package code" zip includes every transitively referenced program the downloading user can read (`Contents#zip` in the Rails app), so missing programs mean no read access, not necessarily foreign ownership.
- `guidedtrack-web/` is a temporary, untracked copy of the GuidedTrack Rails app for reference. It is gitignored and excluded from lint and tests (`pnpm test` is scoped to `test/*.test.mjs` for that reason).
- ESLint's `css/use-baseline` rule rejects non-baseline CSS (e.g. `resize`, `ui-monospace`); `docs/` is excluded from lint and prettier.

## Commands

`pnpm build`, `pnpm watch`, `pnpm serve`, `pnpm test`, `pnpm lint`. Real-zip check: `GT_SAMPLE_ZIP=./some.zip pnpm test`.
