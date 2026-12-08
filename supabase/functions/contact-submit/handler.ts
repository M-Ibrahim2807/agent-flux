type JsonObject = Record<string, unknown>;
type Dependencies = {
  env: (name: string) => string | undefined;
  fetch?: typeof fetch;
  log?: (event: string, details: JsonObject) => void;
};

const USER_TYPES = [
  "Insurance company",
  "Licensed insurance agent",
  "Job seeker",
  "Business partner",
  "Other",
];
const LICENSE_TYPES = ["Life and health", "Property and casualty"];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UNAVAILABLE =
  "We couldn’t complete your submission. Please try again or email admin@agentflux.us.";

class InputError extends Error {
  constructor(message: string, readonly field?: string, readonly status = 422) {
    super(message);
  }
}

class ServiceError extends Error {
  constructor(readonly stage: string, readonly status = 0) {
    super(stage);
  }
}

function text(
  data: JsonObject,
  key: string,
  limit: number,
  required = false,
): string {
  const raw = data[key];
  if (raw !== undefined && raw !== null && typeof raw !== "string") {
    throw new InputError("Please check this field and try again.", key);
  }
  const value = String(raw ?? "").trim();
  if (
    (required && !value) || value.length > limit ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)
  ) {
    throw new InputError(
      "Please complete this field within the displayed limit.",
      key,
    );
  }
  return value;
}

export function validateSubmission(data: JsonObject) {
  const requestId = text(data, "request_id", 36, true);
  if (!UUID.test(requestId)) {
    throw new InputError(
      "Please reload the form and try again.",
      undefined,
      400,
    );
  }
  const firstName = text(data, "first_name", 80, true);
  const lastName = text(data, "last_name", 80, true);
  const email = text(data, "email", 254, true).toLowerCase();
  if (!EMAIL.test(email)) {
    throw new InputError("Please enter a valid email address.", "email");
  }
  const userType = text(data, "user_type", 40, true);
  if (!USER_TYPES.includes(userType)) {
    throw new InputError("Please select a contact type.", "user_type");
  }
  const isAgent = userType === "Licensed insurance agent";
  const licenseType = isAgent ? text(data, "license_type", 40, true) : null;
  const npn = isAgent ? text(data, "npn", 32, true) : null;
  if (isAgent && !LICENSE_TYPES.includes(licenseType!)) {
    throw new InputError("Please select your license type.", "license_type");
  }
  if (isAgent && !/^[0-9]+$/.test(npn!)) {
    throw new InputError(
      "Please enter your National Producer Number using digits only.",
      "npn",
    );
  }
  const subject = text(data, "subject", 160) || "Agent Flux website inquiry";
  if (/[\r\n]/.test(subject)) {
    throw new InputError("Please enter a single-line subject.", "subject");
  }
  return {
    request_id: requestId.toLowerCase(),
    first_name: firstName,
    last_name: lastName,
    email,
    phone: text(data, "phone", 40) || null,
    company: text(data, "company", 160) || null,
    user_type: userType,
    license_type: licenseType,
    npn,
    subject,
    message: text(data, "message", 5000, true),
  };
}

async function readJson(request: Request): Promise<JsonObject> {
  if (
    !request.headers.get("content-type")?.toLowerCase().startsWith(
      "application/json",
    )
  ) {
    throw new InputError(
      "Please submit the form from the website.",
      undefined,
      415,
    );
  }
  const reader = request.body?.getReader();
  if (!reader) {
    throw new InputError("Please complete the contact form.", undefined, 400);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 32768) {
      await reader.cancel();
      throw new InputError(
        "Your message is too long. Please shorten it and try again.",
        "message",
        413,
      );
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const data = JSON.parse(new TextDecoder().decode(body));
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error();
    }
    return data;
  } catch {
    throw new InputError(
      "Please reload the form and try again.",
      undefined,
      400,
    );
  }
}

function databaseKey(env: Dependencies["env"]): string {
  const explicit = env("CONTACT_DATABASE_KEY");
  if (explicit) return explicit;
  try {
    const keys = JSON.parse(env("SUPABASE_SECRET_KEYS") || "{}");
    if (typeof keys.default === "string") return keys.default;
  } catch {
    /* A legacy hosted runtime can supply its service-role key instead. */
  }
  return env("SUPABASE_SERVICE_ROLE_KEY") || "";
}

