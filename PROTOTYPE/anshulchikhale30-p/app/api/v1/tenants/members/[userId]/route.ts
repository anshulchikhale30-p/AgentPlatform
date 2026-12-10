import { z } from "zod";
import { managementHandler, readJson } from "../../../../../../src/management/http.ts";
import { tenantRoleSchema } from "../../../../../../src/auth/authorization.ts";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ userId: string }> };

const updateMember = z.object({ tenantId: z.uuid(), role: tenantRoleSchema }).strict();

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
    const id = await userId(context);
    return repository.setMemberRole(input.tenantId, id, { userId: id, role: input.role });
  });
}

export function DELETE(request: Request, context: Context) {
  return managementHandler(request, async (repository) => {
    const tenantId = z.uuid().parse(new URL(request.url).searchParams.get("tenantId"));
    return repository.removeMember(tenantId, await userId(context));
  });
}
