/**
 * Prints a fresh VAPID key pair for browser Web Push (free; no store account needed).
 *   npm run push:vapid
 * Put the three lines into the server's environment and set PUSH_ENABLED=true. Keep the private key
 * secret; changing keys later means every browser has to re-enable push once.
 */
import { generateVapidKeys } from "../src/server/push/crypto";

const k = generateVapidKeys();
console.log(`VAPID_PUBLIC_KEY=${k.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${k.privateKey}`);
console.log("VAPID_SUBJECT=mailto:you@yourcompany.com   # change to a real address you read");
