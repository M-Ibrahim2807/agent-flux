document.addEventListener("DOMContentLoaded", () => {
  const form = document.querySelector("[data-contact-form]");
  if (!form) return;

  const status = form.querySelector("[data-form-status]");
  const submit = form.querySelector("button[type='submit']");
  const fields = form.querySelector("[data-contact-fields]");
  const verification = form.querySelector("[data-contact-verification]");
  const userType = form.elements.namedItem("user_type");
  const agentFields = form.querySelectorAll("[data-agent-field]");
  const config = window.AGENT_FLUX_CONTACT_CONFIG || {};
  const unavailable =
    "Online messaging is currently unavailable. Please email admin@agentflux.us or call us directly.";
  let sending = false;
  let token = "";
  let widgetId;
  let statusSource = "";
  let lastSubmission = null;

  const showStatus = (message, kind = "", source = "form") => {
    status.textContent = message;
    status.className = `form-status${kind ? ` ${kind}` : ""}`;
    statusSource = source;
  };

  const syncAgentFields = () => {
    const isAgent = userType.value === "Licensed insurance agent";
    agentFields.forEach((field) => {
      const control = field.querySelector("input, select");
      field.hidden = !isAgent;
      control.disabled = !isAgent;
      control.required = isAgent;
      if (!isAgent) control.value = "";
    });
  };
  userType.addEventListener("change", syncAgentFields);
  syncAgentFields();

  let functionUrl;
  try {
    const url = new URL(config.functionUrl);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
      throw new Error();
    }
    if (!config.turnstileSiteKey || url.username || url.password) {
      throw new Error();
    }
    functionUrl = url.href;
  } catch {
    submit.disabled = true;
    showStatus(unavailable, "error");
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      showStatus(unavailable, "error");
    });
    return;
  }

  const loadVerification = () =>
    new Promise((resolve, reject) => {
      if (window.turnstile) {
        resolve(window.turnstile);
        return;
      }
      const script = document.createElement("script");
      const timeout = window.setTimeout(
        () => reject(new Error("verification_timeout")),
        15000,
      );
      script.src =
        "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.onload = () => {
        window.clearTimeout(timeout);
        if (window.turnstile) resolve(window.turnstile);
        else reject(new Error("verification_unavailable"));
      };
      script.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error("verification_unavailable"));
      };
      document.head.appendChild(script);
    });

  showStatus("Loading verification…", "", "verification");
  loadVerification().then((turnstile) => {
    widgetId = turnstile.render(verification, {
      sitekey: config.turnstileSiteKey,
      action: "contact",
      theme: "light",
      size: "compact",
      callback: (value) => {
        token = value;
        submit.disabled = sending;
        if (statusSource === "verification") showStatus("");
      },
      "expired-callback": () => {
        token = "";
        submit.disabled = true;
        if (!sending) {
          showStatus(
            "Please complete the verification again.",
            "",
            "verification",
          );
        }
      },
      "error-callback": () => {
        token = "";
        submit.disabled = true;
        if (!sending) {
          showStatus(
            "Verification could not load. Please try again or email admin@agentflux.us.",
            "error",
            "verification",
          );
        }
      },
    });
  }).catch(() => {
    submit.disabled = true;
    showStatus(
      "Verification could not load. Check your connection, reload the page, or email admin@agentflux.us.",
      "error",
      "verification",
    );
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (sending) return;
    syncAgentFields();
    const formData = new FormData(form);
    const required = [
      "first_name",
      "last_name",
      "email",
      "user_type",
      ...(userType.value === "Licensed insurance agent"
        ? ["license_type", "npn"]
        : []),
      "message",
    ];
    const missing = required.find((key) =>
      !String(formData.get(key) || "").trim()
    );
    if (missing) {
      showStatus(
        "Please complete the required fields before sending.",
        "error",
      );
      form.elements.namedItem(missing)?.focus();
      return;
    }
    if (!form.reportValidity()) return;
    const email = String(formData.get("email") || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showStatus("Please enter a valid email address.", "error");
      form.elements.namedItem("email").focus();
      return;
    }
    if (!token) {
      showStatus(
        "Please complete the verification before sending.",
        "error",
        "verification",
      );
      return;
    }

    const names = [
      "first_name",
      "last_name",
      "email",
      "phone",
      "company",
      "user_type",
      "license_type",
      "npn",
      "subject",
      "message",
      "website",
    ];
    const payload = Object.fromEntries(
      names.map((name) => [name, String(formData.get(name) || "").trim()]),
    );
    const signature = JSON.stringify(payload);
    if (lastSubmission?.signature !== signature) {
      lastSubmission = { signature, id: window.crypto.randomUUID() };
    }
    payload.request_id = lastSubmission.id;
    payload.turnstile_token = token;

    sending = true;
    fields.disabled = true;
    submit.disabled = true;
    submit.textContent = "Sending…";
    form.setAttribute("aria-busy", "true");
    showStatus("Sending your message…");
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 65000);
    let invalidField = null;
    try {
      const response = await fetch(functionUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.success !== true) {
        if (typeof result.field === "string") {
          invalidField = form.elements.namedItem(result.field);
        }
        throw new Error(
          typeof result.error === "string"
            ? result.error
            : "We couldn’t send your message. Please try again or email admin@agentflux.us.",
        );
      }
      form.reset();
      lastSubmission = null;
      showStatus(
        "Thank you. Your inquiry has been received. Our team will get back to you.",
        "success",
      );
    } catch (error) {
      const message = error.name === "AbortError"
        ? "The connection timed out. Please try again; your details are still in the form."
        : error.name === "TypeError"
        ? "We couldn’t connect to the message service. Please try again or email admin@agentflux.us."
        : error.message;
      showStatus(
        message ||
          "We couldn’t send your message. Please try again or email admin@agentflux.us.",
        "error",
      );
    } finally {
      window.clearTimeout(timeout);
      fields.disabled = false;
      sending = false;
      submit.textContent = "Send message";
      form.removeAttribute("aria-busy");
      syncAgentFields();
      token = "";
      submit.disabled = true;
      if (widgetId !== undefined) window.turnstile.reset(widgetId);
      invalidField?.focus?.();
    }
  });
});
