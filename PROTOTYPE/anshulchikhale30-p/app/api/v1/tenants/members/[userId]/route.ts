import { z } from "zod";
import { managementHandler, readJson } from "../../../../../../src/management/http.ts";
import { memberRoleInput } from "../../../../../../src/management/repository.ts";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ userId: string }> };

const updateMember = z.object({ tenantId: z.uuid(), ...memberRoleInput.shape }).strict();

const userId = async (context: Context) =>
  z
    .string()
    .trim()
    .min(1)
    .max(200)
    .parse((await context.params).userId);

export function PATCH(request: Request, context: Context) {
  return managementHandler(request, async (repository) => {
    const input = updateMember.parse(await readJson(request));
    return repository.updateMemberRole(input.tenantId, await userId(context), {
      role: input.role,
    });
  });
}

export function DELETE(request: Request, context: Context) {
  return managementHandler(request, async (repository) => {
    const tenantId = z.uuid().parse(new URL(request.url).searchParams.get("tenantId"));
    return repository.removeMember(tenantId, await userId(context));
  });
}
