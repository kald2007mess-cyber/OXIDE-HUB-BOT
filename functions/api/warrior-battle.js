import { getVisitor, json } from "./_lib/session.js";

const nowSec = () => Math.floor(Date.now() / 1000);
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

async function ensureBattleSchema(DB) {
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_warrior_weapons (id TEXT PRIMARY KEY,name TEXT NOT NULL,weapon_type TEXT NOT NULL,damage INTEGER NOT NULL DEFAULT 0,rarity TEXT NOT NULL DEFAULT 'common',unlock_method TEXT NOT NULL DEFAULT 'points',points_price INTEGER NOT NULL DEFAULT 0,ads_required INTEGER NOT NULL DEFAULT 3,hand_rule TEXT NOT NULL,image_key TEXT,image_url TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_warrior_equipped_weapon(user_uuid TEXT PRIMARY KEY,weapon_id TEXT NOT NULL,updated_at INTEGER NOT NULL)").run();
  const columns = [
    ["red_hp", "INTEGER NOT NULL DEFAULT 0"],
    ["blue_hp", "INTEGER NOT NULL DEFAULT 0"],
    ["attacker_user_uuid", "TEXT"],
    ["next_attack_at", "INTEGER"],
    ["turn_no", "INTEGER NOT NULL DEFAULT 0"],
    ["winner_user_uuid", "TEXT"],
    ["started_at", "INTEGER"]
  ];
  for (const [name, definition] of columns) {
    try { await DB.prepare("ALTER TABLE oxide_battle_matches ADD COLUMN " + name + " " + definition).run(); }
    catch (error) {
      if (!String(error?.message || error).toLowerCase().includes("duplicate column")) throw error;
    }
  }
  await DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_battle_events (
    match_id TEXT NOT NULL, turn_no INTEGER NOT NULL, attacker_user_uuid TEXT NOT NULL,
    target_user_uuid TEXT NOT NULL, damage INTEGER NOT NULL, target_hp_after INTEGER NOT NULL,
    is_critical INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
    PRIMARY KEY(match_id, turn_no)
  )`).run();
  await DB.prepare("CREATE INDEX IF NOT EXISTS idx_oxide_battle_events_match ON oxide_battle_events(match_id, turn_no)").run();
  await DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_battle_reward_claims (
    match_id TEXT PRIMARY KEY, winner_user_uuid TEXT NOT NULL,
    coins INTEGER NOT NULL DEFAULT 10, experience INTEGER NOT NULL DEFAULT 20,
    created_at INTEGER NOT NULL
  )`).run();
  await DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_warrior_progress (
    user_uuid TEXT PRIMARY KEY, experience INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`).run();
  await DB.prepare(`CREATE TABLE IF NOT EXISTS point_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_uuid TEXT NOT NULL,
    delta REAL NOT NULL, balance_after REAL NOT NULL, reason TEXT NOT NULL,
    reference_type TEXT NOT NULL, reference_id TEXT NOT NULL, created_at INTEGER NOT NULL
  )`).run();
}

async function grantBattleReward(DB, match, now) {
  if (!match || match.status !== "completed" || !match.winner_user_uuid) return;
  const winnerId = match.winner_user_uuid;
  await DB.batch([
    DB.prepare(`INSERT OR IGNORE INTO oxide_battle_reward_claims
      (match_id,winner_user_uuid,coins,experience,created_at) VALUES(?,?,10,20,?)`)
      .bind(match.id,winnerId,now),
    DB.prepare(`UPDATE users SET points=points+10,updated_at=?
      WHERE user_uuid=? AND status='active' AND changes()=1`).bind(now,winnerId),
    DB.prepare(`INSERT INTO point_ledger
      (user_uuid,delta,balance_after,reason,reference_type,reference_id,created_at)
      SELECT user_uuid,10,points,'warrior_battle_win','warrior_battle',?,?
      FROM users WHERE user_uuid=? AND status='active' AND changes()=1`)
      .bind(match.id,now,winnerId),
    DB.prepare(`INSERT INTO oxide_warrior_progress(user_uuid,experience,updated_at)
      SELECT ?,20,? WHERE changes()=1
      ON CONFLICT(user_uuid) DO UPDATE SET
        experience=oxide_warrior_progress.experience+20,updated_at=excluded.updated_at`)
      .bind(winnerId,now)
  ]);
}

async function notifyCompletedBattle(env, match, now) {
  if (!env.TELEGRAM_BOT_TOKEN || !match || match.status !== "completed" || !match.winner_user_uuid) return;
  const DB=env.DB;
  await DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_battle_notice_dedup (
    match_id TEXT NOT NULL, recipient_key TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY(match_id,recipient_key)
  )`).run();
  const red=JSON.parse(match.red_snapshot||"{}");
  const blue=JSON.parse(match.blue_snapshot||"{}");
  const winnerId=String(match.winner_user_uuid);
  const winner=winnerId===String(match.red_user_uuid)?red:blue;
  const loser=winnerId===String(match.red_user_uuid)?blue:red;
  const winnerName=winner.username?("@"+String(winner.username).replace(/^@/,"")):(winner.name||"الفائز");
  const loserName=loser.username?("@"+String(loser.username).replace(/^@/,"")):(loser.name||"الخصم");
  const ownerId=String(env.OXIDE_OWNER_TELEGRAM_ID||env.TELEGRAM_ADMIN_ID||"");
  const ownerText="⚔️ انتهت معركة في OXIDE HUB\\n\\n🏆 الفائز: "+winnerName+
    "\\n💔 الخاسر: "+loserName+"\\n🪙 مكافأة الفوز: +10 OX Coins"+
    "\\n⭐ الخبرة: +20 EXP\\n🕒 "+new Date(now*1000).toISOString();
  const recipients=[];
  if(ownerId)recipients.push({key:"owner:"+ownerId,chatId:ownerId,text:ownerText});
  const identities=await DB.prepare(
    "SELECT telegram_user_id,user_uuid FROM telegram_identities WHERE user_uuid IN (?,?)"
  ).bind(String(match.red_user_uuid),String(match.blue_user_uuid)).all();
  for(const identity of identities.results||[]){
    const isWinner=String(identity.user_uuid)===winnerId;
    recipients.push({
      key:"user:"+String(identity.user_uuid),chatId:String(identity.telegram_user_id),
      text:isWinner
        ?"🏆 انتصرت في المعركة!\\n\\n🪙 مكافأتك: +10 OXIDE COINS\\n⭐ خبرتك: +20 EXP\\n🚀 افتح OXIDE HUB لمشاهدة النتيجة."
        :"⚔️ انتهت المعركة. حظًا أوفر في المواجهة القادمة!\\n🚀 افتح OXIDE HUB لمشاهدة الإحصائيات."
    });
  }
  for(const recipient of recipients){
    const reserved=await DB.prepare(
      "INSERT OR IGNORE INTO oxide_battle_notice_dedup(match_id,recipient_key,created_at) VALUES(?,?,?)"
    ).bind(String(match.id),recipient.key,now).run();
    if(Number(reserved.meta?.changes||0)!==1)continue;
    try{
      const response=await fetch("https://api.telegram.org/bot"+env.TELEGRAM_BOT_TOKEN+"/sendMessage",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({chat_id:recipient.chatId,text:recipient.text,disable_web_page_preview:true})
      });
      const result=await response.json().catch(()=>({}));
      if(!response.ok||!result.ok)console.error("[OXIDE_BATTLE_NOTICE_FAILED]",recipient.key,result.description||response.status);
    }catch(error){console.error("[OXIDE_BATTLE_NOTICE_FAILED]",recipient.key,error?.message||error);}
  }
}

