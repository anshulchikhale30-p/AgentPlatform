import { z } from "zod";
import { managementHandler, readJson } from "../../../../src/management/http.ts";
import { botSettings } from "../../../../src/management/repository.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return managementHandler(request, (repository) =>
    repository.listBots(z.uuid().parse(new URL(request.url).searchParams.get("tenantId"))),
  );
}

export function POST(request: Request) {
  return managementHandler(request, async (repository) => {
    const input = z
      .object({ tenantId: z.uuid(), settings: botSettings })
      .strict()
      .parse(await readJson(request));
    return repository.saveBot(input.tenantId, null, input.settings);
  });
}

export function PUT(request: Request) {
  return managementHandler(request, async (repository) => {
    const input = z
      .object({ tenantId: z.uuid(), botId: z.uuid(), settings: botSettings })
      .strict()
      .parse(await readJson(request));
    return repository.saveBot(input.tenantId, input.botId, input.settings);
  });
}
