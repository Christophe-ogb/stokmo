const encoder = new TextEncoder();
const MAX_BODY_BYTES = 64 * 1024;
const SIGNATURE_TOLERANCE_SECONDS = 300;
const PAYMENT_REFERENCE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const requiredEnv = (name: string) => {
  const value = Deno.env.get(name);
  if (!value) throw new Error("BILLING_CONFIGURATION_UNAVAILABLE");
  return value;
};

const json = (body: Record<string, unknown>, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const readBoundedBody = async (request: Request) => {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Missing webhook body.");
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new Error("Webhook body exceeds the allowed size.");
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
};

const hexToBytes = (hex: string) => {
  if (!/^[a-f0-9]{64}$/i.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
};

const constantTimeEqual = (left: Uint8Array, right: Uint8Array) => {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) difference |= left[index] ^ right[index];
  return difference === 0;
};

const parseSignatureHeader = (value: string) => {
  const parts: Record<string, string> = {};
  for (const item of value.split(",")) {
    const separator = item.indexOf("=");
    if (separator <= 0) continue;
    parts[item.slice(0, separator).trim()] = item.slice(separator + 1).trim();
  }
  return { timestamp: parts.t ?? "", signature: parts.v1 ?? "" };
};

const verifySignature = async (
  body: Uint8Array,
  timestampHeader: string,
  signatureHeader: string,
) => {
  const { timestamp, signature } = parseSignatureHeader(signatureHeader);
  if (!/^\d{1,12}$/.test(timestamp) || timestamp !== timestampHeader.trim()) return false;
  const timestampSeconds = Number(timestamp);
  if (
    !Number.isSafeInteger(timestampSeconds)
    || Math.abs(Math.floor(Date.now() / 1000) - timestampSeconds) > SIGNATURE_TOLERANCE_SECONDS
  ) return false;
  const receivedSignature = hexToBytes(signature);
  if (!receivedSignature) return false;
  const secret = requiredEnv("GENIUSPAY_WEBHOOK_SECRET");
  if (!secret.startsWith("whsec_")) throw new Error("BILLING_CONFIGURATION_UNAVAILABLE");
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const prefix = encoder.encode(`${timestamp}.`);
  const signedBody = new Uint8Array(prefix.length + body.length);
  signedBody.set(prefix);
  signedBody.set(body, prefix.length);
  const expected = new Uint8Array(await crypto.subtle.sign("HMAC", key, signedBody));
  return constantTimeEqual(receivedSignature, expected);
};

const getApiBaseUrl = () => {
  const url = new URL(requiredEnv("GENIUSPAY_API_BASE"));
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

const restRequest = async (path: string, method: "GET" | "POST", body?: Record<string, unknown>) => {
  const serviceRoleKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
  let response: Response;
  try {
    response = await fetch(`${requiredEnv("SUPABASE_URL")}/rest/v1/${path}`, {
      method,
      headers: {
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new Error("BILLING_DATABASE_UNAVAILABLE");
  }
  const text = await response.text();
  if (!response.ok) throw new Error("BILLING_DATABASE_UNAVAILABLE");
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("BILLING_DATABASE_UNAVAILABLE");
  }
};

const parseXofAmount = (value: unknown) => {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const amount = Number(value);
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
};

Deno.serve(async (request) => {
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);

  try {
    const rawBody = await readBoundedBody(request);
    const timestamp = request.headers.get("X-GeniusPay-Timestamp") ?? "";
    const signature = request.headers.get("X-GeniusPay-Signature") ?? "";
    if (!await verifySignature(rawBody, timestamp, signature)) {
      return json({ error: "Invalid webhook signature or timestamp." }, 401);
    }
    if (request.headers.get("X-GeniusPay-API-Version") !== "v2") {
      return json({ error: "Unsupported webhook version." }, 400);
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(new TextDecoder().decode(rawBody));
    } catch {
      throw new Error("INVALID_WEBHOOK_PAYLOAD");
    }
    const eventType = typeof payload.event_type === "string" ? payload.event_type : "";
    if (!eventType || request.headers.get("X-GeniusPay-Event") !== eventType) {
      throw new Error("INVALID_WEBHOOK_PAYLOAD");
    }
    if (![
      "transaction.completed",
      "transaction.failed",
      "transaction.cancelled",
      "transaction.pending",
      "transaction.processing",
    ].includes(eventType)) {
      return json({ received: true, processed: false }, 200);
    }
    const reference = typeof payload.transaction_ref === "string" ? payload.transaction_ref : "";
    if (!PAYMENT_REFERENCE_PATTERN.test(reference)) {
      throw new Error("INVALID_WEBHOOK_PAYLOAD");
    }

    const serviceKey = requiredEnv("GENIUSPAY_SECRET_KEY");
    if (!serviceKey.startsWith("sk_live_")) throw new Error("BILLING_CONFIGURATION_UNAVAILABLE");
    const apiBase = getApiBaseUrl();
    const verifyResponse = await fetch(`${apiBase}/payments/${encodeURIComponent(reference)}`, {
      headers: {
        "Authorization": `Bearer ${serviceKey}`,
        "Accept": "application/json",
      },
      signal: AbortSignal.timeout(15000),
    });
    if (verifyResponse.status === 404) {
      console.warn("GeniusPay callback references an unknown Stokmo payment.");
      return json({ received: true, processed: false }, 200);
    }
    if (!verifyResponse.ok) {
      console.error("GeniusPay transaction verification failed.", { status: verifyResponse.status });
      return json({ error: "Webhook processing will be retried." }, 503);
    }
    const transaction = await verifyResponse.json();
    const transactionId = typeof transaction?.transaction_id === "string" ? transaction.transaction_id : "";
    const amountXof = parseXofAmount(transaction?.amount);
    const currency = transaction?.currency;
    if (
      transaction?.reference !== reference ||
      !PAYMENT_REFERENCE_PATTERN.test(transactionId) ||
      !amountXof ||
      currency !== "XOF" ||
      Number(payload.amount) !== amountXof ||
      payload.currency !== currency
    ) {
      console.error("GeniusPay transaction verification did not match the signed callback.");
      return json({ error: "Webhook processing will be retried." }, 503);
    }

    const serviceRoleKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
    const knownPayment = await restRequest("rpc/geniuspay_payment_exists", "POST", {
      p_payment_id: reference,
    });
    if (knownPayment !== true) {
      console.warn("GeniusPay callback references an unknown Stokmo payment.");
      return json({ received: true, processed: false }, 200);
    }

    const status = transaction.status;
    if (!["completed", "failed", "cancelled"].includes(status)) {
      return json({ received: true, processed: false }, 200);
    }
    const eventKey = request.headers.get("X-GeniusPay-Delivery")
      || (typeof payload.event_id === "string" ? payload.event_id : `${reference}:${status}`);
    if (eventKey.length > 250) throw new Error("INVALID_WEBHOOK_PAYLOAD");
    const rpcResponse = await fetch(`${requiredEnv("SUPABASE_URL")}/rest/v1/rpc/process_geniuspay_webhook`, {
      method: "POST",
      headers: {
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_payment_id: reference,
        p_event_key: eventKey,
        p_event_name: `transaction.${status}`,
        p_transaction_id: transactionId,
        p_amount_xof: amountXof,
        p_currency: currency,
        p_provider_status: status,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!rpcResponse.ok) {
      console.error("GeniusPay webhook database processing failed.", { status: rpcResponse.status });
      return json({ error: "Webhook processing will be retried." }, 503);
    }
    const processed = await rpcResponse.json().catch(() => false);
    return json({ received: true, processed: processed === true }, 200);
  } catch (error) {
    if (error instanceof Error && error.message === "INVALID_WEBHOOK_PAYLOAD") {
      return json({ error: "Webhook processing will be retried." }, 500);
    }
    console.error("GeniusPay webhook processing failed.");
    return json({ error: "Webhook processing will be retried." }, 500);
  }
});
