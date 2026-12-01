import { getVisitor, json } from "./_lib/session.js";

const REWARDS = [5, 10, 15, 20, 25, 30, 75];
const TIME_ZONE = "Africa/Algiers";

function localDay(nowSeconds) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date(nowSeconds * 1000));
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const year = Number(values.year), month = Number(values.month), day = Number(values.day);
  const key = values.year + "-" + values.month + "-" + values.day;
  // Algeria uses UTC+1. Compute the exact local midnight window.
  const start = Math.floor(Date.UTC(year, month - 1, day) / 1000) - 3600;
  return { key, start, end: start + 86400, yesterday: new Date(Date.UTC(year, month - 1, day) - 86400000).toISOString().slice(0, 10) };
}

let ensureTablesPromise = null;
async function ensureTablesOnce(DB) {
  if (!ensureTablesPromise) ensureTablesPromise = ensureTables(DB).catch(error => { ensureTablesPromise = null; throw error; });
  return ensureTablesPromise;
}

async function ensureTables(DB) {
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS oxide_daily_streak (
      user_uuid TEXT PRIMARY KEY,
      last_claim_date TEXT NOT NULL DEFAULT '',
      current_streak INTEGER NOT NULL DEFAULT 0,
      total_claims INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    )
  `).run();
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS point_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_uuid TEXT NOT NULL,
      delta REAL NOT NULL,
      balance_after REAL NOT NULL,
      reason TEXT NOT NULL,
      reference_type TEXT NOT NULL,
      reference_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )
  `).run();
}

function escapeHtml(value) {
  return String(value || "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

async function notifyAdminDailyStreak(env, userUuid, dayIndex, reward, now) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_ADMIN_ID) return;
  try {
    const profile = await env.DB.prepare(`
      SELECT i.telegram_user_id, p.public_id, p.username, p.first_name, p.last_name
      FROM telegram_identities i
      LEFT JOIN oxide_profiles p ON p.user_uuid = i.user_uuid
      WHERE i.user_uuid = ?
      LIMIT 1
    `).bind(userUuid).first();
    if (!profile?.telegram_user_id) return;

    const name = [profile.first_name, profile.last_name].filter(Boolean).join(" ") || "بدون اسم";
    const username = profile.username ? "@" + escapeHtml(profile.username) : "غير متوفر";
    const date = new Intl.DateTimeFormat("ar-DZ", {
      timeZone: TIME_ZONE, dateStyle: "full"
    }).format(new Date(now * 1000));
    const time = new Intl.DateTimeFormat("ar-DZ", {
      timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hour12: false
    }).format(new Date(now * 1000));
    const message = [
      "🔥 <b>تسجيل يومي جديد في OXIDE HUB</b>",
      "",
      "👤 الاسم: " + escapeHtml(name),
      "🔗 المستخدم: " + username,
      "🆔 OX ID: " + escapeHtml(profile.public_id || "غير متوفر"),
      "📅 اليوم: <b>" + dayIndex + " من 7</b>",
      "💎 المكافأة: +" + reward + " Coins",
      "🗓 التاريخ: " + escapeHtml(date),
      "🕒 الوقت: " + escapeHtml(time)
    ].join("\n");
    await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_ADMIN_ID,
        text: message,
        parse_mode: "HTML",
        disable_web_page_preview: true
      })
    });
  } catch (error) {
    console.error("Daily streak admin notification failed:", error);
  }
}

async function readState(DB, userUuid, now, createIfMissing = false) {
  const day = localDay(now);
  if (createIfMissing) {
    await DB.prepare("INSERT OR IGNORE INTO oxide_daily_streak(user_uuid,last_claim_date,current_streak,total_claims,updated_at) VALUES(?,'',0,0,?)")
      .bind(userUuid, now).run();
  }
  const [state, user, activity] = await Promise.all([
    DB.prepare("SELECT last_claim_date,current_streak,total_claims FROM oxide_daily_streak WHERE user_uuid=?").bind(userUuid).first(),
    DB.prepare("SELECT points FROM users WHERE user_uuid=? AND status='active'").bind(userUuid).first(),
    DB.prepare(`
      SELECT 1 AS eligible FROM point_ledger
      WHERE user_uuid=? AND delta>0
        AND reason IN ('mission_approved','telegram_channel_join','adsgram_ad_reward')
        AND created_at>=? AND created_at<?
      LIMIT 1
    `).bind(userUuid, day.start, day.end).first()
  ]);
  const last = String(state?.last_claim_date || "");
  const streak = last === day.key || last === day.yesterday ? Number(state?.current_streak || 0) : 0;
  const claimedToday = last === day.key;
  const dayIndex = claimedToday
    ? ((Math.max(1, streak) - 1) % 7) + 1
    : last === day.yesterday ? (streak % 7) + 1 : 1;
  return {
    day, last, streak, claimedToday, eligible: Boolean(activity),
    dayIndex, reward: REWARDS[dayIndex - 1], points: Number(user?.points || 0),
    userExists: Boolean(user), totalClaims: Number(state?.total_claims || 0)
  };
}

