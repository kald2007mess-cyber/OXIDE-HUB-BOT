import { getVisitor, json } from "./_lib/session.js";

export async function onRequestGet({ request, env }) {
  try {
    if (!env.DB || !env.SESSION_SECRET) {
      return json({ success: false, error: "SERVER_CONFIGURATION_MISSING" }, 500);
    }

    const userUuid = await getVisitor(request, env);
    if (!userUuid) {
      return json({ success: false, error: "NO_TELEGRAM_SESSION" }, 401);
    }

    const result = await env.DB.prepare(
      "SELECT COUNT(*) AS total FROM users WHERE status = 'active'"
    ).first();

    return json({
      success: true,
      totalUsers: Number(result?.total || 0)
    });
  } catch {
    return json({ success: false, error: "BATTLE_INFO_LOAD_FAILED" }, 500);
  }
}
