import { managementHandler } from "../../../../../src/management/http.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return managementHandler(request, (repository) => {
    const query = new URL(request.url).searchParams;
    return repository.directory({
      search: query.get("search") ?? "",
      tenantId: query.get("tenantId") ?? undefined,
      page: Number(query.get("page") ?? "1"),
      pageSize: Number(query.get("pageSize") ?? "25"),
    });
  });
}
