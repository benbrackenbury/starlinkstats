import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import manifest from "../app/manifest";

const web = manifest();
assert.equal(web.display, "standalone");
assert.equal(web.launch_handler?.client_mode, "navigate-existing");
assert.equal(web.start_url, "/");
assert.equal(web.scope, "/");
assert.ok(web.name);
assert.ok(web.short_name);
assert.ok(web.id);
assert.equal(web.prefer_related_applications, undefined);

const icons = web.icons ?? [];
assert.ok(
  icons.some(
    (icon) => icon.sizes === "192x192" && icon.type === "image/png" && icon.purpose === "any",
  ),
);
assert.ok(
  icons.some(
    (icon) => icon.sizes === "512x512" && icon.type === "image/png" && icon.purpose === "any",
  ),
);
assert.ok(
  icons.some(
    (icon) => icon.sizes === "512x512" && icon.type === "image/png" && icon.purpose === "maskable",
  ),
);

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../app/globals.css"),
  "utf8",
);
assert.match(css, /--app-height:\s*100dvh/);
assert.match(
  css,
  /@media \(display-mode: standalone\)[\s\S]*--app-height:\s*100vh/,
);
assert.match(
  css,
  /height: calc\(var\(--safari-top-bleed\) \+ var\(--app-height\) \+ var\(--safari-bottom-bleed\)\)/,
);

const bleed = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "./safariBleed.ts"),
  "utf8",
);
assert.match(bleed, /if \(nav\.standalone\) return false/);
assert.match(
  bleed,
  /if\(nav\.standalone\) return;/,
);

const sw = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../../public/sw.js"),
  "utf8",
);
assert.match(sw, /addEventListener\(\s*["']fetch["']/);
assert.match(sw, /caches\.open/);
assert.match(sw, /pathname\.startsWith\("\/api\/"\)/);
assert.match(sw, /no-store/);
assert.match(sw, /waitUntil/);
assert.doesNotMatch(sw, /addEventListener\(\s*["']fetch["']\s*,\s*\(\s*event\s*\)\s*=>\s*\{\s*\}/);

console.log("pwa-check ok");
