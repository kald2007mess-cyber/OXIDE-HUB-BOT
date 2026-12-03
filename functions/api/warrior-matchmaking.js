import { getVisitor, json } from "./_lib/session.js";

const NOW = () => Math.floor(Date.now() / 1000);
const ONLINE_SECONDS = 45;
const SEARCH_SECONDS = 10;
const OFFLINE_FALLBACK_SECONDS = 11;

async function ensureTables(DB) {
  await DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_warrior_progress (user_uuid TEXT PRIMARY KEY, experience INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)`).run();
  await DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_battle_presence (
    user_uuid TEXT PRIMARY KEY, last_seen_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  )`).run();
  await DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_battle_queue (
    user_uuid TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'waiting',
    joined_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  )`).run();
  await DB.prepare(`CREATE INDEX IF NOT EXISTS idx_oxide_battle_queue_status
    ON oxide_battle_queue(status, joined_at)`).run();
  await DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_battle_matches (
    id TEXT PRIMARY KEY, red_user_uuid TEXT NOT NULL, blue_user_uuid TEXT NOT NULL,
    blue_is_bot INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'ready',
    red_snapshot TEXT NOT NULL, blue_snapshot TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  )`).run();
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
  let stageIndex = 4;
  let stageProgress = 500;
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

async function getWarrior(DB, userUuid) {
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_profile_frames (id TEXT PRIMARY KEY,name TEXT NOT NULL,type TEXT NOT NULL DEFAULT 'normal',unlock_method TEXT NOT NULL DEFAULT 'points',points_price INTEGER NOT NULL DEFAULT 0,ads_required INTEGER NOT NULL DEFAULT 0,image_key TEXT NOT NULL,image_url TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,media_type TEXT NOT NULL DEFAULT 'image/png')").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_frame_settings (user_uuid TEXT PRIMARY KEY,equipped_frame_id TEXT,updated_at INTEGER NOT NULL)").run();
  const frameColumns=await DB.prepare("PRAGMA table_info(oxide_profile_frames)").all();
  if(!(frameColumns.results||[]).some(column=>column.name==="media_type"))await DB.prepare("ALTER TABLE oxide_profile_frames ADD COLUMN media_type TEXT NOT NULL DEFAULT 'image/png'").run();
  const row = await DB.prepare(`
    SELECT u.user_uuid, p.username, p.first_name, p.last_name, p.photo_url,
           COALESCE(c.id, 'default-warrior') AS character_id,
           COALESCE(c.name, 'المحارب الأساسي') AS character_name,
           COALESCE(c.health, 100) AS health,
           COALESCE(c.defense, 100) AS defense,
           COALESCE(c.strength, 100) AS strength,
           COALESCE(c.image_url, '/character.gif') AS image_url,
           COALESCE(xp.experience, 0) AS experience,
           (SELECT f.image_url FROM oxide_user_frame_settings fs JOIN oxide_profile_frames f ON f.id=fs.equipped_frame_id AND f.active=1 WHERE fs.user_uuid=u.user_uuid LIMIT 1) AS profile_frame_url,
           (SELECT f.media_type FROM oxide_user_frame_settings fs JOIN oxide_profile_frames f ON f.id=fs.equipped_frame_id AND f.active=1 WHERE fs.user_uuid=u.user_uuid LIMIT 1) AS profile_frame_media_type
    FROM users u
    LEFT JOIN oxide_profiles p ON p.user_uuid = u.user_uuid
    LEFT JOIN oxide_user_warrior_equipped e ON e.user_uuid = u.user_uuid
    LEFT JOIN oxide_warrior_characters c ON c.id = e.character_id
    LEFT JOIN oxide_warrior_progress xp ON xp.user_uuid = u.user_uuid
    WHERE u.user_uuid = ? AND u.status = 'active'
    LIMIT 1
  `).bind(userUuid).first();
  if (!row) return null;
  return {
    userId: row.user_uuid,
    ...getLevelProgress(row.experience),
    username: row.username || '',
    name: [row.first_name, row.last_name].filter(Boolean).join(' ') || row.username || 'محارب',
    photoUrl: row.photo_url || '',
    characterId: row.character_id,
    characterName: row.character_name,
    health: Math.max(1, Number(row.health) || 100),
    defense: Math.max(0, Number(row.defense) || 0),
    strength: Math.max(0, Number(row.strength) || 0),
    imageUrl: row.image_url || '/character.gif',
    profileFrameUrl: row.profile_frame_url || '',
    profileFrameMediaType: row.profile_frame_media_type || 'image/png'
  };
}

