import "server-only";
import { existsSync } from "node:fs";
import path from "node:path";

const FONT_DIR_CANDIDATES = [
  path.join(process.cwd(), "node_modules", "geist", "dist", "fonts", "geist-sans"),
  path.join(__dirname, "..", "..", "..", "node_modules", "geist", "dist", "fonts", "geist-sans"),
];

/** Directory of the bundled Geist TTFs (PDF renderer + photo markup), or null. */
export function geistDir(): string | null {
  for (const d of FONT_DIR_CANDIDATES) if (existsSync(path.join(d, "Geist-Regular.ttf"))) return d;
  return null;
}
