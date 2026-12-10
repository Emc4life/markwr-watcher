// Writes the app icons (stored as base64 in icons.base64.json, so the
// repo stays text-only) into public/ for the Vite build to copy to dist/.
// Run automatically before `vite dev` and `vite build` via package.json.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(
  readFileSync(join(dir, "icons.base64.json"), "utf8"),
);
const outDir = join(dir, "..", "public");
mkdirSync(outDir, { recursive: true });
for (const [name, b64] of Object.entries(data)) {
  writeFileSync(join(outDir, name), Buffer.from(b64, "base64"));
  console.log(`wrote public/${name}`);
}
