export class AppError extends Error {
  constructor(public code: "not_found" | "forbidden" | "invalid" | "limit" | "conflict" | "unauthenticated", message: string) {
    super(message);
  }
}
export const notFound = (what = "Record") => new AppError("not_found", `${what} not found`);
export const forbidden = (msg = "You don't have permission to do that") => new AppError("forbidden", msg);
export const invalid = (msg: string) => new AppError("invalid", msg);
export const limitReached = (msg: string) => new AppError("limit", msg);
