import { z } from "zod";
import { managementHandler, readJson } from "../../../../../src/management/http.ts";
import {
  memberAddInput,
  memberRemoveInput,
  memberRoleInput,
} from "../../../../../src/management/repository.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return managementHandler(request, (repository) => {
    const tenantId = z.uuid().parse(new URL(request.url).searchParams.get("tenantId"));
    return repository.listMembers(tenantId);
  });
}

export function POST(request: Request) {
  return managementHandler(request, async (repository) => {
    const input = z
      .object({ tenantId: z.uuid(), member: memberAddInput })
      .strict()
      .parse(await readJson(request));
    return repository.addMember(input.tenantId, input.member);
  });
}

export function PUT(request: Request) {
  return managementHandler(request, async (repository) => {
    const input = z
      .object({ tenantId: z.uuid(), member: memberRoleInput })
      .strict()
      .parse(await readJson(request));
    return repository.setMemberRole(input.tenantId, input.member.userId, input.member);
  });
}

export function DELETE(request: Request) {
  return managementHandler(request, async (repository) => {
    const input = z
      .object({ tenantId: z.uuid(), member: memberRemoveInput })
      .strict()
      .parse(await readJson(request));
    return repository.removeMember(input.tenantId, input.member.userId);
  });
}
