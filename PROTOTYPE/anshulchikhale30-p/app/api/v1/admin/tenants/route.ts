import { z } from "zod";
import { managementHandler, readJson } from "../../../../../src/management/http.ts";
import { capabilitySettings } from "../../../../../src/management/repository.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return managementHandler(request, (repository) => repository.listAdminTenants());
}

export function PUT(request: Request) {
  return managementHandler(request, async (repository) => {
    const input = z
      .object({ tenantId: z.uuid(), grants: capabilitySettings })
      .strict()
      .parse(await readJson(request));
    await repository.setGrants(input.tenantId, input.grants);
  });
}

export function DELETE(request: Request) {
  return managementHandler(request, async (repository) => {
    const input = z
      .object({ tenantId: z.uuid() })
      .strict()
      .parse(await readJson(request));
    return repository.revokeGrants(input.tenantId);
  });
}
