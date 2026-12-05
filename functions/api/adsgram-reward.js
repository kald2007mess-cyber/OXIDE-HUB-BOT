import { getVisitor, json } from "./_lib/session.js";

async function notifyAdminAcquisition(env,DB,userUuid,itemName,itemType,method,now){
  if(!env.TELEGRAM_BOT_TOKEN||!env.TELEGRAM_ADMIN_ID)return;
  try{
    const profile=await DB.prepare("SELECT telegram_user_id,username,first_name,last_name,public_id FROM oxide_profiles WHERE user_uuid=? LIMIT 1").bind(userUuid).first();
    const name=[profile?.first_name,profile?.last_name].filter(Boolean).join(" ")||"بدون اسم";
    const username=profile?.username?"@"+profile.username:"غير محدد";
    const time=new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Algiers",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}).format(new Date(now*1000));
    const message=["🎉 اكتساب جديد — OXIDE HUB","","🎁 النوع: "+itemType,"🏷️ العنصر: "+itemName,"🔓 طريقة الحصول: "+method,"👤 اللاعب: "+name,"🔗 المستخدم: "+username,"🆔 Telegram ID: "+String(profile?.telegram_user_id||"غير متوفر"),"🪪 OX: "+String(profile?.public_id||userUuid),"🕒 الوقت: "+time].join("\n");
    const response=await fetch("https://api.telegram.org/bot"+env.TELEGRAM_BOT_TOKEN+"/sendMessage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:env.TELEGRAM_ADMIN_ID,text:message,disable_web_page_preview:true})});
    const data=await response.json().catch(()=>({}));
    if(!response.ok||!data.ok)console.error("OXIDE acquisition notification failed:",data.description||response.status);
  }catch(error){console.error("OXIDE acquisition notification failed:",error);}
}

const MAX_ADS = 10;
const CYCLE_SECONDS = 5 * 60 * 60;
const CLAIM_COOLDOWN_SECONDS = 30;
const PLATFORM_OFFERS = ["beta", "android", "ios", "beta_pc"];

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

let ensureTablesPromise = null;
async function ensureTablesOnce(DB) {
  if (!ensureTablesPromise) ensureTablesPromise = ensureTables(DB).catch(error => { ensureTablesPromise = null; throw error; });
  return ensureTablesPromise;
}

async function ensureTables(DB) {
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS reward_ad_cycles (
      user_id TEXT PRIMARY KEY,
      completed_ads INTEGER NOT NULL DEFAULT 0,
      cycle_started_at INTEGER NOT NULL
    )
  `).run();
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS adsgram_reward_state (
      user_id TEXT PRIMARY KEY,
      last_claim_at INTEGER NOT NULL DEFAULT 0
    )
  `).run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_profile_frames (id TEXT PRIMARY KEY,name TEXT NOT NULL,type TEXT NOT NULL DEFAULT 'normal',unlock_method TEXT NOT NULL DEFAULT 'points',points_price INTEGER NOT NULL DEFAULT 0,ads_required INTEGER NOT NULL DEFAULT 0,image_key TEXT NOT NULL,image_url TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_frames (user_uuid TEXT NOT NULL,frame_id TEXT NOT NULL,acquired_at INTEGER NOT NULL,PRIMARY KEY(user_uuid,frame_id))").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_frame_ad_progress (user_uuid TEXT NOT NULL,frame_id TEXT NOT NULL,completed_ads INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL,PRIMARY KEY(user_uuid,frame_id))").run();
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS adsgram_pending_offer (
      user_id TEXT PRIMARY KEY,
      offer TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )
  `).run();
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS platform_ad_progress (
      user_id TEXT PRIMARY KEY,
      beta_ads INTEGER NOT NULL DEFAULT 0,
      android_ads INTEGER NOT NULL DEFAULT 0,
      ios_ads INTEGER NOT NULL DEFAULT 0,
      beta_pc_ads INTEGER NOT NULL DEFAULT 0,
      cycle_started_at INTEGER NOT NULL
    )
  `).run();
  const platformCols = await DB.prepare("PRAGMA table_info(platform_ad_progress)").all();
  if (!(platformCols.results || []).some(c => c.name === "beta_pc_ads")) await DB.prepare("ALTER TABLE platform_ad_progress ADD COLUMN beta_pc_ads INTEGER NOT NULL DEFAULT 0").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_tournament_ad_events(id INTEGER PRIMARY KEY AUTOINCREMENT,user_uuid TEXT NOT NULL,week_key TEXT NOT NULL,created_at INTEGER NOT NULL)").run();
  await DB.prepare("CREATE INDEX IF NOT EXISTS idx_oxide_tournament_week ON oxide_tournament_ad_events(week_key,user_uuid,created_at)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS adsgram_ad_analytics (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT NOT NULL,offer TEXT NOT NULL DEFAULT 'island',event_type TEXT NOT NULL,created_at INTEGER NOT NULL)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_wheel_ad_progress (user_id TEXT PRIMARY KEY, completed_ads INTEGER NOT NULL DEFAULT 0, used_ads INTEGER NOT NULL DEFAULT 0)").run();
  const wheelCols = await DB.prepare("PRAGMA table_info(oxide_wheel_ad_progress)").all();
  if (!(wheelCols.results || []).some(c => c.name === "used_ads")) await DB.prepare("ALTER TABLE oxide_wheel_ad_progress ADD COLUMN used_ads INTEGER NOT NULL DEFAULT 0").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_wheel_ad_pending (user_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, consumed_at INTEGER)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_wheel_state (user_id TEXT PRIMARY KEY, free_next_at INTEGER NOT NULL DEFAULT 0, free_used INTEGER NOT NULL DEFAULT 0)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_wheel_migrations (migration_key TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)").run();
  const wheelReset = await DB.prepare("SELECT migration_key FROM oxide_wheel_migrations WHERE migration_key='wheel_reset_all_users_v2'").first();
  if (!wheelReset) {
    await DB.batch([
      DB.prepare("DELETE FROM oxide_wheel_ad_pending"),
      DB.prepare("DELETE FROM oxide_wheel_ad_progress"),
      DB.prepare("DELETE FROM oxide_wheel_state"),
      DB.prepare("INSERT OR IGNORE INTO oxide_wheel_migrations(migration_key,applied_at) VALUES('wheel_reset_all_users_v2',?)").bind(Math.floor(Date.now()/1000))
    ]);
  }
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
  `).run();  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_go_access(user_uuid TEXT PRIMARY KEY,source_code TEXT NOT NULL,granted_at INTEGER NOT NULL)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS platform_paid_unlocks(user_uuid TEXT NOT NULL,offer TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(user_uuid,offer))").run();
}

async function readProgress(DB, userId, now, createIfMissing = true) {
  if (createIfMissing) await DB.prepare(
    "INSERT OR IGNORE INTO reward_ad_cycles(user_id,completed_ads,cycle_started_at) VALUES(?,0,?)"
  ).bind(userId, now).run();
  let cycle = await DB.prepare(
    "SELECT completed_ads,cycle_started_at FROM reward_ad_cycles WHERE user_id=?"
  ).bind(userId).first();
  if (cycle && now - Number(cycle.cycle_started_at || now) >= CYCLE_SECONDS) {
    if (createIfMissing) await DB.prepare(
      "UPDATE reward_ad_cycles SET completed_ads=0,cycle_started_at=? WHERE user_id=?"
    ).bind(now, userId).run();
    cycle = { completed_ads: 0, cycle_started_at: now };
  }
  return Math.min(MAX_ADS, Math.max(0, Number(cycle?.completed_ads || 0)));
}

async function readPlatformProgress(DB, userId, now, createIfMissing = true) {
  if (createIfMissing) await DB.prepare(
    "INSERT OR IGNORE INTO platform_ad_progress(user_id,beta_ads,android_ads,ios_ads,beta_pc_ads,cycle_started_at) VALUES(?,0,0,0,0,?)"
  ).bind(userId, now).run();
  let row = await DB.prepare(
    "SELECT beta_ads,android_ads,ios_ads,beta_pc_ads,cycle_started_at FROM platform_ad_progress WHERE user_id=?"
  ).bind(userId).first();
  if (row && now - Number(row.cycle_started_at || now) >= CYCLE_SECONDS) {
    if (createIfMissing) await DB.prepare(
      "UPDATE platform_ad_progress SET beta_ads=0,android_ads=0,ios_ads=0,beta_pc_ads=0,cycle_started_at=? WHERE user_id=?"
    ).bind(now, userId).run();
    row = { beta_ads: 0, android_ads: 0, ios_ads: 0, cycle_started_at: now };
  }
  return {
    beta: Math.min(MAX_ADS, Math.max(0, Number(row?.beta_ads || 0))),
    android: Math.min(MAX_ADS, Math.max(0, Number(row?.android_ads || 0))),
    ios: Math.min(MAX_ADS, Math.max(0, Number(row?.ios_ads || 0))),
    beta_pc: Math.min(MAX_ADS, Math.max(0, Number(row?.beta_pc_ads || 0)))
  };
}


async function notifyAdminAdWatch(env, DB, userUuid, result, offer, now) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_ADMIN_ID) return;
  try {
    const profile = await DB.prepare(`
      SELECT telegram_user_id, username, first_name, last_name, public_id
      FROM oxide_profiles WHERE user_uuid=? LIMIT 1
    `).bind(userUuid).first();
    const name = [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "بدون اسم";
    const username = profile?.username ? "@" + profile.username : "غير محدد";
    const platformNames = {
      beta: "BETA",
      android: "ANDROID",
      ios: "iOS",
      beta_pc: "PC BETA",
      island: "الجزيرة (Island)",
      wheel: "العجلة 🎟️",
      wheel_free: "التدوير المجاني في العجلة",
      battle_start: "بدء معركة",
      tournament: "إعلان المسابقة",
      frame: "إطار الملف الشخصي",
      battle_return: "إعلان العودة من نتيجة المعركة",
      warrior: "إعلان فتح شخصية"
    };
    const progress = offer === "tournament"
      ? Number(result.completedAds || 0) + " إعلان هذا الأسبوع"
      : (offer === "battle_start" || offer === "wheel_free")
        ? "إعلان واحد مكتمل"
        : result.platformProgress && offer !== "island"
          ? Number(result.platformProgress[offer] || 0) + "/10"
          : Number(result.completedAds || 0) + "/10";
    const time = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Algiers",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false
    }).format(new Date(now * 1000));
    const message = [
      "📺 مشاهدة إعلان مؤكدة — OXIDE HUB",
      "",
      "📱 نوع الإعلان: " + (platformNames[offer] || String(offer).toUpperCase()),
      "👤 الاسم: " + name,
      "🔗 المستخدم: " + username,
      "🆔 Telegram ID: " + String(profile?.telegram_user_id || "غير متوفر"),
      "🪪 OX: " + String(profile?.public_id || userUuid),
      "📊 إعلانات هذا القسم: " + progress,
      offer === "wheel" ? "🎟️ المحاولة: +1 محاولة للعجلة" : offer === "wheel_free" ? "🎡 تم فتح التدوير المجاني بعد مشاهدة الإعلان" : offer === "battle_start" ? "⚔️ تم تأكيد إعلان بدء المعركة" : offer === "tournament" ? "🏆 تقدم المسابقة: +1 إعلان مؤكد" : "💰 المكافأة: +" + Number(result.pointsAwarded || 0) + " نقطة",
      "⭐ الرصيد الحالي: " + Number(result.points || 0),
      "🕒 الوقت: " + time
    ].join("\n");
    const response = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: env.TELEGRAM_ADMIN_ID, text: message, disable_web_page_preview: true })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.ok) console.error("OXIDE ad watch admin notification failed:", data.description || response.status);
  } catch (error) {
    console.error("OXIDE ad watch admin notification failed:", error);
  }
}


function oxideTournamentWeek(nowSeconds){
 const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Algiers",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(nowSeconds*1000));
 const v={};for(const p of parts)if(p.type!=="literal")v[p.type]=p.value;
 const localMidnight=Date.UTC(Number(v.year),Number(v.month)-1,Number(v.day))-3600000;
 const mondayOffset=(new Date(localMidnight+3600000).getUTCDay()+6)%7;
 const start=Math.floor((localMidnight-mondayOffset*86400000)/1000);
 return {key:new Date((start+3600)*1000).toISOString().slice(0,10),start};
}
async function recordTournamentAd(DB,userUuid,now){
 const week=oxideTournamentWeek(now);
 await DB.prepare("INSERT INTO oxide_tournament_ad_events(user_uuid,week_key,created_at) VALUES(?,?,?)").bind(userUuid,week.key,now).run();
}

async function awardVerifiedAd(DB, userUuid, now, offer) {
  await DB.prepare(
    "INSERT OR IGNORE INTO adsgram_reward_state(user_id,last_claim_at) VALUES(?,0)"
  ).bind(userUuid).run();

  const isPlatformOffer = PLATFORM_OFFERS.includes(offer);
  const rewardPoints = isPlatformOffer ? 10 : 20;
  const column = isPlatformOffer ? offer + "_ads" : null;
  if (isPlatformOffer) {
    const progress = await readPlatformProgress(DB, userUuid, now);
    if (progress[offer] >= MAX_ADS) return { success: false, error: "OFFER_COMPLETE" };
  } else {
    const current = await readProgress(DB, userUuid, now);
    if (current >= MAX_ADS) return { success: false, error: "AD_CYCLE_COMPLETE" };
  }

  const reference = crypto.randomUUID();
  const progressUpdate = isPlatformOffer
    ? DB.prepare("UPDATE platform_ad_progress SET " + column + "=" + column + "+1 WHERE user_id=? AND " + column + "<?").bind(userUuid, MAX_ADS)
    : DB.prepare("UPDATE reward_ad_cycles SET completed_ads=completed_ads+1 WHERE user_id=? AND completed_ads<?").bind(userUuid, MAX_ADS);

  const results = await DB.batch([
    DB.prepare(
      "UPDATE adsgram_reward_state SET last_claim_at=? WHERE user_id=? AND last_claim_at<=?"
    ).bind(now, userUuid, now - CLAIM_COOLDOWN_SECONDS),
    DB.prepare(
      "UPDATE " + (isPlatformOffer ? "platform_ad_progress" : "reward_ad_cycles") +
      " SET " + (isPlatformOffer ? column + "=" + column + "+1" : "completed_ads=completed_ads+1") +
      " WHERE user_id=? AND " + (isPlatformOffer ? column : "completed_ads") + "<? AND changes()=1"
    ).bind(userUuid, MAX_ADS),
    DB.prepare(
      "UPDATE users SET points=points+?,updated_at=? WHERE user_uuid=? AND status='active' AND changes()=1"
    ).bind(rewardPoints, now, userUuid),
    DB.prepare(`
      INSERT INTO point_ledger
        (user_uuid,delta,balance_after,reason,reference_type,reference_id,created_at)
      SELECT user_uuid,?,points,'adsgram_ad_reward','adsgram_ad',?,?
      FROM users
      WHERE user_uuid=?
        AND EXISTS(SELECT 1 FROM adsgram_reward_state WHERE user_id=? AND last_claim_at=?)
        AND changes()=1
    `).bind(rewardPoints, reference, now, userUuid, userUuid, now)
  ]);

  if (Number(results?.[0]?.meta?.changes || 0) !== 1) {
    return { success: false, error: "REWARD_COOLDOWN" };
  }
  if (Number(results?.[1]?.meta?.changes || 0) !== 1 ||
      Number(results?.[2]?.meta?.changes || 0) !== 1 ||
      Number(results?.[3]?.meta?.changes || 0) !== 1) {
    return { success: false, error: "REWARD_NOT_APPLIED" };
  }

  await DB.prepare("INSERT INTO adsgram_ad_analytics(user_id,offer,event_type,created_at) VALUES(?,?,?,?)").bind(userUuid,isPlatformOffer?offer:"island","completion",now).run();

  if (isPlatformOffer) {
    await DB.prepare("DELETE FROM adsgram_pending_offer WHERE user_id=?").bind(userUuid).run();
  }

  await DB.prepare(`
    INSERT INTO visitors (user_id, progress, points, cycle_started_at, created_at)
    SELECT user_uuid, 0, points, ?, ?
    FROM users WHERE user_uuid = ?
    ON CONFLICT(user_id) DO UPDATE SET points = excluded.points
  `).bind(now, now, userUuid).run();

  const [balance, completed, platformProgress] = await Promise.all([
    DB.prepare("SELECT points FROM users WHERE user_uuid=?").bind(userUuid).first(),
    isPlatformOffer ? Promise.resolve(null) : DB.prepare("SELECT completed_ads FROM reward_ad_cycles WHERE user_id=?").bind(userUuid).first(),
    isPlatformOffer ? readPlatformProgress(DB, userUuid, now) : Promise.resolve(null)
  ]);
  return {
    success: true,
    pointsAwarded: rewardPoints,
    points: Number(balance?.points || 0),
    completedAds: isPlatformOffer ? platformProgress[offer] : Math.min(MAX_ADS, Number(completed?.completed_ads || 0)),
    offer: isPlatformOffer ? offer : "island",
    platformProgress
  };
}

export async function onRequestGet({ request, env }) {
  try {
    if (!env.DB) return json({ success: false, error: "DATABASE_NOT_CONFIGURED" }, 500);
    await ensureTablesOnce(env.DB);
    const url = new URL(request.url);
    const suppliedSecret = String(url.searchParams.get("key") || "");
    const callbackUserId = String(
      url.searchParams.get("userid") ||
      url.searchParams.get("userId") ||
      url.searchParams.get("user_id") ||
      ""
    );

    if (suppliedSecret || callbackUserId) {
      if (!env.ADSGRAM_REWARD_SECRET ||
          !safeEqual(suppliedSecret, String(env.ADSGRAM_REWARD_SECRET)) ||
          !/^[0-9]{5,20}$/.test(callbackUserId)) {
        return json({ success: false, error: "INVALID_REWARD_CALLBACK" }, 403);
      }
      const identity = await env.DB.prepare(
        "SELECT user_uuid FROM telegram_identities WHERE telegram_user_id=? LIMIT 1"
      ).bind(callbackUserId).first();
      if (!identity?.user_uuid) return json({ success: false, error: "TELEGRAM_USER_NOT_FOUND" }, 404);
      const account = await env.DB.prepare(
        "SELECT status FROM users WHERE user_uuid=? LIMIT 1"
      ).bind(identity.user_uuid).first();
      if (!account || account.status !== "active") return json({ success: false, error: "ACCOUNT_NOT_ACTIVE" }, 403);
      const now = Math.floor(Date.now() / 1000);
      const wheelPending = await env.DB.prepare(
        "SELECT created_at,consumed_at FROM oxide_wheel_ad_pending WHERE user_id=?"
      ).bind(identity.user_uuid).first();
      if (wheelPending && (wheelPending.consumed_at || now - Number(wheelPending.created_at || 0) > 600)) {
        return json({ success: false, error: "WHEEL_AD_ALREADY_USED_OR_EXPIRED" }, 409);
      }
      if (wheelPending && !wheelPending.consumed_at && now - Number(wheelPending.created_at || 0) <= 600) {
        const results = await env.DB.batch([
          env.DB.prepare("UPDATE oxide_wheel_ad_pending SET consumed_at=? WHERE user_id=? AND consumed_at IS NULL AND created_at>=?").bind(now, identity.user_uuid, now - 600),
          env.DB.prepare("INSERT INTO oxide_wheel_ad_progress(user_id,completed_ads) SELECT ?,1 WHERE changes()=1 ON CONFLICT(user_id) DO UPDATE SET completed_ads=MIN(10,completed_ads+1)").bind(identity.user_uuid)
        ]);
        if (Number(results?.[0]?.meta?.changes || 0) !== 1) return json({ success: false, error: "WHEEL_AD_ALREADY_USED" }, 409);
        const wheelCount = await env.DB.prepare("SELECT completed_ads FROM oxide_wheel_ad_progress WHERE user_id=?").bind(identity.user_uuid).first();
        const wheelBalance = await env.DB.prepare("SELECT points FROM users WHERE user_uuid=?").bind(identity.user_uuid).first();
        await notifyAdminAdWatch(env, env.DB, identity.user_uuid, {
          completedAds: Math.min(10, Number(wheelCount?.completed_ads || 0)),
          pointsAwarded: 0,
          points: Number(wheelBalance?.points || 0)
        }, "wheel", now);
        return json({ success: true, offer: "wheel", wheelAds: Math.min(10, Number(wheelCount?.completed_ads || 0)) });
      }
      const pending = await env.DB.prepare(
        "SELECT offer,created_at FROM adsgram_pending_offer WHERE user_id=?"
      ).bind(identity.user_uuid).first();
      if (!pending) return json({success:false,error:"NO_PENDING_REWARD"},409);
      const pendingOffer = String(pending.offer || "");
      if (pendingOffer === "battle_start" || pendingOffer === "wheel_free") {
        if (now - Number(pending.created_at || 0) > 600) return json({success:false,error:"AD_WATCH_EXPIRED"},409);
        const consumed = await env.DB.prepare("DELETE FROM adsgram_pending_offer WHERE user_id=? AND offer=? AND created_at=?")
          .bind(identity.user_uuid,pendingOffer,Number(pending.created_at)).run();
        if (Number(consumed?.meta?.changes || 0) !== 1) return json({success:false,error:"AD_WATCH_ALREADY_CONFIRMED"},409);
        const balance = await env.DB.prepare("SELECT points FROM users WHERE user_uuid=?").bind(identity.user_uuid).first();
        await notifyAdminAdWatch(env,env.DB,identity.user_uuid,{
          completedAds:1,pointsAwarded:0,points:Number(balance?.points || 0)
        },pendingOffer,now);
        return json({success:true,offer:pendingOffer,completed:true});
      }
      if (pendingOffer === "battle_return") {
        if (now - Number(pending.created_at || 0) > 600) return json({success:false,error:"BATTLE_RETURN_AD_EXPIRED"},409);
        const consumed = await env.DB.prepare("DELETE FROM adsgram_pending_offer WHERE user_id=? AND offer='battle_return' AND created_at=?")
          .bind(identity.user_uuid,Number(pending.created_at)).run();
        if (Number(consumed?.meta?.changes || 0) !== 1) return json({success:false,error:"BATTLE_RETURN_AD_ALREADY_USED"},409);
        const balance = await env.DB.prepare("SELECT points FROM users WHERE user_uuid=?").bind(identity.user_uuid).first();
        await notifyAdminAdWatch(env,env.DB,identity.user_uuid,{
          completedAds:1,pointsAwarded:0,points:Number(balance?.points || 0)
        },"battle_return",now);
        return json({success:true,offer:"battle_return",rewarded:false});
      }
      if (pendingOffer === "tournament") {
        if (now - Number(pending.created_at || 0) > 600) return json({success:false,error:"TOURNAMENT_AD_EXPIRED"},409);
        const consumed = await env.DB.prepare("DELETE FROM adsgram_pending_offer WHERE user_id=? AND offer='tournament' AND created_at=?")
          .bind(identity.user_uuid,Number(pending.created_at)).run();
        if (Number(consumed?.meta?.changes || 0) !== 1) return json({success:false,error:"TOURNAMENT_AD_ALREADY_USED"},409);
        await recordTournamentAd(env.DB,identity.user_uuid,now);
        const week = oxideTournamentWeek(now);
        const total = await env.DB.prepare("SELECT COUNT(*) AS total FROM oxide_tournament_ad_events WHERE user_uuid=? AND week_key=?")
          .bind(identity.user_uuid,week.key).first();
        const balance = await env.DB.prepare("SELECT points FROM users WHERE user_uuid=?").bind(identity.user_uuid).first();
        await notifyAdminAdWatch(env,env.DB,identity.user_uuid,{
          completedAds:Number(total?.total || 0),pointsAwarded:0,points:Number(balance?.points || 0)
        },"tournament",now);
        return json({success:true,offer:"tournament",tournamentAds:Number(total?.total || 0),progressAdded:1});
      }
      if (pendingOffer.startsWith("warrior:")) {
        const characterId=pendingOffer.slice(8);
        if(now-Number(pending.created_at||0)>600)return json({success:false,error:"WARRIOR_AD_EXPIRED"},409);
        const character=await env.DB.prepare("SELECT id,ads_required FROM oxide_warrior_characters WHERE id=? AND unlock_method='ads'").bind(characterId).first();
        if(!character)return json({success:false,error:"WARRIOR_NOT_AVAILABLE"},404);
        const already=await env.DB.prepare("SELECT 1 FROM oxide_user_warrior_characters WHERE user_uuid=? AND character_id=?").bind(identity.user_uuid,characterId).first();
        if(already){await env.DB.prepare("DELETE FROM adsgram_pending_offer WHERE user_id=?").bind(identity.user_uuid).run();return json({success:true,alreadyOwned:true});}
        await env.DB.prepare("INSERT OR IGNORE INTO oxide_user_warrior_ad_progress(user_uuid,character_id,completed_ads,updated_at) VALUES(?,?,0,?)").bind(identity.user_uuid,characterId,now).run();
        const results=await env.DB.batch([
          env.DB.prepare("DELETE FROM adsgram_pending_offer WHERE user_id=? AND offer=? AND created_at=?").bind(identity.user_uuid,pendingOffer,Number(pending.created_at)),
          env.DB.prepare("UPDATE oxide_user_warrior_ad_progress SET completed_ads=completed_ads+1,updated_at=? WHERE user_uuid=? AND character_id=? AND completed_ads<? AND changes()=1").bind(now,identity.user_uuid,characterId,Number(character.ads_required)),
          env.DB.prepare("INSERT OR IGNORE INTO oxide_user_warrior_characters(user_uuid,character_id,acquired_at) SELECT ?,?,? WHERE changes()=1 AND (SELECT completed_ads FROM oxide_user_warrior_ad_progress WHERE user_uuid=? AND character_id=?)>=?").bind(identity.user_uuid,characterId,now,identity.user_uuid,characterId,Number(character.ads_required))
        ]);
        if(Number(results?.[0]?.meta?.changes||0)!==1||Number(results?.[1]?.meta?.changes||0)!==1)return json({success:false,error:"WARRIOR_AD_ALREADY_USED"},409);
        const progress=await env.DB.prepare("SELECT completed_ads FROM oxide_user_warrior_ad_progress WHERE user_uuid=? AND character_id=?").bind(identity.user_uuid,characterId).first();
        const warriorBalance=await env.DB.prepare("SELECT points FROM users WHERE user_uuid=?").bind(identity.user_uuid).first();
        await notifyAdminAdWatch(env,env.DB,identity.user_uuid,{
          completedAds:Number(progress?.completed_ads||0),pointsAwarded:0,points:Number(warriorBalance?.points||0)
        },"warrior",now);
        const unlocked=Number(progress?.completed_ads||0)>=Number(character.ads_required);
        if(unlocked){
          const item=await env.DB.prepare("SELECT name FROM oxide_warrior_characters WHERE id=?").bind(characterId).first();
          await notifyAdminAcquisition(env,env.DB,identity.user_uuid,item?.name||characterId,"شخصية","إكمال مشاهدة الإعلانات",now);
        }
        return json({success:true,characterId,completedAds:Number(progress?.completed_ads||0),requiredAds:Number(character.ads_required),unlocked});
      }
      if (pendingOffer.startsWith("frame:")) {
        const frameId = pendingOffer.slice(6);
        if (!pending || now - Number(pending.created_at || 0) > 600) return json({success:false,error:"FRAME_AD_EXPIRED"},409);
        const frame = await env.DB.prepare("SELECT id,ads_required FROM oxide_profile_frames WHERE id=? AND active=1 AND unlock_method='ads'").bind(frameId).first();
        if (!frame) return json({success:false,error:"FRAME_NOT_AVAILABLE"},404);
        const revoked = await env.DB.prepare("SELECT 1 FROM oxide_frame_revocations WHERE user_uuid=? AND frame_id=?").bind(identity.user_uuid,frameId).first();
        if (revoked) { await env.DB.prepare("DELETE FROM adsgram_pending_offer WHERE user_id=?").bind(identity.user_uuid).run(); return json({success:false,error:"FRAME_REVOKED"},403); }
        const owned = await env.DB.prepare("SELECT 1 AS yes FROM oxide_user_frames WHERE user_uuid=? AND frame_id=?").bind(identity.user_uuid,frameId).first();
        if (owned) { await env.DB.prepare("DELETE FROM adsgram_pending_offer WHERE user_id=?").bind(identity.user_uuid).run(); return json({success:true,offer:pendingOffer,alreadyOwned:true}); }
        await env.DB.prepare("INSERT OR IGNORE INTO oxide_user_frame_ad_progress(user_uuid,frame_id,completed_ads,updated_at) VALUES(?,?,0,?)").bind(identity.user_uuid,frameId,now).run();
        const results = await env.DB.batch([
          env.DB.prepare("DELETE FROM adsgram_pending_offer WHERE user_id=? AND offer=? AND created_at=?").bind(identity.user_uuid,pendingOffer,Number(pending.created_at)),
          env.DB.prepare("UPDATE oxide_user_frame_ad_progress SET completed_ads=completed_ads+1,updated_at=? WHERE user_uuid=? AND frame_id=? AND completed_ads<? AND changes()=1").bind(now,identity.user_uuid,frameId,Number(frame.ads_required)),
          env.DB.prepare("INSERT OR IGNORE INTO oxide_user_frames(user_uuid,frame_id,acquired_at) SELECT ?,?,? WHERE changes()=1 AND (SELECT completed_ads FROM oxide_user_frame_ad_progress WHERE user_uuid=? AND frame_id=?)>=?").bind(identity.user_uuid,frameId,now,identity.user_uuid,frameId,Number(frame.ads_required))
        ]);
        if (Number(results?.[0]?.meta?.changes || 0)!==1 || Number(results?.[1]?.meta?.changes || 0)!==1) return json({success:false,error:"FRAME_AD_ALREADY_USED"},409);
        const progress = await env.DB.prepare("SELECT completed_ads FROM oxide_user_frame_ad_progress WHERE user_uuid=? AND frame_id=?").bind(identity.user_uuid,frameId).first();
        const completedAds = Number(progress?.completed_ads || 0);
        await env.DB.prepare("INSERT INTO adsgram_ad_analytics(user_id,offer,event_type,created_at) VALUES(?,?,?,?)").bind(identity.user_uuid,pendingOffer,"completion",now).run();
        const frameBalance = await env.DB.prepare("SELECT points FROM users WHERE user_uuid=?").bind(identity.user_uuid).first();
        await notifyAdminAdWatch(env,env.DB,identity.user_uuid,{
          completedAds,pointsAwarded:0,points:Number(frameBalance?.points || 0)
        },"frame",now);
        return json({success:true,offer:pendingOffer,frameId,completedAds,requiredAds:Number(frame.ads_required),unlocked:completedAds>=Number(frame.ads_required)});
      }
      const offer = PLATFORM_OFFERS.includes(pendingOffer) ? pendingOffer : "island";
      const result = await awardVerifiedAd(env.DB, identity.user_uuid, now, offer);
      if (result.success) await notifyAdminAdWatch(env, env.DB, identity.user_uuid, result, offer, now);
      return json(result, result.success ? 200 : result.error === "REWARD_COOLDOWN" ? 429 : 409);
    }

    if (!env.SESSION_SECRET) return json({ success: false, error: "SERVER_CONFIGURATION_MISSING" }, 500);
    const userId = await getVisitor(request, env);
    if (!userId) return json({ success: false, error: "NO_TELEGRAM_SESSION" }, 401);
    const now = Math.floor(Date.now() / 1000);
    const [completedAds, platformProgress, wheelProgress] = await Promise.all([
      readProgress(env.DB, userId, now, false),
      readPlatformProgress(env.DB, userId, now, false),
      env.DB.prepare("SELECT completed_ads FROM oxide_wheel_ad_progress WHERE user_id=?").bind(userId).first()
    ]);
    const [user,goPass,paidRows] = await Promise.all([
      env.DB.prepare("SELECT points FROM users WHERE user_uuid=?").bind(userId).first(),
      env.DB.prepare("SELECT 1 AS allowed FROM oxide_go_access WHERE user_uuid=?").bind(userId).first(),
      env.DB.prepare("SELECT offer FROM platform_paid_unlocks WHERE user_uuid=?").bind(userId).all()
    ]);
    const paidUnlocks={beta:false,android:false,ios:false,beta_pc:false};for(const row of (paidRows.results||[]))if(PLATFORM_OFFERS.includes(row.offer))paidUnlocks[row.offer]=true;
    return json({ success: true, completedAds, platformProgress, wheelAds: Math.min(10, Number(wheelProgress?.completed_ads || 0)), points: Number(user?.points || 0), goAccess: Boolean(goPass), paidUnlocks });
  } catch (error) {
    console.error("AdsGram reward endpoint failed:", error);
    return json({ success: false, error: "ADSGRAM_REWARD_FAILED" }, 500);
  }
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.DB || !env.SESSION_SECRET) return json({ success: false, error: "SERVER_CONFIGURATION_MISSING" }, 500);
    await ensureTablesOnce(env.DB);
    const userId = await getVisitor(request, env);
    if (!userId) return json({ success: false, error: "NO_TELEGRAM_SESSION" }, 401);
    const body = await request.json().catch(() => ({}));
    const offer = String(body?.offer || "");
    if (offer === "battle_start" || offer === "wheel_free") {
      await env.DB.prepare("DELETE FROM oxide_wheel_ad_pending WHERE user_id=?").bind(userId).run();
      const now = Math.floor(Date.now() / 1000);
      await env.DB.prepare("INSERT INTO adsgram_pending_offer(user_id,offer,created_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET offer=excluded.offer,created_at=excluded.created_at")
        .bind(userId,offer,now).run();
      return json({success:true,offer});
    }
    if (offer === "wheel") {
      await env.DB.prepare("DELETE FROM adsgram_pending_offer WHERE user_id=?").bind(userId).run();
      const now = Math.floor(Date.now() / 1000);
      const progress = await env.DB.prepare("SELECT completed_ads FROM oxide_wheel_ad_progress WHERE user_id=?").bind(userId).first();
      if (Number(progress?.completed_ads || 0) >= 10) return json({ success: false, error: "WHEEL_ADS_MAX" }, 409);
      await env.DB.prepare("INSERT INTO oxide_wheel_ad_pending(user_id,created_at,consumed_at) VALUES(?,?,NULL) ON CONFLICT(user_id) DO UPDATE SET created_at=excluded.created_at,consumed_at=NULL").bind(userId, now).run();
      return json({ success: true, offer: "wheel", wheelAds: Number(progress?.completed_ads || 0) });
    }
    await env.DB.prepare("DELETE FROM oxide_wheel_ad_pending WHERE user_id=?").bind(userId).run();
    const frameMatch = /^frame:([a-f0-9-]{20,40})$/i.exec(offer);
    if (frameMatch) {
      const frameId = frameMatch[1];
      const frame = await env.DB.prepare("SELECT id,unlock_method,ads_required FROM oxide_profile_frames WHERE id=? AND active=1").bind(frameId).first();
      if (!frame || frame.unlock_method !== "ads") return json({success:false,error:"FRAME_NOT_AVAILABLE"},404);
      const revoked = await env.DB.prepare("SELECT 1 FROM oxide_frame_revocations WHERE user_uuid=? AND frame_id=?").bind(userId,frameId).first();
      if (revoked) return json({success:false,error:"FRAME_REVOKED"},403);
      const owned = await env.DB.prepare("SELECT 1 AS yes FROM oxide_user_frames WHERE user_uuid=? AND frame_id=?").bind(userId,frameId).first();
      if (owned) return json({success:false,error:"FRAME_ALREADY_OWNED"},409);
      const progress = await env.DB.prepare("SELECT completed_ads FROM oxide_user_frame_ad_progress WHERE user_uuid=? AND frame_id=?").bind(userId,frameId).first();
      if (Number(progress?.completed_ads||0)>=Number(frame.ads_required)) return json({success:false,error:"FRAME_ADS_COMPLETE"},409);
      const now = Math.floor(Date.now()/1000);
      await env.DB.prepare("INSERT INTO adsgram_pending_offer(user_id,offer,created_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET offer=excluded.offer,created_at=excluded.created_at").bind(userId,offer,now).run();
      return json({success:true,offer,frameId,completedAds:Number(progress?.completed_ads||0),requiredAds:Number(frame.ads_required)});
    }
    if (offer === "battle_return") {
      const now = Math.floor(Date.now() / 1000);
      await env.DB.prepare("INSERT INTO adsgram_pending_offer(user_id,offer,created_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET offer=excluded.offer,created_at=excluded.created_at")
        .bind(userId,"battle_return",now).run();
      return json({success:true,offer:"battle_return"});
    }
    if (offer === "tournament") {
      const now = Math.floor(Date.now() / 1000);
      await env.DB.prepare(
        "INSERT INTO adsgram_pending_offer(user_id,offer,created_at) VALUES(?, 'tournament', ?) ON CONFLICT(user_id) DO UPDATE SET offer='tournament',created_at=excluded.created_at"
      ).bind(userId,now).run();
      return json({success:true,offer:"tournament"});
    }
    if (offer !== "island" && !PLATFORM_OFFERS.includes(offer)) return json({ success: false, error: "INVALID_OFFER" }, 400);
    const now = Math.floor(Date.now() / 1000);
    const progress = offer === "island" ? null : await readPlatformProgress(env.DB, userId, now);
    if (offer !== "island" && progress[offer] >= MAX_ADS) return json({ success: false, error: "OFFER_COMPLETE" }, 409);
    await env.DB.prepare(
      "INSERT INTO adsgram_pending_offer(user_id,offer,created_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET offer=excluded.offer,created_at=excluded.created_at"
    ).bind(userId, offer, now).run();
    return json({ success: true, offer, completedAds: offer === "island" ? await readProgress(env.DB, userId, now) : progress[offer], platformProgress: progress });
  } catch (error) {
    console.error("AdsGram offer start failed:", error);
    return json({ success: false, error: "ADSGRAM_OFFER_START_FAILED" }, 500);
  }
}
