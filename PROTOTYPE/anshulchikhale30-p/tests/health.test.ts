import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { GET } from "../app/api/v1/health/route";

test("health route reports application liveness", async () => {
  const response = GET();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
});
