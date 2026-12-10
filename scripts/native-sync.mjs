#!/usr/bin/env node
/**
 * Prepares the native shell and syncs it into the iOS / Android projects.
 *   CAP_SERVER_URL=https://your-domain npm run native:sync
 * 1. Writes native/www (bundled fallback pages) with the server URL filled in.
 * 2. Adds the server host to iOS WKAppBoundDomains (service workers / offline capture in WKWebView).
 * 3. Runs `npx cap sync` (needs Node 24+: the Capacitor CLI requires it).
 */
import { cpSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const FALLBACK_URL = "https://web-production-e32cdd2f.up.railway.app"; // keep in sync with capacitor.config.ts
const url = (process.env.CAP_SERVER_URL || process.env.APP_URL || FALLBACK_URL).trim().replace(/\/+$/, "");
const u = new URL(url);
if (u.protocol !== "https:" && !["localhost", "127.0.0.1", "10.0.2.2"].includes(u.hostname) && !/^192\.168\./.test(u.hostname)) {
  console.error(`Refusing ${url}: the store app must load an https:// URL.`);
  process.exit(1);
}
console.log(`Native shell → ${url}`);

const www = path.join(root, "native/www");
mkdirSync(www, { recursive: true });
for (const f of ["index.html", "offline.html"]) {
  writeFileSync(path.join(www, f), readFileSync(path.join(root, "native/shell", f), "utf8").replaceAll("__SERVER_URL__", url));
}
cpSync(path.join(root, "native/shell/p-mark-128.png"), path.join(www, "p-mark-128.png"));

/** Rewrites a file in place when it exists. */
const patch = (rel, fn) => {
  const f = path.join(root, rel);
  if (!existsSync(f)) return;
  const before = readFileSync(f, "utf8");
  const after = fn(before);
  if (after !== before) {
    writeFileSync(f, after);
    console.log(`  updated ${rel}`);
  }
};
const host = u.hostname;
// iOS: the WebView may only run service workers / the Capacitor bridge on app-bound domains.
patch("ios/App/App/Info.plist", (s) => s.replace(/(<key>WKAppBoundDomains<\/key>\s*<array>)[\s\S]*?(<\/array>)/, `$1\n\t\t<string>${host}</string>\n\t$2`));
// iOS: universal links + shared web credentials.
patch("ios/App/App/App.entitlements", (s) => s.replace(/<string>applinks:[^<]*<\/string>/, `<string>applinks:${host}</string>`).replace(/<string>webcredentials:[^<]*<\/string>/, `<string>webcredentials:${host}</string>`));
// Android: App Links intent filter.
patch("android/app/src/main/AndroidManifest.xml", (s) => s.replace(/(<data android:scheme="https" android:host=")[^"]*(")/, `$1${host}$2`));

if (process.argv.includes("--no-cap")) process.exit(0);
const major = Number(process.versions.node.split(".")[0]);
if (major < 24) {
  console.error(`The Capacitor CLI needs Node 24+ (this is ${process.versions.node}). Install Node 24 and run again.`);
  process.exit(1);
}
execSync("npx cap sync", { stdio: "inherit", cwd: root, env: { ...process.env, CAP_SERVER_URL: url } });
