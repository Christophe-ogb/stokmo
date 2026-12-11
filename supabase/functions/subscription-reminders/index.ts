const encoder = new TextEncoder();

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const requiredEnv = (name: string) => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
};

const constantTimeEqual = (left: string, right: string) => {
  const leftBytes = encoder.encode(left);
  const rightBytes = encoder.encode(right);
  if (leftBytes.length !== rightBytes.length) return false;
  let difference = 0;
  for (let index = 0; index < leftBytes.length; index++) {
    difference |= leftBytes[index] ^ rightBytes[index];
  }
  return difference === 0;
};

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);

const serviceRequest = async (
  path: string,
  serviceRoleKey: string,
  method: "POST",
  body: Record<string, unknown>,
) => {
  const response = await fetch(`${requiredEnv("SUPABASE_URL")}/rest/v1/${path}`, {
    method,
    headers: {
      "apikey": serviceRoleKey,
      "Authorization": `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    console.error("Subscription reminder database request failed.", { status: response.status });
    throw new Error("SUBSCRIPTION_REMINDER_DATABASE_UNAVAILABLE");
  }
  return result;
};

const idempotencyKey = async (value: string) => {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};

type Reminder = {
  owner_id: string;
  owner_email: string;
  owner_name: string;
  plan_name: string;
  period_end: string;
  notification_type: string;
  days_remaining: number;
  title: string;
  message: string;
};

const sendEmail = async (reminder: Reminder, apiKey: string, from: string) => {
  const html = `<main style="font-family:Arial,sans-serif;line-height:1.6;color:#242424"><h1 style="font-size:20px">${escapeHtml(reminder.title)}</h1><p>Bonjour ${escapeHtml(reminder.owner_name)},</p><p>${escapeHtml(reminder.message)}</p><p>Connectez-vous à Stokmo pour consulter votre formule et renouveler si nécessaire.</p></main>`;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": await idempotencyKey(
        `${reminder.owner_id}:${reminder.period_end}:${reminder.notification_type}`,
      ),
    },
    body: JSON.stringify({
      from,
      to: [reminder.owner_email],
      subject: reminder.title,
      text: `Bonjour ${reminder.owner_name},\n\n${reminder.message}\n\nConnectez-vous à Stokmo pour consulter votre formule et renouveler si nécessaire.`,
      html,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    console.error("Subscription reminder email delivery failed.");
    throw new Error("REMINDER_EMAIL_DELIVERY_FAILED");
  }
};

Deno.serve(async (request) => {
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);

  try {
    const secret = requiredEnv("SUBSCRIPTION_REMINDERS_SECRET");
    const authorization = request.headers.get("authorization") ?? "";
    const providedSecret = request.headers.get("x-cron-secret") ??
      (authorization.startsWith("Bearer ") ? authorization.slice(7) : "");
    if (!providedSecret || !constantTimeEqual(providedSecret, secret)) {
      return json({ error: "Unauthorized." }, 401);
    }

    const emailApiKey = Deno.env.get("RESEND_API_KEY") ?? "";
    const emailFrom = Deno.env.get("RESEND_FROM_EMAIL") ?? "";
    const emailEnabled = !!emailApiKey && !!emailFrom;
    if (!!emailApiKey !== !!emailFrom) {
      console.warn("Reminder email settings are incomplete; in-app notifications will still be created.");
    }

    const serviceRoleKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
    const reminders = await serviceRequest(
      "rpc/collect_due_subscription_reminders",
      serviceRoleKey,
      "POST",
      { p_include_email: emailEnabled },
    ) as Reminder[] | null;
    const queue = Array.isArray(reminders) ? reminders : [];
    let sent = 0;
    let failed = 0;

    if (emailEnabled) {
      for (let offset = 0; offset < queue.length; offset += 10) {
        const batch = queue.slice(offset, offset + 10);
        const outcomes = await Promise.allSettled(batch.map(async (reminder) => {
          try {
            await sendEmail(reminder, emailApiKey, emailFrom);
            await serviceRequest(
              "rpc/mark_subscription_reminder_email",
              serviceRoleKey,
              "POST",
              {
                p_owner_id: reminder.owner_id,
                p_period_end: reminder.period_end,
                p_notification_type: reminder.notification_type,
                p_sent: true,
                p_error: null,
              },
            );
            return true;
          } catch (error) {
            await serviceRequest(
              "rpc/mark_subscription_reminder_email",
              serviceRoleKey,
              "POST",
              {
                p_owner_id: reminder.owner_id,
                p_period_end: reminder.period_end,
                p_notification_type: reminder.notification_type,
                p_sent: false,
                p_error: "REMINDER_EMAIL_DELIVERY_FAILED",
              },
            );
            throw error;
          }
        }));
        for (const outcome of outcomes) {
          if (outcome.status === "fulfilled") sent++;
          else {
            failed++;
            console.error("Subscription reminder email could not be completed.");
          }
        }
      }
    }

    return json({
      processed: true,
      in_app_notifications_recorded: true,
      email_enabled: emailEnabled,
      emails_sent: sent,
      emails_failed: failed,
    });
  } catch {
    console.error("Subscription reminder processing failed.");
    return json({ error: "Subscription reminder processing failed." }, 503);
  }
});
