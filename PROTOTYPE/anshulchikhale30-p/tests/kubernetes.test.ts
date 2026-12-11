import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "../scripts/provision_sources.ts";
import { renderManaged } from "../scripts/render-managed-kubernetes.ts";

const read = (name: string) =>
  readFileSync(new URL("../infra/base/" + name, import.meta.url), "utf8");
const base = {
  namespace: read("namespace.yaml"),
  app: read("app.yaml"),
  database: read("database.yaml"),
  eve: read("eve.yaml"),
  discordGateway: read("discord-gateway.yaml"),
  discordOutbox: read("discord-outbox.yaml"),
};

test("use only shared Kubernetes and PostgreSQL provisioning assets", () => {
  const manifest = JSON.parse(
    readFileSync(new URL("../scripts/provision-sources.json", import.meta.url), "utf8"),
  );
  for (const [architecture, binary] of [
    ["x86_64", "k3s-amd64"],
    ["aarch64", "k3s-arm64"],
  ]) {
    assert.deepEqual(
      load(manifest, architecture)
        .map((row) => row.name)
        .sort(),
      ["cnpg.yaml", "install.sh", binary].sort(),
    );
  }
});

test("managed Kubernetes uses an immutable image and explicit storage class", () => {
  const image = "registry.example.org/agent/platform@sha256:" + "a".repeat(64);
  const result = renderManaged(base, image, "managed-storage");
  assert.equal(result.namespace, base.namespace);
  assert(result.app.includes("image: " + image));
  assert(result.app.includes("imagePullPolicy: IfNotPresent"));
  assert(result.database.includes("storageClass: managed-storage"));
  assert(
    result.database.includes("imageName: ghcr.io/cloudnative-pg/postgresql:18.4-system-trixie"),
  );
  assert(result.app.includes("EVE_WEB_URL"));
  assert(result.app.includes("http://agent-eve:2000"));
  assert(result.eve.includes("image: " + image));
  assert(result.eve.includes("imagePullPolicy: IfNotPresent"));
  assert(result.eve.includes("containerPort: 2000"));
  assert(result.eve.includes("DISCORD_APPLICATION_ID"));
  assert(result.eve.includes("DISCORD_PUBLIC_KEY"));
  assert(result.discordGateway.includes("image: " + image));
  assert(result.discordGateway.includes("imagePullPolicy: IfNotPresent"));
  assert(result.discordGateway.includes("scripts/discord-gateway.mjs"));
  assert(result.discordOutbox.includes("image: " + image));
  assert(result.discordOutbox.includes("imagePullPolicy: IfNotPresent"));
  assert(result.discordOutbox.includes("scripts/discord-outbox-worker.mjs"));
  assert(!result.app.includes("localhost/agent-platform:ci"));
  assert(!result.eve.includes("localhost/agent-platform:ci"));
  assert(!result.discordGateway.includes("localhost/agent-platform:ci"));
  assert(!result.discordOutbox.includes("localhost/agent-platform:ci"));
  const kustomization = read("kustomization.yaml");
  assert(kustomization.includes("- eve.yaml"));
  assert(kustomization.includes("- discord-gateway.yaml"));
  assert(kustomization.includes("- discord-outbox.yaml"));
});

test("reject unpinned images and malformed storage classes", () => {
  const image = "registry.example.org/agent/platform@sha256:" + "a".repeat(64);
  assert.throws(() => renderManaged(base, "agent:latest", "managed"), /immutable/);
  assert.throws(() => renderManaged(base, image, "invalid\nclass"), /storage class/);
});
