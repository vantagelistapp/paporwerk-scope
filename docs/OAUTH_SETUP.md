# Sign in with Google and Apple: setup

The "Continue with Apple" and "Continue with Google" buttons only appear once that provider's
variables are all set. If any are missing, the button stays hidden and email/password still works.
Nothing here costs money, except that Apple requires a paid Apple Developer Program membership
(US$99/year).

Your live URL today is **https://web-production-e32cdd2f.up.railway.app**. Below this is written
`<APP_URL>`. If you later move to a custom domain, you must:
1. change `APP_URL` in Railway, and
2. add the new redirect/return URLs in both consoles.

The redirect URIs must match **exactly** (scheme, host, path, no trailing slash):

| Provider | Redirect / return URL |
|---|---|
| Google | `<APP_URL>/api/auth/oauth/google/callback` |
| Apple  | `<APP_URL>/api/auth/oauth/apple/callback` |

---

## 1. Google (about 10 minutes)

1. Go to https://console.cloud.google.com/ and sign in with the Google account that should own the app.
2. In the project picker at the top, click **New Project**. Name it `PAPORWERK Scope`, then click **Create** and select it.
3. Left menu: **APIs & Services → OAuth consent screen**. (Newer consoles call this **Google Auth Platform**. Click **Get started**.)
   - **App name:** `PAPORWERK Scope`. **User support email:** your email.
   - **Audience:** **External**.
   - **Contact information:** your email. Agree to the policy and click **Create**.
   - Under **Branding**, add the app logo if you like. Under **Authorized domains**, add `up.railway.app` (later, your own domain as well).
   - Add your homepage, privacy policy (`<APP_URL>/privacy`) and terms of service (`<APP_URL>/terms`) links.
   - Under **Data access / Scopes**, add `openid`, `.../auth/userinfo.email` and `.../auth/userinfo.profile`. These are non-sensitive scopes, so Google does not need to review them.
   - Under **Audience**, click **Publish app** and move it to **In production**. While it is in "Testing", only the test users you list can sign in.
4. Left menu: **Clients** (or **APIs & Services → Credentials → Create credentials → OAuth client ID**).
   - **Application type:** **Web application**. **Name:** `Scope web`.
   - **Authorized JavaScript origins:** `https://web-production-e32cdd2f.up.railway.app`
   - **Authorized redirect URIs:** `https://web-production-e32cdd2f.up.railway.app/api/auth/oauth/google/callback`
   - Click **Create**. Copy the **Client ID** and **Client secret**. The secret is only shown in full once, so download the JSON if offered.

## 2. Apple (about 30 minutes, needs a paid Apple Developer account)

Go to https://developer.apple.com/account → **Certificates, Identifiers & Profiles**.

**a. Team ID.** This is shown at the top right of the developer portal, or under **Membership details**. It is 10 characters, for example `A1B2C3D4E5`. Save it as `APPLE_TEAM_ID`.

**b. App ID (primary).**
1. Go to **Identifiers → +**, choose **App IDs**, then **Continue**, then **App**, then **Continue**.
2. **Description:** `PAPORWERK Scope`. **Bundle ID (Explicit):** `com.paporwerk.scope` (any reverse-domain string you own).
3. Under **Capabilities**, tick **Sign In with Apple**. Click **Continue**, then **Register**.

**c. Services ID. This is the client ID the website uses.**
1. Go to **Identifiers → +**, choose **Services IDs**, then **Continue**.
2. **Description:** `PAPORWERK Scope Web`. **Identifier:** `com.paporwerk.scope.web`. This is the value for `APPLE_CLIENT_ID`. Click **Continue**, then **Register**.
3. Click the new Services ID. Tick **Sign In with Apple** and click **Configure**:
   - **Primary App ID:** the App ID from step b.
   - **Domains and Subdomains:** `web-production-e32cdd2f.up.railway.app` (no `https://`).
   - **Return URLs:** `https://web-production-e32cdd2f.up.railway.app/api/auth/oauth/apple/callback`
   - Click **Next**, then **Done**, then **Continue**, then **Save**.
   - **If** the portal shows a **Download** button (domain verification file) next to the domain, download `apple-developer-domain-association.txt`. Paste its contents into the Railway variable `APPLE_DOMAIN_ASSOCIATION` and wait for the redeploy. The app serves it at `<APP_URL>/.well-known/apple-developer-domain-association.txt`. Then click **Verify**. If there is no Download/Verify button, skip this step.
   - Apple requires **https** return URLs. Sign in with Apple cannot be tested on `http://localhost`. Test it on Railway.

