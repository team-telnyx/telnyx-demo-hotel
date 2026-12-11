# Security

## Reporting a vulnerability

Please don't open a public issue for a security problem. Report it privately
through Telnyx's security channels (see https://telnyx.com/security, or
[GitHub private vulnerability reporting](https://docs.github.com/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)
on this repository), with the steps to reproduce it. We'll acknowledge it and
keep you posted until it's fixed.

## Keeping your deployment safe

- Never commit `.env`: it holds your Telnyx API key, the session secret and the
  first admin's password. It is in `.gitignore`; keep it that way.
- If a key leaks, revoke it in the Telnyx Portal (API Keys) and create a new one.
- Serve the app over HTTPS only, change the generated admin password after the
  first login, and give users only the pages they need (Users & access).
- After a deploy, run `npm run probe:live -- https://your-deployment` to check that
  everything but the login page refuses anonymous access.

## What the app enforces

- Deny by default: every page, asset, API and socket needs a login, except the
  login page and what it shows; each API checks its page permission, and a
  user's calls and messages are filtered to that user unless they are an admin.
- Signed, HttpOnly, SameSite=Lax session cookies (Secure on HTTPS), verified
  with a timing-safe compare; a password change or a deletion ends every session.
- Cross-site writes are refused: a POST, PUT, PATCH or DELETE must come from the
  app's own origin (`Origin` and Fetch Metadata are checked), as must the
  WebSocket handshake.
- Voice previews (`/api/tts`) only use voices the user is offered (the whole
  catalog on the AI Assistant page), with a per-user limit on fresh syntheses;
  Telnyx error details are logged, not sent to the browser.
- Guests can't override the assistant: on the call socket only the events the
  booking page sends get through (audio, typed text, tool results, video avatar
  signalling, and a `session.update` reduced to the page's dynamic variables,
  in English); everything else is dropped.
