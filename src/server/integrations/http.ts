import "server-only";
import { IntegrationError } from "./errors";
import { parseRetryAfter } from "./config";

export interface HttpResult<T = unknown> {
  status: number;
  ok: boolean;
  headers: Headers;
  json: T | null;
  text: string;
}

/** fetch with a timeout; network failures become retryable IntegrationErrors. Never logs bodies (tokens). */
export async function httpRequest<T = unknown>(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<HttpResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 20_000), cache: "no-store", redirect: "error" });
  } catch {
    throw new IntegrationError(`Could not reach ${new URL(url).host}`, { retryable: true, code: "network" });
  }
  const text = await res.text().catch(() => "");
  let json: T | null = null;
  if (text) {
    try {
      json = JSON.parse(text) as T;
    } catch {
      json = null;
    }
  }
  return { status: res.status, ok: res.ok, headers: res.headers, json, text };
}

/** 429 / 5xx → retryable error (with Retry-After when given). */
export function throwIfTransient(r: HttpResult, what: string) {
  if (r.status === 429) throw new IntegrationError(`${what}: rate limited`, { retryable: true, status: 429, code: "rate_limited", retryAfterMs: parseRetryAfter(r.headers.get("retry-after")) });
  if (r.status >= 500) throw new IntegrationError(`${what}: service unavailable (${r.status})`, { retryable: true, status: r.status, code: "unavailable", retryAfterMs: parseRetryAfter(r.headers.get("retry-after")) });
}

export const basicAuth = (id: string, secret: string) => `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
