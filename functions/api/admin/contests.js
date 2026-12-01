import { authorizeAdmin, adminAuthResponse } from "../_lib/admin-auth.js";
import { json } from "../_lib/session.js";

const MAX_TITLE = 80;
const LIMIT = 10;

async function ensureTables(DB) {
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_admin_contests (id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,type TEXT NOT NULL CHECK(type IN ('ads','referrals')),starts_at INTEGER NOT NULL,ends_at INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'upcoming',created_at INTEGER NOT NULL,finished_at INTEGER)").run();
  await DB.prepare("CREATE INDEX IF NOT EXISTS idx_oxide_admin_contests_status ON oxide_admin_contests(status,starts_at,ends_at)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_admin_contest_winners (contest_id INTEGER NOT NULL,rank_no INTEGER NOT NULL,user_uuid TEXT NOT NULL,oxide_id TEXT NOT NULL DEFAULT '',username TEXT NOT NULL DEFAULT '',display_name TEXT NOT NULL DEFAULT '',score INTEGER NOT NULL,first_at INTEGER NOT NULL,PRIMARY KEY(contest_id,rank_no),UNIQUE(contest_id,user_uuid))").run();
  await DB.prepare("CREATE INDEX IF NOT EXISTS idx_oxide_admin_contest_winners_contest ON oxide_admin_contest_winners(contest_id,rank_no)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS adsgram_ad_analytics (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT NOT NULL,offer TEXT NOT NULL DEFAULT 'island',event_type TEXT NOT NULL,created_at INTEGER NOT NULL)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_tournament_ad_events (id INTEGER PRIMARY KEY AUTOINCREMENT,user_uuid TEXT NOT NULL,week_key TEXT NOT NULL,created_at INTEGER NOT NULL)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS referrals (id INTEGER PRIMARY KEY AUTOINCREMENT,referrer_id TEXT NOT NULL,referred_id TEXT NOT NULL UNIQUE,points_awarded INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL)").run();
  const columns = await DB.prepare("PRAGMA table_info(referrals)").all();
  const names = new Set((columns.results || []).map(x => x.name));
  for (const [name, definition] of [["referrer_id","TEXT"],["referred_id","TEXT"],["status","TEXT NOT NULL DEFAULT 'pending'"],["risk_score","INTEGER NOT NULL DEFAULT 0"]]) {
    if (!names.has(name)) { await DB.prepare("ALTER TABLE referrals ADD COLUMN " + name + " " + definition).run(); names.add(name); }
  }
  if (names.has("referrer_uuid")) await DB.prepare("UPDATE referrals SET referrer_id=referrer_uuid WHERE referrer_id IS NULL OR referrer_id=''").run();
  if (names.has("referred_uuid")) await DB.prepare("UPDATE referrals SET referred_id=referred_uuid WHERE referred_id IS NULL OR referred_id=''").run();
  await DB.prepare("CREATE INDEX IF NOT EXISTS idx_oxide_contest_referrer ON referrals(referrer_id,status,created_at)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS mission_submissions (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT NOT NULL,mission_id INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',created_at INTEGER NOT NULL,reviewed_at INTEGER)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS telegram_channel_claims (user_id TEXT NOT NULL,mission_id INTEGER NOT NULL,claimed_at INTEGER NOT NULL,PRIMARY KEY(user_id,mission_id))").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS point_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT,user_uuid TEXT NOT NULL,delta INTEGER NOT NULL,balance_after INTEGER NOT NULL,reason TEXT NOT NULL,reference_type TEXT NOT NULL,reference_id TEXT NOT NULL,created_at INTEGER NOT NULL)").run();
}

