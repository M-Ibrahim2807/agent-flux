# Supabase contact form setup

The code is ready for configuration. It has not been connected to your accounts or deployed. Complete the steps below before publishing the new contact form.

The existing HTML/CSS/JavaScript website stays in place. A Supabase Edge Function validates each inquiry, saves it in PostgreSQL, and requests a notification email through Resend. Cloudflare Turnstile verifies public submissions.

You need access to a Supabase project, a Resend account, a Cloudflare account for Turnstile, your domain's DNS settings, and the receiving mailbox `admin@agentflux.us`.

## 1. Create your Supabase project

1. Sign in at [Supabase](https://supabase.com/dashboard) and create a project.
2. Choose a name, region, and database password. Keep the password in your password manager.
3. Wait for the project to finish provisioning.
4. Record the project reference from the dashboard URL or the project's Connect dialog. In `https://abcdefghijklmnopqrst.supabase.co`, the reference is `abcdefghijklmnopqrst`.

The reference and project URL are public identifiers. You will not need to put a database password or a secret API key in the website.

## 2. Create the inquiry table and database functions

1. In the project dashboard, open **SQL Editor** and create a new query.
2. Open [the migration](supabase/migrations/202612070001_contact_submissions.sql) in this repository.
3. Copy the entire file into SQL Editor and run it once.
4. Open **Table Editor** and confirm that `public.contact_submissions` exists.

The migration creates the inquiry table and a private verification-token hash table, enables Row Level Security, blocks public access, and creates the two database functions used by the backend. Public visitors cannot read these tables or call the database functions directly. Do not add a public read policy to make the form work; it submits through the Edge Function.

Run this migration only once per project. The deployment commands below deploy the Edge Function, so you do not also need `supabase db push`. If you later adopt CLI-managed database migrations, reconcile the migration history before pushing this already-applied file.

For an optional database check, run [the SQL test](supabase/tests/contact_submissions.sql) in SQL Editor after the migration. It tests permissions, NPN storage, and retry behavior inside a transaction and rolls back its test rows. It sends no email.

## 3. Set up Resend and verify a sending domain

1. Create or sign in to your account at [Resend](https://resend.com).
2. Open **Domains** and add a sending subdomain, such as `notifications.agentflux.us`.
3. Add the DNS records shown by Resend at the provider that manages `agentflux.us`. Copy the record names and values exactly from your Resend dashboard.
4. Wait until Resend marks the domain as verified.
5. Open **API Keys** and create a key with permission to send email from that domain.
6. Keep that private key for the Supabase secrets step below.

For this example, the sender will be `Agent Flux <website@notifications.agentflux.us>`, and the recipient will be `admin@agentflux.us`. The function sets Reply-To to the visitor's email address, so replying to a notification contacts the visitor.

Domain verification does not create the receiving `admin@agentflux.us` mailbox. Confirm that this mailbox already receives ordinary email. Keep its existing root-domain mail records in place when adding the records for your sending subdomain.

Use Resend's [domain verification instructions](https://resend.com/docs/dashboard/domains/introduction) for the DNS values; they are specific to your account and domain.

## 4. Create a Turnstile widget

1. Sign in to the [Cloudflare dashboard](https://dash.cloudflare.com/) and open **Turnstile**.
2. Add a widget called `Agent Flux contact` and choose **Managed** mode.
3. Allow the site's hostnames: `agentflux.us` and `www.agentflux.us`.
4. Copy the **site key** and **secret key**.

The site key is public and goes in `js/contact-config.js`. The secret key goes only in Supabase function secrets. The code renders a compact widget that fits phone screens and checks the token, hostname, and `contact` action on the server.

See Cloudflare's [client integration](https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/) and [server verification](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) documentation. A browser widget without server verification is insufficient; the supplied function performs that verification.

## 5. Add the backend secrets in Supabase

In your project, open **Edge Functions → Secrets** and add these values. For dashboard values, enter the text itself without surrounding shell quotes.

| Secret name | Value |
| --- | --- |
| `RESEND_API_KEY` | Your private Resend sending key |
| `CONTACT_FROM_EMAIL` | `Agent Flux <website@notifications.agentflux.us>` or an address on your verified sending domain |
| `CONTACT_TO_EMAIL` | `admin@agentflux.us` |
| `TURNSTILE_SECRET_KEY` | The secret key for the widget created in step 4 |
| `ALLOWED_ORIGINS` | `https://www.agentflux.us,https://agentflux.us` |

Origins include the scheme and hostname, with no page path. Add any other legitimate website or preview origin explicitly, separated by commas. Do not use `*` or `null`.

Hosted Supabase functions normally receive `SUPABASE_URL` and backend credentials automatically. The code supports the current `SUPABASE_SECRET_KEYS` dictionary and the legacy `SUPABASE_SERVICE_ROLE_KEY`. If your runtime does not supply either, add a private `CONTACT_DATABASE_KEY` secret containing a Supabase secret key from **Settings → API Keys**. Do not place this key in the website.

[Supabase's secrets guide](https://supabase.com/docs/guides/functions/secrets) explains the dashboard controls. The names are also listed in [the environment example](supabase/functions/.env.example); this example contains no real credentials.

## 6. Install the CLI and deploy the Edge Function

The following Linux x86_64 installation uses the standalone CLI and does not require changing your website's stack or updating Node.js. Commands were checked with Supabase CLI 3.5.0.

```bash
mkdir -p /tmp/agent-flux-supabase-cli
curl -fL --output /tmp/agent-flux-supabase-cli/supabase.tar.gz https://github.com/supabase/cli/releases/latest/download/supabase_linux_amd64.tar.gz
tar -xzf /tmp/agent-flux-supabase-cli/supabase.tar.gz -C /tmp/agent-flux-supabase-cli supabase
mkdir -p "$HOME/.local/bin"
install -m 755 /tmp/agent-flux-supabase-cli/supabase "$HOME/.local/bin/supabase"
```

From this project directory, check the installed version and sign in:

```bash
cd /home/hafiz-m-ibrahim/Documents/agent-flux
"$HOME/.local/bin/supabase" --version
"$HOME/.local/bin/supabase" login
```

Complete the sign-in process in your own browser. Replace `YOUR_PROJECT_REF` with the reference from step 1 and deploy:

```bash
"$HOME/.local/bin/supabase" functions deploy contact-submit --remote=YOUR_PROJECT_REF --no-verify-jwt --use-api
```

The `--use-api` option bundles remotely, so Docker is not needed for this deployment. The public form does not require visitors to sign in, so JWT verification is disabled for this function; the handler validates Turnstile before saving or emailing an inquiry. This is also declared in `supabase/config.toml`.

CLI 2.x uses `--project-ref YOUR_PROJECT_REF` instead of `--remote=YOUR_PROJECT_REF`; use the standalone current CLI above for the documented command. Do not run `supabase init` over the supplied configuration.

After deployment, confirm that `contact-submit` appears in your project's Edge Functions list. Its URL will be:

```text
https://YOUR_PROJECT_REF.supabase.co/functions/v1/contact-submit
```

## 7. Connect the website to your function

Edit [js/contact-config.js](js/contact-config.js), using your actual project reference and public Turnstile site key:

```js
window.AGENT_FLUX_CONTACT_CONFIG = Object.freeze({
  functionUrl: "https://YOUR_PROJECT_REF.supabase.co/functions/v1/contact-submit",
  turnstileSiteKey: "YOUR_PUBLIC_TURNSTILE_SITE_KEY",
});
```

Only those two public settings belong here. The form does not need a Supabase browser API key. Keep the private keys from step 5 in Supabase.

Until these settings are present, the Send message button stays disabled and visitors see the direct-contact alternative. There is no silent mail-app fallback or fake delivery confirmation.

## 8. Publish the updated website files

Publish the frontend through the same host/deployment process you currently use. Include the changed `contact.html`, `privacy.html`, `css/style.css`, `js/script.js`, and the new `js/contact-config.js` and `js/contact-form.js` files. Keep the rest of the website's existing public assets.

If you distribute the Streamlit preview, also include the updated `app.py`; it embeds the new configuration and form script.

Keep private `.env` files and backend working files out of your public website directory. The `supabase/` files are deployed to Supabase separately, not used as browser assets. Do not publish the new frontend with the example settings still empty.

## 9. Test an actual submission

1. Open `https://www.agentflux.us/contact.html` and refresh with the browser cache bypassed.
2. Confirm that verification loads and the **Send message** button becomes available when verification completes.
3. Enter test details with a recognizable subject, such as `TEST - contact delivery`.
4. Choose **Licensed insurance agent**, select **Life and health** or **Property and casualty**, and enter a test NPN using digits only.
5. Send the message. No email application should open. A success confirmation should appear on the page after the server accepts the submission.
6. In Supabase **Table Editor → contact_submissions**, confirm that the inquiry contains the first and last names, license type, NPN, and message.
7. Confirm that `email_status` is `accepted` and `provider_message_id` has a value.
8. In Resend's email dashboard, inspect the corresponding email and its delivery events.
9. Check the inbox and spam folder of `admin@agentflux.us`. Confirm that the fields are present and replying addresses the visitor.
10. Repeat with **Insurance company** or another non-agent option. License type and NPN should stay hidden and should not be included in that inquiry.

`accepted` means Resend accepted the notification request. It is not an inbox-delivery guarantee; use Resend's delivery events and the receiving mailbox to confirm delivery.

## Failure handling and troubleshooting

| Symptom | What to check |
| --- | --- |
| Online messaging unavailable / button disabled | Both values in `js/contact-config.js`, deployment of all three JS files, and browser cache |
| Verification does not load | Public site key, widget hostnames, browser blocking, and connection to Cloudflare |
| Verification rejected | Site and secret keys must belong to the same widget; complete a fresh verification |
| Browser reports a connection problem | Function URL, successful function deployment, and `ALLOWED_ORIGINS` matching the page's origin |
| Function log stage `configuration` | Required secrets, verified sender address, and automatically supplied database credentials |
| Log stage `claim_contact_submission` | Migration applied in the same Supabase project and backend database credentials available |
| Log stage `email_provider` | Resend API key, sending permission, verified domain, and provider account limits |
| `email_status = failed` | Inquiry remains saved. Check `notification_error` and the function logs, then retry after fixing the provider configuration |
| Previous submission still processing | Wait up to two minutes before retrying; the original request may still be finishing |
| Success confirmation but no inbox email | Resend delivery events, recipient address, mailbox existence, spam folder, and bounce status |

The form retains entered details on failure. Retrying unchanged details in the same page reuses the submission ID, and the backend/provider prevent duplicate notifications for that attempt. A retry window ends after 23 hours to stay inside the provider's 24-hour idempotency period. There is no scheduled background retry worker: failed inquiries remain available in Supabase for follow-up.

Use the ordinary HTTP preview for local submission testing:

```bash
python3 -m http.server 4173 --bind 127.0.0.1
```

Local submission tests also require that exact local origin in `ALLOWED_ORIGINS` and an appropriate Turnstile hostname configuration. `file://` pages cannot run real Turnstile verification. If a Streamlit iframe uses an opaque `null` origin, use the static HTTP preview instead of allowing `null` on the backend.

## Repository checks

With [Deno](https://deno.com/) installed, the backend tests run without network access or real credentials:

```bash
deno check supabase/functions/contact-submit/index.ts
deno test supabase/functions/contact-submit/handler_test.ts
```

The SQL test is [supabase/tests/contact_submissions.sql](supabase/tests/contact_submissions.sql). It runs after the migration and rolls back its fixtures. Browser checks used simulated API and verification responses; actual inbox delivery still requires the account setup and live test above.