export function createContactHandler(dependencies: Dependencies) {
  const env = dependencies.env;
  const requestFetch = dependencies.fetch ?? fetch;
  const log = dependencies.log ??
    ((event, details) => console.error(event, details));

  return async (request: Request): Promise<Response> => {
    const origin = request.headers.get("origin") || "";
    let allowedOrigins: string[];
    try {
      allowedOrigins = (env("ALLOWED_ORIGINS") || "").split(",").filter((
        value,
      ) => value.trim())
        .map((value) => new URL(value.trim()).origin);
    } catch {
      allowedOrigins = [];
    }
    const allowed = allowedOrigins.includes(origin);
    const headers: Record<string, string> = {
      "Cache-Control": "no-store",
      "Vary": "Origin",
      "Content-Type": "application/json",
      ...(allowed
        ? {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          "Access-Control-Max-Age": "600",
        }
        : {}),
    };
    const reply = (status: number, body: JsonObject) =>
      new Response(JSON.stringify(body), { status, headers });
    if (!allowedOrigins.length) return reply(503, { error: UNAVAILABLE });
    if (!allowed) {
      return reply(403, {
        error: "This page is not allowed to submit messages.",
      });
    }
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }
    if (request.method !== "POST") {
      return reply(405, { error: "Please use the website contact form." });
    }

    let submission: ReturnType<typeof validateSubmission> | undefined;
    let claimToken: string | undefined;
    let rpc: ((name: string, body: JsonObject) => Promise<unknown>) | undefined;
    try {
      const data = await readJson(request);
      if (text(data, "website", 200)) return reply(200, { success: true });
      submission = validateSubmission(data);
      const turnstileToken = text(data, "turnstile_token", 2048, true);
      const secret = env("TURNSTILE_SECRET_KEY") || "";
      const resendKey = env("RESEND_API_KEY") || "";
      const key = databaseKey(env);
      const databaseUrl = (env("SUPABASE_URL") || "").replace(/\/$/, "");
      const from = env("CONTACT_FROM_EMAIL") || "";
      const to = env("CONTACT_TO_EMAIL") || "admin@agentflux.us";
      const fromAddress = from.match(/<([^<>]+)>$/)?.[1] || from;
      if (
        !secret || !resendKey || !key || !databaseUrl ||
        !EMAIL.test(fromAddress) || !EMAIL.test(to) || /[\r\n]/.test(from + to)
      ) {
        throw new ServiceError("configuration");
      }
      const fetchJson = async (
        url: string,
        init: RequestInit,
        stage: string,
      ) => {
        let response: Response;
        try {
          response = await requestFetch(url, {
            ...init,
            signal: AbortSignal.timeout(12000),
          });
        } catch {
          throw new ServiceError(stage);
        }
        if (!response.ok) throw new ServiceError(stage, response.status);
        try {
          return await response.json();
        } catch {
          throw new ServiceError(stage, response.status);
        }
      };

      const verification = await fetchJson(
        "https://challenges.cloudflare.com/turnstile/v0/siteverify",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ secret, response: turnstileToken }),
        },
        "verification",
      );
      if (
        verification.success !== true || verification.action !== "contact" ||
        verification.hostname !== new URL(origin).hostname
      ) {
        return reply(400, {
          error: "Please complete the verification again and retry.",
        });
      }

      const dbHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        apikey: key,
      };
      if (key.startsWith("eyJ")) dbHeaders.Authorization = `Bearer ${key}`;
      rpc = (name, body) =>
        fetchJson(`${databaseUrl}/rest/v1/rpc/${name}`, {
          method: "POST",
          headers: dbHeaders,
          body: JSON.stringify(body),
        }, name);
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify(submission)),
      );
      const payloadHash = Array.from(
        new Uint8Array(digest),
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join("");
      const verificationDigest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(turnstileToken),
      );
      const verificationHash = Array.from(
        new Uint8Array(verificationDigest),
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join("");
      const claim = await rpc("claim_contact_submission", {
        p_payload: submission,
        p_payload_hash: payloadHash,
        p_verification_hash: verificationHash,
      }) as JsonObject;
      const success = () =>
        reply(200, { success: true, submission_id: submission!.request_id });
      if (claim.state === "accepted") return success();
      if (claim.state === "verification_reused") {
        return reply(400, {
          error: "Please complete a fresh verification and try again.",
        });
      }
      if (claim.state === "processing") {
        return reply(409, {
          error:
            "Your previous submission is still processing. Please wait a moment and try again.",
        });
      }
      if (claim.state === "conflict" || claim.state === "expired") {
        return reply(409, {
          error: "Please reload the page before submitting this message again.",
        });
      }
      if (claim.state !== "claimed" || typeof claim.claim_token !== "string") {
        throw new ServiceError("claim_response");
      }
      claimToken = claim.claim_token;

      const lines = [
        `First name: ${submission.first_name}`,
        `Last name: ${submission.last_name}`,
        `Email: ${submission.email}`,
        `Phone: ${submission.phone || "Not provided"}`,
        `Company: ${submission.company || "Not provided"}`,
        `I am: ${submission.user_type}`,
        ...(submission.license_type
          ? [
            `License type: ${submission.license_type}`,
            `National Producer Number (NPN): ${submission.npn}`,
          ]
          : []),
        `Subject: ${submission.subject}`,
        "",
        submission.message,
        "",
        `Reference: ${submission.request_id}`,
      ];
      const notification = await fetchJson("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${resendKey}`,
          "Idempotency-Key": `contact/${submission.request_id}`,
        },
        body: JSON.stringify({
          from,
          to: [to],
          reply_to: submission.email,
          subject: `Agent Flux inquiry: ${submission.subject}`,
          text: lines.join("\n"),
        }),
      }, "email_provider");
      if (typeof notification.id !== "string" || !notification.id) {
        throw new ServiceError("email_response");
      }
      const finished = await rpc("finish_contact_submission", {
        p_request_id: submission.request_id,
        p_claim_token: claimToken,
        p_message_id: notification.id,
        p_error_code: null,
      });
      if (finished !== true) throw new ServiceError("finish_response");
      return success();
    } catch (error) {
      if (error instanceof InputError) {
        return reply(error.status, {
          error: error.message,
          ...(error.field ? { field: error.field } : {}),
        });
      }
      const stage = error instanceof ServiceError ? error.stage : "unexpected";
      // Keep personal details, message bodies, and API keys out of logs.
      log("Contact submission failed", {
        stage,
        status: error instanceof ServiceError ? error.status : 0,
        request_id: submission?.request_id,
      });
      if (submission && claimToken && rpc) {
        try {
          await rpc("finish_contact_submission", {
            p_request_id: submission.request_id,
            p_claim_token: claimToken,
            p_message_id: null,
            p_error_code: stage,
          });
        } catch {
          log("Contact notification status could not be saved", {
            request_id: submission.request_id,
          });
        }
      }
      return reply(503, { error: UNAVAILABLE });
    }
  };
}
