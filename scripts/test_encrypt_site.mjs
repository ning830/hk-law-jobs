#!/usr/bin/env node
/**
 * Verifies Node.js AES-256-GCM encryption matches Browser Web Crypto API decryption.
 */

import assert from "node:assert/strict";
import { encryptPayload } from "./encrypt_site.mjs";

function b64ToBytes(b64) {
  return new Uint8Array(Buffer.from(b64, "base64"));
}

async function webCryptoDecrypt(vault, password) {
  const enc = new TextEncoder();
  const baseKey = await globalThis.crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    { name: "PBKDF2" },
    false,
    ["deriveBits"]
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: b64ToBytes(vault.salt),
      iterations: vault.iter,
      hash: "SHA-256",
    },
    baseKey,
    256
  );
  const aesKey = await globalThis.crypto.subtle.importKey(
    "raw",
    new Uint8Array(bits),
    { name: "AES-GCM" },
    false,
    ["decrypt"]
  );
  const decrypted = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64ToBytes(vault.iv) },
    aesKey,
    b64ToBytes(vault.ct)
  );
  return JSON.parse(new TextDecoder().decode(decrypted));
}

async function main() {
  const sample = { title: "HK Legal Radar", firms: ["金杜", "Clifford Chance"], score: 95 };
  const vault = encryptPayload(sample, "MySecret#2026");

  const recovered = await webCryptoDecrypt(vault, "MySecret#2026");
  assert.deepEqual(recovered, sample);

  await assert.rejects(() => webCryptoDecrypt(vault, "WrongPassword"), "Wrong password must fail GCM authentication");
  console.log("[test_encrypt_site] Web Crypto AES-256-GCM round-trip & wrong-password rejection PASSED.");
}

main();
