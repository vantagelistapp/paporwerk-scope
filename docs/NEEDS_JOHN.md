# What needs John (eight-feature build, Dec 2026)

Updated as each feature lands. Everything below is optional to merge the code; each item only unlocks a feature that is otherwise switched off.

## 1. Apple and Google sign-in
- Create a Google OAuth client and set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` in Railway (steps: `docs/OAUTH_SETUP.md`).
- Apple: needs a paid Apple Developer account (US$99/yr). Create the Services ID + key and set `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`.
- Test on a real iPhone (Apple posts back cross-site; only verifiable on https).
- Decision made for you (reversible): if someone signs in with Google/Apple using an email that matches a password account whose email was never verified, the verified Google/Apple owner takes over the account and the old password is cleared (blocks account squatting). The legit owner can set a new password in Account.
