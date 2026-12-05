import { z } from "zod";
import { managementHandler, readJson } from "../../../../src/management/http.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return managementHandler(request, (repository) => repository.listTenants());
}

export function POST(request: Request) {
  return managementHandler(request, async (repository) => {
    const input = z
      .object({ name: z.string() })
      .strict()
      .parse(await readJson(request));
    return { tenantId: await repository.registerTenant(input.name) };
  });
}