async function makeMatch(DB, redId, blueId, blueIsBot, now) {
  const [red, blue] = await Promise.all([getWarrior(DB, redId), getWarrior(DB, blueId)]);
  if (!red || !blue) return null;
  const id = crypto.randomUUID();
  const insert = await DB.prepare(`
    INSERT OR IGNORE INTO oxide_battle_matches
      (id, red_user_uuid, blue_user_uuid, blue_is_bot, status,
       red_snapshot, blue_snapshot, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'ready', ?, ?, ?, ?)
  `).bind(id, redId, blueId, blueIsBot ? 1 : 0, JSON.stringify(red), JSON.stringify(blue), now, now).run();
  if (Number(insert.meta?.changes || 0) !== 1) return null;
  await DB.batch([
    DB.prepare("UPDATE oxide_battle_queue SET status='matched',updated_at=? WHERE user_uuid=? AND status='waiting'").bind(now, redId),
    DB.prepare("UPDATE oxide_battle_queue SET status='matched',updated_at=? WHERE user_uuid=? AND status='waiting'").bind(now, blueId)
  ]);
  return { id, status: 'ready', you: red, opponent: blue, opponentIsBot: !!blueIsBot, startedAt: now };
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.DB || !env.SESSION_SECRET) return json({ success: false, error: 'SERVER_CONFIGURATION_MISSING' }, 500);
    const userUuid = await getVisitor(request, env);
    if (!userUuid) return json({ success: false, error: 'NO_TELEGRAM_SESSION' }, 401);
    const body = await request.json().catch(() => ({}));
    const action = String(body.action || '');
    const DB = env.DB;
    const now = NOW();
    await ensureTables(DB);

    const active = await DB.prepare("SELECT user_uuid FROM users WHERE user_uuid=? AND status='active' LIMIT 1").bind(userUuid).first();
    if (!active) return json({ success: false, error: 'ACCOUNT_NOT_ACTIVE' }, 403);

    if (action === 'join') {
      const existing = await DB.prepare("SELECT id,status,red_user_uuid,blue_user_uuid,blue_is_bot,red_snapshot,blue_snapshot,created_at FROM oxide_battle_matches WHERE (red_user_uuid=? OR blue_user_uuid=?) AND status IN ('ready','active') ORDER BY created_at DESC LIMIT 1").bind(userUuid,userUuid).first();
      if (existing) return json({ success: true, matched: true, match: { id: existing.id, status: existing.status, you: JSON.parse(existing.red_user_uuid===userUuid?existing.red_snapshot:existing.blue_snapshot), opponent: JSON.parse(existing.red_user_uuid===userUuid?existing.blue_snapshot:existing.red_snapshot), opponentIsBot: existing.blue_user_uuid===userUuid ? false : !!existing.blue_is_bot, startedAt: existing.created_at } });

      await DB.prepare("INSERT INTO oxide_battle_queue(user_uuid,status,joined_at,updated_at) VALUES(?,'waiting',?,?) ON CONFLICT(user_uuid) DO UPDATE SET status='waiting',joined_at=excluded.joined_at,updated_at=excluded.updated_at").bind(userUuid,now,now).run();
      await DB.prepare("INSERT INTO oxide_battle_presence(user_uuid,last_seen_at,updated_at) VALUES(?,?,?) ON CONFLICT(user_uuid) DO UPDATE SET last_seen_at=excluded.last_seen_at,updated_at=excluded.updated_at").bind(userUuid,now,now).run();

      const candidate = await DB.prepare(`
        SELECT q.user_uuid FROM oxide_battle_queue q
        INNER JOIN oxide_battle_presence p ON p.user_uuid=q.user_uuid
        INNER JOIN users u ON u.user_uuid=q.user_uuid AND u.status='active'
        WHERE q.status='waiting' AND q.user_uuid<>? AND q.joined_at<=?
          AND p.last_seen_at>=?
        ORDER BY q.joined_at ASC LIMIT 1
      `).bind(userUuid,now,now-ONLINE_SECONDS).first();
      if (candidate) {
        const match = await makeMatch(DB,userUuid,candidate.user_uuid,false,now);
        if (match) return json({ success:true,matched:true,match });
      }
      return json({ success:true,matched:false,you:await getWarrior(DB,userUuid),waitingSince:now,searchSeconds:SEARCH_SECONDS });
    }

    if (action === 'status') {
      const match = await DB.prepare("SELECT * FROM oxide_battle_matches WHERE (red_user_uuid=? OR blue_user_uuid=?) AND status IN ('ready','active') ORDER BY created_at DESC LIMIT 1").bind(userUuid,userUuid).first();
      if (match) {
        const isRed = match.red_user_uuid === userUuid;
        return json({ success:true,matched:true,match:{id:match.id,status:match.status,you:JSON.parse(isRed?match.red_snapshot:match.blue_snapshot),opponent:JSON.parse(isRed?match.blue_snapshot:match.red_snapshot),opponentIsBot:isRed?!!match.blue_is_bot:false,startedAt:match.created_at} });
      }
      const queue = await DB.prepare("SELECT joined_at,status FROM oxide_battle_queue WHERE user_uuid=?").bind(userUuid).first();
      if (!queue || queue.status !== 'waiting') return json({ success:true,matched:false,searching:false,you:await getWarrior(DB,userUuid) });
      const elapsed = now - Number(queue.joined_at);

      // First stage: keep looking for a real player who is currently online.
      const onlineOpponent = await DB.prepare(`
        SELECT q.user_uuid FROM oxide_battle_queue q
        INNER JOIN oxide_battle_presence p ON p.user_uuid=q.user_uuid
        INNER JOIN users u ON u.user_uuid=q.user_uuid AND u.status='active'
        WHERE q.status='waiting' AND q.user_uuid<>?
          AND q.joined_at<=? AND p.last_seen_at>=?
          AND NOT EXISTS (SELECT 1 FROM oxide_battle_matches m
            WHERE (m.red_user_uuid=q.user_uuid OR m.blue_user_uuid=q.user_uuid)
              AND m.status IN ('ready','active'))
        ORDER BY q.joined_at ASC LIMIT 1
      `).bind(userUuid,now,now-ONLINE_SECONDS).first();

      if (onlineOpponent) {
        const onlineMatch = await makeMatch(DB,userUuid,onlineOpponent.user_uuid,false,now);
        if (onlineMatch) return json({ success:true,matched:true,match:onlineMatch });
      }

      if (elapsed < OFFLINE_FALLBACK_SECONDS) {
        return json({ success:true,matched:false,searching:true,you:await getWarrior(DB,userUuid),secondsRemaining:Math.max(0,OFFLINE_FALLBACK_SECONDS-elapsed),stage:'online' });
      }

      // Second stage: after 11 seconds, select an active account that is currently offline.
      const offlineOpponent = await DB.prepare(`
        SELECT u.user_uuid FROM users u
        WHERE u.status='active' AND u.user_uuid<>?
          AND NOT EXISTS (SELECT 1 FROM oxide_battle_queue q WHERE q.user_uuid=u.user_uuid AND q.status='waiting')
          AND NOT EXISTS (SELECT 1 FROM oxide_battle_presence p WHERE p.user_uuid=u.user_uuid AND p.last_seen_at>=?)
          AND NOT EXISTS (SELECT 1 FROM oxide_battle_matches m
            WHERE (m.red_user_uuid=u.user_uuid OR m.blue_user_uuid=u.user_uuid)
              AND m.status IN ('ready','active'))
        ORDER BY RANDOM() LIMIT 1
      `).bind(userUuid,now-ONLINE_SECONDS).first();
      if (!offlineOpponent) return json({ success:true,matched:false,searching:true,you:await getWarrior(DB,userUuid),botUnavailable:true,stage:'offline' });
      const offlineMatch = await makeMatch(DB,userUuid,offlineOpponent.user_uuid,false,now);
      if (!offlineMatch) return json({ success:true,matched:false,searching:true,you:await getWarrior(DB,userUuid),stage:'offline' });
      return json({ success:true,matched:true,match:offlineMatch });
    }

    if (action === 'cancel') {
      await DB.prepare("UPDATE oxide_battle_queue SET status='cancelled',updated_at=? WHERE user_uuid=? AND status='waiting'").bind(now,userUuid).run();
      return json({ success:true,cancelled:true });
    }

    return json({ success:false,error:'INVALID_ACTION' },400);
  } catch (error) {
    const detail = String(error?.message || error || 'UNKNOWN_ERROR').slice(0, 240);
    console.error('OXIDE matchmaking failed:', detail, error?.stack || '');
    return json({ success:false,error:'MATCHMAKING_FAILED',diagnostic:detail },500);
  }
}
