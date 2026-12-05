import { z } from "zod";
import { managementHandler, readJson } from "../../../../../src/management/http.ts";
import { memberAddInput } from "../../../../../src/management/repository.ts";

export const dynamic = "force-dynamic";

const addMember = z.object({ tenantId: z.uuid(), ...memberAddInput.shape }).strict();

export function GET(request: Request) {
  return managementHandler(request, (repository) => {
    const tenantId = z.uuid().parse(new URL(request.url).searchParams.get("tenantId"));
    return repository.listMembers(tenantId);
  });
}

export function POST(request: Request) {
  return managementHandler(request, async (repository) => {
    const input = addMember.parse(await readJson(request));
    return repository.addMember(input.tenantId, {
      email: input.email,
      role: input.role,
    });
  });
}
