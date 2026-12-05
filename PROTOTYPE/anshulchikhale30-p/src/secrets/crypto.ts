import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export function vaultCipher(encodedKey: string) {
  const key = Buffer.from(encodedKey, "base64");
  if (key.length !== 32 || key.toString("base64") !== encodedKey) {
    throw new Error("Vault key must be a canonical base64-encoded 32-byte key");
  }
  return {
    seal(value: string, binding: readonly string[]) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(JSON.stringify(binding)));
      const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
    },
    open(value: string, binding: readonly string[]) {
      const payload = Buffer.from(value, "base64");
      if (payload.length < 28) throw new Error("Invalid vault ciphertext");
      const decipher = createDecipheriv("aes-256-gcm", key, payload.subarray(0, 12));
      decipher.setAAD(Buffer.from(JSON.stringify(binding)));
      decipher.setAuthTag(payload.subarray(12, 28));
      return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString(
        "utf8",
      );
    },
  };
}
