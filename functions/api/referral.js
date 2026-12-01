
import {
  getVisitor,
  json
} from "./_lib/session.js";

// Short per-isolate cache prevents repeated referral/ranking scans during rapid tab changes.
const REFERRAL_CACHE = new Map();
const REFERRAL_CACHE_TTL = 20_000;
const REFERRAL_CACHE_MAX = 100;

function response(data, cookie = null, status = 200) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  };

  if (cookie) headers["Set-Cookie"] = cookie;

  return new Response(JSON.stringify(data), {
    status,
    headers
  });
}

function shortId(id) {
  return "OX-" + String(id)
    .replace(/-/g, "")
    .slice(0, 8)
    .toUpperCase();
}

// D1 schema setup is cached per isolate; reward recovery below remains request-scoped.
const REFERRAL_SCHEMA_READY = new WeakMap();

async function ensureReferralSchema(DB) {
  let setup = REFERRAL_SCHEMA_READY.get(DB);
  if (!setup) {
    setup = (async () => {
      // Ensure equipped profile frames can be read by every public leaderboard.
      await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_profile_frames (id TEXT PRIMARY KEY,name TEXT NOT NULL,type TEXT NOT NULL DEFAULT 'normal',unlock_method TEXT NOT NULL DEFAULT 'points',points_price INTEGER NOT NULL DEFAULT 0,ads_required INTEGER NOT NULL DEFAULT 0,image_key TEXT NOT NULL,image_url TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,media_type TEXT NOT NULL DEFAULT 'image/png')").run();
      await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_frame_settings (user_uuid TEXT PRIMARY KEY,equipped_frame_id TEXT,updated_at INTEGER NOT NULL)").run();
      // Ensure referral storage exists and migrate legacy UUID column names in place.
      await DB.prepare(`
      CREATE TABLE IF NOT EXISTS referrals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      referrer_id TEXT NOT NULL,
      referred_id TEXT NOT NULL UNIQUE,
      points_awarded INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
      )
      `).run();
      const referralInfo = await DB.prepare("PRAGMA table_info(referrals)").all();
      const referralColumnNames = new Set((referralInfo.results || []).map(column => column.name));
      if (!referralColumnNames.has("referrer_id")) {
      await DB.prepare("ALTER TABLE referrals ADD COLUMN referrer_id TEXT").run();
      referralColumnNames.add("referrer_id");
      }
      if (!referralColumnNames.has("referred_id")) {
      await DB.prepare("ALTER TABLE referrals ADD COLUMN referred_id TEXT").run();
      referralColumnNames.add("referred_id");
      }
      if (referralColumnNames.has("referrer_uuid")) {
      await DB.prepare("UPDATE referrals SET referrer_id = referrer_uuid WHERE referrer_id IS NULL OR referrer_id = ''").run();
      }
      if (referralColumnNames.has("referred_uuid")) {
      await DB.prepare("UPDATE referrals SET referred_id = referred_uuid WHERE referred_id IS NULL OR referred_id = ''").run();
      }
      await DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_referrals_referred_id ON referrals(referred_id)").run();
      if (!referralColumnNames.has("status")) {
      await DB.prepare("ALTER TABLE referrals ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'").run();
      referralColumnNames.add("status");
      }
      if (!referralColumnNames.has("risk_score")) {
      await DB.prepare("ALTER TABLE referrals ADD COLUMN risk_score INTEGER NOT NULL DEFAULT 0").run();
      referralColumnNames.add("risk_score");
      }
      if (!referralColumnNames.has("risk_reason")) {
      await DB.prepare("ALTER TABLE referrals ADD COLUMN risk_reason TEXT NOT NULL DEFAULT ''").run();
      referralColumnNames.add("risk_reason");
      }
      await DB.prepare("CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals(referrer_id)").run();
      
      await DB.prepare(`
      CREATE TABLE IF NOT EXISTS mission_submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      mission_id INTEGER NOT NULL,
      proof_file_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL,
      reviewed_at INTEGER
      )
      `).run();
      
      await DB.prepare(`
      CREATE TABLE IF NOT EXISTS telegram_channel_claims (
      user_id TEXT NOT NULL,
      mission_id INTEGER NOT NULL,
      claimed_at INTEGER NOT NULL,
      PRIMARY KEY(user_id, mission_id)
      )
      `).run();
    })();
    REFERRAL_SCHEMA_READY.set(DB, setup);
  }
  try { await setup; } catch (error) {
    REFERRAL_SCHEMA_READY.delete(DB);
    throw error;
  }
}

