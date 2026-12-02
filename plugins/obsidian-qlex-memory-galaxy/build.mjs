#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const enginePath = path.join(repoRoot, "qlex-client/desktop/ui/memory-galaxy-3d.js");
const pluginSrcPath = path.join(__dirname, "src-plugin.js");
const outMainPath = path.join(__dirname, "main.js");

const engineSource = fs.readFileSync(enginePath, "utf8");
const pluginSource = fs.readFileSync(pluginSrcPath, "utf8");

// Inline the shared zero-dependency 3D Galaxy Engine cleanly inside main.js so Obsidian Desktop
// never depends on relative require() resolution inside .obsidian/plugins/.
const bundled = [
    "/* Auto-bundled QLEX Memory Galaxy 3D Obsidian Plugin (Zero external dependencies) */",
    '"use strict";',
    "",
    "const QlexMemoryGalaxyEngine = (() => {",
    "    const module = { exports: {} };",
    "    const exports = module.exports;",
    engineSource.replace(/^"use strict";\s*/, ""),
    "    return module.exports;",
    "})();",
    "",
    pluginSource.replace(/^"use strict";\s*/, ""),
].join("\n");

fs.writeFileSync(outMainPath, bundled, "utf8");
console.log(`Built ${outMainPath} (${bundled.length} bytes)`);

// Optional: deploy directly into user's Obsidian vault plugin directory if --install is passed
if (process.argv.includes("--install")) {
    const vaultArgIdx = process.argv.indexOf("--vault");
    const vaultDir = vaultArgIdx >= 0 && process.argv[vaultArgIdx + 1]
        ? process.argv[vaultArgIdx + 1]
        : path.join(os.homedir(), "Documents", "日常工作", "个人知识库");
    const targetDir = path.join(vaultDir, ".obsidian", "plugins", "qlex-memory-galaxy");
    fs.mkdirSync(targetDir, { recursive: true });
    for (const f of ["manifest.json", "main.js", "styles.css"]) {
        fs.copyFileSync(path.join(__dirname, f), path.join(targetDir, f));
    }
    console.log(`Installed Obsidian plugin to ${targetDir}`);
}
