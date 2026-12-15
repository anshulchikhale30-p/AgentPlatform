import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import {
  createCossBookingAdapter,
  createCossRequester,
  createInMemoryBookingOwnership,
  parseCossConfig,
  type CossConfig,
  type VerifiedBookingIdentity,
} from "../src/booking/coss.ts";
import { trustedExecutor } from "../src/platform/executor.ts";

/**
 * OPT-IN REAL COSS DEVELOPMENT / SANDBOX VALIDATION.
 *
 * This test reads COSS_API_KEY only from the local process environment. It is
 * skipped unless COSS_SANDBOX_ENV=1. No credential is logged or stored by the
 * test, and booking creation additionally requires COSS_SANDBOX_BOOK=1.
 */
const live = process.env.COSS_SANDBOX_ENV === "1";
const book = process.env.COSS_SANDBOX_BOOK === "1";

const tenantId = "11111111-1111-4111-8111-111111111111";
const botId = "22222222-2222-4222-8222-222222222222";
const conversationId = "33333333-3333-4333-8333-333333333333";

const identity: VerifiedBookingIdentity = {
  tenantId,
  botId,
  subject: "verified-customer-a",
  conversationId,
};

const config: CossConfig = parseCossConfig({
  baseUrl: "https://api.coss.com",
  secretName: "COSS_API_KEY",
  host: "sme-demo-host",
  eventType: "sme-validation-consultation",
  hostName: "SME Validation Host",
  eventTitle: "SME validation consultation",
  durationMinutes: 30,
  timeZone: "Asia/Kolkata",
  workingHours: [{ days: [1, 2, 3, 4, 5], start: "09:00", end: "17:00" }],
});

function envExecutor() {
  return trustedExecutor({
    resolveSecret: async (_conversationId, name, endpoint) => {
      assert.equal(name, "COSS_API_KEY");
      assert.equal(endpoint, "https://api.coss.com");
      const key = process.env.COSS_API_KEY;
      assert.ok(key, "COSS_API_KEY is missing from the local environment");
      return key;
    },
  });
}

function adapter() {
  const requester = createCossRequester({
    config,
    executor: envExecutor(),
    context: { conversationId, internetEnabled: true },
  });
  return createCossBookingAdapter({
    config,
    requester,
    ownership: createInMemoryBookingOwnership(),
  });
}

test.skipIf(!live)("REAL COSS SANDBOX (local env): authentication, setup and availability", async () => {
  const key = process.env.COSS_API_KEY;
  assert.ok(key, "COSS_API_KEY is missing from the local environment");
  assert.match(key, /^coss_test_/, "Use only a COSS Development / Sandbox key");

  const service = adapter();
  const setup = await service.configure();
  assert.equal(setup.host, config.host);
  assert.equal(setup.eventType, config.eventType);

  const slots = await service.listSlots({
    start: "2026-12-21T00:00:00.000Z",
    end: "2026-12-22T00:00:00.000Z",
  });
  assert.ok(slots.length > 0, "COSS returned no sandbox slots in the validation window");
  const explanation = await service.explainSlot({ start: slots[0]!.start });
  assert.equal(explanation.available, true);

  console.log(
    JSON.stringify({
      mode: "REAL_COSS_SANDBOX_LOCAL_ENV",
      setup,
      slotCount: slots.length,
      firstSlot: slots[0],
      available: explanation.available,
    }),
  );
});

test.skipIf(!live || !book)("REAL COSS SANDBOX (local env): create and re-read one guest booking", async () => {
  const key = process.env.COSS_API_KEY;
  assert.ok(key, "COSS_API_KEY is missing from the local environment");
  assert.match(key, /^coss_test_/, "Use only a COSS Development / Sandbox key");

  const service = adapter();
  await service.configure();
  const slots = await service.listSlots({
    start: "2026-12-21T00:00:00.000Z",
    end: "2026-12-22T00:00:00.000Z",
  });
  assert.ok(slots.length > 0, "COSS returned no sandbox slots in the validation window");

  const created = await service.createBooking({
    identity,
    start: slots[0]!.start,
    attendee: {
      name: "SME Guest",
      email: "guest.sme-validation@example.com",
      timeZone: "Asia/Kolkata",
    },
  });
  const reread = await service.getOwnedBooking({ bookingId: created.reference, identity });
  assert.deepEqual(reread, created);

  console.log(
    JSON.stringify({
      mode: "REAL_COSS_SANDBOX_LOCAL_ENV_BOOKING",
      reference: created.reference,
      status: created.status,
      start: created.start,
      end: created.end,
    }),
  );
});
