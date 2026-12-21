/**
 * Sets up a fresh clone: copies the recommended VS Code files from
 * `.vscode/recommended` into `.vscode` (they're gitignored there, so each
 * developer can change their own copy), keeping any that already exist.
 *
 * Runs with plain `node` (type stripping) and only imports Node built-ins.
 *
 * Usage: npm run setup
 */

import { copyFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { styleText } from "node:util";

/** The `.vscode` folder, from this script's location. */
const VSCODE = fileURLToPath(new URL("../.vscode/", import.meta.url));

/** The recommended VS Code files that are copied into `.vscode`. */
const VSCODE_FILES = ["settings.json", "tasks.json"];

for (const file of VSCODE_FILES) {
  const target = `${VSCODE}${file}`;
  if (existsSync(target)) {
    console.log(
      `${styleText("dim", "–")} .vscode/${file} ${styleText("dim", "(exists, kept)")}`,
    );
    continue;
  }
  copyFileSync(`${VSCODE}recommended/${file}`, target);
  console.log(`${styleText("green", "✓")} .vscode/${file}`);
}
