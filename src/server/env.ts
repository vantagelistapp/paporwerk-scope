import { z } from "zod";

/**
 * Centralised, validated configuration. Anything that can incur cost
 * (AI providers, billing) is OFF unless explicitly configured.
 */
/** Optional credential: blank/whitespace (e.g. an empty Railway variable) counts as unset. */
const optionalSecret = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : undefined));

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
  /** Default: Claude Opus 5.5 ($4 / $20 per 1M input/output tokens). Any current model id works, e.g. claude-sonnet-5-5. */
  ANTHROPIC_MODEL: z.string().trim().min(1).default("claude-opus-5-5"),
  /** Reasoning effort for Anthropic calls (output_config.effort). Lower = fewer (billed) thinking tokens. */
  ANTHROPIC_EFFORT: z.enum(["low", "medium", "high"]).default("medium"),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_TRANSCRIBE_MODEL: z.string().default("whisper-1"),
  /** Global hard ceiling across all orgs, micro-USD per calendar month. 0 = no paid AI at all. */
  AI_GLOBAL_MONTHLY_LIMIT_MICROS: z.coerce.number().int().nonnegative().default(0),
  /**
   * Global kill switch for paid "Draft scope with AI". false (default) = every org uses the free
   * built-in rules engine, whatever its own setting. Each org must ALSO opt in (Settings → AI drafting).
   */
  AI_DRAFTING_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true" || v === "1"),
  /** Per-org cap on "Draft scope" runs per hour (free or paid). */
  AI_DRAFT_RATE_LIMIT_PER_HOUR: z.coerce.number().int().positive().default(20),
  /** Stripe billing master switch. Full billing config (keys, prices, live-key guard) lives in src/server/billing/core.ts. */
  BILLING_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  /**
   * Online invoice payments ("Pay now" via Stripe Connect, money goes to the contractor's own Stripe
   * account). OFF unless true AND STRIPE_SECRET_KEY + STRIPE_CONNECT_WEBHOOK_SECRET are set; live keys
   * also need BILLING_LIVE_APPROVED=true. Full config: src/server/payments/core.ts, docs/PAYMENTS_SETUP.md.
   */
  INVOICE_PAYMENTS_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  /** whsec_… of the Connect webhook endpoint <APP_URL>/api/payments/webhook ("Events on Connected accounts"). */
  STRIPE_CONNECT_WEBHOOK_SECRET: optionalSecret,
  /** express (default) | standard — the kind of Stripe account contractors create when onboarding. */
  STRIPE_CONNECT_ACCOUNT_TYPE: z.enum(["express", "standard"]).default("express"),
  /** Two-letter country for new connected accounts (default US). */
  STRIPE_CONNECT_COUNTRY: z.string().trim().length(2).default("US"),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(25),
  /** Sign in with Google (OAuth client "Web application"). Feature is off unless both are set. */
  GOOGLE_CLIENT_ID: optionalSecret,
  GOOGLE_CLIENT_SECRET: optionalSecret,
  /** Sign in with Apple. Feature is off unless all four are set. APPLE_CLIENT_ID = the Services ID. */
  APPLE_CLIENT_ID: optionalSecret,
  APPLE_TEAM_ID: optionalSecret,
  APPLE_KEY_ID: optionalSecret,
  /** Contents of the AuthKey_XXXX.p8 file; literal "\n" sequences are accepted for single-line env values. */
  APPLE_PRIVATE_KEY: optionalSecret,
  /** Only if Apple's portal asks to verify the domain: contents of apple-developer-domain-association.txt. */
  APPLE_DOMAIN_ASSOCIATION: optionalSecret,
  /**
   * Push notifications (src/server/push/config.ts parses and validates these; each platform is OFF
   * unless PUSH_ENABLED=true AND its credentials are set). Steps: docs/NATIVE_APP.md.
   */
  PUSH_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true" || v === "1"),
  /** Android: Firebase service-account key JSON (raw or base64). */
  FCM_SERVICE_ACCOUNT_JSON: optionalSecret,
  /** iOS: APNs token auth (.p8 key). APNS_PRODUCTION=true for TestFlight / App Store builds. */
  APNS_KEY_ID: optionalSecret,
  APNS_TEAM_ID: optionalSecret,
  APNS_PRIVATE_KEY: optionalSecret,
  APNS_BUNDLE_ID: z.string().trim().default("com.paporwerk.scope"),
  APNS_PRODUCTION: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  /** Browser Web Push (VAPID). `npm run push:vapid` generates a pair. */
  VAPID_PUBLIC_KEY: optionalSecret,
  VAPID_PRIVATE_KEY: optionalSecret,
  VAPID_SUBJECT: optionalSecret,
  /** App links (src/server/native/app-links.ts). Each file is served only when its values are set. */
  APP_LINKS_ANDROID_PACKAGE: optionalSecret,
  APP_LINKS_ANDROID_SHA256: optionalSecret,
  APP_LINKS_IOS_APP_IDS: optionalSecret,
  /** Build-time only (capacitor.config.ts): the URL the native shell loads; defaults to APP_URL. */
  CAP_SERVER_URL: optionalSecret,
  /**
   * Integrations (src/server/integrations/config.ts parses these; docs/INTEGRATIONS_SETUP.md).
   * OAuth tokens are encrypted with INTEGRATIONS_ENCRYPTION_KEY (32 bytes as 64 hex chars or base64,
   * or any 32+ char secret, stretched with HKDF). Unset: a key derived from APP_SECRET via HKDF.
   * INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS: comma-separated old keys still accepted for decryption.
   */
  INTEGRATIONS_ENCRYPTION_KEY: optionalSecret,
  INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS: optionalSecret,
  /** QuickBooks Online: OFF unless true AND QBO_CLIENT_ID + QBO_CLIENT_SECRET are set. */
  QUICKBOOKS_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true" || v === "1"),
  QBO_CLIENT_ID: optionalSecret,
  QBO_CLIENT_SECRET: optionalSecret,
  /** sandbox (default) | production. Production also needs INTEGRATIONS_LIVE_APPROVED=true. */
  QBO_ENVIRONMENT: z.enum(["sandbox", "production"]).default("sandbox"),
  /** Accounting API minor version sent on every request (75 = minimum since Aug 2025). */
  QBO_MINOR_VERSION: z.coerce.number().int().min(75).default(75),
  /** Owner approval to talk to REAL QuickBooks companies (production). */
  INTEGRATIONS_LIVE_APPROVED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  /** Google Calendar push sync: OFF unless true AND GOOGLE_CLIENT_ID/SECRET are set (same OAuth client as sign-in). */
  GOOGLE_CALENDAR_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true" || v === "1"),
  /**
   * Test-only endpoint overrides (mock servers): QBO_OAUTH_BASE, QBO_API_BASE, GOOGLE_OAUTH_BASE,
   * GOOGLE_CALENDAR_API_BASE. Honoured outside production, or with INTEGRATIONS_ALLOW_ENDPOINT_OVERRIDE=true;
   * never with QBO_ENVIRONMENT=production.
   */
  QBO_OAUTH_BASE: optionalSecret,
  QBO_API_BASE: optionalSecret,
  GOOGLE_OAUTH_BASE: optionalSecret,
  GOOGLE_CALENDAR_API_BASE: optionalSecret,
  INTEGRATIONS_ALLOW_ENDPOINT_OVERRIDE: z
    .string()
    .optional()
    .transform((v) => v === "true"),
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
