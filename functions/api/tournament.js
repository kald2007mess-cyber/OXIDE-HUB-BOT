import { getVisitor, json } from "./_lib/session.js";

const LIMIT=10;
async function ensure(DB){
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_admin_contests (id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,type TEXT NOT NULL CHECK(type IN ('ads','referrals')),starts_at INTEGER NOT NULL,ends_at INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'upcoming',created_at INTEGER NOT NULL,finished_at INTEGER)").run();
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_admin_contest_winners (contest_id INTEGER NOT NULL,rank_no INTEGER NOT NULL,user_uuid TEXT NOT NULL,oxide_id TEXT NOT NULL DEFAULT '',username TEXT NOT NULL DEFAULT '',display_name TEXT NOT NULL DEFAULT '',score INTEGER NOT NULL,first_at INTEGER NOT NULL,PRIMARY KEY(contest_id,rank_no),UNIQUE(contest_id,user_uuid))").run();
}
async function rankContest(DB,c){
 let result;
 if(c.type==="ads"){
  result=await DB.prepare(`
   WITH events AS (
    SELECT user_id AS user_uuid,created_at FROM adsgram_ad_analytics WHERE event_type='completion' AND created_at>=? AND created_at<?
    UNION ALL
    SELECT user_uuid,created_at FROM oxide_tournament_ad_events WHERE created_at>=? AND created_at<?
   ), totals AS (
    SELECT user_uuid,COUNT(*) AS score,MIN(created_at) AS first_at FROM events GROUP BY user_uuid
   )
   SELECT t.user_uuid,t.score,t.first_at,
    COALESCE(NULLIF(TRIM(COALESCE(p.first_name,'')||' '||COALESCE(p.last_name,'')),''),NULLIF(p.username,''),u.public_id,'OX User') AS display_name,
    COALESCE(u.public_id,p.public_id,'') AS oxide_id,COALESCE(p.username,'') AS username,p.photo_url
   FROM totals t JOIN users u ON u.user_uuid=t.user_uuid AND u.status='active'
   LEFT JOIN oxide_profiles p ON p.user_uuid=t.user_uuid
   ORDER BY t.score DESC,t.first_at ASC,t.user_uuid ASC LIMIT ${LIMIT}
  `).bind(Number(c.starts_at),Number(c.ends_at),Number(c.starts_at),Number(c.ends_at)).all();
 }else{
  result=await DB.prepare(`
   WITH qualified AS (
    SELECT r.referrer_id AS user_uuid,
     MIN(
      COALESCE((SELECT MIN(s.created_at) FROM mission_submissions s WHERE s.user_id=r.referred_id AND s.status='approved'),9223372036854775807),
      COALESCE((SELECT MIN(tc.claimed_at) FROM telegram_channel_claims tc WHERE tc.user_id=r.referred_id),9223372036854775807),
      COALESCE((SELECT MIN(pl.created_at) FROM point_ledger pl WHERE pl.user_uuid=r.referred_id AND pl.reason='mission_approved' AND pl.delta>0),9223372036854775807),
      COALESCE((SELECT MIN(ad.created_at) FROM point_ledger ad WHERE ad.user_uuid=r.referred_id AND ad.reason='adsgram_ad_reward' AND ad.delta>0),9223372036854775807)
     ) AS qualified_at
    FROM referrals r
    WHERE COALESCE(r.risk_score,0)<70 AND r.referrer_id<>r.referred_id
     AND EXISTS(SELECT 1 FROM users ur WHERE ur.user_uuid=r.referrer_id AND ur.status='active')
     AND EXISTS(SELECT 1 FROM users uu WHERE uu.user_uuid=r.referred_id AND uu.status='active')
     AND EXISTS(SELECT 1 FROM telegram_identities ti WHERE ti.user_uuid=r.referrer_id)
     AND EXISTS(SELECT 1 FROM telegram_identities ti WHERE ti.user_uuid=r.referred_id)
     AND (SELECT telegram_user_id FROM telegram_identities WHERE user_uuid=r.referrer_id LIMIT 1)
       <>(SELECT telegram_user_id FROM telegram_identities WHERE user_uuid=r.referred_id LIMIT 1)
   ), totals AS (
    SELECT user_uuid,COUNT(*) AS score,MIN(qualified_at) AS first_at FROM qualified
    WHERE qualified_at>=? AND qualified_at<? GROUP BY user_uuid
   )
   SELECT t.user_uuid,t.score,t.first_at,
    COALESCE(NULLIF(TRIM(COALESCE(p.first_name,'')||' '||COALESCE(p.last_name,'')),''),NULLIF(p.username,''),u.public_id,'OX User') AS display_name,
    COALESCE(u.public_id,p.public_id,'') AS oxide_id,COALESCE(p.username,'') AS username,p.photo_url
   FROM totals t JOIN users u ON u.user_uuid=t.user_uuid AND u.status='active'
   LEFT JOIN oxide_profiles p ON p.user_uuid=t.user_uuid
   ORDER BY t.score DESC,t.first_at ASC,t.user_uuid ASC LIMIT ${LIMIT}
  `).bind(Number(c.starts_at),Number(c.ends_at)).all();
 }
 return (result.results||[]).map((x,i)=>({userUuid:x.user_uuid,rank:i+1,name:String(x.display_name||"OX User").slice(0,40),oxideId:String(x.oxide_id||""),username:String(x.username||""),ads:Number(x.score||0),photoUrl:String(x.photo_url||""),firstAt:Number(x.first_at||0)}));
}
export async function onRequestGet({request,env}){
 try{
  if(!env.DB||!env.SESSION_SECRET)return json({success:false,error:"SERVER_CONFIGURATION_MISSING"},500);
  const userUuid=await getVisitor(request,env);
  if(!userUuid)return json({success:false,error:"NO_TELEGRAM_SESSION"},401);
  await ensure(env.DB);
  const now=Math.floor(Date.now()/1000);
  const active=await env.DB.prepare("SELECT * FROM oxide_admin_contests WHERE starts_at<=? AND ends_at>? ORDER BY starts_at DESC,id DESC LIMIT 1").bind(now,now).first();
  const upcoming=active?null:await env.DB.prepare("SELECT * FROM oxide_admin_contests WHERE starts_at>? ORDER BY starts_at ASC,id ASC LIMIT 1").bind(now).first();
  const finished=(!active&&!upcoming)?await env.DB.prepare("SELECT * FROM oxide_admin_contests WHERE ends_at<=? ORDER BY ends_at DESC,id DESC LIMIT 1").bind(now).first():null;
  const contest=active||upcoming||finished;
  if(!contest)return json({success:true,contest:null,week:{startsAt:0,endsAt:0},leaderboard:[],myAds:0,myRank:0,participants:0});
  let leaderboard=[];
  if(contest===finished){
   const saved=await env.DB.prepare(`
    SELECT w.rank_no AS rank,w.user_uuid,w.oxide_id,w.username,w.display_name,w.score,w.first_at,p.photo_url
    FROM oxide_admin_contest_winners w LEFT JOIN oxide_profiles p ON p.user_uuid=w.user_uuid
    WHERE w.contest_id=? ORDER BY w.rank_no LIMIT ${LIMIT}
   `).bind(contest.id).all();
   leaderboard=(saved.results||[]).map(x=>({userUuid:x.user_uuid,rank:Number(x.rank),name:String(x.display_name||"OX User"),oxideId:String(x.oxide_id||""),username:String(x.username||""),ads:Number(x.score||0),photoUrl:String(x.photo_url||""),firstAt:Number(x.first_at||0)}));
  }else if(active){
   leaderboard=await rankContest(env.DB,contest);
  }
  const mine=leaderboard.find(x=>x.user_uuid===userUuid)||null;
  const myRank=mine?mine.rank:0,myAds=mine?mine.ads:0;
  return json({success:true,contest:{id:Number(contest.id),title:String(contest.title),type:String(contest.type),status:active?"active":upcoming?"upcoming":"finished"},week:{startsAt:Number(contest.starts_at),endsAt:Number(contest.ends_at)},leaderboard:leaderboard.map(x=>({...x,isMe:x.user_uuid===userUuid})),myAds,myRank,participants:leaderboard.length});
 }catch(error){console.error("OXIDE tournament API:",error);return json({success:false,error:"TOURNAMENT_LOAD_FAILED"},500);}
}
