/**
 * Android App Links (/.well-known/assetlinks.json) and iOS Universal Links
 * (/.well-known/apple-app-site-association). Both are OFF (404) until configured, so the web app
 * never claims an app that doesn't exist yet. Paths that open in the app: the client-facing links a
 * contractor taps on their own phone (/sign/, /invoice/, /invite/) and the app itself (/app/).
 * Pure; unit-tested in tests/unit/push-core.test.ts.
 */
type EnvLike = Record<string, string | undefined>;
const list = (v: string | undefined) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

export const APP_LINK_PATHS = ["/sign/*", "/invoice/*", "/invite/*", "/app/*"] as const;

export function assetLinks(e: EnvLike) {
  const pkg = (e.APP_LINKS_ANDROID_PACKAGE ?? "").trim();
  const fps = list(e.APP_LINKS_ANDROID_SHA256).map((f) => f.toUpperCase());
  if (!/^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/.test(pkg) || !fps.length || fps.some((f) => !/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f))) return null;
  return [{ relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: pkg, sha256_cert_fingerprints: fps } }];
}

export function appleAppSiteAssociation(e: EnvLike) {
  const ids = list(e.APP_LINKS_IOS_APP_IDS);
  if (!ids.length || ids.some((i) => !/^[A-Z0-9]{10}\.[a-zA-Z0-9.-]+$/.test(i))) return null;
  return {
    applinks: { details: [{ appIDs: ids, components: APP_LINK_PATHS.map((p) => ({ "/": p })) }] },
    // Lets the app's WKWebView keep the site's credentials / password autofill.
    webcredentials: { apps: ids },
  };
}