function getLevelProgress(totalExperience) {
  const experience = Math.max(0, Math.floor(Number(totalExperience) || 0));
  const levelExperience = experience % 1150;
  const stages = [
    { label: "سهل", required: 50 },
    { label: "عادي", required: 100 },
    { label: "متوسطة", required: 200 },
    { label: "صعب", required: 300 },
    { label: "صعب للغاية", required: 500 }
  ];
  let remaining = levelExperience;
  let stageIndex = stages.length - 1;
  let stageProgress = stages[stages.length - 1].required;
  let stageStart = 650;
  for (let i = 0, start = 0; i < stages.length; i++) {
    const end = start + stages[i].required;
    if (levelExperience < end) {
      stageIndex = i;
      stageProgress = levelExperience - start;
      stageStart = start;
      break;
    }
    start = end;
  }
  return {
    level: Math.floor(experience / 1150) + 1,
    experience,
    levelExperience,
    levelRequired: 1150,
    levelProgress: Math.round(levelExperience / 1150 * 100),
    stage: stageIndex + 1,
    stageLabel: stages[stageIndex].label,
    stageProgress,
    stageRequired: stages[stageIndex].required,
    stageStart
  };
}

async function getFighter(DB, userUuid) {
  const row = await DB.prepare(`
    SELECT u.user_uuid, p.username, p.first_name, p.last_name, p.photo_url,
      COALESCE(c.id,'default-warrior') AS character_id,
      COALESCE(c.name,'المحارب الأساسي') AS character_name,
      COALESCE(c.health,100) AS health, COALESCE(c.defense,100) AS defense,
      COALESCE(c.strength,100) AS strength, COALESCE(c.image_url,'/character.gif') AS image_url,
      COALESCE(w.name,'بدون سلاح') AS weapon_name, COALESCE(w.damage,0) AS weapon_damage,
      COALESCE(xp.experience,0) AS experience
    FROM users u
    LEFT JOIN oxide_profiles p ON p.user_uuid=u.user_uuid
    LEFT JOIN oxide_user_warrior_equipped e ON e.user_uuid=u.user_uuid
    LEFT JOIN oxide_warrior_characters c ON c.id=e.character_id
    LEFT JOIN oxide_user_warrior_equipped_weapon ew ON ew.user_uuid=u.user_uuid
    LEFT JOIN oxide_warrior_weapons w ON w.id=ew.weapon_id
    LEFT JOIN oxide_warrior_progress xp ON xp.user_uuid=u.user_uuid
    WHERE u.user_uuid=? AND u.status='active' LIMIT 1
  `).bind(userUuid).first();
  if (!row) return null;
  const strength = Math.max(0, Number(row.strength) || 0);
  const levelProgress = getLevelProgress(row.experience);
  return {
    userId: row.user_uuid,
    ...levelProgress,
    username: row.username || "",
    name: [row.first_name, row.last_name].filter(Boolean).join(" ") || row.username || "محارب",
    photoUrl: row.photo_url || "",
    characterId: row.character_id,
    characterName: row.character_name,
    health: Math.max(1, Number(row.health) || 100),
    defense: Math.max(0, Number(row.defense) || 0),
    strength,
    weaponName: row.weapon_name || "بدون سلاح",
    weaponDamage: Math.max(0, Number(row.weapon_damage) || 0),
    // Keep character base stats independent from equipment bonuses.
    baseStats: {
      health: Math.max(1, Number(row.health) || 100),
      defense: Math.max(0, Number(row.defense) || 0),
      strength
    },
    weaponBonus: {
      name: row.weapon_name || "بدون سلاح",
      damage: Math.max(0, Number(row.weapon_damage) || 0)
    },
    criticalChance: clamp(5 + strength / 25, 5, 25),
    imageUrl: row.image_url || "/character.gif"
  };
}

