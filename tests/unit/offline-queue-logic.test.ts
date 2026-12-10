import { describe, it, expect } from "vitest";
import { classifyResponse, classifyStatus, countQueue, flushable, ownerMatches, stampOwner, syncLabel, syncState, QUEUE_ORG_FIELD, QUEUE_USER_FIELD } from "@/lib/offline/queue-logic";

const me = { userId: "u1", orgId: "o1" };
const other = { userId: "u2", orgId: "o1" };

describe("offline queue logic", () => {
  it("classifies server responses", () => {
    for (const s of [200, 201, 204, 409]) expect(classifyStatus(s)).toBe("done");
    for (const s of [0, 401, 408, 429, 500, 502, 503]) expect(classifyStatus(s)).toBe("retry");
    for (const s of [400, 403, 404, 413, 422]) expect(classifyStatus(s)).toBe("rejected");
  });

  it("treats a queue-owner mismatch (403 queue_owner) as held, other 403s as rejected", () => {
    expect(classifyResponse(403, "queue_owner")).toBe("held");
    expect(classifyResponse(403, "forbidden")).toBe("rejected");
    expect(classifyResponse(403, null)).toBe("rejected");
    expect(classifyResponse(401, "queue_owner")).toBe("retry");
    expect(classifyResponse(200)).toBe("done");
  });

  it("the service worker mirrors classifyResponse", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(`${process.cwd()}/public/sw.js`, "utf8");
    const body = src.slice(src.indexOf("function classify("), src.indexOf("function ownerMatches("));
    const classify = new Function("QUEUE_OWNER_CODE", `${body}; return classify;`)("queue_owner") as (s: number, c?: string | null) => string;
    for (const [s, c] of [[200, null], [409, null], [401, null], [403, "queue_owner"], [403, "forbidden"], [400, null], [503, null]] as const)
      expect(classify(s, c)).toBe(classifyResponse(s, c));
  });

  it("matches owners: unstamped always, stamped only for the same user and org", () => {
    expect(ownerMatches(null, null)).toBe(true);
    expect(ownerMatches(undefined, me)).toBe(true);
    expect(ownerMatches(me, me)).toBe(true);
    expect(ownerMatches(me, other)).toBe(false);
    expect(ownerMatches(me, { userId: "u1", orgId: "o2" })).toBe(false);
    expect(ownerMatches(me, null)).toBe(false);
  });

  it("stamps owner fields without overriding existing ones", () => {
    expect(stampOwner({ a: "1" }, me)).toEqual({ a: "1", [QUEUE_USER_FIELD]: "u1", [QUEUE_ORG_FIELD]: "o1" });
    expect(stampOwner({ [QUEUE_USER_FIELD]: "x" }, me)[QUEUE_USER_FIELD]).toBe("x");
    expect(stampOwner({ a: "1" }, null)).toEqual({ a: "1" });
  });

  it("counts pending / rejected / held for the current identity", () => {
    const items = [
      { id: "1", status: "pending" as const, owner: me, createdAt: 3 },
      { id: "2", status: "rejected" as const, owner: me, createdAt: 2 },
      { id: "3", status: "pending" as const, owner: other, createdAt: 1 },
      { id: "4", status: "pending" as const, owner: null, createdAt: 4 },
    ];
    expect(countQueue(items, me)).toEqual({ pending: 2, rejected: 1, held: 1 });
    expect(countQueue(items, null)).toEqual({ pending: 1, rejected: 0, held: 3 });
    expect(flushable(items, me).map((i) => i.id)).toEqual(["1", "4"]);
    expect(flushable(items, me, new Set(["1"])).map((i) => i.id)).toEqual(["4"]);
    expect(flushable(items, other).map((i) => i.id)).toEqual(["3", "4"]);
  });

  it("derives one calm sync state and label", () => {
    const base = { pending: 0, rejected: 0, flushing: false, online: true };
    expect(syncState(base)).toBe("synced");
    expect(syncLabel(base)).toBe("All synced");
    expect(syncState({ ...base, pending: 3 })).toBe("waiting");
    expect(syncLabel({ ...base, pending: 1 })).toBe("1 item waiting to sync");
    expect(syncState({ ...base, pending: 3, online: false })).toBe("offline");
    expect(syncLabel({ ...base, pending: 2, flushing: true })).toBe("Syncing 2 items…");
    expect(syncState({ ...base, pending: 2, rejected: 1, flushing: true })).toBe("attention");
    expect(syncLabel({ ...base, rejected: 2 })).toBe("2 items couldn’t upload");
  });
});
