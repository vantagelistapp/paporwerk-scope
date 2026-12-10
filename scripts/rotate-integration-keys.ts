/**
 * Re-encrypts every stored integration token with the CURRENT INTEGRATIONS_ENCRYPTION_KEY.
 *   npm run integrations:rotate-key
 * Rotation: set the new key in INTEGRATIONS_ENCRYPTION_KEY, put the old one in
 * INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS, deploy, run this, then remove the previous key.
 * Tokens that can't be decrypted with any configured key are reported (those connections must be
 * reconnected) and left untouched. Also re-encrypts the Sign in with Apple revoke tokens kept on
 * user_identities (used to revoke Apple access when an account is deleted). Uses DATABASE_URL.
 * Never prints tokens.
 */
import { Pool } from "pg";
import { decryptToken, encryptToken, encryptedKeyId, tokenAad, tokenKeys, TokenDecryptError } from "../src/server/integrations/crypto";

async function main() {
  const keys = tokenKeys(process.env);
  const pool = new Pool({ connectionString: process.env.DATABASE_URL ?? "postgres://scope:scope@localhost:5432/scope_dev" });
  const { rows } = await pool.query<{ id: string; access_token_enc: string | null; refresh_token_enc: string | null }>(
    "select id, access_token_enc, refresh_token_enc from integration_connections where access_token_enc is not null or refresh_token_enc is not null",
  );
  let rotated = 0, current = 0, failed = 0;
  for (const r of rows) {
    const fields = { access: r.access_token_enc, refresh: r.refresh_token_enc } as const;
    if (Object.values(fields).every((v) => !v || encryptedKeyId(v) === keys[0].id)) {
      current++;
      continue;
    }
    try {
      const out: Record<string, string | null> = {};
      for (const [f, v] of Object.entries(fields)) out[f] = v ? encryptToken(decryptToken(v, tokenAad(r.id, f as "access" | "refresh"), keys), tokenAad(r.id, f as "access" | "refresh"), keys) : null;
      await pool.query("update integration_connections set access_token_enc = $2, refresh_token_enc = $3, key_id = $4, updated_at = now() where id = $1", [r.id, out.access, out.refresh, keys[0].id]);
      rotated++;
    } catch (e) {
      if (!(e instanceof TokenDecryptError)) throw e;
      failed++;
      console.error(`connection ${r.id}: can't decrypt with any configured key (${e.message}) — reconnect it`);
    }
  }
  console.log(`integration tokens: ${rotated} re-encrypted, ${current} already on the current key (${keys[0].id}), ${failed} undecryptable`);

  // Apple revoke tokens (AAD identity:<provider>:<subject>, see services/identities.ts).
  const ids = await pool.query<{ id: string; provider: string; subject: string; revoke_token_enc: string }>(
    "select id, provider, subject, revoke_token_enc from user_identities where revoke_token_enc is not null",
  );
  let idRotated = 0, idFailed = 0;
  for (const r of ids.rows) {
    if (encryptedKeyId(r.revoke_token_enc) === keys[0].id) continue;
    const aad = `identity:${r.provider}:${r.subject}`;
    try {
      await pool.query("update user_identities set revoke_token_enc = $2 where id = $1", [r.id, encryptToken(decryptToken(r.revoke_token_enc, aad, keys), aad, keys)]);
      idRotated++;
    } catch (e) {
      if (!(e instanceof TokenDecryptError)) throw e;
      // Only used for a best-effort revoke on account deletion: drop it rather than fail the rotation.
      await pool.query("update user_identities set revoke_token_enc = null where id = $1", [r.id]);
      idFailed++;
    }
  }
  console.log(`apple revoke tokens: ${idRotated} re-encrypted, ${idFailed} undecryptable (cleared; refreshed at the next Apple sign-in)`);
  await pool.end();
  if (failed) process.exitCode = 1;
}
main();
