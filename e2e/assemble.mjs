// Builds e2e/dist, the frontend of the E2E build: src/ plus the wdio plugin and the fixtures, loaded before the app.
// src/ itself never contains them, so the production frontend is unchanged.
// dist is synced by content: a file is written only when its bytes differ, and a file that is no longer an output is deleted,
// so a run that changes nothing keeps every mtime and cargo (which embeds e2e/dist) has nothing to rebuild.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = `${root}e2e/dist`;
if (!existsSync(`${root}src/js/main.js`)) throw new Error("src/js/main.js is missing: run `npm run build:ts` first");

// The files dist must hold: relative path -> bytes.
const outputs = new Map();

// src/ except src/js: that is tsc's output, and dist/js is the esbuild bundle below.
const collect = (dir, rel) => {
  for (const entry of readdirSync(dir)) {
    const path = `${dir}/${entry}`;
    const name = rel ? `${rel}/${entry}` : entry;
    if (statSync(path).isDirectory()) collect(path, name);
    else outputs.set(name, readFileSync(path));
  }
};
for (const entry of readdirSync(`${root}src`)) {
  if (entry === "js") continue;
  const path = `${root}src/${entry}`;
  if (statSync(path).isDirectory()) collect(path, entry);
  else outputs.set(entry, readFileSync(path));
}

// Bundle the app's modules (~130 files in src/js) so each boot() of a spec loads a few files, not one WKURLSchemeHandler request for each.
// calendar.js and claude-code.js are entry points too, because specs run `import("/js/calendar.js")` and `import("/js/claude-code.js")` at runtime: with splitting, they share the chunks of main.js, so they get the same module instance as the app.
const bundle = await build({
  entryPoints: ["main", "popout", "calendar", "claude-code"].map((name) => `${root}src/js/${name}.js`),
  outdir: `${dist}/js`,
  write: false,
  bundle: true,
  splitting: true,
  format: "esm",
  target: "safari15",
  chunkNames: "chunks/[name]-[hash]",
  logLevel: "warning",
});
for (const file of bundle.outputFiles) outputs.set(file.path.slice(dist.length + 1), Buffer.from(file.contents));

// Still needed: @wdio/tauri-service finds the app through this frontend plugin (its docs: the import must run before the tests), and the Rust side has tauri-plugin-wdio.
outputs.set("wdio-plugin.js", readFileSync(`${root}node_modules/@wdio/tauri-plugin/dist-js/index.js`));
outputs.set("e2e-fixtures.js", readFileSync(`${root}e2e/fixtures.js`));

// Module scripts run in document order: the plugin and the fixtures go before the app's own module, so the app finds their `window.__TAURI__.core` in place.
// `npm run build:ts` has to have run: the app is src/js/main.js, the output of tsc.
// The page of the window of a tab (A-46) is the same: the plugin and the fixtures go before its own module.
for (const [page, module] of [["index.html", "js/main.js"], ["popout.html", "js/popout.js"]]) {
  const app = `<script type="module" src="${module}"></script>`;
  const html = readFileSync(`${root}src/${page}`, "utf8");
  if (!html.includes(app)) throw new Error(`${page}: the app's module tag changed, update e2e/assemble.mjs`);
  outputs.set(page, Buffer.from(html.replace(app, `<script type="module" src="wdio-plugin.js"></script>\n  <script type="module" src="e2e-fixtures.js"></script>\n  ${app}`)));
}

// Write only what differs.
for (const [rel, bytes] of outputs) {
  const path = `${dist}/${rel}`;
  if (existsSync(path) && statSync(path).isFile() && readFileSync(path).equals(bytes)) continue;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

// Delete what is no longer an output, and the directories that empties.
const prune = (dir, rel) => {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    const path = `${dir}/${entry}`;
    const name = rel ? `${rel}/${entry}` : entry;
    if (statSync(path).isDirectory()) {
      prune(path, name);
      if (readdirSync(path).length === 0) rmSync(path, { recursive: true, force: true });
    } else if (!outputs.has(name)) rmSync(path, { force: true });
  }
};
prune(dist, "");
