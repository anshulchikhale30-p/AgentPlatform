// The agent definition. Tools are the files in agent/tools/, instructions in agent/instructions/.
import { defineAgent, defineDynamic } from "eve";
import { modelContextWindow } from "./lib/config.js";
import { configuredModel } from "./lib/model.js";

export default defineAgent({
  // Read at runtime from CHATBOT_AI_CONFIG. Models outside eve's catalog need the context size stated.
  model: defineDynamic(async () => ({ model: configuredModel(), modelContextWindowTokens: modelContextWindow() })),
  // No shell, file or web tools: only our own tools.
  defaultTools: false,
  // eve stores its sessions in the same PostgreSQL as our data.
  experimental: { workflow: { world: "@workflow/world-postgres" } },
});
