import { getVisitor, json } from "./_lib/session.js";

const EVENT_SECONDS = 7 * 24 * 60 * 60;
const PRIZES = [
  { rank: 1, code: "rose", label: "🌹" },
  { rank: 2, code: "teddy", label: "🧸" },
  { rank: 3, code: "heart", label: "💝" },
  { rank: 4, code: "coins_200", label: "200" },
  { rank: 5, code: "coins_200", label: "200" },
  { rank: 6, code: "coins_200", label: "200" },
  { rank: 7, code: "coins_100", label: "100" },
  { rank: 8, code: "coins_100", label: "100" },
  { rank: 9, code: "coins_100", label: "100" }
];

async function ensureTables(DB) {
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS oxide_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_number INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      starts_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL
    )
  `).run();
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS oxide_event_awards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL,
      user_uuid TEXT NOT NULL,
      rank INTEGER NOT NULL,
      prize_code TEXT NOT NULL,
      prize_value INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      UNIQUE(event_id, rank)
    )
  `).run();
  await DB.prepare("CREATE INDEX IF NOT EXISTS idx_oxide_event_awards_user ON oxide_event_awards(user_uuid,created_at DESC)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_event_settings(id INTEGER PRIMARY KEY CHECK(id=1),start_delay_hours INTEGER NOT NULL DEFAULT 2,duration_hours INTEGER NOT NULL DEFAULT 24,event_type TEXT NOT NULL DEFAULT 'ads',enabled INTEGER NOT NULL DEFAULT 0,soon_locked INTEGER NOT NULL DEFAULT 1,prize_1 TEXT NOT NULL DEFAULT '🌹',prize_2 TEXT NOT NULL DEFAULT '🧸',prize_3 TEXT NOT NULL DEFAULT '💝',prize_4_6 TEXT NOT NULL DEFAULT '200 OX',prize_7_9 TEXT NOT NULL DEFAULT '100 OX',updated_at INTEGER NOT NULL)").run();
  await DB.prepare("INSERT OR IGNORE INTO oxide_event_settings(id,start_delay_hours,duration_hours,event_type,enabled,soon_locked,prize_1,prize_2,prize_3,prize_4_6,prize_7_9,updated_at) VALUES(1,2,24,'ads',0,1,'🌹','🧸','💝','200 OX','100 OX',?)").bind(Math.floor(Date.now()/1000)).run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_event_history(id INTEGER PRIMARY KEY AUTOINCREMENT,event_id INTEGER NOT NULL UNIQUE,event_number INTEGER NOT NULL,event_type TEXT NOT NULL,starts_at INTEGER NOT NULL,ends_at INTEGER NOT NULL,results_json TEXT NOT NULL,created_at INTEGER NOT NULL)").run();
  await DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_oxide_events_number ON oxide_events(event_number)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS adsgram_ad_analytics (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT NOT NULL,offer TEXT NOT NULL DEFAULT 'island',event_type TEXT NOT NULL,created_at INTEGER NOT NULL)").run();
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS referrals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      referrer_id TEXT NOT NULL,
      referred_id TEXT NOT NULL UNIQUE,
      points_awarded INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      risk_score INTEGER NOT NULL DEFAULT 0
    )
  `).run();
  const referralColumns = await DB.prepare("PRAGMA table_info(referrals)").all();
  const referralNames = new Set((referralColumns.results || []).map(column => column.name));
  if (!referralNames.has("status")) await DB.prepare("ALTER TABLE referrals ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'").run();
  if (!referralNames.has("risk_score")) await DB.prepare("ALTER TABLE referrals ADD COLUMN risk_score INTEGER NOT NULL DEFAULT 0").run();
}

async function getRankings(DB, event) {
  const from = Number(event.starts_at), to = Number(event.ends_at);
  let result;
  if (event.event_type === "ads") {
    result = await DB.prepare(`
      SELECT u.user_uuid, u.public_id,
             COALESCE(p.username,'') AS username,
             COALESCE(p.first_name,'') AS first_name,
             COALESCE(p.telegram_user_id,'') AS telegram_user_id,
             COALESCE(p.photo_url,'') AS photo_url,
             COUNT(a.id) AS score
      FROM adsgram_ad_analytics a
      JOIN users u ON u.user_uuid = a.user_id AND u.status='active'
      LEFT JOIN oxide_profiles p ON p.user_uuid=u.user_uuid
      WHERE a.event_type='completion'
        AND a.offer IN ('island','beta','android','ios','beta_pc','event')
        AND a.created_at>=? AND a.created_at<?
      GROUP BY u.user_uuid,u.public_id,p.username,p.first_name,p.telegram_user_id,p.photo_url
      ORDER BY score DESC,u.public_id ASC
      LIMIT 100
    `).bind(from,to).all();
  } else {
    result = await DB.prepare(`
      SELECT u.user_uuid, u.public_id,
             COALESCE(p.username,'') AS username,
             COALESCE(p.first_name,'') AS first_name,
             COALESCE(p.telegram_user_id,'') AS telegram_user_id,
             COALESCE(p.photo_url,'') AS photo_url,
             COUNT(r.id) AS score
      FROM referrals r
      JOIN users u ON u.user_uuid=r.referrer_id AND u.status='active'
      LEFT JOIN oxide_profiles p ON p.user_uuid=u.user_uuid
      WHERE r.status='rewarded' AND COALESCE(r.risk_score,0)<70
        AND r.created_at>=? AND r.created_at<?
      GROUP BY u.user_uuid,u.public_id,p.username,p.first_name,p.telegram_user_id,p.photo_url
      ORDER BY score DESC,u.public_id ASC
      LIMIT 100
    `).bind(from,to).all();
  }
  return (result.results || []).map((row,index)=>({
    rank:index+1,
    publicId:String(row.public_id || "OXIDE"),
    username:String(row.username || ""),
    firstName:String(row.first_name || ""),
    telegramId:String(row.telegram_user_id || ""),
    photoUrl:String(row.photo_url || ""),
    score:Number(row.score || 0),
    userUuid:String(row.user_uuid)
  }));
}

async function awardWinners(DB,event,rankings,now,settings={}) {
  const labels=[settings.prize_1||"🌹",settings.prize_2||"🧸",settings.prize_3||"💝",settings.prize_4_6||"200 OX",settings.prize_4_6||"200 OX",settings.prize_4_6||"200 OX",settings.prize_7_9||"100 OX",settings.prize_7_9||"100 OX",settings.prize_7_9||"100 OX"];
  for (const prize of PRIZES) {
    const winner=rankings.find(row=>row.rank===prize.rank);
    if (!winner) continue;
    const label=String(labels[prize.rank-1]||prize.label);
    const match=label.replace(/,/g,"").match(/(\d+(?:\.\d+)?)/);
    const value=match&&(/\bOX\b|🪙|coin/i.test(label))?Math.max(0,Math.floor(Number(match[1]))):0;
    const inserted=await DB.prepare(`
      INSERT OR IGNORE INTO oxide_event_awards
        (event_id,user_uuid,rank,prize_code,prize_value,created_at)
      VALUES(?,?,?,?,?,?)
    `).bind(Number(event.id),winner.userUuid,prize.rank,label,value,now).run();
    if (value>0 && Number(inserted.meta?.changes || 0)===1) {
      const balance=await DB.prepare(`
        UPDATE users SET points=points+?,updated_at=?
        WHERE user_uuid=? AND status='active'
        RETURNING points
      `).bind(value,now,winner.userUuid).first();
      if (balance) {
        await DB.prepare("UPDATE visitors SET points=? WHERE user_id=?").bind(Number(balance.points),winner.userUuid).run().catch(()=>{});
        await DB.prepare(`
          INSERT INTO point_ledger
            (user_uuid,delta,balance_after,reason,reference_type,reference_id,created_at)
          VALUES(?,?,?,'oxide_event_prize','oxide_event',?,?)
        `).bind(winner.userUuid,value,Number(balance.points),String(event.id)+":"+prize.rank,now).run();
      }
    }
  }
}

async function getOrCreateEvent(DB,now,env){
  const settings=await DB.prepare("SELECT * FROM oxide_event_settings WHERE id=1").first();
  let event=await DB.prepare("SELECT * FROM oxide_events ORDER BY id DESC LIMIT 1").first();
  if(!event){
    const starts=now+Number(settings?.start_delay_hours||2)*3600;
    const ends=starts+Number(settings?.duration_hours||24)*3600;
    await DB.prepare("INSERT INTO oxide_events(event_number,event_type,starts_at,ends_at,status,created_at) VALUES(1,?,?,?,?,?)")
      .bind(String(settings?.event_type||"ads"),starts,ends,Number(settings?.enabled)===1?"active":"paused",now).run();
    event=await DB.prepare("SELECT * FROM oxide_events ORDER BY id DESC LIMIT 1").first();
  }
  if(event&&Number(event.ends_at)<=now&&event.status==="active"){
    const rankings=await getRankings(DB,event);
    await awardWinners(DB,event,rankings,now,settings||{});
    const winners=rankings.slice(0,10).map(row=>({...row,prize:row.rank===1?(settings?.prize_1||"🌹"):row.rank===2?(settings?.prize_2||"🧸"):row.rank===3?(settings?.prize_3||"💝"):row.rank<=6?(settings?.prize_4_6||"200 OX"):(settings?.prize_7_9||"100 OX")}));
    await DB.prepare("INSERT OR IGNORE INTO oxide_event_history(event_id,event_number,event_type,starts_at,ends_at,results_json,created_at) VALUES(?,?,?,?,?,?,?)")
      .bind(Number(event.id),Number(event.event_number),String(event.event_type),Number(event.starts_at),Number(event.ends_at),JSON.stringify(winners),now).run();
    const prizeForRank=rank=>rank===1?(settings?.prize_1||"🌹"):rank===2?(settings?.prize_2||"🧸"):rank===3?(settings?.prize_3||"💝"):rank<=6?(settings?.prize_4_6||"200 OX"):(settings?.prize_7_9||"100 OX");
    const top=rankings.slice(0,10).map(row=>({...row,prize:prizeForRank(row.rank)}));
    await DB.prepare("INSERT OR IGNORE INTO oxide_event_history(event_id,event_number,event_type,starts_at,ends_at,results_json,created_at) VALUES(?,?,?,?,?,?,?)").bind(Number(event.id),Number(event.event_number),String(event.event_type),Number(event.starts_at),Number(event.ends_at),JSON.stringify(top),now).run();
    const owner=env?.OXIDE_OWNER_TELEGRAM_ID||env?.TELEGRAM_ADMIN_ID;
    if(owner&&env?.TELEGRAM_BOT_TOKEN){
      const lines=top.map(row=>{const nm=row.username?"@"+row.username:(row.firstName||row.publicId);const link=row.telegramId?'<a href="tg://user?id='+row.telegramId+'">'+nm+'</a>':nm;return "#"+row.rank+" • "+link+" • "+row.publicId+" • "+row.prize+" • "+row.score;});
      const msg=["🏆 <b>نتائج مسابقة OXIDE HUB</b>","الموسم #"+event.event_number,"",...lines].join("\\n");
      await fetch("https://api.telegram.org/bot"+env.TELEGRAM_BOT_TOKEN+"/sendMessage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:String(owner),text:msg,parse_mode:"HTML",disable_web_page_preview:true})}).catch(()=>{});
    }
    await DB.prepare("UPDATE oxide_events SET status='completed' WHERE id=? AND status='active'").bind(event.id).run();
    const nextNumber=Number(event.event_number)+1;
    const nextStart=now+Number(settings?.start_delay_hours||2)*3600;
    const nextEnd=nextStart+Number(settings?.duration_hours||24)*3600;
    await DB.prepare("INSERT OR IGNORE INTO oxide_events(event_number,event_type,starts_at,ends_at,status,created_at) VALUES(?,?,?,?,?,?)")
      .bind(nextNumber,String(settings?.event_type||"ads"),nextStart,nextEnd,Number(settings?.enabled)===1?"active":"paused",now).run();
    event=await DB.prepare("SELECT * FROM oxide_events ORDER BY id DESC LIMIT 1").first();
  }
  return event;
}

export async function onRequestGet({request,env}) {
  try {
    if (!env.DB || !env.SESSION_SECRET) return json({success:false,error:"SERVER_CONFIGURATION_MISSING"},500);
    const userUuid=await getVisitor(request,env);
    if (!userUuid) return json({success:false,error:"NO_TELEGRAM_SESSION"},401);
    const now=Math.floor(Date.now()/1000);
    await ensureTables(env.DB);
    const settings=await env.DB.prepare("SELECT * FROM oxide_event_settings WHERE id=1").first();
    const event=await getOrCreateEvent(env.DB,now,env);
    const rankings=event.status==="active"&&Number(settings?.enabled)===1&&now>=Number(event.starts_at)&&now<Number(event.ends_at)?await getRankings(env.DB,event):[];
    const current=rankings.find(row=>row.userUuid===userUuid) || null;
    const awards=await env.DB.prepare(`
      SELECT event_id,rank,prize_code,prize_value,created_at
      FROM oxide_event_awards WHERE user_uuid=? ORDER BY created_at DESC LIMIT 10
    `).bind(userUuid).all();
    const leaderboard=rankings.slice(0,20).map(({userUuid:ignored,...row})=>row);
    const previousRow=await env.DB.prepare("SELECT results_json FROM oxide_event_history ORDER BY event_number DESC LIMIT 1").first();
    const previousWinners=previousRow?JSON.parse(previousRow.results_json||"[]"):[];
    return json({
      success:true,
      event:{
        id:Number(event.id),
        number:Number(event.event_number),
        type:event.event_type,
        startsAt:Number(event.starts_at),
        endsAt:Number(event.ends_at),
        remainingSeconds:Math.max(0,Number(event.ends_at)-now),
        status:event.status,
        enabled:Number(settings?.enabled)===1,
        soonLocked:Number(settings?.soon_locked)===1
      },
      leaderboard,
      prizes:{first:settings?.prize_1||"🌹",second:settings?.prize_2||"🧸",third:settings?.prize_3||"💝",fourthToSixth:settings?.prize_4_6||"200 OX",seventhToNinth:settings?.prize_7_9||"100 OX"},
      me:current?{rank:current.rank,score:current.score}: {rank:null,score:0},
      awards:awards.results||[],
      prizeRanks:PRIZES.map(({rank,code,label})=>({rank,code,label}))
    });
  } catch(error) {
    console.error("OXIDE events API failed:",error);
    return json({success:false,error:"EVENTS_LOAD_FAILED"},500);
  }
}
