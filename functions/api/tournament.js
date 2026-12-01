import { getVisitor, json } from "./_lib/session.js";

function currentWeek(nowSeconds){
 const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Algiers",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(nowSeconds*1000));
 const v={};for(const p of parts)if(p.type!=="literal")v[p.type]=p.value;
 const localMidnight=Date.UTC(Number(v.year),Number(v.month)-1,Number(v.day))-3600000;
 const mondayOffset=(new Date(localMidnight+3600000).getUTCDay()+6)%7;
 const start=Math.floor((localMidnight-mondayOffset*86400000)/1000);
 return {key:new Date((start+3600)*1000).toISOString().slice(0,10),start,end:start+7*86400};
}
async function ensure(DB){
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_tournament_ad_events(id INTEGER PRIMARY KEY AUTOINCREMENT,user_uuid TEXT NOT NULL,week_key TEXT NOT NULL,created_at INTEGER NOT NULL)").run();
 await DB.prepare("CREATE INDEX IF NOT EXISTS idx_oxide_tournament_week ON oxide_tournament_ad_events(week_key,user_uuid,created_at)").run();
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_tournament_migrations(migration_key TEXT PRIMARY KEY,applied_at INTEGER NOT NULL)").run();
 const reset=await DB.prepare("INSERT OR IGNORE INTO oxide_tournament_migrations(migration_key,applied_at) VALUES('leaderboard_reset_2026_12_01',?)").bind(Math.floor(Date.now()/1000)).run();
 if(Number(reset?.meta?.changes || 0)===1) await DB.prepare("DELETE FROM oxide_tournament_ad_events").run();
}
export async function onRequestGet({request,env}){
 try{
  if(!env.DB||!env.SESSION_SECRET)return json({success:false,error:"SERVER_CONFIGURATION_MISSING"},500);
  const userUuid=await getVisitor(request,env);
  if(!userUuid)return json({success:false,error:"NO_TELEGRAM_SESSION"},401);
  await ensure(env.DB);
  const now=Math.floor(Date.now()/1000),week=currentWeek(now);
  const result=await env.DB.prepare(`
   WITH totals AS (
    SELECT e.user_uuid,COUNT(*) AS ad_count,MIN(e.created_at) AS first_ad_at
    FROM oxide_tournament_ad_events e
    WHERE e.week_key=?
    GROUP BY e.user_uuid
   ), ranked AS (
    SELECT t.user_uuid,t.ad_count,t.first_ad_at,
     ROW_NUMBER() OVER(ORDER BY t.ad_count DESC,t.first_ad_at ASC,t.user_uuid ASC) AS rank_no
    FROM totals t
   )
   SELECT r.user_uuid,r.ad_count,r.rank_no,
    COALESCE(NULLIF(TRIM(COALESCE(p.first_name,'')||' '||COALESCE(p.last_name,'')),''),NULLIF(p.username,''),NULLIF(p.public_id,''),'مشارك OXIDE') AS display_name,
    p.photo_url,p.public_id AS oxide_id
   FROM ranked r LEFT JOIN oxide_profiles p ON p.user_uuid=r.user_uuid
   WHERE r.rank_no<=20 OR r.user_uuid=?
   ORDER BY r.rank_no
  `).bind(week.key,userUuid).all();
  const rows=result.results||[];
  const leaderboard=rows.filter(x=>Number(x.rank_no)<=20).map(x=>({rank:Number(x.rank_no),name:String(x.display_name||"مشارك OXIDE").slice(0,40),oxideId:String(x.oxide_id||""),ads:Number(x.ad_count||0),photoUrl:String(x.photo_url||""),isMe:x.user_uuid===userUuid}));
  const me=rows.find(x=>x.user_uuid===userUuid);
  return json({success:true,week:{key:week.key,startsAt:week.start,endsAt:week.end,remainingSeconds:Math.max(0,week.end-now)},leaderboard,myAds:Number(me?.ad_count||0),myRank:Number(me?.rank_no||0),participants:await env.DB.prepare("SELECT COUNT(DISTINCT user_uuid) AS total FROM oxide_tournament_ad_events WHERE week_key=?").bind(week.key).first().then(x=>Number(x?.total||0))});
 }catch(error){console.error("OXIDE tournament API:",error);return json({success:false,error:"TOURNAMENT_LOAD_FAILED"},500);}
}
