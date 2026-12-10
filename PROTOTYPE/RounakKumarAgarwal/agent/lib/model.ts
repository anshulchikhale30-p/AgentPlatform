// The AI model from CHATBOT_AI_CONFIG: any OpenAI-compatible endpoint.
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { aiConfig } from "./config.js";

export function configuredModel() {
  const cfg = aiConfig();
  const provider = createOpenAICompatible({ name: "chatbot", baseURL: cfg.base_url, ...(cfg.api_key ? { apiKey: cfg.api_key } : {}) });
  return provider.chatModel(cfg.model ?? "default");
}
