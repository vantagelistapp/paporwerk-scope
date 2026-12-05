import { z } from "zod";

/**
 * Centralised, validated configuration. Anything that can incur cost
 * (AI providers, billing) is OFF unless explicitly configured.
 */
const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().default("postgres://scope:scope@localhost:5432/scope_dev"),
  DATABASE_SSL: z
    .string()
    .optional()
    .transform((v) => v === "true" || v === "1"),
  APP_URL: z.string().default("http://localhost:3000"),
  /** 32+ byte secret used for signed media URLs and share tokens. */
  APP_SECRET: z.string().min(32).default("dev-only-secret-change-me-dev-only-secret-change-me"),
  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  STORAGE_LOCAL_DIR: z.string().default("./.data/storage"),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().optional(),
  S3_ENDPOINT: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  /** AI providers: "none" means deterministic, zero-cost processing only. */
  AI_EXTRACTION_PROVIDER: z.enum(["rules", "anthropic", "openai"]).default("rules"),
  AI_TRANSCRIPTION_PROVIDER: z.enum(["none", "openai"]).default("none"),
  AI_VISION_PROVIDER: z.enum(["none", "anthropic", "openai"]).default("none"),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().default("claude-sonnet-5-5"),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_TRANSCRIBE_MODEL: z.string().default("whisper-1"),
  /** Global hard ceiling across all orgs, micro-USD per calendar month. 0 = no paid AI at all. */
  AI_GLOBAL_MONTHLY_LIMIT_MICROS: z.coerce.number().int().nonnegative().default(0),
  BILLING_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(25),
  REGISTRATION_OPEN: z
    .string()
    .optional()
    .transform((v) => v !== "false"),
});

export type Env = z.infer<typeof schema>;
let cached: Env | null = null;
export function env(): Env {
  if (cached) return cached;
  const parsed = schema.parse(process.env);
  if (parsed.NODE_ENV === "production" && process.env.NEXT_PHASE !== "phase-production-build" && parsed.APP_SECRET.startsWith("dev-only")) {
    throw new Error("APP_SECRET must be set in production");
  }
  cached = parsed;
  return cached;
}
