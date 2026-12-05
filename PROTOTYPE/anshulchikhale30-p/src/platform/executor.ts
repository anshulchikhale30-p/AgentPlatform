import { ForbiddenError, ValidationError } from "./errors.ts";
import { collectRequestReferences, redactSecrets, substituteReferences } from "./secrets.ts";

export type ExecutorRequest = Readonly<{
  url: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  headers?: Readonly<Record<string, string>>;
  body?: string;
  timeoutMs?: number;
}>;

export type ExecutorContext = Readonly<{
  /** Verified execution scope; never supplied by the model. */
  conversationId: string;
  internetEnabled: boolean;
}>;

export type SecretResolver = (
  conversationId: string,
  name: string,
  endpoint: string,
) => Promise<string>;

export type ExecutorResult = Readonly<{
  status: number;
  headers: Record<string, string>;
  body: string;
  truncated: boolean;
  usedSecrets: string[];
}>;

const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_TIMEOUT_MS = 30_000;

function httpsEndpoint(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new ValidationError("Trusted execution requires an HTTPS endpoint without credentials");
  }
  return url;
}

/**
 * Trusted API request executor. Resolves bot-scoped secret references on the
 * server for the verified conversation scope, enforces the bot's internet
 * policy, and never returns secret material to the model or logs.
 */
export function trustedExecutor(options: {
  resolveSecret: SecretResolver;
  fetchImpl?: typeof fetch;
  maxResponseBytes?: number;
}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxBytes = options.maxResponseBytes ?? MAX_RESPONSE_BYTES;

  return {
    async execute(context: ExecutorContext, input: ExecutorRequest): Promise<ExecutorResult> {
      const url = httpsEndpoint(input.url);
      const referenced = collectRequestReferences({
        url: input.url,
        headers: input.headers as Record<string, string> | undefined,
        body: input.body,
      });
      if (!context.internetEnabled) {
        throw new ForbiddenError(
          "Public internet access is disabled for this bot; the request was not sent",
        );
      }
      const method = input.method ?? "GET";
      const resolved = new Map<string, string>();
      for (const name of referenced) {
        resolved.set(name, await options.resolveSecret(context.conversationId, name, url.origin));
      }
      const fill = (value: string) =>
        substituteReferences(value, (name) => resolved.get(name) ?? "");
      const secretValues = [...resolved.values()];

      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(input.headers ?? {})) {
        headers[name] = fill(value);
      }
      const body = input.body === undefined ? undefined : fill(input.body);
      const timeout = Math.min(input.timeoutMs ?? 15_000, MAX_TIMEOUT_MS);

      let response: Response;
      try {
        response = await fetchImpl(fill(input.url), {
          method,
          headers,
          body,
          redirect: "manual",
          signal: AbortSignal.timeout(timeout),
        });
      } catch (cause) {
        throw new ValidationError(
          `External request failed without a response: ${redactSecrets(
            cause instanceof Error ? cause.message : String(cause),
            secretValues,
          )}`,
        );
      }
      if (response.status >= 300 && response.status < 400) {
        throw new ValidationError(
          "External endpoint attempted a redirect; redirects are not followed for credential-bearing requests",
        );
      }
      const text = await response.text();
      const bytes = new TextEncoder().encode(text);
      const truncated = bytes.byteLength > maxBytes;
      const visible = truncated ? new TextDecoder().decode(bytes.slice(0, maxBytes)) : text;
      const returned: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        if (name.toLowerCase() === "set-cookie") return;
        returned[name] = redactSecrets(value, secretValues);
      });
      return {
        status: response.status,
        headers: returned,
        body: redactSecrets(visible, secretValues),
        truncated,
        usedSecrets: referenced,
      };
    },
  };
}

export type TrustedExecutor = ReturnType<typeof trustedExecutor>;
