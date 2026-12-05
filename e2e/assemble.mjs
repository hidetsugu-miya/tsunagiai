// Builds e2e/dist, the frontend of the E2E build: src/ plus the wdio plugin and the fixtures, loaded before the app.
// src/ itself never contains them, so the production frontend is unchanged.
import { cpSync, copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = `${root}e2e/dist`;
if (!existsSync(`${root}src/js/main.js`)) throw new Error("src/js/main.js is missing: run `npm run build:ts` first");
rmSync(dist, { recursive: true, force: true });
cpSync(`${root}src`, dist, { recursive: true });
// Bundle the app's modules (~130 files in src/js) so each boot() of a spec loads a few files, not one WKURLSchemeHandler request for each.
// calendar.js and claude-code.js are entry points too, because specs run `import("/js/calendar.js")` and `import("/js/claude-code.js")` at runtime: with splitting, they share the chunks of main.js, so they get the same module instance as the app.
rmSync(`${dist}/js`, { recursive: true, force: true });
await build({
  entryPoints: ["main", "popout", "calendar", "claude-code"].map((name) => `${root}src/js/${name}.js`),
  outdir: `${dist}/js`,
  bundle: true,
  splitting: true,
  format: "esm",
  target: "safari15",
  chunkNames: "chunks/[name]-[hash]",
  logLevel: "warning",
});
// Still needed: @wdio/tauri-service finds the app through this frontend plugin (its docs: the import must run before the tests), and the Rust side has tauri-plugin-wdio.
copyFileSync(`${root}node_modules/@wdio/tauri-plugin/dist-js/index.js`, `${dist}/wdio-plugin.js`);
copyFileSync(`${root}e2e/fixtures.js`, `${dist}/e2e-fixtures.js`);

// Module scripts run in document order: the plugin and the fixtures go before the app's own module, so the app finds their `window.__TAURI__.core` in place.
// `npm run build:ts` has to have run: the app is src/js/main.js, the output of tsc.
// The page of the window of a tab (A-46) is the same: the plugin and the fixtures go before its own module.
for (const [page, module] of [["index.html", "js/main.js"], ["popout.html", "js/popout.js"]]) {
  const app = `<script type="module" src="${module}"></script>`;
  const html = readFileSync(`${dist}/${page}`, "utf8");
  if (!html.includes(app)) throw new Error(`${page}: the app's module tag changed, update e2e/assemble.mjs`);
  writeFileSync(
    `${dist}/${page}`,
    html.replace(app, `<script type="module" src="wdio-plugin.js"></script>\n  <script type="module" src="e2e-fixtures.js"></script>\n  ${app}`),
  );
}