export async function onRequestGet({ request, env }) {
  let diagnosticStage = "START";
  try {
    if (!env.DB || !env.SESSION_SECRET) {
      return json({
        success: false,
        error: "Server configuration missing"
      }, 500);
    }

    diagnosticStage = "READ_SESSION";
    const userId = await getVisitor(request, env);

    if (!userId) {
      return json({
        success: false,
        error: "USER_NOT_FOUND"
      }, 401);
    }

    const cached = REFERRAL_CACHE.get(userId);
    if (cached && cached.expiresAt > Date.now()) {
      return json(cached.data);
    }
    if (cached) REFERRAL_CACHE.delete(userId);

    // Referral tables and reward recovery are auxiliary: if an older D1 schema
    // needs migration, it must not prevent the user from receiving their invite link.
    try {
      await ensureReferralSchema(env.DB);
      // Recover eligible referrals left pending if an earlier reward batch failed.
      // Only referrals with an approved mission and no high-risk flag are paid.
      await env.DB.prepare(`
        CREATE TABLE IF NOT EXISTS point_ledger (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_uuid TEXT NOT NULL,
          delta INTEGER NOT NULL,
          balance_after INTEGER NOT NULL,
          reason TEXT NOT NULL,
          reference_type TEXT NOT NULL,
          reference_id TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )
      `).run();
      const eligibleReferrals = await env.DB.prepare(`
        SELECT r.id, r.referrer_id, r.referred_id
        FROM referrals r
        WHERE r.status = 'pending' AND COALESCE(r.risk_score, 0) < 70
          AND (
            EXISTS (
              SELECT 1 FROM mission_submissions s
              WHERE s.user_id = r.referred_id AND s.status = 'approved'
            )
            OR EXISTS (
              SELECT 1 FROM telegram_channel_claims tc
              WHERE tc.user_id = r.referred_id
            )
            OR EXISTS (
              SELECT 1 FROM point_ledger pl
              WHERE pl.user_uuid = r.referred_id
                AND pl.reason = 'mission_approved' AND pl.delta > 0
            )
            OR EXISTS (
              SELECT 1 FROM point_ledger ad
              WHERE ad.user_uuid = r.referred_id
                AND ad.reason = 'adsgram_ad_reward' AND ad.delta > 0
            )
          )
          AND EXISTS (SELECT 1 FROM users u WHERE u.user_uuid = r.referrer_id AND u.status = 'active')
          AND EXISTS (SELECT 1 FROM users u WHERE u.user_uuid = r.referred_id AND u.status = 'active')
          AND r.referrer_id <> r.referred_id
          AND EXISTS (SELECT 1 FROM telegram_identities ti WHERE ti.user_uuid = r.referrer_id)
          AND EXISTS (SELECT 1 FROM telegram_identities ti WHERE ti.user_uuid = r.referred_id)
          AND (SELECT telegram_user_id FROM telegram_identities WHERE user_uuid = r.referrer_id LIMIT 1)
              <> (SELECT telegram_user_id FROM telegram_identities WHERE user_uuid = r.referred_id LIMIT 1)
          AND (r.referrer_id = ? OR r.referred_id = ?)
        ORDER BY r.id ASC
        LIMIT 100
      `).bind(userId, userId).all();
  
      for (const referral of eligibleReferrals.results || []) {
        const paidAt = Math.floor(Date.now() / 1000);
        await env.DB.batch([
          env.DB.prepare(`
            UPDATE referrals SET status = 'rewarded', points_awarded = 30
            WHERE id = ? AND status = 'pending' AND COALESCE(risk_score, 0) < 70
              AND (
                EXISTS (SELECT 1 FROM mission_submissions WHERE user_id = ? AND status = 'approved')
                OR EXISTS (SELECT 1 FROM telegram_channel_claims WHERE user_id = ?)
                OR EXISTS (SELECT 1 FROM point_ledger WHERE user_uuid = ? AND reason = 'mission_approved' AND delta > 0)
                OR EXISTS (SELECT 1 FROM point_ledger WHERE user_uuid = ? AND reason = 'adsgram_ad_reward' AND delta > 0)
              )
              AND EXISTS (SELECT 1 FROM users WHERE user_uuid = ? AND status = 'active')
              AND EXISTS (SELECT 1 FROM users WHERE user_uuid = ? AND status = 'active')
              AND referrer_id <> referred_id
              AND EXISTS (SELECT 1 FROM telegram_identities WHERE user_uuid = referrer_id)
              AND EXISTS (SELECT 1 FROM telegram_identities WHERE user_uuid = referred_id)
              AND (SELECT telegram_user_id FROM telegram_identities WHERE user_uuid = referrer_id LIMIT 1)
                  <> (SELECT telegram_user_id FROM telegram_identities WHERE user_uuid = referred_id LIMIT 1)
          `).bind(referral.id, referral.referred_id, referral.referred_id, referral.referred_id, referral.referred_id, referral.referrer_id, referral.referred_id),
          env.DB.prepare(`
            UPDATE users SET points = points + 30, updated_at = ?
            WHERE user_uuid = ? AND status = 'active' AND changes() = 1
          `).bind(paidAt, referral.referrer_id),
          env.DB.prepare(`
            INSERT INTO point_ledger
              (user_uuid, delta, balance_after, reason, reference_type, reference_id, created_at)
            SELECT user_uuid, 30, points, 'referral_reward', 'referral', CAST(? AS TEXT), ?
            FROM users WHERE user_uuid = ? AND changes() = 1
          `).bind(referral.id, paidAt, referral.referrer_id),
          env.DB.prepare(`
            UPDATE users SET points = points + 50, updated_at = ?
            WHERE user_uuid = ? AND status = 'active' AND changes() = 1
          `).bind(paidAt, referral.referred_id),
          env.DB.prepare(`
            INSERT INTO point_ledger
              (user_uuid, delta, balance_after, reason, reference_type, reference_id, created_at)
            SELECT user_uuid, 50, points, 'referral_invited_bonus', 'referral', CAST(? AS TEXT), ?
            FROM users WHERE user_uuid = ? AND changes() = 1
          `).bind(referral.id, paidAt, referral.referred_id),
          env.DB.prepare(`
            UPDATE visitors SET points = (SELECT points FROM users WHERE user_uuid = ?)
            WHERE user_id = ? AND EXISTS (
              SELECT 1 FROM point_ledger
              WHERE user_uuid = ? AND reason = 'referral_reward'
                AND reference_type = 'referral' AND reference_id = CAST(? AS TEXT)
            )
          `).bind(referral.referrer_id, referral.referrer_id, referral.referrer_id, referral.id),
          env.DB.prepare(`
            UPDATE visitors SET points = (SELECT points FROM users WHERE user_uuid = ?)
            WHERE user_id = ? AND EXISTS (
              SELECT 1 FROM point_ledger
              WHERE user_uuid = ? AND reason = 'referral_invited_bonus'
                AND reference_type = 'referral' AND reference_id = CAST(? AS TEXT)
            )
          `).bind(referral.referred_id, referral.referred_id, referral.referred_id, referral.id)
        ]);
      }
  
  
    } catch (referralSetupError) {
      console.error("Referral storage/recovery step failed; continuing with invite link:", referralSetupError);
    }

    diagnosticStage = "READ_ACCOUNT";
    const account = await env.DB.prepare(`
      SELECT user_uuid, public_id, points, created_at
      FROM users
      WHERE user_uuid = ?
      LIMIT 1
    `).bind(userId).first();

    if (!account) {
      return json({ success: false, error: "ACCOUNT_NOT_FOUND" }, 404);
    }

    // Telegram deep links require the real numeric Telegram ID, not the
    // public OX- display code. Resolve it from the verified identity table.
    diagnosticStage = "READ_TELEGRAM_IDENTITY";
    const telegramIdentity = await env.DB.prepare(`
      SELECT telegram_user_id
      FROM telegram_identities
      WHERE user_uuid = ?
      LIMIT 1
    `).bind(userId).first();

    if (!telegramIdentity?.telegram_user_id) {
      return json({ success: false, error: "TELEGRAM_IDENTITY_NOT_FOUND" }, 404);
    }

    // Referral totals are secondary; the user's unique code must still be returned
    // if an older referrals table has a different optional statistics schema.
    let stats = { total: 0, earned: 0 };
    try {
      stats = await env.DB.prepare(`
        SELECT
          COUNT(*) AS total,
          COALESCE(SUM(CASE WHEN
            r.referrer_id <> r.referred_id
            AND (
              EXISTS (SELECT 1 FROM mission_submissions ms
                      WHERE ms.user_id = r.referred_id AND ms.status = 'approved')
              OR EXISTS (SELECT 1 FROM telegram_channel_claims tc
                         WHERE tc.user_id = r.referred_id)
              OR EXISTS (SELECT 1 FROM point_ledger pl
                         WHERE pl.user_uuid = r.referred_id
                           AND pl.reason = 'mission_approved' AND pl.delta > 0)
               OR EXISTS (SELECT 1 FROM point_ledger ad
                          WHERE ad.user_uuid = r.referred_id
                            AND ad.reason = 'adsgram_ad_reward' AND ad.delta > 0)
            )
            AND EXISTS (SELECT 1 FROM users u WHERE u.user_uuid = r.referrer_id AND u.status = 'active')
            AND EXISTS (SELECT 1 FROM users u WHERE u.user_uuid = r.referred_id AND u.status = 'active')
            AND EXISTS (SELECT 1 FROM telegram_identities ti WHERE ti.user_uuid = r.referrer_id)
            AND EXISTS (SELECT 1 FROM telegram_identities ti WHERE ti.user_uuid = r.referred_id)
            AND (SELECT telegram_user_id FROM telegram_identities WHERE user_uuid = r.referrer_id LIMIT 1)
                <> (SELECT telegram_user_id FROM telegram_identities WHERE user_uuid = r.referred_id LIMIT 1)
          THEN 1 ELSE 0 END), 0) AS eligible,
          COALESCE(SUM(CASE WHEN
            COALESCE(r.risk_score, 0) < 70
            AND r.referrer_id <> r.referred_id
            AND (
              EXISTS (SELECT 1 FROM mission_submissions ms
                      WHERE ms.user_id = r.referred_id AND ms.status = 'approved')
              OR EXISTS (SELECT 1 FROM telegram_channel_claims tc
                         WHERE tc.user_id = r.referred_id)
              OR EXISTS (SELECT 1 FROM point_ledger pl
                         WHERE pl.user_uuid = r.referred_id
                           AND pl.reason = 'mission_approved' AND pl.delta > 0)
               OR EXISTS (SELECT 1 FROM point_ledger ad
                          WHERE ad.user_uuid = r.referred_id
                            AND ad.reason = 'adsgram_ad_reward' AND ad.delta > 0)
            )
            AND EXISTS (SELECT 1 FROM users u WHERE u.user_uuid = r.referrer_id AND u.status = 'active')
            AND EXISTS (SELECT 1 FROM users u WHERE u.user_uuid = r.referred_id AND u.status = 'active')
            AND EXISTS (SELECT 1 FROM telegram_identities ti WHERE ti.user_uuid = r.referrer_id)
            AND EXISTS (SELECT 1 FROM telegram_identities ti WHERE ti.user_uuid = r.referred_id)
            AND (SELECT telegram_user_id FROM telegram_identities WHERE user_uuid = r.referrer_id LIMIT 1)
                <> (SELECT telegram_user_id FROM telegram_identities WHERE user_uuid = r.referred_id LIMIT 1)
          THEN 1 ELSE 0 END), 0) * 30 AS earned,
          COUNT(*) - COALESCE(SUM(CASE WHEN
            r.referrer_id <> r.referred_id
            AND (
              EXISTS (SELECT 1 FROM mission_submissions ms
                      WHERE ms.user_id = r.referred_id AND ms.status = 'approved')
              OR EXISTS (SELECT 1 FROM telegram_channel_claims tc
                         WHERE tc.user_id = r.referred_id)
              OR EXISTS (SELECT 1 FROM point_ledger pl
                         WHERE pl.user_uuid = r.referred_id
                           AND pl.reason = 'mission_approved' AND pl.delta > 0)
               OR EXISTS (SELECT 1 FROM point_ledger ad
                          WHERE ad.user_uuid = r.referred_id
                            AND ad.reason = 'adsgram_ad_reward' AND ad.delta > 0)
            )
            AND EXISTS (SELECT 1 FROM users u WHERE u.user_uuid = r.referrer_id AND u.status = 'active')
            AND EXISTS (SELECT 1 FROM users u WHERE u.user_uuid = r.referred_id AND u.status = 'active')
            AND EXISTS (SELECT 1 FROM telegram_identities ti WHERE ti.user_uuid = r.referrer_id)
            AND EXISTS (SELECT 1 FROM telegram_identities ti WHERE ti.user_uuid = r.referred_id)
            AND (SELECT telegram_user_id FROM telegram_identities WHERE user_uuid = r.referrer_id LIMIT 1)
                <> (SELECT telegram_user_id FROM telegram_identities WHERE user_uuid = r.referred_id LIMIT 1)
          THEN 1 ELSE 0 END), 0) AS ineligible
        FROM referrals r
        WHERE r.referrer_id = ?
      `).bind(userId).first() || stats;
    } catch (statsError) {
      console.error("Referral statistics unavailable:", statsError);
    }

    let referralHistory = { results: [] };
    try {
      referralHistory = await env.DB.prepare(`
        SELECT r.referred_id, r.status AS referral_status, r.created_at,
               COALESCE(u.public_id, p.public_id) AS ox_id,
               p.username, p.photo_url,
               CASE WHEN
                 r.referrer_id <> r.referred_id
                 AND COALESCE(r.risk_score, 0) < 70
                 AND (
                   EXISTS (SELECT 1 FROM mission_submissions ms WHERE ms.user_id = r.referred_id AND ms.status = 'approved')
                   OR EXISTS (SELECT 1 FROM telegram_channel_claims tc WHERE tc.user_id = r.referred_id)
                   OR EXISTS (SELECT 1 FROM point_ledger pl WHERE pl.user_uuid = r.referred_id AND pl.reason = 'mission_approved' AND pl.delta > 0)
                   OR EXISTS (SELECT 1 FROM point_ledger ad WHERE ad.user_uuid = r.referred_id AND ad.reason = 'adsgram_ad_reward' AND ad.delta > 0)
                 )
                 AND EXISTS (SELECT 1 FROM users ur WHERE ur.user_uuid = r.referrer_id AND ur.status = 'active')
                 AND EXISTS (SELECT 1 FROM users uu WHERE uu.user_uuid = r.referred_id AND uu.status = 'active')
                 AND EXISTS (SELECT 1 FROM telegram_identities ti WHERE ti.user_uuid = r.referrer_id)
                 AND EXISTS (SELECT 1 FROM telegram_identities ti WHERE ti.user_uuid = r.referred_id)
                 AND (SELECT telegram_user_id FROM telegram_identities WHERE user_uuid = r.referrer_id LIMIT 1)
                     <> (SELECT telegram_user_id FROM telegram_identities WHERE user_uuid = r.referred_id LIMIT 1)
               THEN 1 ELSE 0 END AS eligible
        FROM referrals r
        LEFT JOIN users u ON u.user_uuid = r.referred_id
        LEFT JOIN oxide_profiles p ON p.user_uuid = r.referred_id
        WHERE r.referrer_id = ?
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT 200
      `).bind(userId).all();
    } catch (historyError) {
      console.error("Referral history unavailable:", historyError);
    }

    // Rankings are optional: a ranking-query issue must never hide a user's own invite link.
    let pointsRanking = { results: [] };
    let referralRanking = { results: [] };
    let adsRanking = { results: [] };

    try {
      pointsRanking = await env.DB.prepare(`
        SELECT u.user_uuid AS user_id, COALESCE(u.public_id, p.public_id) AS display_id,
               u.points, p.username, p.photo_url, p.telegram_url, f.image_url AS frame_url, f.media_type AS frame_media_type
        FROM users u
        LEFT JOIN visitors v ON v.user_id = u.user_uuid
        LEFT JOIN oxide_profiles p ON p.user_uuid = u.user_uuid
        LEFT JOIN oxide_user_frame_settings fs ON fs.user_uuid = u.user_uuid
        LEFT JOIN oxide_profile_frames f ON f.id = fs.equipped_frame_id AND f.active = 1
        WHERE u.status = 'active'
        ORDER BY COALESCE(u.points, 0) DESC, u.created_at ASC, u.user_uuid ASC
        LIMIT 10
      `).all();
    } catch (rankingError) {
      console.error("Referral points ranking unavailable:", rankingError);
    }

    try {
      referralRanking = await env.DB.prepare(`
        SELECT r.referrer_id,
               COUNT(*) AS total,
               COALESCE(u.public_id, p.public_id) AS display_id,
               p.username, p.photo_url, p.telegram_url, f.image_url AS frame_url, f.media_type AS frame_media_type
        FROM referrals r
        LEFT JOIN users u ON u.user_uuid = r.referrer_id
        LEFT JOIN oxide_profiles p ON p.user_uuid = r.referrer_id
        LEFT JOIN oxide_user_frame_settings fs ON fs.user_uuid = r.referrer_id
        LEFT JOIN oxide_profile_frames f ON f.id = fs.equipped_frame_id AND f.active = 1
        GROUP BY r.referrer_id
        HAVING total > 0
        ORDER BY total DESC, r.referrer_id ASC
        LIMIT 10
      `).all();
    } catch (rankingError) {
      console.error("Referral ranking unavailable:", rankingError);
    }

    try {
      adsRanking = await env.DB.prepare(`
        SELECT u.user_uuid AS user_id,
               COALESCE(u.public_id, p.public_id) AS display_id,
               COUNT(a.id) AS ads,
               p.username, p.photo_url, p.telegram_url, f.image_url AS frame_url, f.media_type AS frame_media_type
        FROM users u
        LEFT JOIN point_ledger a
          ON a.user_uuid = u.user_uuid AND a.reason = 'adsgram_ad_reward' AND a.delta > 0
        LEFT JOIN oxide_profiles p ON p.user_uuid = u.user_uuid
        LEFT JOIN oxide_user_frame_settings fs ON fs.user_uuid = u.user_uuid
        LEFT JOIN oxide_profile_frames f ON f.id = fs.equipped_frame_id AND f.active = 1
        WHERE u.status = 'active'
        GROUP BY u.user_uuid
        HAVING ads > 0
        ORDER BY ads DESC, u.created_at ASC, u.user_uuid ASC
        LIMIT 10
      `).all();
    } catch (rankingError) {
      console.error("Ads ranking unavailable:", rankingError);
    }

    let currentRanks = { points: null, referrals: null, ads: null };
    try {
      const pointsRank = await env.DB.prepare(`
        SELECT rank FROM (
          SELECT user_uuid,
                 ROW_NUMBER() OVER (ORDER BY COALESCE(points, 0) DESC, created_at ASC, user_uuid ASC) AS rank
          FROM users
          WHERE status = 'active'
        )
        WHERE user_uuid = ?
      `).bind(userId).first();
      const referralsRank = await env.DB.prepare(`
        SELECT rank FROM (
          SELECT referrer_id,
                 COUNT(*) AS total,
                 ROW_NUMBER() OVER (ORDER BY COUNT(*) DESC, referrer_id ASC) AS rank
          FROM referrals
          GROUP BY referrer_id
          HAVING COUNT(*) > 0
        )
        WHERE referrer_id = ?
      `).bind(userId).first();
      const adsRank = await env.DB.prepare(`
        SELECT rank, ads AS value FROM (
          SELECT u.user_uuid,
                 COUNT(a.id) AS ads,
                 ROW_NUMBER() OVER (ORDER BY COUNT(a.id) DESC, u.created_at ASC, u.user_uuid ASC) AS rank
          FROM users u
          LEFT JOIN point_ledger a
            ON a.user_uuid = u.user_uuid AND a.reason = 'adsgram_ad_reward' AND a.delta > 0
          WHERE u.status = 'active'
          GROUP BY u.user_uuid
          HAVING COUNT(a.id) > 0
        )
        WHERE user_uuid = ?
      `).bind(userId).first();
      currentRanks = {
        points: { rank: Number(pointsRank?.rank || 0), value: Number(account.points || 0) },
        referrals: { rank: Number(referralsRank?.rank || 0), value: Number(stats?.total || 0) },
        ads: { rank: Number(adsRank?.rank || 0), value: Number(adsRank?.value || 0) }
      };
    } catch (currentRankError) {
      console.error("Current user ranking unavailable:", currentRankError);
      currentRanks = {
        points: { rank: 0, value: Number(account.points || 0) },
        referrals: { rank: 0, value: Number(stats?.total || 0) },
        ads: { rank: 0, value: 0 }
      };
    }

    const responseData = {
      success: true,

      referralCode: String(telegramIdentity.telegram_user_id),
      currentRanks,

      user: {
        userId: account.public_id || shortId(userId),
        points: Number(account.points || 0),
        referrals: Number(stats?.total || 0),
        earned: Number(stats?.earned || 0),
        eligible: Number(stats?.eligible || 0),
        ineligible: Number(stats?.ineligible || 0)
      },

      pointsRanking: (pointsRanking.results || []).map(
        (item, index) => ({
          rank: index + 1,
          userId: item.display_id || shortId(item.user_id),
          displayId: item.display_id || shortId(item.user_id),
          username: item.username || "",
          photoUrl: item.photo_url || "",
          frameUrl: item.frame_url || "",
          frameMediaType: item.frame_media_type || "",
          telegramUrl: item.telegram_url || "",
          points: Number(item.points || 0)
        })
      ),

      adsRanking: (adsRanking.results || []).map(
        (item, index) => ({
          rank: index + 1,
          userId: item.display_id || shortId(item.user_id),
          displayId: item.display_id || shortId(item.user_id),
          username: item.username || "",
          photoUrl: item.photo_url || "",
          frameUrl: item.frame_url || "",
          frameMediaType: item.frame_media_type || "",
          telegramUrl: item.telegram_url || "",
          ads: Number(item.ads || 0)
        })
      ),

      referralHistory: (referralHistory.results || []).map(item => ({
        oxId: item.ox_id || shortId(item.referred_id),
        name: item.username ? "@" + String(item.username).replace(/^@/, "") : (item.ox_id || shortId(item.referred_id)),
        username: item.username || "",
        photoUrl: item.photo_url || "",
        eligible: Number(item.eligible || 0) === 1,
        status: Number(item.eligible || 0) === 1 ? "qualified" : "pending",
        createdAt: Number(item.created_at || 0)
      })),

      referralRanking: (referralRanking.results || []).map(
        (item, index) => ({
          rank: index + 1,
          userId: item.display_id || shortId(item.referrer_id),
          displayId: item.display_id || shortId(item.referrer_id),
          username: item.username || "",
          photoUrl: item.photo_url || "",
          frameUrl: item.frame_url || "",
          frameMediaType: item.frame_media_type || "",
          telegramUrl: item.telegram_url || "",
          referrals: Number(item.total || 0)
        })
      )
    };

    if (REFERRAL_CACHE.size >= REFERRAL_CACHE_MAX) {
      const oldestKey = REFERRAL_CACHE.keys().next().value;
      if (oldestKey) REFERRAL_CACHE.delete(oldestKey);
    }
    REFERRAL_CACHE.set(userId, {
      data: responseData,
      expiresAt: Date.now() + REFERRAL_CACHE_TTL
    });
    return json(responseData);

  } catch (error) {
    console.error("Referral data load failed at", diagnosticStage, error);
    return json({
      success: false,
      error: "Could not load referral data"
    }, 500);
  }
}

export async function onRequestPost() {
  // Referral attribution is now accepted only from a verified Telegram /start payload.
  // This closes the legacy website-code endpoint that could bypass fraud checks.
  return json({
    success: false,
    error: "TELEGRAM_DEEP_LINK_REQUIRED"
  }, 410);
}
