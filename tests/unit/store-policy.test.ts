import { describe, it, expect } from "vitest";
import { runInNewContext } from "node:vm";
import {
  PURCHASE_RESTRICTED_PLATFORMS, isStoreBlockedPath, purchaseUiAllowed, shellPlatformFromUserAgent, storeClassScript, STORE_FEATURE_NOTE, STORE_PLAN_NOTE,
} from "@/lib/store-policy";
import { companyNameMatches, DELETION_KEEPS, DELETION_REMOVES, isDeleteConfirmation, orgDeletionOutcome } from "@/lib/account-deletion";

const IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 PaporwerkScopeApp/1";
const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36 PaporwerkScopeApp/1";
const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";

/** Runs the pre-paint script against a fake document and returns the classes it added. */
function classesFor(ua: string) {
  const added = new Set<string>();
  runInNewContext(storeClassScript(), { navigator: { userAgent: ua }, document: { documentElement: { classList: { add: (...c: string[]) => c.forEach((x) => added.add(x)) } } } });
  return [...added].sort();
}

describe("store policy (native shell gating)", () => {
  it("detects the shell platform from the app's user-agent mark only", () => {
    expect(shellPlatformFromUserAgent(IOS)).toBe("ios");
    expect(shellPlatformFromUserAgent(ANDROID)).toBe("android");
    expect(shellPlatformFromUserAgent(SAFARI)).toBe("web");
    expect(shellPlatformFromUserAgent(null)).toBe("web");
    expect(shellPlatformFromUserAgent("")).toBe("web");
  });

  it("hides purchase UI on iOS and Android (conservative), shows it on the web", () => {
    expect(purchaseUiAllowed("web")).toBe(true);
    expect(purchaseUiAllowed("ios")).toBe(false);
    expect(purchaseUiAllowed("android")).toBe(false);
    expect([...PURCHASE_RESTRICTED_PLATFORMS].sort()).toEqual(["android", "ios"]);
  });

  it("blocks the plan-selling marketing pages only", () => {
    for (const p of ["/pricing", "/pricing/", "/about", "/about/team"]) expect(isStoreBlockedPath(p)).toBe(true);
    for (const p of ["/privacy", "/support", "/account-deletion", "/app/more/plan", "/pricingx", "/aboutus"]) expect(isStoreBlockedPath(p)).toBe(false);
  });

  it("pre-paint script marks <html> inside the app and leaves browsers alone", () => {
    expect(classesFor(IOS)).toEqual(["native-ios", "native-shell", "store-restricted"]);
    expect(classesFor(ANDROID)).toEqual(["native-android", "native-shell", "store-restricted"]);
    expect(classesFor(SAFARI)).toEqual([]);
  });

  it("neutral notes never point to buying", () => {
    for (const t of [STORE_PLAN_NOTE, STORE_FEATURE_NOTE]) {
      expect(t).not.toMatch(/\$|upgrade|buy|price|subscribe|web|paporwerk\.com|http/i);
    }
  });
});

describe("account deletion rules", () => {
  it("decides per company: delete, leave or blocked", () => {
    expect(orgDeletionOutcome({ role: "owner", memberCount: 1, ownerCount: 1 })).toBe("delete_company");
    expect(orgDeletionOutcome({ role: "member", memberCount: 1, ownerCount: 0 })).toBe("delete_company");
    expect(orgDeletionOutcome({ role: "owner", memberCount: 3, ownerCount: 1 })).toBe("blocked");
    expect(orgDeletionOutcome({ role: "owner", memberCount: 3, ownerCount: 2 })).toBe("leave");
    expect(orgDeletionOutcome({ role: "admin", memberCount: 3, ownerCount: 1 })).toBe("leave");
    expect(orgDeletionOutcome({ role: "field_tech", memberCount: 2, ownerCount: 1 })).toBe("leave");
  });

  it("typed confirmations", () => {
    expect(isDeleteConfirmation("DELETE")).toBe(true);
    expect(isDeleteConfirmation("  delete ")).toBe(true);
    expect(isDeleteConfirmation("DELET")).toBe(false);
    expect(isDeleteConfirmation(null)).toBe(false);
    expect(companyNameMatches(" northline  renovation ", "Northline Renovation")).toBe(true);
    expect(companyNameMatches("Northline", "Northline Renovation")).toBe(false);
  });

  it("explains both what is deleted and what is kept", () => {
    expect(DELETION_REMOVES.join(" ")).toMatch(/every session/);
    expect(DELETION_KEEPS.join(" ")).toMatch(/signed/);
  });
});

describe("proxy: plan-selling pages inside the app", () => {
  it("redirects /pricing and /about to the app's start screen only for the app user agent", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("@/proxy");
    const req = (p: string, ua: string) => new NextRequest(`https://scope.test${p}`, { headers: { "user-agent": ua } });
    for (const p of ["/pricing", "/about"]) {
      const r = proxy(req(p, IOS));
      expect(r.status).toBe(307);
      expect(r.headers.get("location")).toBe("https://scope.test/welcome");
      expect(proxy(req(p, ANDROID)).status).toBe(307);
      expect(proxy(req(p, SAFARI)).headers.get("location")).toBeNull();
    }
    expect(proxy(req("/privacy", IOS)).headers.get("location")).toBeNull();
  });
});
