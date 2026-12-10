import { z } from "zod";
import { managementHandler, readJson } from "../../../../src/management/http.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return managementHandler(request, (repository) => {
    const query = new URL(request.url).searchParams;
    return repository.connections.list({
      tenantId: z.uuid().parse(query.get("tenantId")),
      botId: z.uuid().parse(query.get("botId")),
    });
  });
}

export function POST(request: Request) {
  return managementHandler(request, async (repository) =>
    repository.connections.create(await readJson(request)),
  );
}

export function PUT(request: Request) {
  return managementHandler(request, async (repository) =>
    repository.connections.update(await readJson(request)),
  );
}

export function DELETE(request: Request) {
  return managementHandler(request, async (repository) =>
    repository.connections.revoke(await readJson(request)),
  );
}
