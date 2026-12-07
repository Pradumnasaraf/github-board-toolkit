#!/usr/bin/env node
// Builds dist/chrome and dist/firefox from the single manifest.json, checks that every file the
// manifest points at exists, and zips both builds (skip the zips with --no-zip).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const COPY = ["src", "assets", "LICENSE", "PRIVACY.md"];
// The add-on ID keeps the old name: Firefox knows an add-on by its ID, so changing it would turn an
// update into a different add-on and existing installs would lose their settings.
const FIREFOX = { id: "qa-github-toolkit@pradumnasaraf.github.io", minVersion: "142.0" };

const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));

function referencedFiles(m) {
  const files = [
    m.background.service_worker,
    m.action.default_popup,
    m.options_ui.page,
    ...Object.values(m.icons),
    ...Object.values(m.action.default_icon || {}),
    ...m.content_scripts.flatMap((c) => [...(c.js || []), ...(c.css || [])]),
  ];
  return [...new Set(files)];
}

// Firefox has no extension service workers: the same script runs as an event page,
// with the shared defaults loaded first through the scripts list.
function firefoxManifest(m) {
  const rest = { ...m };
  delete rest.minimum_chrome_version;
  return {
    ...rest,
    background: { scripts: ["src/shared/defaults.js", m.background.service_worker] },
    browser_specific_settings: {
      gecko: { id: FIREFOX.id, strict_min_version: FIREFOX.minVersion, data_collection_permissions: { required: ["none"] } },
    },
  };
}

function build(target, m) {
  const out = path.join(dist, target);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const entry of COPY) fs.cpSync(path.join(root, entry), path.join(out, entry), { recursive: true });
  fs.writeFileSync(path.join(out, "manifest.json"), `${JSON.stringify(m, null, 2)}\n`);
  return out;
}

const missing = referencedFiles(manifest).filter((f) => !fs.existsSync(path.join(root, f)));
if (missing.length) {
  console.error(`manifest.json points at missing files:\n  ${missing.join("\n  ")}`);
  process.exit(1);
}

const targets = { chrome: manifest, firefox: firefoxManifest(manifest) };
for (const [target, m] of Object.entries(targets)) {
  const dir = build(target, m);
  if (process.argv.includes("--no-zip")) {
    console.log(`built ${path.relative(root, dir)}`);
    continue;
  }
  const zip = path.join(dist, `github-board-toolkit-${manifest.version}-${target}.zip`);
  fs.rmSync(zip, { force: true });
  execFileSync("zip", ["-qrX", zip, "."], { cwd: dir });
  console.log(`built ${path.relative(root, zip)}`);
}
