// Provider team only: retires outdated information.
import { defineTool } from "eve/tools";
import { z } from "zod";
import { retireBotContext } from "../lib/repo.js";
import { scopeFromAuth } from "../lib/turn-auth.js";

export default defineTool({
  description: "Retire stored information that the provider team says is outdated or cancelled. Find its id with search_context first.",
  inputSchema: z.object({ id: z.string().uuid() }),
  async execute({ id }, ctx) {
    const scope = scopeFromAuth(ctx.session.auth.current);
    if (scope.kind !== "provider_group") return { error: "Only the provider team can retire information." };
    return { retired: await retireBotContext(scope, id) };
  },
});
