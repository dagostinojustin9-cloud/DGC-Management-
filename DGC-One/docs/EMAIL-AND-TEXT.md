# Email and text-message alerts

DGC One always shows alerts inside the app (bell icon). It can also send them by **email** and
**text message**. This is **off** until an administrator turns it on; nothing leaves the system
before then.

## How it works

1. Something happens (a direct message, a safety item, a time card reminder…) and an in-app alert
   is created for a person.
2. Right after the request (and every 30 minutes for scheduled reminders) DGC One checks that
   person's choice under **My account → Email & text alerts**:
   - *Off*, *Important only* (default for email) or *Everything*. Text messages default to *Off*.
3. If the company has a provider configured, the email/text is sent. Every attempt is listed in
   **Admin → Settings → Outbox** as *Sent*, *Failed* or *Not sent – no provider*.

Privacy: by default emails and texts carry only a short title and a link back to DGC One, never
the message text. An administrator can change this with "Include message text in emails and texts".

## Choosing a provider (Admin → Settings → Email & text alerts)

| Provider | Channel | What you need |
|---|---|---|
| Company relay | email and/or text | An HTTPS endpoint you control (Power Automate, Azure Logic App, or your own mail/SMS gateway). DGC One POSTs `{channel, to, from, subject, body, notificationId, sentAt}` as JSON. If the `NOTIFY_WEBHOOK_SECRET` secret is set, the request carries `X-DGC-Signature: sha256=<HMAC of the body>` so the relay can verify it. |
| Resend | email | `RESEND_API_KEY` Worker secret and a verified sending domain. |
| Twilio | text | `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN` Worker secrets and a Twilio sending number. |

These services are paid third-party accounts. Do not create them without company authorization.

Provider keys are **Cloudflare Worker secrets**, never stored in the database or shown in the app:

```bash
cd apps/api
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put TWILIO_ACCOUNT_SID
npx wrangler secret put TWILIO_AUTH_TOKEN
npx wrangler secret put NOTIFY_WEBHOOK_SECRET
```

For local development put them in `apps/api/.dev.vars` (never commit that file).

Also set **DGC One web address** (for example `https://one.example.com`) so emails and texts can link
back to the right page.

Use **Test email** / **Test text** on the settings page to confirm delivery. Results appear in the outbox.

## Phone numbers

- People's mobile numbers come from the employee directory. Each person can set a different
  number for texts on their account page.
- US/Canada 10-digit numbers are converted to `+1…` automatically; other countries need a leading `+`.
- Call / text / email buttons throughout the app (directory, project team, outside contacts,
  direct messages, time card approvals) open the device's own phone, messages or mail app. They
  do not send anything through DGC One.

Outbox entries are kept for 90 days.
