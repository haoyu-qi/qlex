/**
 * Stages QLEX's shared vanilla frontend (`desktop/ui`, `desktop/vendor`, `docs/assets/brand`)
 * into `qlex-client/dist-ui/` while preserving exact relative paths so both Electron and
 * Tauri v2 load the exact same HTML/CSS/JS assets cleanly.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const outDir = path.join(rootDir, "dist-ui");

const copies = [
    ["desktop/ui", "desktop/ui"],
    ["desktop/vendor", "desktop/vendor"],
    ["docs/assets/brand", "docs/assets/brand"],
];

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

for (const [srcRel, dstRel] of copies) {
    const src = path.join(rootDir, srcRel);
    const dst = path.join(outDir, dstRel);
    if (!fs.existsSync(src)) continue;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
}

console.log(`Prepared Tauri frontend assets in ${outDir}`);
