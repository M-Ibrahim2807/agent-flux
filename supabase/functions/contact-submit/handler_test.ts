import assert from "node:assert/strict";
import { createContactHandler, validateSubmission } from "./handler.ts";

const requestId = "11111111-1111-4111-8111-111111111111";
const claimToken = "22222222-2222-4222-8222-222222222222";
const origin = "https://www.agentflux.us";
const valid = {
  request_id: requestId,
  first_name: "Anne-Marie",
  last_name: "O'Neil",
  email: "visitor@example.com",
  phone: "555-0100",
  company: "Example agency",
  user_type: "Licensed insurance agent",
  license_type: "Life and health",
  npn: "00654321",
  subject: "Recruitment question",
  message: "Please contact me about insurance opportunities.\nThank you.",
  website: "",
  turnstile_token: "test-verification-token",
};

function setup(options: {
  env?: Record<string, string>;
  verification?: Record<string, unknown>;
  claim?: Record<string, unknown>;
  fail?: string;
  finish?: boolean;
} = {}) {
  const settings: Record<string, string> = {
    ALLOWED_ORIGINS: `${origin},https://agentflux.us`,
    SUPABASE_URL: "https://test-project.supabase.co",
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: "sb_secret_test_only" }),
    RESEND_API_KEY: "re_test_only",
    TURNSTILE_SECRET_KEY: "turnstile_test_only",
    CONTACT_FROM_EMAIL: "Agent Flux <website@notifications.agentflux.us>",
    CONTACT_TO_EMAIL: "admin@agentflux.us",
    ...options.env,
  };
  const calls: {
    url: string;
    body: Record<string, unknown>;
    headers: Headers;
  }[] = [];
  const logs: unknown[] = [];
  const mockFetch: typeof fetch = (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body || "{}"));
    calls.push({ url, body, headers: new Headers(init?.headers) });
    if (options.fail && url.includes(options.fail)) {
      return Promise.resolve(
        Response.json({ error: "upstream" }, { status: 503 }),
      );
    }
    if (url.includes("siteverify")) {
      return Promise.resolve(
        Response.json(
          options.verification ??
            { success: true, action: "contact", hostname: "www.agentflux.us" },
        ),
      );
    }
    if (url.endsWith("claim_contact_submission")) {
      return Promise.resolve(
        Response.json(
          options.claim ?? { state: "claimed", claim_token: claimToken },
        ),
      );
    }
    if (url.endsWith("finish_contact_submission")) {
      return Promise.resolve(Response.json(options.finish ?? true));
    }
    if (url === "https://api.resend.com/emails") {
      return Promise.resolve(Response.json({ id: "test-email-id" }));
    }
    throw new Error(`Unexpected network request: ${url}`);
  };
  const handler = createContactHandler({
    env: (name) => settings[name],
    fetch: mockFetch,
    log: (...args) => logs.push(args),
  });
  const post = (body: unknown = valid, headers: Record<string, string> = {}) =>
    handler(
      new Request(
        "https://test-project.supabase.co/functions/v1/contact-submit",
        {
          method: "POST",
          headers: {
            Origin: origin,
            "Content-Type": "application/json",
            ...headers,
          },
          body: JSON.stringify(body),
        },
      ),
    );
  return { handler, post, calls, logs };
}

Deno.test("accepted inquiry stores all fields before sending a fixed-recipient email", async () => {
  const { post, calls } = setup();
  const response = await post({
    ...valid,
    to: "attacker@example.com",
    from: "forged@example.com",
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    success: true,
    submission_id: requestId,
  });
  assert.deepEqual(calls.map((call) => call.url.split("/").pop()), [
    "siteverify",
    "claim_contact_submission",
    "emails",
    "finish_contact_submission",
  ]);
  const payload = calls[1].body.p_payload as Record<string, unknown>;
  assert.equal(payload.npn, "00654321");
  assert.equal(payload.last_name, "O'Neil");
  assert.equal(payload.to, undefined);
  assert.equal(payload.turnstile_token, undefined);
  assert.match(String(calls[1].body.p_payload_hash), /^[0-9a-f]{64}$/);
  assert.equal(calls[1].headers.get("apikey"), "sb_secret_test_only");
  assert.equal(calls[1].headers.get("authorization"), null);
  assert.deepEqual(calls[2].body.to, ["admin@agentflux.us"]);
  assert.equal(calls[2].body.reply_to, valid.email);
  assert.equal(calls[2].headers.get("Idempotency-Key"), `contact/${requestId}`);
  assert.match(
    String(calls[2].body.text),
    /National Producer Number \(NPN\): 00654321/,
  );
  assert.equal(calls[3].body.p_message_id, "test-email-id");
});

Deno.test("both licensed-agent specializations are accepted", () => {
  for (const license_type of ["Life and health", "Property and casualty"]) {
    assert.equal(
      validateSubmission({ ...valid, license_type }).license_type,
      license_type,
    );
  }
});

Deno.test("unrelated contact types discard injected agent details", async () => {
  for (
    const user_type of [
      "Insurance company",
      "Job seeker",
      "Business partner",
      "Other",
    ]
  ) {
    const { post, calls } = setup();
    assert.equal((await post({ ...valid, user_type })).status, 200);
    const payload = calls[1].body.p_payload as Record<string, unknown>;
    assert.equal(payload.license_type, null);
    assert.equal(payload.npn, null);
    assert.ok(!String(calls[2].body.text).includes("National Producer Number"));
  }
});

