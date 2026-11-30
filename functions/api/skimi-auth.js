function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, "0")).join("");
}

async function hmac(keyBytes, message) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_ADMIN_ID) return json({ authorized: false }, 500);
    const body = await request.json();
    const initData = typeof body.initData === "string" ? body.initData : "";
    if (!initData || initData.length > 8192) return json({ authorized: false }, 400);

    const params = new URLSearchParams(initData);
    const receivedHash = params.get("hash") || "";
    const authDate = Number(params.get("auth_date") || 0);
    const userRaw = params.get("user");
    if (!/^[a-f0-9]{64}$/i.test(receivedHash) || !userRaw || !Number.isFinite(authDate)) {
      return json({ authorized: false }, 403);
    }
    const now = Math.floor(Date.now() / 1000);
    if (authDate > now + 30 || now - authDate > 300) return json({ authorized: false }, 403);

    const pairs = [];
    for (const [key, value] of params.entries()) if (key !== "hash") pairs.push([key, value]);
    pairs.sort((a, b) => a[0].localeCompare(b[0]));
    const dataCheckString = pairs.map(([key, value]) => key + "=" + value).join("\n");
    const secretKey = await hmac(new TextEncoder().encode("WebAppData"), env.TELEGRAM_BOT_TOKEN);
    const calculatedHash = toHex(await hmac(secretKey, dataCheckString));
    const a = new TextEncoder().encode(calculatedHash.toLowerCase());
    const b = new TextEncoder().encode(receivedHash.toLowerCase());
    let diff = a.length ^ b.length;
    for (let i = 0; i < Math.min(a.length, b.length); i++) diff |= a[i] ^ b[i];
    if (diff !== 0) return json({ authorized: false }, 403);

    const user = JSON.parse(userRaw);
    if (String(user.id) !== String(env.TELEGRAM_ADMIN_ID)) return json({ authorized: false }, 403);
    return json({ authorized: true });
  } catch {
    return json({ authorized: false }, 400);
  }
}
