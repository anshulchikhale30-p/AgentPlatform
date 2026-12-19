import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderManaged } from "../scripts/render-managed-kubernetes.ts";

const read = (name: string) =>
  readFileSync(new URL("../" + name, import.meta.url), "utf8");

const base = {
  namespace: read("infra/base/namespace.yaml"),
  app: read("infra/base/app.yaml"),
  database: read("infra/base/database.yaml"),
};

test("AKS overlay uses ACR digest, managed-csi and Azure Blob backup refs", () => {
  const overlay = read("infra/overlays/aks/kustomization.yaml");
  assert.match(overlay, /example\.azurecr\.io\/agent-platform@sha256:[a-f0-9]{64}/);
  assert.match(overlay, /value: managed-csi/);
  assert.match(overlay, /destinationPath: azure:\/\/agent-postgres\//);
  assert.match(overlay, /name: barman-storage/);
  assert.match(overlay, /port: 443/);
  assert(!overlay.includes("s3Credentials"));
  assert(!overlay.includes("secretAccessKey"));
});

test("AKS qualification doc records scope, cost and approval gates", () => {
  const doc = read("docs/aks-qualification.md");
  for (const text of [
    "not OKE",
    "No Azure resources were created",
    "ACR",
    "managed-csi",
    "velero-plugin-for-azure",
    "explicit approval",
  ]) {
    assert(doc.includes(text), "missing: " + text);
  }
});

test("renderer accepts an ACR immutable image for AKS", () => {
  const image = "example.azurecr.io/agent-platform@sha256:" + "b".repeat(64);
  const result = renderManaged(base, image, "managed-csi");
  assert(result.app.includes("image: " + image));
  assert(result.database.includes("storageClass: managed-csi"));
  assert.throws(
    () => renderManaged(base, "example.azurecr.io/agent-platform:latest", "managed-csi"),
    /immutable/,
  );
});