export async function onRequestGet({ request, env }) {
  try {
    if (!env.DB || !env.SESSION_SECRET) return json({ success: false, error: "SERVER_CONFIGURATION_MISSING" }, 500);
    const userUuid = await getVisitor(request, env);
    if (!userUuid) return json({ success: false, error: "NO_TELEGRAM_SESSION" }, 401);
    await ensureTablesOnce(env.DB);
    const state = await readState(env.DB, userUuid, Math.floor(Date.now() / 1000), false);
    if (!state.userExists) return json({ success: false, error: "USER_NOT_FOUND" }, 404);
    return json({
      success: true,
      streakCount: state.streak,
      totalClaims: state.totalClaims,
      claimedToday: state.claimedToday,
      eligible: state.eligible,
      dayIndex: state.dayIndex,
      reward: state.reward,
      points: state.points
    });
  } catch (error) {
    console.error("Daily streak load failed:", error);
    return json({ success: false, error: "DAILY_STREAK_LOAD_FAILED" }, 500);
  }
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.DB || !env.SESSION_SECRET) return json({ success: false, error: "SERVER_CONFIGURATION_MISSING" }, 500);
    const userUuid = await getVisitor(request, env);
    if (!userUuid) return json({ success: false, error: "NO_TELEGRAM_SESSION" }, 401);
    await ensureTablesOnce(env.DB);
    const now = Math.floor(Date.now() / 1000);
    const state = await readState(env.DB, userUuid, now, true);
    if (!state.userExists) return json({ success: false, error: "USER_NOT_FOUND" }, 404);
    if (state.claimedToday) return json({ success: false, error: "ALREADY_CLAIMED", ...state }, 409);
    if (!state.eligible) return json({ success: false, error: "COMPLETE_A_TASK_FIRST" }, 409);

    const nextStreak = state.last === state.day.yesterday ? state.streak + 1 : 1;
    const dayIndex = ((nextStreak - 1) % 7) + 1;
    const reward = REWARDS[dayIndex - 1];
    const reference = crypto.randomUUID();
    const results = await env.DB.batch([
      env.DB.prepare(`
        UPDATE oxide_daily_streak
        SET last_claim_date=?,current_streak=?,total_claims=total_claims+1,updated_at=?
        WHERE user_uuid=? AND last_claim_date<>?
          AND EXISTS (
            SELECT 1 FROM point_ledger
            WHERE user_uuid=? AND delta>0
              AND reason IN ('mission_approved','telegram_channel_join','adsgram_ad_reward')
              AND created_at>=? AND created_at<?
          )
      `).bind(state.day.key, nextStreak, now, userUuid, state.day.key, userUuid, state.day.start, state.day.end),
      env.DB.prepare(`
        UPDATE users SET points=points+?,updated_at=?
        WHERE user_uuid=? AND status='active' AND changes()=1
      `).bind(reward, now, userUuid),
      env.DB.prepare(`
        INSERT INTO point_ledger(user_uuid,delta,balance_after,reason,reference_type,reference_id,created_at)
        SELECT user_uuid,?,points,'daily_streak_reward','daily_streak',?,?
        FROM users WHERE user_uuid=? AND changes()=1
      `).bind(reward, reference, now, userUuid),
      env.DB.prepare(`
        UPDATE visitors SET points=(SELECT points FROM users WHERE user_uuid=?)
        WHERE user_id=? AND EXISTS(
          SELECT 1 FROM point_ledger WHERE user_uuid=? AND reference_type='daily_streak' AND reference_id=? AND reason='daily_streak_reward'
        )
      `).bind(userUuid, userUuid, userUuid, reference)
    ]);
    const stateChanged = Number(results?.[0]?.meta?.changes || 0) === 1;
    const credited = Number(results?.[1]?.meta?.changes || 0) === 1;
    const ledgerWritten = Number(results?.[2]?.meta?.changes || 0) === 1;
    if (!stateChanged || !credited || !ledgerWritten) {
      const latest = await readState(env.DB, userUuid, now);
      return json({ success: false, error: latest.claimedToday ? "ALREADY_CLAIMED" : "REWARD_NOT_APPLIED" }, 409);
    }
    await notifyAdminDailyStreak(env, userUuid, dayIndex, reward, now);
    const updated = await env.DB.prepare("SELECT points FROM users WHERE user_uuid=?").bind(userUuid).first();
    return json({
      success: true,
      reward,
      dayIndex,
      streakCount: nextStreak,
      points: Number(updated?.points || 0),
      claimedToday: true
    });
  } catch (error) {
    console.error("Daily streak claim failed:", error);
    return json({ success: false, error: "DAILY_STREAK_CLAIM_FAILED" }, 500);
  }
}
