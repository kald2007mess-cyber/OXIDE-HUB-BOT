import { getVisitor, json } from "./_lib/session.js";

const NOTIFICATION_SCHEMA_READY = new WeakMap();

async function ensureTable(DB) {
  let setup = NOTIFICATION_SCHEMA_READY.get(DB);
  if (!setup) {
    setup = (async () => {
    await DB.prepare(`
      CREATE TABLE IF NOT EXISTS oxide_notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        reward_points INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        read_at INTEGER,
        claimed_at INTEGER,
        claim_token TEXT
      )
    `).run();
    await DB.prepare(`CREATE INDEX IF NOT EXISTS idx_oxide_notifications_user ON oxide_notifications(user_id, created_at DESC)`).run();
    await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_frame_revocations (user_uuid TEXT NOT NULL,frame_id TEXT NOT NULL,revoked_at INTEGER NOT NULL,PRIMARY KEY(user_uuid,frame_id))").run();
    try { await DB.prepare("ALTER TABLE oxide_notifications ADD COLUMN frame_id TEXT").run(); } catch (error) { if (!/duplicate column/i.test(String(error?.message || ""))) throw error; }
    await DB.prepare(`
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
    await DB.prepare(`
      CREATE INDEX IF NOT EXISTS idx_point_ledger_user
      ON point_ledger(user_uuid, created_at DESC, id DESC)
    `).run();
    })();
    NOTIFICATION_SCHEMA_READY.set(DB, setup);
  }
  try { await setup; } catch (error) {
    NOTIFICATION_SCHEMA_READY.delete(DB);
    throw error;
  }
}

export async function onRequestGet({ request, env }) {
  try {
    if (!env.DB || !env.SESSION_SECRET) return json({ success:false, error:"SERVER_CONFIGURATION_MISSING" },500);
    const userId = await getVisitor(request, env);
    if (!userId) return json({ success:false, error:"NO_VISITOR_SESSION" },401);
    await ensureTable(env.DB);
    const rows = await env.DB.prepare(`
      SELECT n.id, n.type, n.title, n.body, n.reward_points, n.created_at, n.read_at, n.claimed_at, n.frame_id,
             f.name AS frame_name, f.image_url AS frame_image_url, f.media_type AS frame_media_type
      FROM oxide_notifications n
      LEFT JOIN oxide_profile_frames f ON f.id = n.frame_id
      WHERE n.user_id = ?
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT 50
    `).bind(userId).all();
    return json({ success:true, notifications:rows.results || [] });
  } catch (error) {
    return json({ success:false, error:"NOTIFICATIONS_LOAD_FAILED" },500);
  }
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.DB || !env.SESSION_SECRET) return json({ success:false, error:"SERVER_CONFIGURATION_MISSING" },500);
    const userId = await getVisitor(request, env);
    if (!userId) return json({ success:false, error:"NO_VISITOR_SESSION" },401);
    await ensureTable(env.DB);
    const body = await request.json();
    if (body.action === "delete_read") {
      const result = await env.DB.prepare(`
        DELETE FROM oxide_notifications
        WHERE user_id = ? AND read_at IS NOT NULL
      `).bind(userId).run();
      return json({ success:true, deleted:Number(result.meta?.changes || 0) });
    }
    if (body.action === "read_all") {
      await env.DB.prepare(`
        UPDATE oxide_notifications SET read_at = COALESCE(read_at, ?)
        WHERE user_id = ? AND read_at IS NULL
      `).bind(Math.floor(Date.now()/1000), userId).run();
      return json({ success:true });
    }
    const id = Number(body.id);
    if (!Number.isSafeInteger(id) || id < 1) return json({ success:false, error:"INVALID_NOTIFICATION" },400);
    if (body.action === "read") {
      await env.DB.prepare(`
        UPDATE oxide_notifications SET read_at = COALESCE(read_at, ?)
        WHERE id = ? AND user_id = ?
      `).bind(Math.floor(Date.now()/1000), id, userId).run();
      return json({ success:true });
    }

    if (body.action !== "claim") return json({ success:false, error:"INVALID_ACTION" },400);
    if (body.action === "claim") {
      const id = Number(body.id);
      if (!Number.isSafeInteger(id) || id < 1) return json({ success:false, error:"INVALID_NOTIFICATION" },400);
      const gift = await env.DB.prepare("SELECT n.frame_id FROM oxide_notifications n WHERE n.id=? AND n.user_id=? AND n.type='frame_gift' AND n.claimed_at IS NULL AND NOT EXISTS(SELECT 1 FROM oxide_frame_revocations r WHERE r.user_uuid=n.user_id AND r.frame_id=n.frame_id AND r.revoked_at>=n.created_at*1000)").bind(id,userId).first();
      if (gift) {
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_frames (user_uuid TEXT NOT NULL,frame_id TEXT NOT NULL,acquired_at INTEGER NOT NULL,PRIMARY KEY(user_uuid,frame_id))").run();
        const token = crypto.randomUUID(), now = Math.floor(Date.now()/1000);
        const result = await env.DB.batch([
          env.DB.prepare("UPDATE oxide_notifications SET claimed_at=?,read_at=COALESCE(read_at,?),claim_token=? WHERE id=? AND user_id=? AND type='frame_gift' AND claimed_at IS NULL AND frame_id=?").bind(now,now,token,id,userId,gift.frame_id),
          env.DB.prepare("INSERT OR IGNORE INTO oxide_user_frames(user_uuid,frame_id,acquired_at) SELECT user_id,frame_id,? FROM oxide_notifications WHERE id=? AND user_id=? AND claim_token=? AND type='frame_gift'").bind(now,id,userId,token),
          env.DB.prepare("DELETE FROM oxide_frame_revocations WHERE user_uuid=? AND frame_id=? AND EXISTS(SELECT 1 FROM oxide_notifications WHERE id=? AND user_id=? AND claim_token=? AND type='frame_gift' AND claimed_at IS NOT NULL)").bind(userId,gift.frame_id,id,userId,token)
        ]);
        if(Number(result?.[0]?.meta?.changes||0)!==1)return json({success:false,error:"ALREADY_CLAIMED_OR_NOT_FOUND"},409);
        return json({success:true,frameAwarded:true});
      }
    }
    const token = crypto.randomUUID();
    const now = Math.floor(Date.now()/1000);
    const result = await env.DB.batch([
      env.DB.prepare(`
        UPDATE oxide_notifications
        SET claimed_at = ?, read_at = COALESCE(read_at, ?), claim_token = ?
        WHERE id = ? AND user_id = ? AND type IN ('reward','redeem_code')
          AND reward_points > 0 AND claimed_at IS NULL
      `).bind(now, now, token, id, userId),
      env.DB.prepare(`
        UPDATE users SET points = points + (
          SELECT reward_points FROM oxide_notifications
          WHERE id = ? AND user_id = ? AND claim_token = ?
        ), updated_at = ?
        WHERE user_uuid = ? AND EXISTS (
          SELECT 1 FROM oxide_notifications
          WHERE id = ? AND user_id = ? AND claim_token = ?
        )
      `).bind(id,userId,token,now,userId,id,userId,token),
      env.DB.prepare(`
        UPDATE visitors SET points = (
          SELECT points FROM users WHERE user_uuid = visitors.user_id
        )
        WHERE user_id = ? AND EXISTS (
          SELECT 1 FROM oxide_notifications
          WHERE id = ? AND user_id = ? AND claim_token = ?
        )
      `).bind(userId,id,userId,token),
      env.DB.prepare(`
        INSERT INTO point_ledger
          (user_uuid,delta,balance_after,reason,reference_type,reference_id,created_at)
        SELECT u.user_uuid,n.reward_points,u.points,CASE WHEN n.type='redeem_code' THEN 'Redeem code reward' ELSE 'notification_reward' END,CASE WHEN n.type='redeem_code' THEN 'redeem_code' ELSE 'notification' END,CAST(n.id AS TEXT),?
        FROM users u JOIN oxide_notifications n ON n.user_id = u.user_uuid
        WHERE u.user_uuid = ? AND n.id = ? AND n.claim_token = ?
      `).bind(now,userId,id,token)
    ]);
    const claimed = Number(result[0]?.meta?.changes || 0);
    const credited = Number(result[1]?.meta?.changes || 0);
    if (claimed !== 1 || credited !== 1) return json({ success:false, error:"ALREADY_CLAIMED_OR_NOT_FOUND" },409);
    const user = await env.DB.prepare("SELECT points FROM visitors WHERE user_id = ?").bind(userId).first();
    const notice = await env.DB.prepare("SELECT reward_points FROM oxide_notifications WHERE id = ? AND user_id = ?").bind(id,userId).first();
    return json({ success:true, pointsAwarded:Number(notice?.reward_points || 0), balance:Number(user?.points || 0) });
  } catch (error) {
    return json({ success:false, error:"NOTIFICATION_ACTION_FAILED" },500);
  }
}