**d. Key (.p8).**
1. Go to **Keys → +**. **Key Name:** `Scope Sign in with Apple`. Tick **Sign in with Apple**, click **Configure**, choose the App ID from step b, then click **Save**.
2. Click **Continue**, then **Register**, then **Download**. You get `AuthKey_XXXXXXXXXX.p8`. **You can download it only once.** Keep it somewhere safe, such as a password manager.
3. The 10-character **Key ID** is shown on the key page. Save it as `APPLE_KEY_ID`.

**e. (Recommended) Email relay.** Users who choose "Hide My Email" get an `@privaterelay.appleid.com` address. Sign-in works fine with these. If the app sends email in future, register your sending domain under **Services → Sign in with Apple for Email Communication** so mail reaches those users.

## 3. Railway variables

In Railway, open the **web** service, go to **Variables**, and add the following. Railway redeploys automatically.

| Variable | Value |
|---|---|
| `APP_URL` | `https://web-production-e32cdd2f.up.railway.app` (already set; must match the URLs above) |
| `GOOGLE_CLIENT_ID` | from Google step 4 (ends in `.apps.googleusercontent.com`) |
| `GOOGLE_CLIENT_SECRET` | from Google step 4 |
| `APPLE_CLIENT_ID` | the **Services ID**, for example `com.paporwerk.scope.web` (not the App ID) |
| `APPLE_TEAM_ID` | Apple step a |
| `APPLE_KEY_ID` | Apple step d |
| `APPLE_DOMAIN_ASSOCIATION` | only if Apple asked you to verify the domain (step 2c) |
| `APPLE_PRIVATE_KEY` | the full contents of the `.p8` file, including the `-----BEGIN PRIVATE KEY-----` / `-----END PRIVATE KEY-----` lines. You can paste multiple lines, or use one line with `\n` in place of line breaks. |

To switch a provider off again, delete its variables. Users who signed up with it and never set a
password will then need a password. They can get one from support, or set it under **More → Account**
before you remove the provider (within 15 minutes of signing in with Apple or Google).

## 4. Check it works

1. Open `<APP_URL>/login` on a phone. You should see the Apple and Google buttons under "or continue with".
2. Tap **Continue with Google** and pick an account.
   - New email: you land on `/app?welcome=1` with a new company called "<Your name>'s company". You can rename it under **More → Company**.
   - Email that already has a password account: sign-in is refused with "An account with this email already exists…". Sign in with the password, then connect Google under **More → Account → Sign-in methods**. (There is no email verification, so the app never links a provider to a password account automatically.)
3. On an iPhone, tap **Continue with Apple**. Apple shares the name only on the **first** authorization. To test the first-time flow again, go to iPhone **Settings → [your name] → Sign in with Apple → PAPORWERK Scope → Stop using Apple ID**.
4. Go to **More → Account → Sign-in methods** to see the connected providers, connect or disconnect them, and set a password. You can't disconnect the only way you have to sign in.

## How it works (for developers)

- Authorization-code flow. Google uses PKCE (S256) + `state` + `nonce`. Apple uses `response_mode=form_post` + `state` + `nonce`, with a client secret that is a 5-minute ES256 JWT signed with the .p8 key using `node:crypto`.
- id_tokens are verified in `src/server/auth/oauth/jwt.ts` against the provider JWKS (cached for 1 hour; if a refresh fails the last keys keep being used for up to 24 hours; one rate-limited refetch for an unknown `kid`; a token without `kid` is tried against every key of the right type). The checks are alg allow-list RS256/ES256, signature, `iss`, `aud`, `exp`, `iat`, `nonce`. `email_verified` is enforced by the linking rules in `src/server/services/identities.ts`.
- The in-flight state lives in a 10-minute HMAC-signed, httpOnly cookie, `scope_oauth`, scoped to `/api/auth/oauth`. It is set with **`SameSite=None; Secure`** because Apple returns via a cross-site POST, and browsers drop `Lax` cookies on cross-site POSTs. The cookie also binds the flow to the browser that started it, which defends against login-CSRF.
- If a browser still withholds that cookie, the callback answers with a one-time self-posting page. That same-origin POST always carries first-party cookies.
- Audit events: `auth.oauth_login`, `auth.oauth_link`, `auth.oauth_unlink`, `user.password_set`.
