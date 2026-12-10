import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { clearJwksCache, decodeJwt, emailVerifiedClaim, JwtError, verifyIdToken } from "@/server/auth/oauth/jwt";
import { appleClientSecret, appleUserName, authorizeUrl, configuredProviders, exchangeCode, normalizePem, pkceChallenge, providerConfig, redirectUri } from "@/server/auth/oauth/providers";
import { newFlow, sealFlow, unsealFlow } from "@/server/auth/oauth/flow-state";
import { safeNext } from "@/server/auth/redirect";
import { env, type Env } from "@/server/env";
import { oauthErrorMessage } from "@/lib/oauth-messages";

const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function signJwt(header: Record<string, unknown>, claims: Record<string, unknown>, key: KeyObject): string {
  const input = `${b64u(header)}.${b64u(claims)}`;
  const sig = header.alg === "ES256" ? sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }) : sign("sha256", Buffer.from(input), key);
  return `${input}.${sig.toString("base64url")}`;
}

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const rsaOther = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
const JWKS_URL = "https://keys.example.test/jwks";
const jwks = {
  keys: [
    { ...rsa.publicKey.export({ format: "jwk" }), kid: "rsa1", use: "sig", alg: "RS256" },
    { ...ec.publicKey.export({ format: "jwk" }), kid: "ec1", use: "sig", alg: "ES256" },
  ],
};

