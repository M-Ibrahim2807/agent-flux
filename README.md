# Agent Flux Website

Static marketing website for Agent Flux insurance recruitment.

## Local preview

```bash
python3 -m http.server 4173
```

Then open `http://127.0.0.1:4173`.

## Streamlit preview

```bash
streamlit run app.py
```

## Maintenance notes

- Keep page links and image paths validated before deploy.
- Use `images/agent-flux-mark.svg` for the lightweight site logo.
- Complete [SUPABASE_SETUP.md](SUPABASE_SETUP.md) before publishing the automatic contact form.

## Contact submissions

The form sends inquiries to a Supabase Edge Function, stores them privately in PostgreSQL, and requests email notifications through Resend. Cloudflare Turnstile protects the public endpoint. Follow the complete [setup and deployment guide](SUPABASE_SETUP.md) to connect your accounts.

Set the function URL and public Turnstile site key in `js/contact-config.js`. Private keys belong in Supabase function secrets. Until the public settings are supplied, the form shows a direct-contact message and keeps online submission disabled.

The frontend keeps the existing HTML/CSS/JavaScript stack. The Streamlit preview embeds the new form scripts as well as the existing local font and images.

## Bundled assets

- Inter Variable is served locally from `fonts/InterVariable.woff2`. Its SIL Open Font License is included in `fonts/LICENSE.txt`. Source: [Inter by Rasmus Andersson](https://rsms.me/inter/).
- The home hero background uses [the supplied insurance photograph from Pexels](https://images.pexels.com/photos/7731326/pexels-photo-7731326.jpeg), downloaded under the [Pexels License](https://www.pexels.com/license/). Local JPEG sizes of 640, 960, and 1600 pixels let the browser select an image for the available screen width. A dark overlay keeps the text readable above the photograph.
- The Streamlit preview embeds the font and image assets, including the responsive hero sources, directly into each page.
