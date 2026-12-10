import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { readBodyLimited } from "@/server/auth/api";
import { invalid } from "@/server/errors";

/** Small JSON body (≤ 16 KB) for the push API. */
export async function readJson(req: NextRequest): Promise<Record<string, unknown>> {
  const raw = await readBodyLimited(req, 16 * 1024, "Request is too large.");
  try {
    const v = JSON.parse(raw.toString("utf8") || "{}");
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("shape");
    return v as Record<string, unknown>;
  } catch {
    throw invalid("Send a JSON object.");
  }
}

/** Zod problems → 400 with the first message. */
export async function withZod(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Invalid input", code: "invalid" }, { status: 400 });
    throw e;
  }
}
