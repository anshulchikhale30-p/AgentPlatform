import { platformHandler } from "../../../../src/platform/http.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return platformHandler(request, async (ctx) => ({
    adapters: ctx.services.registry.list(),
  }));
}