async function rankContest(DB, contest) {
  const start = Number(contest.starts_at);
  const end = Number(contest.ends_at);
  let result;
  if (contest.type === "ads") {
    result = await DB.prepare(`
      WITH events AS (
        SELECT user_id AS user_uuid,created_at FROM adsgram_ad_analytics
        WHERE event_type='completion' AND created_at>=? AND created_at<?
        UNION ALL
        SELECT user_uuid,created_at FROM oxide_tournament_ad_events
        WHERE created_at>=? AND created_at<?
      ), totals AS (
        SELECT user_uuid,COUNT(*) AS score,MIN(created_at) AS first_at
        FROM events GROUP BY user_uuid
      )
      SELECT t.user_uuid,t.score,t.first_at,
        COALESCE(NULLIF(TRIM(COALESCE(p.first_name,'')||' '||COALESCE(p.last_name,'')),''),NULLIF(p.username,''),u.public_id,'OX User') AS display_name,
        COALESCE(u.public_id,p.public_id,'') AS oxide_id,COALESCE(p.username,'') AS username
      FROM totals t JOIN users u ON u.user_uuid=t.user_uuid AND u.status='active'
      LEFT JOIN oxide_profiles p ON p.user_uuid=t.user_uuid
      ORDER BY t.score DESC,t.first_at ASC,t.user_uuid ASC LIMIT ${LIMIT}
    `).bind(start,end,start,end).all();
  } else {
    result = await DB.prepare(`
      WITH qualified AS (
        SELECT r.referrer_id AS user_uuid,
          MIN(
            COALESCE((SELECT MIN(s.created_at) FROM mission_submissions s WHERE s.user_id=r.referred_id AND s.status='approved'),9223372036854775807),
            COALESCE((SELECT MIN(tc.claimed_at) FROM telegram_channel_claims tc WHERE tc.user_id=r.referred_id),9223372036854775807),
            COALESCE((SELECT MIN(pl.created_at) FROM point_ledger pl WHERE pl.user_uuid=r.referred_id AND pl.reason='mission_approved' AND pl.delta>0),9223372036854775807),
            COALESCE((SELECT MIN(ad.created_at) FROM point_ledger ad WHERE ad.user_uuid=r.referred_id AND ad.reason='adsgram_ad_reward' AND ad.delta>0),9223372036854775807)
          ) AS qualified_at
        FROM referrals r
        WHERE COALESCE(r.risk_score,0)<70
          AND r.referrer_id<>r.referred_id
          AND EXISTS(SELECT 1 FROM users ur WHERE ur.user_uuid=r.referrer_id AND ur.status='active')
          AND EXISTS(SELECT 1 FROM users uu WHERE uu.user_uuid=r.referred_id AND uu.status='active')
          AND EXISTS(SELECT 1 FROM telegram_identities ti WHERE ti.user_uuid=r.referrer_id)
          AND EXISTS(SELECT 1 FROM telegram_identities ti WHERE ti.user_uuid=r.referred_id)
          AND (SELECT telegram_user_id FROM telegram_identities WHERE user_uuid=r.referrer_id LIMIT 1)
              <> (SELECT telegram_user_id FROM telegram_identities WHERE user_uuid=r.referred_id LIMIT 1)
      ), totals AS (
        SELECT user_uuid,COUNT(*) AS score,MIN(qualified_at) AS first_at
        FROM qualified WHERE qualified_at>=? AND qualified_at<? GROUP BY user_uuid
      )
      SELECT t.user_uuid,t.score,t.first_at,
        COALESCE(NULLIF(TRIM(COALESCE(p.first_name,'')||' '||COALESCE(p.last_name,'')),''),NULLIF(p.username,''),u.public_id,'OX User') AS display_name,
        COALESCE(u.public_id,p.public_id,'') AS oxide_id,COALESCE(p.username,'') AS username
      FROM totals t JOIN users u ON u.user_uuid=t.user_uuid AND u.status='active'
      LEFT JOIN oxide_profiles p ON p.user_uuid=t.user_uuid
      ORDER BY t.score DESC,t.first_at ASC,t.user_uuid ASC LIMIT ${LIMIT}
    `).bind(start,end).all();
  }
  return (result.results || []).map((row,index)=>({...row,rank_no:index+1,score:Number(row.score||0),first_at:Number(row.first_at||0)}));
}

async function finishContest(DB, contest, now) {
  const rows = await rankContest(DB,contest);
  if (rows.length) {
    await DB.batch(rows.map(row=>DB.prepare(`
      INSERT OR IGNORE INTO oxide_admin_contest_winners
        (contest_id,rank_no,user_uuid,oxide_id,username,display_name,score,first_at)
      VALUES(?,?,?,?,?,?,?,?)
    `).bind(contest.id,row.rank_no,row.user_uuid,row.oxide_id||"",row.username||"",row.display_name||"",row.score,row.first_at)));
  }
  await DB.prepare("UPDATE oxide_admin_contests SET status='finished',finished_at=COALESCE(finished_at,?) WHERE id=? AND status<>'finished'").bind(now,contest.id).run();
}

async function refreshContestStates(DB, now) {
  await DB.prepare("UPDATE oxide_admin_contests SET status='active' WHERE status='upcoming' AND starts_at<=? AND ends_at>?").bind(now,now).run();
  const expired = await DB.prepare("SELECT * FROM oxide_admin_contests WHERE status<>'finished' AND ends_at<=? ORDER BY id ASC").bind(now).all();
  for (const contest of expired.results || []) await finishContest(DB,contest,now);
}

function formatContest(row, winners=[]) {
  return {
    id:Number(row.id),title:String(row.title),type:String(row.type),
    startsAt:Number(row.starts_at),endsAt:Number(row.ends_at),
    status:String(row.status),createdAt:Number(row.created_at),
    winners
  };
}

