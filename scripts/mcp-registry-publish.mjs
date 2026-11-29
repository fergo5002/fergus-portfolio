/**
 * Publishes `server.json` to the official MCP registry, proving the domain
 * over HTTP. No dependency and no GitHub token: the registry reads the public
 * key at https://fergusoreilly.dev/.well-known/mcp-registry-auth, and this
 * signs a timestamp with the private half.
 *
 *   MCP_REGISTRY_KEY="$(auth get MCP_REGISTRY_KEY_FERGUSOREILLY_DEV)" node scripts/mcp-registry-publish.mjs [--dry-run]
 *
 * The key is the PKCS8 private key as one line of base64 (the PEM body). It is
 * read from the environment and never printed. `--dry-run` signs, checks the
 * signature against the proof file the live site serves, and stops before
 * anything is sent to the registry.
 *
 * A published version cannot be edited. To change the listing, raise `version`
 * in `server.json` (and `SERVER_INFO.version` in `lib/mcp.ts`, which the tests
 * hold equal) and run this again.
 *
 * The protocol, from the registry's own docs and its CLI's source
 * (github.com/modelcontextprotocol/registry, read 2026-11-29):
 *   POST /v0/auth/http  { domain, timestamp (RFC 3339), signed_timestamp (hex Ed25519 signature of the timestamp) }
 *     -> { registry_token }
 *   POST /v0/publish    the server.json, with Authorization: Bearer <registry_token>
 */
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readFile } from "node:fs/promises";

const REGISTRY = "https://registry.modelcontextprotocol.io";
const DOMAIN = "fergusoreilly.dev";
const dryRun = process.argv.includes("--dry-run");

const fail = (message) => {
  console.error(`mcp-registry-publish: ${message}`);
  process.exit(1);
};

const keyBody = process.env.MCP_REGISTRY_KEY;
if (!keyBody) fail("MCP_REGISTRY_KEY is not set (see the comment at the top of this file)");
const privateKey = createPrivateKey({ key: Buffer.from(keyBody, "base64"), format: "der", type: "pkcs8" });

const listing = JSON.parse(await readFile(new URL("../server.json", import.meta.url), "utf8"));

// The proof the live site serves must be this key's public half, or the
// registry will refuse the exchange. Checked here so the failure is legible.
const proofResponse = await fetch(`https://${DOMAIN}/.well-known/mcp-registry-auth`, { redirect: "error" });
if (proofResponse.status !== 200) fail(`the proof file answered ${proofResponse.status}; deploy it first`);
const proof = (await proofResponse.text()).trim();
const served = /^v=MCPv1; k=ed25519; p=([A-Za-z0-9+/=]+)$/.exec(proof)?.[1];
if (!served) fail("the proof file is not in the form v=MCPv1; k=ed25519; p=<base64>");
const mine = createPublicKey(privateKey).export({ type: "spki", format: "der" }).subarray(-32).toString("base64");
if (served !== mine) fail("the proof file on the live site is for a different key");

const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
const signature = sign(null, Buffer.from(timestamp), privateKey);
if (!verify(null, Buffer.from(timestamp), createPublicKey(privateKey), signature)) fail("the signature does not verify");

console.log(`listing: ${listing.name} ${listing.version} -> ${listing.remotes?.[0]?.url}`);
console.log(`proof:   served key matches, timestamp ${timestamp} signed`);
if (dryRun) {
  console.log("dry run: nothing was sent to the registry");
  process.exit(0);
}

const exchange = await fetch(`${REGISTRY}/v0/auth/http`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ domain: DOMAIN, timestamp, signed_timestamp: signature.toString("hex") }),
});
const exchanged = await exchange.json().catch(() => ({}));
if (!exchange.ok || !exchanged.registry_token) {
  fail(`the registry refused the proof (${exchange.status}): ${JSON.stringify(exchanged).slice(0, 400)}`);
}

const publish = await fetch(`${REGISTRY}/v0/publish`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${exchanged.registry_token}` },
  body: JSON.stringify(listing),
});
const published = await publish.text();
if (!publish.ok) fail(`the registry refused the listing (${publish.status}): ${published.slice(0, 600)}`);
console.log(`published (${publish.status}): ${published.slice(0, 600)}`);
