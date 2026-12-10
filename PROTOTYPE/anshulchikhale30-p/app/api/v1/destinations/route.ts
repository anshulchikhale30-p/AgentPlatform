import { managementHandler, readJson } from "../../../../src/management/http.ts";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return managementHandler(request, async (repository) =>
    repository.connections.linkDestination(await readJson(request)),
  );
}

export function DELETE(request: Request) {
  return managementHandler(request, async (repository) =>
    repository.connections.unlinkDestination(await readJson(request)),
  );
}
