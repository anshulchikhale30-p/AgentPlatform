import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "vite-plus/test";
import { vaultCipher } from "../src/secrets/crypto.ts";
import { parseAssignments } from "../src/secrets/vault.ts";

test("authenticated ciphertext is randomized and bound to the owning record", () => {
  const key = randomBytes(32).toString("base64");
  const cipher = vaultCipher(key);
  const binding = ["tenant", "bot", "KEY"];
  const a = cipher.seal("secret=value", binding);
  assert.notEqual(a, cipher.seal("secret=value", binding));
  assert.equal(cipher.open(a, binding), "secret=value");
  assert.throws(() => cipher.open(a, ["other", "bot", "KEY"]));
  assert.throws(() => vaultCipher(randomBytes(32).toString("base64")).open(a, binding));
  const tampered = Buffer.from(a, "base64");
  tampered[28] ^= 1;
  assert.throws(() => cipher.open(tampered.toString("base64"), binding));
  assert.throws(() => vaultCipher("invalid"));
});

test("multiline assignments preserve values and reject ambiguity", () => {
  assert.deepEqual(
    [...parseAssignments("API_KEY=a=b\r\nTOKEN= spaced ")],
    [
      ["API_KEY", "a=b"],
      ["TOKEN", " spaced "],
    ],
  );
  assert.throws(() => parseAssignments("KEY=a\nKEY=b"));
  assert.throws(() => parseAssignments("KEY="));
  assert.throws(() => parseAssignments("not an assignment"));
});