function rollDamage(attacker, defender) {
  const critical = Math.random() * 100 < attacker.criticalChance;
  const baseStrength = Number(attacker.baseStats?.strength ?? attacker.strength) || 0;
  const weaponDamage = Number(attacker.weaponBonus?.damage ?? attacker.weaponDamage) || 0;
  const defenderDefense = Number(defender.baseStats?.defense ?? defender.defense) || 0;
  const raw = baseStrength + weaponDamage;
  const mitigation = 100 / (100 + defenderDefense);
  const variance = 0.88 + Math.random() * 0.24;
  // Global balance: halve every strike, including critical hits, after defense and variance.
  const amount = Math.max(1, Math.round(raw * mitigation * variance * (critical ? 1.65 : 1) / 2));
  return { amount, critical };
}

async function readSnapshot(DB, match, viewerId, now) {
  const isRed = match.red_user_uuid === viewerId;
  const red = JSON.parse(match.red_snapshot);
  const blue = JSON.parse(match.blue_snapshot);
  const events = await DB.prepare(`
    SELECT turn_no AS turnNo, attacker_user_uuid AS attackerUserId,
      target_user_uuid AS targetUserId, damage, target_hp_after AS targetHpAfter,
      is_critical AS critical, created_at AS createdAt
    FROM oxide_battle_events WHERE match_id=? ORDER BY turn_no DESC LIMIT 40
  `).bind(match.id).all();
  const reward = match.status === "completed"
    ? await DB.prepare("SELECT coins,experience FROM oxide_battle_reward_claims WHERE match_id=? AND winner_user_uuid=? LIMIT 1").bind(match.id,match.winner_user_uuid || "").first()
    : null;
  const redHp = Math.max(0, Number(match.red_hp == null ? red.health : match.red_hp));
  const blueHp = Math.max(0, Number(match.blue_hp == null ? blue.health : match.blue_hp));
  const headToHead = await DB.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN winner_user_uuid=? THEN 1 ELSE 0 END),0) AS you_wins,
      COALESCE(SUM(CASE WHEN winner_user_uuid=? THEN 1 ELSE 0 END),0) AS opponent_wins
    FROM oxide_battle_matches
    WHERE status='completed'
      AND ((red_user_uuid=? AND blue_user_uuid=?) OR (red_user_uuid=? AND blue_user_uuid=?))
  `).bind(viewerId, isRed ? match.blue_user_uuid : match.red_user_uuid,
    match.red_user_uuid, match.blue_user_uuid, match.blue_user_uuid, match.red_user_uuid).first();
  return {
    success: true,
    match: {
      headToHead: {
        youWins: Number(headToHead?.you_wins || 0),
        opponentWins: Number(headToHead?.opponent_wins || 0)
      },
      id: match.id, status: match.status, team: isRed ? "red" : "blue",
      you: isRed ? red : blue, opponent: isRed ? blue : red,
      red: { ...red, hp: redHp }, blue: { ...blue, hp: blueHp },
      nextAttackAt: Number(match.next_attack_at || 0),
      secondsToNextAttack: match.status === "active" ? Math.max(0, Number(match.next_attack_at || now) - now) : 0,
      attackerUserId: match.attacker_user_uuid || "",
      turnNo: Number(match.turn_no || 0),
      winnerUserId: match.winner_user_uuid || "",
      startedAt: Number(match.started_at || match.created_at || now),
      endedAt: Number(match.updated_at || now),
      reward: reward ? { coins:Number(reward.coins||10), experience:Number(reward.experience||20), granted:true } : null,
      isWinner: !!match.winner_user_uuid && match.winner_user_uuid === viewerId,
      events: (events.results || []).reverse()
    }
  };
}

async function advanceOneTurn(DB, match, now) {
  if (match.status !== "active" || !match.next_attack_at || Number(match.next_attack_at) > now) return match;
  const red = JSON.parse(match.red_snapshot);
  const blue = JSON.parse(match.blue_snapshot);
  const attackerId = match.attacker_user_uuid;
  const attacker = attackerId === match.red_user_uuid ? red : blue;
  const defender = attackerId === match.red_user_uuid ? blue : red;
  const defenderId = attackerId === match.red_user_uuid ? match.blue_user_uuid : match.red_user_uuid;
  const isRedTarget = defenderId === match.red_user_uuid;
  const oldHp = isRedTarget ? Number(match.red_hp) : Number(match.blue_hp);
  const { amount, critical } = rollDamage(attacker, defender);
  const hpAfter = Math.max(0, oldHp - amount);
  const winner = hpAfter <= 0 ? attackerId : null;
  const nextAttacker = attackerId === match.red_user_uuid ? match.blue_user_uuid : match.red_user_uuid;
  const turn = Number(match.turn_no || 0) + 1;
  const newRedHp = isRedTarget ? hpAfter : Number(match.red_hp);
  const newBlueHp = isRedTarget ? Number(match.blue_hp) : hpAfter;

  await DB.batch([
    DB.prepare(`UPDATE oxide_battle_matches SET red_hp=?,blue_hp=?,attacker_user_uuid=?,
      next_attack_at=?,turn_no=?,winner_user_uuid=?,status=?,updated_at=?
      WHERE id=? AND status='active' AND turn_no=? AND next_attack_at<=?`)
      .bind(newRedHp, newBlueHp, nextAttacker, winner ? null : now + 5, turn, winner, winner ? "completed" : "active", now, match.id, Number(match.turn_no || 0), now),
    DB.prepare(`INSERT OR IGNORE INTO oxide_battle_events
      (match_id,turn_no,attacker_user_uuid,target_user_uuid,damage,target_hp_after,is_critical,created_at)
      SELECT ?,?,?,?,?,?,?,? WHERE changes()=1`)
      .bind(match.id, turn, attackerId, defenderId, amount, hpAfter, critical ? 1 : 0, now)
  ]);
  return await DB.prepare("SELECT * FROM oxide_battle_matches WHERE id=?").bind(match.id).first();
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.DB || !env.SESSION_SECRET) return json({ success: false, error: "SERVER_CONFIGURATION_MISSING" }, 500);
    const viewerId = await getVisitor(request, env);
    if (!viewerId) return json({ success: false, error: "NO_TELEGRAM_SESSION" }, 401);
    const body = await request.json().catch(() => ({}));
    const matchId = String(body.matchId || "").trim();
    if (!matchId || matchId.length > 80) return json({ success: false, error: "INVALID_MATCH_ID" }, 400);
    const DB = env.DB;
    await ensureBattleSchema(DB);
    const now = nowSec();
    let match = await DB.prepare(`
      SELECT * FROM oxide_battle_matches
      WHERE id=? AND (red_user_uuid=? OR blue_user_uuid=?) LIMIT 1
    `).bind(matchId, viewerId, viewerId).first();
    if (!match) return json({ success: false, error: "MATCH_NOT_FOUND" }, 404);

    if (match.status === "ready") {
      const [red, blue] = await Promise.all([
        getFighter(DB, match.red_user_uuid), getFighter(DB, match.blue_user_uuid)
      ]);
      if (!red || !blue) return json({ success: false, error: "FIGHTER_NOT_FOUND" }, 409);
      const firstAttacker = crypto.getRandomValues(new Uint32Array(1))[0] % 2
        ? match.red_user_uuid : match.blue_user_uuid;
      await DB.prepare(`UPDATE oxide_battle_matches SET
        red_snapshot=?,blue_snapshot=?,red_hp=?,blue_hp=?,attacker_user_uuid=?,
        next_attack_at=?,turn_no=0,status='active',started_at=?,updated_at=?
        WHERE id=? AND status='ready'`)
        .bind(JSON.stringify(red), JSON.stringify(blue), red.health, blue.health,
          firstAttacker, now + 5, now, now, match.id).run();
      match = await DB.prepare("SELECT * FROM oxide_battle_matches WHERE id=?").bind(match.id).first();
    }

    if (match.status === "active" && Number(match.next_attack_at || 0) <= now) {
      // One server-authoritative strike per poll; delayed clients never trigger a burst of catch-up hits.
      match = await advanceOneTurn(DB, match, now);
    }
    if (match.status === "completed") {
      await grantBattleReward(DB, match, now);
      await notifyCompletedBattle(env, match, now);
    }
    return json(await readSnapshot(DB, match, viewerId, now));
  } catch (error) {
    console.error("OXIDE battle engine failed:", error);
    return json({ success: false, error: "BATTLE_ENGINE_FAILED" }, 500);
  }
}
