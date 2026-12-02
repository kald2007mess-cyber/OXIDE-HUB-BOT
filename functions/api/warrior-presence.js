import { getVisitor, json } from "./_lib/session.js";

async function ensurePresenceTable(DB) {
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS oxide_battle_presence (
      user_uuid TEXT PRIMARY KEY,
      last_seen_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `).run();
  await DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_oxide_battle_presence_seen
    ON oxide_battle_presence(last_seen_at)
  `).run();
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.DB || !env.SESSION_SECRET) {
      return json({ success: false, error: "SERVER_CONFIGURATION_MISSING" }, 500);
    }

    const userUuid = await getVisitor(request, env);
    if (!userUuid) return json({ success: false, error: "NO_TELEGRAM_SESSION" }, 401);

    const user = await env.DB.prepare(
      "SELECT user_uuid FROM users WHERE user_uuid = ? AND status = 'active' LIMIT 1"
    ).bind(userUuid).first();

    if (!user) return json({ success: false, error: "ACCOUNT_NOT_ACTIVE" }, 403);

    await ensurePresenceTable(env.DB);
    const now = Math.floor(Date.now() / 1000);

    await env.DB.prepare(`
      INSERT INTO oxide_battle_presence (user_uuid, last_seen_at, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(user_uuid) DO UPDATE SET
        last_seen_at = excluded.last_seen_at,
        updated_at = excluded.updated_at
    `).bind(userUuid, now, now).run();

    return json({ success: true, online: true, lastSeenAt: now });
  } catch (error) {
    console.error("OXIDE battle presence update failed:", error);
    return json({ success: false, error: "PRESENCE_UPDATE_FAILED" }, 500);
  }
}
