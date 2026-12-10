/**
 * In-memory fake of the Intuit (OAuth 2.0 + QuickBooks Online Accounting API v3) and Google
 * (OAuth 2.0 + Calendar API v3) endpoints Paporwerk Scope uses. NO real service is ever contacted.
 *
 *  - `createMockProviders()` → { state, handle(method, url, headers, body) → {status, headers, body} }
 *    Routes on the URL PATH only, so the integration tests can feed it every fetch() regardless of host.
 *  - `startMockServer(port)` (e2e) → an http server around the same handler; point the app at it with
 *    QBO_OAUTH_BASE / QBO_API_BASE / GOOGLE_OAUTH_BASE / GOOGLE_CALENDAR_API_BASE.
 *
 * Behaviour that matters to the tests: requestid replay (QBO idempotency), SyncToken checks (5010),
 * invalid_grant on unknown refresh tokens, rotated refresh tokens, 409 on duplicate Google event ids,
 * If-Match / 412 on etags, and one-shot injected failures (`state.failNext.push({ match, status, headers, body })`).
 */
import http from "node:http";

export function createMockProviders(opts = {}) {
  const realmId = opts.realmId ?? "9341453051234567";
  const state = {
    realmId,
    companyName: opts.companyName ?? "Sandbox Company_US_1",
    country: "US",
    calls: [],
    failNext: [],
    qbo: { accessTokens: new Set(), refreshTokens: new Set(), revoked: [], customers: [], invoices: [], payments: [], items: [
      { Id: "1", Name: "Services", FullyQualifiedName: "Services", Type: "Service", Active: true, IncomeAccountRef: { value: "79", name: "Services" } },
      { Id: "21", Name: "Remodeling", FullyQualifiedName: "Remodeling", Type: "Service", Active: true, IncomeAccountRef: { value: "80", name: "Construction Income" } },
      { Id: "11", Name: "Pump", FullyQualifiedName: "Pump", Type: "Inventory", Active: true, IncomeAccountRef: { value: "79", name: "Sales" } },
    ], requestIds: new Map(), seq: 100, tokenCalls: 0 },
    google: { accessTokens: new Set(), refreshTokens: new Set(), revoked: [], calendars: new Map(), seq: 1, tokenCalls: 0, grantScopes: null },
    codes: new Map(),
  };
  const tok = (p) => `${p}_${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  const json = (status, body, headers = {}) => ({ status, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? "" : JSON.stringify(body) });
  const fault = (status, code, message, detail) => json(status, { Fault: { Error: [{ Message: message, Detail: detail ?? message, code: String(code) }], type: "ValidationFault" }, time: new Date().toISOString() });
  const nextId = () => String(++state.qbo.seq);
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

  function issueQbo() {
    const a = tok("qbo_at"), r = tok("qbo_rt");
    state.qbo.accessTokens.add(a);
    state.qbo.refreshTokens.add(r);
    return { access_token: a, refresh_token: r, token_type: "bearer", expires_in: 3600, x_refresh_token_expires_in: 8726400 };
  }
  function issueGoogle(withRefresh, clientId) {
    const a = tok("g_at");
    state.google.accessTokens.add(a);
    const out = { access_token: a, token_type: "Bearer", expires_in: 3599, scope: state.google.grantScopes ?? "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.app.created" };
    if (withRefresh) {
      const r = tok("g_rt");
      state.google.refreshTokens.add(r);
      out.refresh_token = r;
      out.id_token = `${b64u({ alg: "RS256", kid: "mock" })}.${b64u({ iss: "https://accounts.google.com", aud: clientId, sub: "1098765432101234567890", email: opts.googleEmail ?? "crew.member@gmail.test", email_verified: true, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
    }
    return out;
  }

  function handle(method, rawUrl, headers = {}, body = "") {
    const r = route(method, rawUrl, headers, body);
    state.calls[state.calls.length - 1].status = r.status;
    return r;
  }

  function route(method, rawUrl, headers = {}, body = "") {
    const u = new URL(rawUrl, "http://mock.local");
    const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
    const call = { method, path: u.pathname, query: Object.fromEntries(u.searchParams), headers: h, body };
    state.calls.push(call);
    const inject = state.failNext.findIndex((f) => (typeof f.match === "function" ? f.match(call) : call.path.includes(f.match)));
    if (inject >= 0) {
      const [f] = state.failNext.splice(inject, 1);
      return { status: f.status, headers: { "content-type": "application/json", ...(f.headers ?? {}) }, body: f.body === undefined ? "{}" : JSON.stringify(f.body) };
    }
    const form = () => new URLSearchParams(body);
    const parsed = () => { try { return JSON.parse(body || "{}"); } catch { return {}; } };

    /* ── Intuit OAuth ── */
    if (u.pathname === "/connect/oauth2") {
      const code = tok("qbo_code");
      state.codes.set(code, "qbo");
      const back = new URL(u.searchParams.get("redirect_uri"));
      back.searchParams.set("code", code);
      back.searchParams.set("state", u.searchParams.get("state") ?? "");
      back.searchParams.set("realmId", state.realmId);
      return { status: 302, headers: { location: back.toString() }, body: "" };
    }
    if (u.pathname === "/oauth2/v1/tokens/bearer" && method === "POST") {
      if (!(h.authorization ?? "").startsWith("Basic ")) return json(401, { error: "invalid_client" });
      state.qbo.tokenCalls++;
      const f = form();
      if (f.get("grant_type") === "authorization_code") {
        if (state.codes.get(f.get("code")) !== "qbo" && !String(f.get("code")).startsWith("test-code")) return json(400, { error: "invalid_grant" });
        state.codes.delete(f.get("code"));
        return json(200, issueQbo());
      }
      if (f.get("grant_type") === "refresh_token") {
        const rt = f.get("refresh_token");
        if (!state.qbo.refreshTokens.has(rt)) return json(400, { error: "invalid_grant" });
        state.qbo.refreshTokens.delete(rt); // Intuit rotates refresh tokens
        return json(200, issueQbo());
      }
      return json(400, { error: "unsupported_grant_type" });
    }
    if (u.pathname === "/v2/oauth2/tokens/revoke" && method === "POST") {
      const t = parsed().token;
      state.qbo.revoked.push(t);
      state.qbo.refreshTokens.delete(t);
      return { status: 200, headers: {}, body: "" };
    }

    /* ── QBO Accounting API ── */
    const m = /^\/v3\/company\/([^/]+)\/(.+)$/.exec(u.pathname);
    if (m) {
      const auth = (h.authorization ?? "").replace(/^Bearer /, "");
      if (!state.qbo.accessTokens.has(auth)) return json(401, { fault: { error: [{ message: "message=AuthenticationFailed", code: "3200" }] } });
      if (m[1] !== state.realmId) return fault(403, 3100, "ApplicationAuthorizationFailed");
      if (!u.searchParams.get("minorversion")) return fault(400, 2000, "minorversion missing");
      const rid = u.searchParams.get("requestid");
      if (rid && state.qbo.requestIds.has(rid)) return state.qbo.requestIds.get(rid);
      const res = qboApi(method, m[2], u, parsed());
      if (rid && res.status === 200) state.qbo.requestIds.set(rid, res);
      return res;
    }

    /* ── Google OAuth ── */
    if (u.pathname === "/o/oauth2/v2/auth") {
      const code = tok("g_code");
      state.codes.set(code, { kind: "google", challenge: u.searchParams.get("code_challenge") });
      const back = new URL(u.searchParams.get("redirect_uri"));
      back.searchParams.set("code", code);
      back.searchParams.set("state", u.searchParams.get("state") ?? "");
      back.searchParams.set("scope", u.searchParams.get("scope") ?? "");
      return { status: 302, headers: { location: back.toString() }, body: "" };
    }
    if (u.pathname === "/token" && method === "POST") {
      state.google.tokenCalls++;
      const f = form();
      if (!f.get("client_secret")) return json(401, { error: "invalid_client" });
      if (f.get("grant_type") === "authorization_code") {
        const c = f.get("code");
        if (!(state.codes.get(c)?.kind === "google" || String(c).startsWith("test-code"))) return json(400, { error: "invalid_grant" });
        if (!f.get("code_verifier")) return json(400, { error: "invalid_request", error_description: "Missing code verifier" });
        state.codes.delete(c);
        return json(200, issueGoogle(true, f.get("client_id")));
      }
      if (f.get("grant_type") === "refresh_token") {
        if (!state.google.refreshTokens.has(f.get("refresh_token"))) return json(400, { error: "invalid_grant" });
        return json(200, issueGoogle(false));
      }
      return json(400, { error: "unsupported_grant_type" });
    }
    if (u.pathname === "/revoke" && method === "POST") {
      const t = form().get("token");
      state.google.revoked.push(t);
      state.google.refreshTokens.delete(t);
      return { status: 200, headers: {}, body: "" };
    }

    /* ── Google Calendar API ── */
    if (u.pathname.startsWith("/calendar/v3/")) {
      const auth = (h.authorization ?? "").replace(/^Bearer /, "");
      if (!state.google.accessTokens.has(auth)) return json(401, { error: { code: 401, message: "Invalid Credentials", errors: [{ reason: "authError" }] } });
      return calendarApi(method, decodeURIComponent(u.pathname.slice("/calendar/v3".length)), h, parsed());
    }
    return json(404, { error: "mock: no route", path: u.pathname });
  }

  function qboApi(method, rest, u, b) {
    const q = state.qbo;
    if (method === "GET" && rest === "query") {
      const query = u.searchParams.get("query") ?? "";
      const str = (re) => { const x = re.exec(query); return x ? x[1].replace(/\\'/g, "'").replace(/\\\\/g, "\\") : null; };
      if (/from Customer/i.test(query)) {
        const name = str(/DisplayName = '((?:[^'\\]|\\.)*)'/);
        const email = str(/PrimaryEmailAddr = '((?:[^'\\]|\\.)*)'/);
        const found = q.customers.filter((c) => (name !== null ? c.DisplayName === name : true) && (email !== null ? c.PrimaryEmailAddr?.Address === email : true));
        return json(200, { QueryResponse: found.length ? { Customer: found, startPosition: 1, maxResults: found.length } : {}, time: new Date().toISOString() });
      }
      if (/from Item/i.test(query)) return json(200, { QueryResponse: { Item: q.items, startPosition: 1, maxResults: q.items.length } });
      if (/from Preferences/i.test(query)) return json(200, { QueryResponse: { Preferences: [{ CurrencyPrefs: { HomeCurrency: { value: "USD" } } }] } });
      return fault(400, 4000, "QueryParserError");
    }
    if (method === "GET" && rest.startsWith("companyinfo/")) return json(200, { CompanyInfo: { CompanyName: state.companyName, Country: state.country, Id: "1" } });
    if (method === "POST" && rest === "customer") {
      if (!b.DisplayName) return fault(400, 2020, "Required param missing");
      if (q.customers.some((c) => c.DisplayName === b.DisplayName)) return fault(400, 6240, "Duplicate Name Exists Error", "The name supplied already exists.");
      const c = { ...b, Id: nextId(), SyncToken: "0", Active: true };
      q.customers.push(c);
      return json(200, { Customer: c });
    }
    const getOne = (list, kind) => {
      const id = rest.split("/")[1];
      const x = list.find((i) => i.Id === id);
      return x ? json(200, { [kind]: x }) : fault(400, 610, "Object Not Found");
    };
    if (method === "GET" && rest.startsWith("invoice/")) return getOne(q.invoices, "Invoice");
    if (method === "GET" && rest.startsWith("payment/")) return getOne(q.payments, "Payment");
    if (method === "POST" && rest === "invoice") {
      const op = u.searchParams.get("operation");
      if (op === "void" || b.Id) {
        const cur = q.invoices.find((i) => i.Id === b.Id);
        if (!cur) return fault(400, 610, "Object Not Found");
        if (cur.SyncToken !== b.SyncToken) return fault(400, 5010, "Stale Object Error", "You and another user were working on the same thing.");
        if (op === "void") Object.assign(cur, { voided: true, TotalAmt: 0, Balance: 0, PrivateNote: "Voided" });
        else Object.assign(cur, { ...b, sparse: undefined });
        cur.SyncToken = String(Number(cur.SyncToken) + 1);
        return json(200, { Invoice: cur });
      }
      if (!b.CustomerRef?.value || !Array.isArray(b.Line) || !b.Line.length) return fault(400, 2020, "Required param missing");
      const lines = b.Line.map((l, i) => ({ ...l, Id: String(i + 1), LineNum: i + 1 }));
      const sum = lines.reduce((s, l) => s + Math.round(Number(l.Amount) * 100), 0);
      const tax = b.TxnTaxDetail?.TotalTax !== undefined ? Math.round(Number(b.TxnTaxDetail.TotalTax) * 100) : 0;
      const inv = { ...b, Line: [...lines, { Amount: sum / 100, DetailType: "SubTotalLineDetail" }], Id: nextId(), SyncToken: "0", TotalAmt: (sum + tax) / 100, Balance: (sum + tax) / 100 };
      q.invoices.push(inv);
      return json(200, { Invoice: inv });
    }
    if (method === "POST" && rest === "payment") {
      if (u.searchParams.get("include") === "void") {
        const cur = q.payments.find((p) => p.Id === b.Id);
        if (!cur) return fault(400, 610, "Object Not Found");
        if (cur.SyncToken !== b.SyncToken) return fault(400, 5010, "Stale Object Error");
        Object.assign(cur, { voided: true, TotalAmt: 0, SyncToken: String(Number(cur.SyncToken) + 1) });
        return json(200, { Payment: cur });
      }
      const inv = q.invoices.find((i) => i.Id === b.Line?.[0]?.LinkedTxn?.[0]?.TxnId);
      if (!inv) return fault(400, 6000, "Invalid linked transaction");
      const p = { ...b, Id: nextId(), SyncToken: "0" };
      q.payments.push(p);
      inv.Balance = Math.round((Number(inv.Balance) - Number(b.TotalAmt)) * 100) / 100;
      return json(200, { Payment: p });
    }
    return fault(400, 4000, `mock: unsupported ${method} ${rest}`);
  }

  function calendarApi(method, path, h, b) {
    const g = state.google;
    if (method === "POST" && path === "/calendars") {
      const id = `pw${g.seq++}abc@group.calendar.google.com`;
      const cal = { id, summary: b.summary, timeZone: b.timeZone, events: new Map() };
      g.calendars.set(id, cal);
      return json(200, { kind: "calendar#calendar", id, summary: b.summary, timeZone: b.timeZone, etag: `"c${g.seq}"` });
    }
    const cm = /^\/calendars\/([^/]+)(\/events(?:\/([^/]+))?)?$/.exec(path);
    if (!cm) return json(404, { error: { code: 404, message: "Not Found" } });
    const cal = g.calendars.get(cm[1]);
    if (!cal) return json(404, { error: { code: 404, message: "Not Found", errors: [{ reason: "notFound" }] } });
    if (!cm[2]) return method === "GET" ? json(200, { id: cal.id, summary: cal.summary, timeZone: cal.timeZone }) : json(405, {});
    const evId = cm[3];
    const etag = () => `"${Date.now()}${g.seq++}"`;
    if (method === "POST" && !evId) {
      if (b.id && cal.events.has(b.id)) return json(409, { error: { code: 409, message: "The requested identifier already exists.", errors: [{ reason: "duplicate" }] } });
      const ev = { ...b, id: b.id ?? `ev${g.seq++}`, etag: etag(), status: "confirmed" };
      cal.events.set(ev.id, ev);
      return json(200, ev);
    }
    const ev = evId ? cal.events.get(evId) : null;
    if (method === "PUT") {
      if (!ev) return json(404, { error: { code: 404, message: "Not Found" } });
      if (h["if-match"] && h["if-match"] !== ev.etag) return json(412, { error: { code: 412, message: "Precondition Failed" } });
      const nv = { ...b, id: ev.id, etag: etag() };
      cal.events.set(ev.id, nv);
      return json(200, nv);
    }
    if (method === "DELETE") {
      if (!ev || ev.status === "cancelled") return json(410, { error: { code: 410, message: "Resource has been deleted" } });
      ev.status = "cancelled";
      return { status: 204, headers: {}, body: "" };
    }
    if (method === "GET" && ev) return json(200, ev);
    return json(404, { error: { code: 404, message: "Not Found" } });
  }

  /** Live (non-cancelled) events in a calendar. */
  const liveEvents = (calId) => [...(state.google.calendars.get(calId)?.events.values() ?? [])].filter((e) => e.status !== "cancelled");
  return { state, handle, liveEvents };
}

export function startMockServer(port = 0, opts = {}) {
  const mock = createMockProviders(opts);
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const r = mock.handle(req.method, req.url, req.headers, Buffer.concat(chunks).toString("utf8"));
      res.writeHead(r.status, r.headers);
      res.end(r.body);
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ ...mock, server, port: server.address().port, close: () => new Promise((r) => server.close(r)) })));
}