export async function onRequestPost({request,env}) {
  try {
    if (!env.DB) return json({success:false,error:"DATABASE_NOT_CONFIGURED"},500);
    const body = await request.json().catch(()=>({}));
    const auth = await authorizeAdmin(String(body.initData||""),env);
    if (!auth.ok) return adminAuthResponse(auth);
    if (!auth.owner) return json({success:false,error:"OWNER_ONLY"},403);
    await ensureTables(env.DB);
    const now = Math.floor(Date.now()/1000);
    await refreshContestStates(env.DB,now);

    const action = String(body.action||"list");
    if (action === "create") {
      const title = String(body.title||"").trim().slice(0,MAX_TITLE);
      const type = String(body.type||"");
      const startsAt = Number(body.startsAt);
      const endsAt = Number(body.endsAt);
      if (!title) return json({success:false,error:"TITLE_REQUIRED"},400);
      if (!["ads","referrals"].includes(type)) return json({success:false,error:"INVALID_CONTEST_TYPE"},400);
      if (!Number.isSafeInteger(startsAt)||!Number.isSafeInteger(endsAt)||startsAt<now-60||endsAt<=startsAt) return json({success:false,error:"INVALID_CONTEST_DATES"},400);
      const created = await env.DB.prepare("INSERT INTO oxide_admin_contests(title,type,starts_at,ends_at,status,created_at) VALUES(?,?,?,?,?,?)").bind(title,type,startsAt,endsAt,startsAt>now?"upcoming":"active",now).run();
      const id = Number(created?.meta?.last_row_id||0);
      const contest = await env.DB.prepare("SELECT * FROM oxide_admin_contests WHERE id=?").bind(id).first();
      return json({success:true,contest:formatContest(contest)});
    }
    if (action === "edit") {
      const id = Number(body.id);
      const contest = await env.DB.prepare("SELECT * FROM oxide_admin_contests WHERE id=?").bind(id).first();
      if (!contest) return json({success:false,error:"CONTEST_NOT_FOUND"},404);
      const title = String(body.title ?? contest.title).trim().slice(0,MAX_TITLE);
      if (!title) return json({success:false,error:"TITLE_REQUIRED"},400);
      if (contest.status === "finished") {
        await env.DB.prepare("UPDATE oxide_admin_contests SET title=? WHERE id=?").bind(title,id).run();
      } else {
        const type = String(body.type ?? contest.type);
        const startsAt = Number(body.startsAt ?? contest.starts_at);
        const endsAt = Number(body.endsAt ?? contest.ends_at);
        if (!["ads","referrals"].includes(type)) return json({success:false,error:"INVALID_CONTEST_TYPE"},400);
        if (!Number.isSafeInteger(startsAt)||!Number.isSafeInteger(endsAt)||endsAt<=startsAt||endsAt<=now) return json({success:false,error:"INVALID_CONTEST_DATES"},400);
        const status = startsAt>now ? "upcoming" : "active";
        await env.DB.prepare("UPDATE oxide_admin_contests SET title=?,type=?,starts_at=?,ends_at=?,status=? WHERE id=? AND status<>'finished'").bind(title,type,startsAt,endsAt,status,id).run();
      }
      const updated = await env.DB.prepare("SELECT * FROM oxide_admin_contests WHERE id=?").bind(id).first();
      return json({success:true,contest:formatContest(updated)});
    }
    if (action === "delete") {
      const id = Number(body.id);
      if (!Number.isSafeInteger(id)||id<1) return json({success:false,error:"INVALID_CONTEST_ID"},400);
      const existing = await env.DB.prepare("SELECT id FROM oxide_admin_contests WHERE id=?").bind(id).first();
      if (!existing) return json({success:false,error:"CONTEST_NOT_FOUND"},404);
      await env.DB.batch([
        env.DB.prepare("DELETE FROM oxide_admin_contest_winners WHERE contest_id=?").bind(id),
        env.DB.prepare("DELETE FROM oxide_admin_contests WHERE id=?").bind(id)
      ]);
      return json({success:true,deletedId:id});
    }
    if (action !== "list") return json({success:false,error:"INVALID_ACTION"},400);

    const rows = await env.DB.prepare("SELECT * FROM oxide_admin_contests ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'upcoming' THEN 1 ELSE 2 END,starts_at DESC,id DESC LIMIT 50").all();
    const contests = [];
    for (const row of rows.results || []) {
      let winners = [];
      if (row.status === "finished") {
        const saved = await env.DB.prepare("SELECT rank_no,oxide_id,username,display_name,score,first_at FROM oxide_admin_contest_winners WHERE contest_id=? ORDER BY rank_no ASC").bind(row.id).all();
        winners = (saved.results||[]).map(x=>({rank:Number(x.rank_no),oxideId:String(x.oxide_id||""),username:String(x.username||""),name:String(x.display_name||""),score:Number(x.score||0),firstAt:Number(x.first_at||0)}));
      } else if (row.status === "active") {
        const live = await rankContest(env.DB,row);
        winners = live.map(x=>({rank:x.rank_no,oxideId:String(x.oxide_id||""),username:String(x.username||""),name:String(x.display_name||""),score:x.score,firstAt:x.first_at}));
      }
      contests.push(formatContest(row,winners));
    }
    return json({success:true,contests,timezone:"Africa/Algiers"});
  } catch(error) {
    console.error("Admin contests failed:",error);
    return json({success:false,error:"ADMIN_CONTESTS_FAILED"},500);
  }
}
