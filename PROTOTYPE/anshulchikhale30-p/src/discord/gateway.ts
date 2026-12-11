/**
 * Discord Gateway lifetime supervisor.
 *
 * The Chat SDK adapter's `runGatewayListener` keeps a Discord WebSocket alive
 * for one bounded window. This supervisor re-runs it, backs off when Discord or
 * the network fails, and reconnects immediately when the bot token is rotated.
 *
 * It deliberately has no Discord import so rotation, reconnect and backoff are
 * unit-testable without opening a socket.
 */

export type DiscordGatewaySupervisorEvent =
  | Readonly<{ type: "listening" }>
  | Readonly<{ type: "rotated" }>
  | Readonly<{ type: "window-complete" }>
  | Readonly<{ type: "failed"; error: string; failures: number; delayMs: number }>;

export type DiscordGatewaySupervisorOptions = Readonly<{
  /** Re-read on every iteration so a rotated secret is observed. */
  resolveToken: () => Promise<string | null>;
  /** Run one listener window. Must resolve when the window ends. */
  runListener: (token: string, signal: AbortSignal) => Promise<void>;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  /** Stop after this many consecutive failures. Omitted or 0 keeps retrying. */
  maxConsecutiveFailures?: number;
  /** Injected for tests; resolves early when the signal aborts. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  onEvent?: (event: DiscordGatewaySupervisorEvent) => void;
}>;

export function backoffDelayMs(attempt: number, baseMs: number, maxMs: number): number {
  const normalized = Math.max(1, Math.floor(attempt));
  return Math.min(baseMs * 2 ** (normalized - 1), maxMs);
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Keep one Discord Gateway listener alive until `signal` aborts.
 *
 * A successful window resets the failure count. A thrown window backs off
 * exponentially, capped at `maxBackoffMs`. A changed token resets the failure
 * count and reconnects with the new credential on the next window.
 */
export async function runDiscordGatewaySupervisor(
  options: DiscordGatewaySupervisorOptions,
  signal: AbortSignal,
): Promise<void> {
  const baseBackoffMs = options.baseBackoffMs ?? 1_000;
  const maxBackoffMs = options.maxBackoffMs ?? 60_000;
  const maxFailures = options.maxConsecutiveFailures ?? 0;
  const sleep = options.sleep ?? defaultSleep;
  let failures = 0;
  let previousToken: string | null = null;

  while (!signal.aborted) {
    let token: string | null = null;
    try {
      token = await options.resolveToken();
    } catch {
      token = null;
    }
    if (signal.aborted) return;

    if (!token) {
      failures += 1;
      const delayMs = backoffDelayMs(failures, baseBackoffMs, maxBackoffMs);
      options.onEvent?.({
        type: "failed",
        error: "Discord bot token is unavailable",
        failures,
        delayMs,
      });
      if (maxFailures > 0 && failures >= maxFailures) return;
      await sleep(delayMs, signal);
      continue;
    }

    if (previousToken !== null && token !== previousToken) {
      options.onEvent?.({ type: "rotated" });
      failures = 0;
    }
    previousToken = token;

    options.onEvent?.({ type: "listening" });
    try {
      await options.runListener(token, signal);
      if (signal.aborted) return;
      failures = 0;
      options.onEvent?.({ type: "window-complete" });
    } catch (cause) {
      if (signal.aborted) return;
      failures += 1;
      const delayMs = backoffDelayMs(failures, baseBackoffMs, maxBackoffMs);
      options.onEvent?.({ type: "failed", error: messageOf(cause), failures, delayMs });
      if (maxFailures > 0 && failures >= maxFailures) return;
      await sleep(delayMs, signal);
    }
  }
}
