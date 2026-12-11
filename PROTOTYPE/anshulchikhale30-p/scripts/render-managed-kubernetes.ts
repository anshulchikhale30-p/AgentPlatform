import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { isMain } from "./tooling.ts";

const digestImage =
  /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::[0-9]{1,5})?\/[a-z0-9]+(?:[a-z0-9._/-]*[a-z0-9])?@sha256:[a-f0-9]{64}$/;
const storageLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
// Kubernetes manifests are line-ending agnostic; normalize CRLF (e.g. Windows
// checkouts) to LF so anchor matching works identically everywhere.
const normalize = (s: string) => s.replaceAll("\r\n", "\n");
function replaceCount(s: string, from: string, to: string, count: number) {
  s = normalize(s);
  if (s.split(from).length !== count + 1) throw Error("Unexpected base manifest anchor: " + from);
  return s.replaceAll(from, to);
}
export function renderManaged(
  base: {
    namespace: string;
    app: string;
    database: string;
    eve: string;
    discordGateway: string;
    discordOutbox: string;
  },
  image: string,
  storageClass: string,
) {
  if (
    !digestImage.test(image) ||
    image.includes("//") ||
    image.includes("/../") ||
    image.includes("/./")
  )
    throw Error("Fully qualified immutable registry image required");
  if (
    storageClass.length > 253 ||
    !storageClass.split(".").every((label) => storageLabel.test(label))
  )
    throw Error("Valid storage class required");
  let app = replaceCount(base.app, "image: localhost/agent-platform:ci", "image: " + image, 2);
  app = replaceCount(app, "imagePullPolicy: Never", "imagePullPolicy: IfNotPresent", 2);
  let eve = replaceCount(base.eve, "image: localhost/agent-platform:ci", "image: " + image, 1);
  eve = replaceCount(eve, "imagePullPolicy: Never", "imagePullPolicy: IfNotPresent", 1);
  const pinWorker = (manifest: string) => {
    const pinned = replaceCount(
      manifest,
      "image: localhost/agent-platform:ci",
      "image: " + image,
      1,
    );
    return replaceCount(pinned, "imagePullPolicy: Never", "imagePullPolicy: IfNotPresent", 1);
  };
  const discordGateway = pinWorker(base.discordGateway);
  const discordOutbox = pinWorker(base.discordOutbox);
  const database = replaceCount(
    base.database,
    "storage:\n    size: 2Gi",
    "storage:\n    storageClass: " + storageClass + "\n    size: 2Gi",
    1,
  );
  return { namespace: base.namespace, app, database, eve, discordGateway, discordOutbox };
}
if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      image: { type: "string" },
      "storage-class": { type: "string" },
      output: { type: "string" },
    },
    strict: true,
  });
  if (!values.image || !values["storage-class"] || !values.output)
    throw Error(
      "Usage: node scripts/render-managed-kubernetes.ts --image registry/repo@sha256:... --storage-class CLASS --output NEW_DIRECTORY",
    );
  const read = (p: string) => readFileSync(new URL("../infra/base/" + p, import.meta.url), "utf8");
  const result = renderManaged(
    {
      namespace: read("namespace.yaml"),
      app: read("app.yaml"),
      database: read("database.yaml"),
      eve: read("eve.yaml"),
      discordGateway: read("discord-gateway.yaml"),
      discordOutbox: read("discord-outbox.yaml"),
    },
    values.image,
    values["storage-class"],
  );
  mkdirSync(values.output, { mode: 0o700 });
  for (const [name, content] of Object.entries(result))
    writeFileSync(join(values.output, name + ".yaml"), content, { flag: "wx" });
}