const now = Math.floor(Date.now() / 1000);
const good = { iss: "https://issuer.test", aud: "client-123", sub: "user-sub-1", exp: now + 300, iat: now, nonce: "n-abc", email: "a@b.test", email_verified: true };
const opts = { jwksUrl: JWKS_URL, issuers: ["https://issuer.test"], audience: "client-123", nonce: "n-abc" };

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  clearJwksCache();
  fetchMock = vi.fn(async (url: string) => {
    if (url === JWKS_URL) return new Response(JSON.stringify(jwks), { status: 200, headers: { "content-type": "application/json" } });
    return new Response("not found", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("id_token verification (node:crypto + JWKS)", () => {
  it("accepts a valid RS256 token and a valid ES256 token", async () => {
    const t1 = signJwt({ alg: "RS256", kid: "rsa1" }, good, rsa.privateKey);
    expect((await verifyIdToken(t1, opts)).sub).toBe("user-sub-1");
    const t2 = signJwt({ alg: "ES256", kid: "ec1" }, good, ec.privateKey);
    expect((await verifyIdToken(t2, opts)).email).toBe("a@b.test");
  });

  it("caches the JWKS (one fetch for several verifications)", async () => {
    const t = signJwt({ alg: "RS256", kid: "rsa1" }, good, rsa.privateKey);
    await verifyIdToken(t, opts);
    await verifyIdToken(t, opts);
    await verifyIdToken(signJwt({ alg: "ES256", kid: "ec1" }, good, ec.privateKey), opts);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  const reason = async (p: Promise<unknown>) => {
    try { await p; } catch (e) { return e instanceof JwtError ? e.reason : `other:${String(e)}`; }
    return "accepted";
  };

  it("rejects a bad signature (signed by a different key with the same kid)", async () => {
    expect(await reason(verifyIdToken(signJwt({ alg: "RS256", kid: "rsa1" }, good, rsaOther.privateKey), opts))).toBe("signature");
  });
  it("rejects a tampered payload", async () => {
    const [h, , s] = signJwt({ alg: "RS256", kid: "rsa1" }, good, rsa.privateKey).split(".");
    expect(await reason(verifyIdToken(`${h}.${b64u({ ...good, sub: "attacker" })}.${s}`, opts))).toBe("signature");
  });
  it("rejects the wrong audience", async () => {
    expect(await reason(verifyIdToken(signJwt({ alg: "RS256", kid: "rsa1" }, { ...good, aud: "someone-else" }, rsa.privateKey), opts))).toBe("aud");
  });
  it("rejects the wrong issuer", async () => {
    expect(await reason(verifyIdToken(signJwt({ alg: "RS256", kid: "rsa1" }, { ...good, iss: "https://evil.test" }, rsa.privateKey), opts))).toBe("iss");
  });
  it("rejects an expired token (beyond skew)", async () => {
    expect(await reason(verifyIdToken(signJwt({ alg: "ES256", kid: "ec1" }, { ...good, exp: now - 120 }, ec.privateKey), opts))).toBe("exp");
  });
  it("rejects a wrong or missing nonce", async () => {
    expect(await reason(verifyIdToken(signJwt({ alg: "RS256", kid: "rsa1" }, { ...good, nonce: "other" }, rsa.privateKey), opts))).toBe("nonce");
    const { nonce: _n, ...noNonce } = good;
    void _n;
    expect(await reason(verifyIdToken(signJwt({ alg: "RS256", kid: "rsa1" }, noNonce, rsa.privateKey), opts))).toBe("nonce");
  });
  it("rejects alg=none / HS256 and unknown kids", async () => {
    const none = `${b64u({ alg: "none" })}.${b64u(good)}.`;
    expect(await reason(verifyIdToken(none, opts))).toBe("alg");
    expect(await reason(verifyIdToken(`${b64u({ alg: "HS256", kid: "rsa1" })}.${b64u(good)}.AAAA`, opts))).toBe("alg");
    expect(await reason(verifyIdToken(signJwt({ alg: "RS256", kid: "nope" }, good, rsa.privateKey), opts))).toBe("kid");
  });
  it("rejects an ES256 token verified against an RSA kid (key type confusion)", async () => {
    expect(await reason(verifyIdToken(signJwt({ alg: "ES256", kid: "rsa1" }, good, ec.privateKey), opts))).toBe("kid");
  });
  it("rejects garbage", async () => {
    expect(await reason(verifyIdToken("not.a.jwt!", opts))).toBe("malformed");
    expect(() => decodeJwt("a.b")).toThrow(JwtError);
  });
  it("reports a JWKS outage as a jwks error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })));
    expect(await reason(verifyIdToken(signJwt({ alg: "RS256", kid: "rsa1" }, good, rsa.privateKey), opts))).toBe("jwks");
  });
  it("keeps serving stale cached keys when a refresh fails (stale-if-error)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const t = signJwt({ alg: "RS256", kid: "rsa1" }, good, rsa.privateKey);
      const o = { ...opts, now: Date.now() }; // token claims are checked against the real "now"
      await verifyIdToken(t, o);
      const down = vi.fn(async () => new Response("down", { status: 503 }));
      vi.stubGlobal("fetch", down);
      vi.setSystemTime(Date.now() + 2 * 60 * 60e3); // cache expired (TTL 1h)
      expect((await verifyIdToken(t, o)).sub).toBe("user-sub-1");
      expect(down).toHaveBeenCalledTimes(1);
      expect((await verifyIdToken(t, o)).sub).toBe("user-sub-1"); // within cooldown: no refetch
      expect(down).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + 25 * 60 * 60e3); // beyond the max-stale window: give up
      expect(await reason(verifyIdToken(t, o))).toBe("jwks");
    } finally {
      vi.useRealTimers();
    }
  });
  it("refetches once on an unknown kid (key rotation), with a cooldown", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await verifyIdToken(signJwt({ alg: "RS256", kid: "rsa1" }, good, rsa.privateKey), opts);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const rotated = { keys: [...jwks.keys, { ...rsaOther.publicKey.export({ format: "jwk" }), kid: "rsa2", use: "sig", alg: "RS256" }] };
      fetchMock.mockImplementation(async () => new Response(JSON.stringify(rotated), { status: 200 }));
      const t2 = signJwt({ alg: "RS256", kid: "rsa2" }, good, rsaOther.privateKey);
      // Just fetched: the cooldown blocks an immediate refetch.
      expect(await reason(verifyIdToken(t2, opts))).toBe("kid");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + 2 * 60e3);
      expect((await verifyIdToken(t2, opts)).sub).toBe("user-sub-1");
      expect(fetchMock).toHaveBeenCalledTimes(2);
      // Another unknown kid right after: no amplification.
      expect(await reason(verifyIdToken(signJwt({ alg: "RS256", kid: "nope" }, good, rsa.privateKey), opts))).toBe("kid");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it("without a kid, tries every key of the right type", async () => {
    const many = { keys: [{ ...rsaOther.publicKey.export({ format: "jwk" }), kid: "x", use: "sig" }, ...jwks.keys] };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(many), { status: 200 })));
    expect((await verifyIdToken(signJwt({ alg: "RS256" }, good, rsa.privateKey), opts)).sub).toBe("user-sub-1");
    expect((await verifyIdToken(signJwt({ alg: "ES256" }, good, ec.privateKey), opts)).sub).toBe("user-sub-1");
    const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 });
    expect(await reason(verifyIdToken(signJwt({ alg: "RS256" }, good, stranger.privateKey), opts))).toBe("signature");
  });
  it("normalises email_verified (Google boolean, Apple string)", () => {
    expect([emailVerifiedClaim(true), emailVerifiedClaim("true"), emailVerifiedClaim("false"), emailVerifiedClaim(undefined)]).toEqual([true, true, false, false]);
  });
});

