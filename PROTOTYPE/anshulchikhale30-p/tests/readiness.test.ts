import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { GET } from "../app/api/v1/ready/route";

test("readiness fails closed without database configuration", async () => {
  const previous = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const response = await GET();
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { status: "unavailable" });
  } finally {
    if (previous !== undefined) process.env.DATABASE_URL = previous;
  }
});
