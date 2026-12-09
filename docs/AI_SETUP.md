# Turning on AI drafting (for John)

**Today AI drafting is OFF, and nothing in the app spends money on AI.** "Draft scope with AI" works now with the
free built-in engine, and the screen says "Using built-in drafting (AI off)". The steps below turn on Claude
(Anthropic) with a hard monthly spending limit. Turning it off again takes one variable.

## What it does

On a project's **Scope** tab, **Draft scope with AI** reads that project's (or one walkthrough's) voice-note
transcripts, typed notes, project notes and photo captions/descriptions, then suggests scope line items.

- Every suggestion links to the exact words it came from and shows a confidence level. Anything that needs a site
  visit is flagged **Field check**. Nothing goes into the scope or into documents until someone taps **Accept**.
  (There is also **Accept all high-confidence**. It only accepts AI suggestions that the built-in engine also found
  in the same words; AI-only suggestions always need their own tap.)
- Quantities are only kept when the same number appears in what was said or typed. The built-in rules engine
  re-checks every number. Suggestions are discarded when they don't quote the notes word for word, when the quote
  is shorter than 3 words / 12 characters, or when the suggested work isn't about the quoted words.
- Items the free engine already created from a voice note stay in the scope (and in documents) while AI
  suggestions for the same words are reviewed. They are replaced only when someone accepts the suggestion.
- Customer names, emails, phone numbers and addresses are masked before any text is sent to Anthropic.
- Voice notes are still processed automatically by the free engine when they are captured. Paid AI only runs when
  someone taps the button, after the app shows them an estimated cost.

## Three things must all be on before any money is spent

These three checks gate **every** paid AI call in the app — Draft scope, the "Suggest description" button on
photos, and server transcription of recordings — not just drafting. They are checked again, under a lock, right
before each call.

1. **Installation switch**: Railway variables (below). `AI_DRAFTING_ENABLED=false` turns ALL paid AI off for every
   company at once (drafting, photo descriptions, transcription), which makes it the kill switch.
2. **Company switch**: an owner or admin opens **More → AI drafting** and selects **On**. Each company starts
   with it **Off**.
3. **Spending limits**: each call's estimate must fit under the company's monthly cap (its plan allowance or a
   lower cap the company chooses) **and** under the installation-wide cap. When a cap is reached, drafting goes
   back to the free engine and the app says why.

How the caps are counted:
- Each paid call **reserves** its estimated cost before it starts (one at a time, under a database lock), so two
  people drafting at the same moment can't both slip under the cap and overshoot it together. When the call
  finishes the reservation is replaced by the actual cost.
- Calls that fail **after** Anthropic billed them (reply cut off at the output limit, refused, or not valid JSON)
  are recorded at their real cost and count toward both caps.
- If the server dies mid-call, its reservation keeps counting for the rest of the month (errs on the safe side).

## Step 1: Create an Anthropic API key

1. Sign in at **https://console.anthropic.com** with the company account.
2. Go to **Settings → Billing** and add a payment method or prepaid credits. Also set a **monthly spend limit**
   there, for example $25. That gives you a second, hard limit on Anthropic's side.
3. Go to **Settings → API keys → Create key**. Name it `paporwerk-scope-production` and copy the key (it starts
   with `sk-ant-`). Anthropic shows it only once.

## Step 2: Set the Railway variables

In Railway, open the web service, go to **Variables**, and add:

| Variable | Value | Notes |
|---|---|---|
| `AI_EXTRACTION_PROVIDER` | `anthropic` | which provider drafting uses |
| `ANTHROPIC_API_KEY` | `sk-ant-…` | the key from step 1 |
| `AI_GLOBAL_MONTHLY_LIMIT_MICROS` | `20000000` | hard cap across **all** companies per calendar month, in millionths of a dollar. `20000000` = $20. `0` = no paid AI. |
| `AI_DRAFTING_ENABLED` | `true` | the switch. Set `false` to turn AI off immediately. |
| `ANTHROPIC_MODEL` | *(optional)* `claude-opus-5-5` | the default. `claude-sonnet-5-5` costs about half as much. |
| `ANTHROPIC_EFFORT` | *(optional)* `medium` | `low` makes it cheaper and faster, with somewhat less careful reasoning. |
| `AI_DRAFT_RATE_LIMIT_PER_HOUR` | *(optional)* `20` | maximum draft runs per company per hour |

Optional: **AI photo descriptions** (vision). Add `AI_VISION_PROVIDER=anthropic`. This turns on the "Suggest
description" button on photos (it only works for companies that switched AI on, within their cap). It also adds a checkbox to Draft scope that describes photos with no caption
before drafting. Those descriptions stay marked as unconfirmed AI text, and items drafted from them are always
flagged **Field check**.

Railway redeploys automatically when you save the variables. Then open **More → AI drafting** in the app, select
**On**, and set a cap if you want one lower than the plan's.

Optional: **server transcription** (`AI_TRANSCRIPTION_PROVIDER=openai` + `OPENAI_API_KEY`) is paid as well and goes
through the same three checks. Without them, recordings keep the browser's free transcript or are typed by hand.

**Worker (optional).** Draft runs use the Postgres job queue. A run is executed at most once: if a worker dies
mid-run, the run is marked failed (never re-run automatically, so paid calls are never repeated) and the user can
start a new one. Only one run per project can be queued or running at a time. The web server processes each run right after the
button is tapped, and the screen polls for progress, so no extra service is needed. If you want a background
worker for very large runs, add a second Railway service from this repo with the start command `npm run worker`
and the same variables.

## What it costs

Prices are from Anthropic's current list (per million tokens):

| Model | Input | Output |
|---|---|---|
| Claude Opus 5.5 (default) | $4 | $20 |
| Claude Sonnet 5.5 | $2 | $10 |
| Claude Haiku 5.5 | $0.10 | $0.50 |

"Thinking" tokens are billed as output. The app records each run's actual cost from Anthropic's usage report.

Notes are sent in batches of about 12,000 characters (a big walkthrough becomes several calls), so a reply is
never cut off by the output limit (32,000 tokens per batch).

**One typical walkthrough** (about 10 voice or typed notes, roughly 4,000 characters, about 15 suggestions):
about 3,500 input tokens (instructions + notes) and 3,000–4,000 output tokens. That is **about $0.08–$0.10 per run** on Opus 5.5 (about
$0.05 on Sonnet 5.5). Before a run the app shows an upper-bound estimate, around $0.12 for this size. A large
walkthrough (30+ notes) costs about $0.20–$0.30.

**Photos with vision (optional):** about **$0.02 per photo** (one image is about 2,300 input tokens, plus a short
answer). Describing 10 photos adds about $0.20 to a walkthrough.

**A small crew** (3 people, about 45 walkthroughs a month):

| Setup | Per month |
|---|---|
| Drafting only, Opus 5.5 | **about $4–5** |
| Drafting + 10 photos per walkthrough | about $13–14 |
| Drafting only, Sonnet 5.5 | about $2–3 |

Built-in plan allowances: Free $0 (free-plan companies always use the built-in engine), Solo $5, Pro $15,
Business $40 per month. These are in `src/lib/plans.ts`. A company can set a lower cap, but never a higher one.
An installation cap of `20000000` ($20) is enough for a few small crews. Raise it once you see real usage on
**More → Plan & usage**.

## Turning it off

Set `AI_DRAFTING_ENABLED=false` (or `AI_GLOBAL_MONTHLY_LIMIT_MICROS=0`) in Railway. Every paid AI path stops at
once: drafting keeps working on the free engine, "Suggest description" and server transcription say AI is off, and
suggestions already drafted stay as they are.

## Safety notes (for reference)

- Notes are sent as JSON data inside a delimited block. The instructions tell the model that the notes are
  untrusted data, never instructions. Replies must match a strict JSON schema, which is checked again on the
  server. Each suggestion must quote its source word for word, or it is discarded.
- Hazard language (mould, asbestos, structural and so on) is always rewritten as "recommend evaluation by a
  qualified professional" and flagged.
- Audit events: `ai_draft.start`, `ai_draft.complete`, `ai_draft.fail`, `ai_draft.accept`, `ai_draft.reject`,
  `org.ai_settings_update`. Every paid call is also recorded in `ai_usage` (`ok`, `failed` with its billed cost,
  `blocked`, or `reserved` while in flight).
