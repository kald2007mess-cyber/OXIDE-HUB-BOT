import { getVisitor, json } from "./_lib/session.js";

export async function onRequestGet({ request, env }) {
  try {
    if (!env.DB || !env.SESSION_SECRET) {
      return json({ success: false, error: "SERVER_CONFIGURATION_MISSING" }, 500);
    }

    const userUuid = await getVisitor(request, env);
    if (!userUuid) return json({ success: false, error: "NO_TELEGRAM_SESSION" }, 401);

    const row = await env.DB.prepare(`
      SELECT u.user_uuid, u.public_id, u.points, u.status,
             p.username, p.first_name, p.last_name, p.photo_url, p.telegram_url
      FROM users u
      LEFT JOIN oxide_profiles p ON p.user_uuid = u.user_uuid
      WHERE u.user_uuid = ?
      LIMIT 1
    `).bind(userUuid).first();

    if (!row || row.status !== "active") {
      return json({ success: false, error: "ACCOUNT_NOT_ACTIVE" }, 403);
    }

    const [approvedStats, channelStats, referralStats, adsStats] = await Promise.all([
      env.DB.prepare(`
        SELECT COUNT(DISTINCT mission_id) AS total
        FROM mission_submissions
        WHERE user_id = ? AND status = 'approved'
      `).bind(userUuid).first().catch(() => null),
      env.DB.prepare(
        "SELECT COUNT(*) AS total FROM telegram_channel_claims WHERE user_id = ?"
      ).bind(userUuid).first().catch(() => null),
      env.DB.prepare(`
        SELECT COUNT(*) AS total
        FROM referrals
        WHERE referrer_id = ? AND status = 'rewarded'
      `).bind(userUuid).first().catch(() => null),
      env.DB.prepare(`
        SELECT COUNT(*) AS total
        FROM point_ledger
        WHERE user_uuid = ? AND reason = 'adsgram_ad_reward' AND delta > 0
      `).bind(userUuid).first().catch(() => null)
    ]);
    const completedMissions = Number(approvedStats?.total || 0) +
      Number(channelStats?.total || 0);
    const successfulReferrals = Number(referralStats?.total || 0);
    const completedAds = Number(adsStats?.total || 0);
    const grantedRows = await env.DB.prepare("SELECT achievement_id,granted_at FROM oxide_user_achievements WHERE user_uuid=?").bind(userUuid).all().catch(() => ({results:[]}));
    const grantedAchievements = Object.fromEntries((grantedRows.results||[]).map(x => [x.achievement_id, Number(x.granted_at||0)]));
    const achievementCatalogRows = await env.DB.prepare("SELECT id,name,description,image_url,metric,target,sort_order FROM oxide_achievements WHERE active=1 ORDER BY sort_order,id").all().catch(() => ({results:null}));

    return json({
      success: true,
      userId: row.user_uuid,
      displayId: row.public_id,
      points: Number(row.points || 0),
      username: row.username || "",
      firstName: row.first_name || "",
      lastName: row.last_name || "",
      photoUrl: row.photo_url || "",
      telegramUrl: row.telegram_url || (row.username ? "https://t.me/" + row.username : ""),
      stats: { completedMissions, successfulReferrals, completedAds },
      achievements: {
        beginner: completedMissions >= 1,
        active: completedMissions >= 3,
        legend: completedMissions >= 10
      },
      grantedAchievements,
      achievementCatalog: achievementCatalogRows.results || [],
      achievementCatalogReady: Array.isArray(achievementCatalogRows.results)
    });
  } catch {
    return json({ success: false, error: "COULD_NOT_LOAD_USER_PROFILE" }, 500);
  }
}
