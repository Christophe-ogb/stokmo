const json = (body: Record<string, unknown>, status: number, origin: string | null = null) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...(origin ? {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Vary": "Origin",
      } : {}),
    },
  });

const requiredEnv = (name: string) => {
  const value = Deno.env.get(name);
  if (!value) throw new Error("BILLING_CONFIGURATION_UNAVAILABLE");
  return value;
};

const getApiBaseUrl = () => {
  const value = requiredEnv("GENIUSPAY_API_BASE");
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.hostname !== "api.geniuspay.ci" ||
    url.pathname !== "/v2" ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("BILLING_CONFIGURATION_UNAVAILABLE");
  }
  return url.toString().replace(/\/+$/, "");
};

const normalizeOrigin = (value: string) => {
  const parsed = new URL(value);
  if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("Invalid origin.");
  return parsed.origin;
};

const isPublicHttpsOrigin = (value: string) => {
  const url = new URL(value);
  return url.protocol === "https:"
    && !["localhost", "127.0.0.1", "::1"].includes(url.hostname)
    && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(url.hostname);
};

const restRequest = async (
  path: string,
  serviceRoleKey: string,
  body: Record<string, unknown>,
) => {
  let response: Response;
  try {
    response = await fetch(`${requiredEnv("SUPABASE_URL")}/rest/v1/${path}`, {
      method: "POST",
      headers: {
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    console.error("Billing database request failed.");
    throw new Error("BILLING_DATABASE_UNAVAILABLE");
  }
  const responseBody = await response.json().catch(() => null);
  if (!response.ok) {
    console.error("Billing database request failed.", { status: response.status });
    const message = typeof responseBody?.message === "string" ? responseBody.message : "";
    if (message.includes("STOKMO_RENEWAL_TOO_EARLY")) throw new Error("STOKMO_RENEWAL_TOO_EARLY");
    if (message.includes("STOKMO_PAYMENT_REVIEW_REQUIRED")) throw new Error("STOKMO_PAYMENT_REVIEW_REQUIRED");
    if (message.includes("Un paiement est déjà en cours")) throw new Error("STOKMO_PAYMENT_PENDING");
    throw new Error("BILLING_DATABASE_UNAVAILABLE");
  }
  return responseBody;
};

const safeCheckoutUrl = (value: unknown) => {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:"
      && !!url.hostname
      && !url.username
      && !url.password;
  } catch {
    return false;
  }
};

Deno.serve(async (request) => {
  const origin = request.headers.get("origin");
  let allowedOrigin: string;
  try {
    allowedOrigin = normalizeOrigin(requiredEnv("APP_ORIGIN"));
  } catch {
    console.error("Checkout configuration is unavailable.");
    return json({ error: "Le paiement est momentanément indisponible." }, 500);
  }

  let extraOrigins: string[];
  try {
    extraOrigins = (Deno.env.get("APP_ALLOWED_ORIGINS") ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
      .map(normalizeOrigin);
  } catch {
    console.error("Checkout origin configuration is unavailable.");
    return json({ error: "Le paiement est momentanément indisponible." }, 500);
  }
  const allowedOrigins = new Set([allowedOrigin, ...extraOrigins]);
  let normalizedRequestOrigin: string | null = null;
  if (origin) {
    try {
      normalizedRequestOrigin = normalizeOrigin(origin);
    } catch {
      return json({ error: "Origine non autorisée." }, 403);
    }
  }
  if (normalizedRequestOrigin && !allowedOrigins.has(normalizedRequestOrigin)) {
    return json({ error: "Origine non autorisée." }, 403);
  }
  const responseOrigin = normalizedRequestOrigin && allowedOrigins.has(normalizedRequestOrigin)
    ? normalizedRequestOrigin
    : allowedOrigin;
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": responseOrigin,
        "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Vary": "Origin",
      },
    });
  }
  if (request.method !== "POST") {
    return json({ error: "Méthode non autorisée." }, 405, responseOrigin);
  }

  try {
    const authorization = request.headers.get("authorization");
    const publicKey = request.headers.get("apikey") ?? Deno.env.get("SUPABASE_ANON_KEY");
    if (!authorization?.startsWith("Bearer ") || !publicKey) {
      return json({ error: "Connectez-vous avec votre compte gérant." }, 401, responseOrigin);
    }

    const userResponse = await fetch(`${requiredEnv("SUPABASE_URL")}/auth/v1/user`, {
      headers: { "apikey": publicKey, "Authorization": authorization },
      signal: AbortSignal.timeout(10000),
    });
    if (!userResponse.ok) {
      return json({ error: "Votre session a expiré. Reconnectez-vous." }, 401, responseOrigin);
    }
    const user = await userResponse.json();
    if (!user?.id || user.is_anonymous || user.user_metadata?.is_anonymous || !user.email) {
      return json({ error: "Un compte gérant vérifié est requis pour payer un abonnement." }, 403, responseOrigin);
    }

    const secretKey = requiredEnv("GENIUSPAY_SECRET_KEY");
    if (!secretKey.startsWith("sk_live_")) throw new Error("BILLING_CONFIGURATION_UNAVAILABLE");
    const apiBase = getApiBaseUrl();
    const appOrigin = normalizeOrigin(requiredEnv("APP_ORIGIN"));
    if (!isPublicHttpsOrigin(appOrigin)) throw new Error("BILLING_CONFIGURATION_UNAVAILABLE");

    const input = await request.json().catch(() => null);
    const planCode = input && typeof input.plan_code === "string" ? input.plan_code : "";
    if (!["solo", "croissance", "reseau"].includes(planCode)) {
      return json({ error: "Choisissez une formule valide." }, 400, responseOrigin);
    }

    const serviceRoleKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
    const result = await restRequest("rpc/begin_geniuspay_payment", serviceRoleKey, {
      p_owner_id: user.id,
      p_plan_code: planCode,
    });
    const payment = Array.isArray(result) ? result[0] : null;
    if (
      !payment?.payment_id ||
      payment.currency !== "XOF" ||
      !Number.isSafeInteger(Number(payment.amount_xof)) ||
      Number(payment.amount_xof) <= 0
    ) {
      throw new Error("BILLING_DATABASE_UNAVAILABLE");
    }

    if (payment.checkout_url && safeCheckoutUrl(payment.checkout_url)) {
      return json({
        payment_id: payment.payment_id,
        checkout_url: payment.checkout_url,
      }, 200, responseOrigin);
    }
    if (payment.status !== "pending" || payment.checkout_needed !== true) {
      return json({ error: "La préparation du paiement est momentanément indisponible. Réessayez." }, 409, responseOrigin);
    }

    const reference = String(payment.payment_id);
    const providerRequest = {
      reference,
      amount: Number(payment.amount_xof),
      currency: "XOF",
      country_code: "BJ",
      idempotency_key: reference,
      customer_email: user.email,
      success_url: new URL("/?billing_return=1", appOrigin).toString(),
      cancel_url: new URL("/?billing_return=1&cancelled=1", appOrigin).toString(),
      metadata: { stokmo_payment_id: reference, plan_code: payment.plan_code },
    };

    let providerResponse: Response;
    try {
      providerResponse = await fetch(`${apiBase}/payments/initiate`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${secretKey}`,
          "Content-Type": "application/json",
          "Accept": "application/json",
        },
        body: JSON.stringify(providerRequest),
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      console.error("GeniusPay checkout request failed.");
      return json({ error: "GeniusPay est temporairement indisponible. Vous pouvez réessayer dans un instant." }, 502, responseOrigin);
    }

    const providerBody = await providerResponse.json().catch(() => null);
    if (!providerResponse.ok) {
      console.error("GeniusPay rejected the checkout request.", { status: providerResponse.status });
      if (providerResponse.status >= 400 && providerResponse.status < 500 && providerResponse.status !== 429) {
        await restRequest("rpc/fail_geniuspay_checkout", serviceRoleKey, {
          p_payment_id: reference,
          p_provider_status: `HTTP_${providerResponse.status}`,
        });
      }
      return json({ error: "GeniusPay n’a pas pu préparer le paiement. Réessayez dans quelques instants." }, 502, responseOrigin);
    }

    const checkoutUrl = providerBody?.checkout_url;
    const transactionId = providerBody?.transaction_id;
    if (
      providerBody?.reference !== reference ||
      providerBody?.currency !== "XOF" ||
      Number(providerBody?.amount) !== Number(payment.amount_xof) ||
      !["pending_checkout", "pending"].includes(providerBody?.status) ||
      typeof transactionId !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(transactionId) ||
      !safeCheckoutUrl(checkoutUrl)
    ) {
      console.error("GeniusPay returned an invalid checkout response.");
      return json({ error: "GeniusPay n’a pas renvoyé un lien de paiement valide. Actualisez le statut avant de réessayer." }, 502, responseOrigin);
    }

    const sessionSaved = await restRequest("rpc/set_geniuspay_checkout_session", serviceRoleKey, {
      p_payment_id: reference,
      p_session_id: transactionId,
      p_checkout_url: checkoutUrl,
    });
    if (sessionSaved !== true) {
      return json({ error: "Cette demande de paiement a expiré. Actualisez le statut avant de réessayer." }, 409, responseOrigin);
    }
    return json({ payment_id: reference, checkout_url: checkoutUrl }, 200, responseOrigin);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "STOKMO_RENEWAL_TOO_EARLY") {
      return json({ error: "Votre formule reste active. Le renouvellement sera disponible dans ses 7 derniers jours." }, 409, responseOrigin);
    }
    if (message === "STOKMO_PAYMENT_REVIEW_REQUIRED") {
      return json({ error: "Un paiement est en cours de vérification. N’effectuez pas un autre paiement avant le retour de l’assistance Stokmo." }, 409, responseOrigin);
    }
    if (message === "STOKMO_PAYMENT_PENDING") {
      return json({ error: "Un paiement est déjà en cours. Reprenez-le ou attendez sa confirmation." }, 409, responseOrigin);
    }
    if (message === "BILLING_DATABASE_UNAVAILABLE") {
      return json({ error: "Le service de paiement est momentanément indisponible." }, 503, responseOrigin);
    }
    console.error("GeniusPay checkout could not be completed.");
    return json({ error: "Impossible de préparer le paiement. Réessayez dans quelques instants." }, 500, responseOrigin);
  }
});
