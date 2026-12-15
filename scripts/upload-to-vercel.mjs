// Uploads the standalone app's source files to Vercel (one upload_file
// call per file — a single CLI argument is capped near 128KB, so the
// whole project cannot go inline in one create_deployment call), then
// writes the create_deployment arguments (file references by SHA1) to
// /tmp/deploy-args2.json for a separate create_deployment step.
// package-lock.json is intentionally omitted: at 172KB its base64
// would not fit one argument either, and Vercel resolves the pinned
// ranges in package.json on install.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

const TEAM = "team_AknjPItCZAB5YIowh1OEjYIQ";
const ROOT = "/home/hatch/workspace/market-watcher-standalone";

function listFiles() {
  const roots = [
    "package.json",
    "vite.config.ts",
    "tsconfig.json",
    "index.html",
    "vercel.json",
    "README.md",
    "LICENSE",
    ".gitignore",
  ];
  const out = [...roots];
  const walk = (d) => {
    for (const name of readdirSync(join(ROOT, d))) {
      const p = join(d, name);
      if (statSync(join(ROOT, p)).isDirectory()) {
        walk(p);
      } else {
        out.push(p);
      }
    }
  };
  for (const d of ["src", "api", "public", "scripts"]) walk(d);
  return out.filter(
    (p) =>
      p !== "scripts/test-live.ts" &&
      p !== "scripts/test-lock.ts" &&
      p !== "scripts/test-yes-start.ts" &&
      p !== "scripts/test-level.ts" &&
      p !== "scripts/test-scoreboard.ts" &&
      p !== "scripts/test-phase23.ts" &&
      p !== "scripts/test-golden.ts" &&
      p !== "scripts/test-audit-fix.ts" &&
      !p.startsWith("scripts/fixtures/") &&
      p !== "scripts/upload-to-vercel.mjs" &&
      !p.endsWith(".png"), // icons are generated at build time
  );
}

const files = [];
for (const rel of listFiles()) {
  const data = readFileSync(join(ROOT, rel));
  const sha = createHash("sha1").update(data).digest("hex");
  const args = {
    teamId: TEAM,
    contentLength: data.length,
    requestBody: data.toString("base64"),
    xVercelDigest: sha,
  };
  const out = execFileSync(
    "/opt/hatch/bin/vercel",
    ["call-tool", "--name", "upload_file", "--arguments-json", JSON.stringify(args)],
    { encoding: "utf8", timeout: 120000 },
  );
  const parsed = JSON.parse(out);
  const text = parsed?.content?.[0]?.text ?? "";
  const result = JSON.parse(text).result ?? {};
  if (!result.uploaded) {
    throw new Error(`upload failed for ${rel}: ${text}`);
  }
  files.push({ file: rel, sha, size: data.length });
  console.log(`uploaded ${rel} (${data.length} bytes, sha ${sha.slice(0, 12)})`);
}

const deployArgs = {
  teamId: TEAM,
  requestBody: {
    name: "market-watcher",
    target: "production",
    files,
  },
};
writeFileSync("/tmp/deploy-args2.json", JSON.stringify(deployArgs));
console.log(`\n${files.length} files uploaded; deployment args written to /tmp/deploy-args2.json`);
