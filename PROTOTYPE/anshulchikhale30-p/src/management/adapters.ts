import { z } from "zod";

// Application-registered adapters. A connection may only select one of these;
// the dashboard records credentials or authorization against the logical bot and
// never installs or loads adapter code from the browser.
export const adapterIds = ["web", "discord", "whatsapp"] as const;
export type AdapterId = (typeof adapterIds)[number];

export const adapterRegistry = {
  web: { label: "Web", credentialFields: [] },
  discord: { label: "Discord", credentialFields: ["botToken", "publicKey"] },
  whatsapp: {
    label: "WhatsApp Business",
    credentialFields: ["accessToken", "appSecret", "phoneNumberId", "verifyToken"],
  },
} as const satisfies Record<string, { label: string; credentialFields: readonly string[] }>;

export const adapterSchema = z.enum(adapterIds);
export const externalIdentitySchema = z.string().trim().min(1).max(500);
export const connectionNameSchema = z.string().trim().min(1).max(200);
const credentialValueSchema = z.string().min(1).max(65536);

export function credentialFields(adapter: AdapterId) {
  return adapterRegistry[adapter].credentialFields;
}

export function credentialRecordSchema(adapter: AdapterId) {
  const required: readonly string[] = credentialFields(adapter);
  return z.record(z.string(), credentialValueSchema).superRefine((value, context) => {
    for (const field of required) {
      if (!Object.hasOwn(value, field)) {
        context.addIssue({ code: "custom", message: `Missing credential ${field}` });
      }
    }
    for (const field of Object.keys(value)) {
      if (!required.includes(field)) {
        context.addIssue({ code: "custom", message: `Unknown credential ${field}` });
      }
    }
  });
}

export function adapterCatalog() {
  return adapterIds.map((id) => ({
    id,
    label: adapterRegistry[id].label,
    credentialFields: [...adapterRegistry[id].credentialFields],
  }));
}