describe("Sign in with Apple client secret", () => {
  const pem = ec.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  it("is an ES256 JWT with kid, iss=team, sub=services id, aud=appleid, short exp", () => {
    const t0 = Date.UTC(2026, 11, 9);
    const jwt = appleClientSecret({ teamId: "TEAM123456", clientId: "com.example.web", keyId: "KEY1234567", privateKey: pem }, t0);
    const { header, claims, signingInput, signature } = decodeJwt(jwt);
    expect(header).toEqual({ kid: "KEY1234567", alg: "ES256" });
    expect(claims).toEqual({ iss: "TEAM123456", iat: t0 / 1000, exp: t0 / 1000 + 300, aud: "https://appleid.apple.com", sub: "com.example.web" });
    expect(signature.length).toBe(64);
    expect(verify("sha256", Buffer.from(signingInput), { key: ec.publicKey, dsaEncoding: "ieee-p1363" }, signature)).toBe(true);
  });
  it("accepts a \\n-escaped single-line .p8 and a bare base64 body", () => {
    const escaped = pem.trim().replace(/\n/g, "\\n");
    expect(normalizePem(escaped)).toBe(pem.endsWith("\n") ? pem : `${pem}\n`);
    const bare = pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
    const jwt = appleClientSecret({ teamId: "T", clientId: "c", keyId: "k", privateKey: bare });
    const { signingInput, signature } = decodeJwt(jwt);
    expect(verify("sha256", Buffer.from(signingInput), { key: createPublicKey(ec.publicKey.export({ format: "pem", type: "spki" })), dsaEncoding: "ieee-p1363" }, signature)).toBe(true);
  });
  it("reads the name from Apple's first-login `user` JSON and ignores junk", () => {
    expect(appleUserName(JSON.stringify({ name: { firstName: "Jane", lastName: "Doe" }, email: "x@privaterelay.appleid.com" }))).toBe("Jane Doe");
    expect(appleUserName("{not json")).toBeNull();
    expect(appleUserName(JSON.stringify({ email: "x@y.z" }))).toBeNull();
  });
});

