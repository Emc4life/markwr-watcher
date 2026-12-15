// Authenticated Kalshi signing (2026-12-15): Ed25519 signature over
// timestampMs + METHOD + path (no query), PEM normalization for
// env-var pastes, and graceful unconfigured state. Uses a throwaway
// generated keypair — never Elisabeth's key.
import assert from "node:assert";
import { generateKeyPairSync, verify as cryptoVerify } from "node:crypto";
import {
  kalshiAuthActive,
  kalshiAuthState,
  normalizePrivateKeyPem,
  signKalshiHeaders,
} from "../api/lib/kalshi-candles.js";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const pem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;

// PEM normalization: \n escapes, quotes, whitespace.
assert.equal(normalizePrivateKeyPem(pem), pem.trim());
assert.equal(
  normalizePrivateKeyPem(`  "${pem.trim().replace(/\n/g, "\\n")}"  `),
  pem.trim(),
);
assert.equal(normalizePrivateKeyPem(`'${pem}'`), pem.trim());

// Signing: headers present, signature verifies over ts+GET+path,
// query string excluded.
const ts = 1797345942000;
const url =
  "https://external-api.kalshi.com/trade-api/v2/markets?status=open&limit=10";
const headers = signKalshiHeaders("test-key-id", privateKey, "GET", url, ts);
assert.ok(headers);
assert.equal(headers["KALSHI-ACCESS-KEY"], "test-key-id");
assert.equal(headers["KALSHI-ACCESS-TIMESTAMP"], String(ts));
const sig = Buffer.from(headers["KALSHI-ACCESS-SIGNATURE"], "base64");
assert.equal(sig.length, 64); // Ed25519 signature size
assert.ok(
  cryptoVerify(
    null,
    Buffer.from(`${ts}GET/trade-api/v2/markets`, "utf8"),
    publicKey,
    sig,
  ),
  "signature must verify over timestamp+METHOD+path without query",
);
assert.ok(
  !cryptoVerify(
    null,
    Buffer.from(`${ts}GET/trade-api/v2/markets?status=open&limit=10`, "utf8"),
    publicKey,
    sig,
  ),
  "query string must not be signed",
);

// Bad URL -> null, not a throw.
assert.equal(
  signKalshiHeaders("k", privateKey, "GET", "not a url", ts),
  null,
);

// No env vars in the test environment -> unconfigured, inactive.
if (!process.env.KALSHI_API_KEY_ID) {
  assert.equal(kalshiAuthState(), "unconfigured");
  assert.equal(kalshiAuthActive(), false);
}

console.log("test-kalshi-auth: all assertions passed");
