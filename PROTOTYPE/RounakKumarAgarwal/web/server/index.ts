// The web app's server: Google sign-in (Better Auth), dashboard APIs, and the built
// React app. Browser chat does NOT go through here: it goes to the EVE server's web
// adapter (/eve/v1/web), routed by the Kubernetes ingress on the same address.
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { getAuth, viewerFromHeaders, type Viewer } from "../../agent/lib/auth.js";
import { api } from "./api.js";

export type Env = { Variables: { viewer: Viewer } };

const app = new Hono<Env>();

app.get("/api/health", (c) => c.json({ ok: true }));
// Which sign-in methods the sign-in page should offer (no secrets).
app.get("/api/auth-options", (c) =>
  c.json({ google: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET), devPassword: process.env.AUTH_DEV_PASSWORD_LOGIN === "true" }),
);
app.on(["GET", "POST"], "/api/auth/*", (c) => getAuth().handler(c.req.raw));

// Every other /api route needs a signed-in person.
app.use("/api/*", async (c, next) => {
  if (c.req.path === "/api/auth-options") return next();
  const viewer = await viewerFromHeaders(c.req.raw.headers);
  if (!viewer) return c.json({ error: "Not signed in" }, 401);
  c.set("viewer", viewer);
  await next();
});
app.route("/api", api);

// The React app (built by `npm run web:build`), with every unknown path served index.html.
app.use("/*", serveStatic({ root: "./web/dist" }));
app.get("*", serveStatic({ path: "./web/dist/index.html" }));

// Kubernetes sets WEB_PORT=tcp://… for a Service named "web"; only a plain number counts.
const port = Number(process.env.WEB_PORT) || 3001;
serve({ fetch: app.fetch, port, hostname: "0.0.0.0" }, () => console.log(`Web app on :${port}`));
