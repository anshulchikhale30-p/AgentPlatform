import { configuredAuth } from "../../../../src/auth/auth.ts";

export const dynamic = "force-dynamic";

async function handle(request: Request) {
  let auth;
  try {
    auth = configuredAuth();
  } catch {
    return Response.json({ error: "Authentication unavailable" }, { status: 503 });
  }
  return auth.handler(request);
}

export const GET = handle;
export const POST = handle;
