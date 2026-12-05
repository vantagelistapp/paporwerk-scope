import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { rateLimit } from "@/server/auth/rate-limit";

describe("postgres rate limiter", () => {
  it("allows up to max within the window, then blocks", async () => {
    const k = `t:${randomUUID()}`;
    const r = [];
    for (let i = 0; i < 4; i++) r.push(await rateLimit(k, 3, 60_000));
    expect(r).toEqual([true, true, true, false]);
  });
  it("resets after the window", async () => {
    const k = `t:${randomUUID()}`;
    expect(await rateLimit(k, 1, 50)).toBe(true);
    expect(await rateLimit(k, 1, 50)).toBe(false);
    await new Promise((r) => setTimeout(r, 80));
    expect(await rateLimit(k, 1, 50)).toBe(true);
  });
});