describe("provider config, authorize URL and code exchange", () => {
  const pem = ec.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const e: Env = {
    ...env(), APP_URL: "https://scope.example.test/",
    GOOGLE_CLIENT_ID: "g-client", GOOGLE_CLIENT_SECRET: "g-secret",
    APPLE_CLIENT_ID: "com.example.web", APPLE_TEAM_ID: "TEAM", APPLE_KEY_ID: "KID", APPLE_PRIVATE_KEY: pem,
  };

  it("is off unless every credential is present", () => {
    expect(configuredProviders({ ...env(), GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, APPLE_CLIENT_ID: undefined })).toEqual([]);
    expect(configuredProviders({ ...e, APPLE_KEY_ID: undefined })).toEqual(["google"]);
    expect(configuredProviders(e)).toEqual(["google", "apple"]);
  });

  it("builds Google (PKCE S256) and Apple (form_post) authorize URLs with state + nonce", () => {
    const f = newFlow({ provider: "google", next: "/app", from: "login" });
    const g = new URL(authorizeUrl(providerConfig("google", e)!, f, e));
    expect(g.origin + g.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(g.searchParams.get("redirect_uri")).toBe("https://scope.example.test/api/auth/oauth/google/callback");
    expect(g.searchParams.get("code_challenge")).toBe(pkceChallenge(f.verifier));
    expect(g.searchParams.get("code_challenge_method")).toBe("S256");
    expect(g.searchParams.get("state")).toBe(f.state);
    expect(g.searchParams.get("nonce")).toBe(f.nonce);
    const a = new URL(authorizeUrl(providerConfig("apple", e)!, f, e));
    expect(a.searchParams.get("response_mode")).toBe("form_post");
    expect(a.searchParams.get("scope")).toBe("name email");
    expect(a.searchParams.get("redirect_uri")).toBe(redirectUri("apple", e));
  });

  it("exchanges an Apple code (client secret JWT, no network) and keeps the first-login name", async () => {
    const appleKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const appleJwks = { keys: [{ ...appleKey.publicKey.export({ format: "jwk" }), kid: "apple1", alg: "RS256", use: "sig" }] };
    let tokenBody: URLSearchParams | null = null;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "https://appleid.apple.com/auth/keys") return Response.json(appleJwks);
      if (url === "https://appleid.apple.com/auth/token") {
        tokenBody = new URLSearchParams(String(init?.body));
        const idt = signJwt({ alg: "RS256", kid: "apple1" }, { iss: "https://appleid.apple.com", aud: "com.example.web", sub: "001.apple", exp: now + 600, iat: now, nonce: "nn", email: "abc@privaterelay.appleid.com", email_verified: "true", is_private_email: "true" }, appleKey.privateKey);
        return Response.json({ id_token: idt, access_token: "x" });
      }
      throw new Error(`unexpected fetch ${url}`);
    }));
    const p = await exchangeCode(providerConfig("apple", e)!, { code: "c1", verifier: "v", nonce: "nn", appleUser: JSON.stringify({ name: { firstName: "Sam", lastName: "Field" } }) }, e);
    expect(p).toMatchObject({ provider: "apple", subject: "001.apple", email: "abc@privaterelay.appleid.com", emailVerified: true, name: "Sam Field", isPrivateEmail: true });
    expect(tokenBody!.get("client_id")).toBe("com.example.web");
    expect(decodeJwt(tokenBody!.get("client_secret")!).claims.sub).toBe("com.example.web");
    expect(tokenBody!.get("code_verifier")).toBeNull();
  });

  it("sends the PKCE verifier to Google and surfaces token errors as provider errors", async () => {
    let body: URLSearchParams | null = null;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => { body = new URLSearchParams(String(init?.body)); return Response.json({ error: "invalid_grant" }, { status: 400 }); }));
    await expect(exchangeCode(providerConfig("google", e)!, { code: "c", verifier: "ver-1", nonce: "n" }, e)).rejects.toMatchObject({ code: "provider" });
    expect(body!.get("code_verifier")).toBe("ver-1");
    expect(body!.get("client_secret")).toBe("g-secret");
  });
});

describe("flow cookie, redirects, messages", () => {
  it("seals and unseals; rejects tampering and expiry", () => {
    const f = newFlow({ provider: "apple", next: "/app/projects", from: "login" });
    const sealed = sealFlow(f);
    expect(unsealFlow(sealed)).toEqual(f);
    const [body, mac] = sealed.split(".");
    const forged = Buffer.from(JSON.stringify({ ...f, linkUserId: "00000000-0000-0000-0000-000000000000" })).toString("base64url");
    expect(unsealFlow(`${forged}.${mac}`)).toBeNull();
    expect(unsealFlow(`${body}.x${mac.slice(1)}`)).toBeNull();
    expect(unsealFlow(sealed, Date.now() + 11 * 60e3)).toBeNull();
    expect(unsealFlow(undefined)).toBeNull();
  });
  it("safeNext only allows in-app paths", () => {
    expect(safeNext("/app/projects/1?tab=scope")).toBe("/app/projects/1?tab=scope");
    expect(safeNext("/app")).toBe("/app");
    for (const bad of ["https://evil.test", "//evil.test", "/apple.evil", "/app\\@evil", "/\\evil", "/login", null, 42]) expect(safeNext(bad)).toBe("/app");
  });
  it("maps every callback error code to friendly copy", () => {
    expect(oauthErrorMessage("cancelled", "apple")).toMatchObject({ tone: "info" });
    expect(oauthErrorMessage("registration_closed", "google")!.text).toMatch(/closed/);
    expect(oauthErrorMessage("email_unverified", "google")!.text).toMatch(/Google/);
    expect(oauthErrorMessage("weird", null)!.text).toMatch(/couldn't complete/);
    expect(oauthErrorMessage("link_required", "google")!.text).toMatch(/already exists.*password.*connect Google from Account → Sign-in methods/);
    expect(oauthErrorMessage("signup_rate_limited", "apple")!.text).toMatch(/Too many sign-ups/);
    expect(oauthErrorMessage("link_expired", "apple")!.text).toMatch(/Sign in and try again/);
    expect(oauthErrorMessage(undefined)).toBeNull();
  });
});