Deno.test("server rejects missing, malformed, and oversized required fields before external calls", async () => {
  const cases = [
    { first_name: " " },
    { last_name: "" },
    { email: "invalid" },
    { npn: "12AB" },
    { npn: "" },
    { license_type: "invalid" },
    { message: "" },
    { message: "x".repeat(5001) },
    { first_name: "x".repeat(81) },
    { subject: "Subject\r\nInjected header" },
    { first_name: 1 },
    { user_type: "Insurance agent" },
  ];
  for (const invalid of cases) {
    const { post, calls } = setup();
    assert.equal(
      (await post({ ...valid, ...invalid })).status,
      422,
      JSON.stringify(invalid).slice(0, 100),
    );
    assert.equal(calls.length, 0);
  }
});

Deno.test("whitespace is trimmed, email normalized, and NPN leading zeros preserved", () => {
  const result = validateSubmission({
    ...valid,
    first_name: " Anne-Marie ",
    email: " Visitor@Example.COM ",
    npn: " 00654321 ",
  });
  assert.equal(result.first_name, "Anne-Marie");
  assert.equal(result.email, "visitor@example.com");
  assert.equal(result.npn, "00654321");
});

Deno.test("only configured website origins can invoke the handler", async () => {
  const { post, handler, calls } = setup();
  assert.equal(
    (await post(valid, { Origin: "https://other.example" })).status,
    403,
  );
  assert.equal((await post(valid, { Origin: "null" })).status, 403);
  const preflight = await handler(
    new Request("https://test.example", {
      method: "OPTIONS",
      headers: { Origin: origin },
    }),
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal(
    preflight.headers.get("Access-Control-Allow-Headers"),
    "Content-Type",
  );
  assert.equal(calls.length, 0);
});

Deno.test("unsupported methods, invalid JSON, and oversized bodies are rejected", async () => {
  const { post, handler, calls } = setup();
  assert.equal(
    (await handler(
      new Request("https://test.example", { headers: { Origin: origin } }),
    )).status,
    405,
  );
  assert.equal(
    (await post(valid, { "Content-Type": "text/plain" })).status,
    415,
  );
  assert.equal((await post([])).status, 400);
  assert.equal(
    (await post({ ...valid, message: "x".repeat(33000) })).status,
    413,
  );
  assert.equal(
    (await handler(
      new Request("https://test.example", {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: "invalid JSON",
      }),
    )).status,
    400,
  );
  assert.equal(calls.length, 0);
});

Deno.test("honeypot submissions trigger neither storage nor email", async () => {
  const { post, calls } = setup();
  assert.equal(
    (await post({ ...valid, website: "https://spam.example" })).status,
    200,
  );
  assert.equal(calls.length, 0);
});

Deno.test("invalid, wrong-host, and wrong-action verification tokens cannot save or email", async () => {
  for (
    const verification of [
      { success: false },
      { success: true, action: "contact", hostname: "other.example" },
      { success: true, action: "login", hostname: "www.agentflux.us" },
    ]
  ) {
    const { post, calls } = setup({ verification });
    assert.equal((await post()).status, 400);
    assert.equal(calls.length, 1);
  }
});

Deno.test("an already-accepted submission does not send a second email", async () => {
  const { post, calls } = setup({ claim: { state: "accepted" } });
  assert.equal((await post()).status, 200);
  assert.ok(calls.every((call) => !call.url.includes("api.resend.com")));
});

Deno.test("a verification already claimed by another inquiry cannot send email", async () => {
  const { post, calls } = setup({ claim: { state: "verification_reused" } });
  assert.equal((await post()).status, 400);
  assert.ok(calls.every((call) => !call.url.includes("api.resend.com")));
});

Deno.test("busy, conflicting, and expired retries do not send email", async () => {
  for (const state of ["processing", "conflict", "expired"]) {
    const { post, calls } = setup({ claim: { state } });
    assert.equal((await post()).status, 409);
    assert.ok(calls.every((call) => !call.url.includes("api.resend.com")));
  }
});

Deno.test("email provider failure preserves the saved inquiry and records a failed notification", async () => {
  const { post, calls, logs } = setup({ fail: "api.resend.com" });
  const response = await post();
  assert.equal(response.status, 503);
  assert.equal(calls[3].body.p_error_code, "email_provider");
  assert.equal(calls[3].body.p_message_id, null);
  assert.equal(calls[3].body.p_request_id, requestId);
  assert.ok(!JSON.stringify(logs).includes(valid.email));
  assert.ok(!JSON.stringify(logs).includes("re_test_only"));
  assert.ok(!JSON.stringify(await response.json()).includes("re_test_only"));
});

Deno.test("database failure cannot result in an unsaved email notification", async () => {
  const { post, calls } = setup({ fail: "claim_contact_submission" });
  assert.equal((await post()).status, 503);
  assert.ok(calls.every((call) => !call.url.includes("api.resend.com")));
});

Deno.test("provider requests use a stable body and idempotency key across retries", async () => {
  const { post, calls } = setup();
  await post();
  await post();
  const notifications = calls.filter((call) =>
    call.url.includes("api.resend.com")
  );
  assert.deepEqual(notifications[0].body, notifications[1].body);
  assert.equal(
    notifications[0].headers.get("Idempotency-Key"),
    notifications[1].headers.get("Idempotency-Key"),
  );
});

Deno.test("missing credentials fail closed, without attempting any external operation", async () => {
  const { post, calls } = setup({ env: { RESEND_API_KEY: "" } });
  assert.equal((await post()).status, 503);
  assert.equal(calls.length, 0);
});

Deno.test("legacy hosted database keys also use a valid bearer header", async () => {
  const { post, calls } = setup({
    env: {
      SUPABASE_SECRET_KEYS: "{}",
      SUPABASE_SERVICE_ROLE_KEY: "eyJ.test-legacy-key",
    },
  });
  assert.equal((await post()).status, 200);
  assert.equal(
    calls[1].headers.get("authorization"),
    "Bearer eyJ.test-legacy-key",
  );
});
