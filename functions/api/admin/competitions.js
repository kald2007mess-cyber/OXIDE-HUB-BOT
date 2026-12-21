import { authorizeAdmin, adminAuthResponse } from "../_lib/admin-auth.js";

function json(data,status=200){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});}
const DEFAULTS={start_delay_hours:2,duration_hours:24,event_type:"ads",enabled:1,soon_locked:1,prize_1:"🌹",prize_2:"🧸",prize_3:"💝",prize_4_6:"200 OX",prize_7_9:"100 OX"};
async function ensure(DB){
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_events(id INTEGER PRIMARY KEY AUTOINCREMENT,event_number INTEGER NOT NULL,event_type TEXT NOT NULL,starts_at INTEGER NOT NULL,ends_at INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'active',created_at INTEGER NOT NULL)").run();
 await DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_oxide_events_number ON oxide_events(event_number)").run();
 await DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_event_settings(
  id INTEGER PRIMARY KEY CHECK(id=1),start_delay_hours INTEGER NOT NULL DEFAULT 2,duration_hours INTEGER NOT NULL DEFAULT 24,
  event_type TEXT NOT NULL DEFAULT 'ads',enabled INTEGER NOT NULL DEFAULT 1,soon_locked INTEGER NOT NULL DEFAULT 1,
  prize_1 TEXT NOT NULL DEFAULT '🌹',prize_2 TEXT NOT NULL DEFAULT '🧸',prize_3 TEXT NOT NULL DEFAULT '💝',
  prize_4_6 TEXT NOT NULL DEFAULT '200 OX',prize_7_9 TEXT NOT NULL DEFAULT '100 OX',updated_at INTEGER NOT NULL
 )`).run();
 await DB.prepare(`INSERT OR IGNORE INTO oxide_event_settings(id,start_delay_hours,duration_hours,event_type,enabled,soon_locked,prize_1,prize_2,prize_3,prize_4_6,prize_7_9,updated_at)
 VALUES(1,2,24,'ads',1,1,'🌹','🧸','💝','200 OX','100 OX',?)`).bind(Math.floor(Date.now()/1000)).run();
 await DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_event_history(
  id INTEGER PRIMARY KEY AUTOINCREMENT,event_id INTEGER NOT NULL UNIQUE,event_number INTEGER NOT NULL,event_type TEXT NOT NULL,
  starts_at INTEGER NOT NULL,ends_at INTEGER NOT NULL,results_json TEXT NOT NULL,created_at INTEGER NOT NULL
 )`).run();
 await DB.prepare("CREATE INDEX IF NOT EXISTS idx_oxide_event_history_created ON oxide_event_history(created_at DESC)").run();
}
function cleanPrize(value,fallback){const s=String(value??"").trim().slice(0,80);return s||fallback;}
export async function onRequestPost({request,env}){
 try{
  if(!env.DB)return json({success:false,error:"DATABASE_NOT_CONFIGURED"},500);
  const body=await request.json().catch(()=>({}));
  const auth=await authorizeAdmin(String(body.initData||""),env,"competitions");
  if(!auth.ok)return adminAuthResponse(auth);
  if(!auth.owner)return json({success:false,error:"OWNER_ONLY"},403);
  await ensure(env.DB);
  const now=Math.floor(Date.now()/1000);
  const action=String(body.action||"get");
  if(action==="history"){
   const rows=await env.DB.prepare("SELECT event_number,event_type,starts_at,ends_at,results_json,created_at FROM oxide_event_history ORDER BY event_number DESC LIMIT 100").all();
   return json({success:true,history:(rows.results||[]).map(row=>({...row,results:JSON.parse(row.results_json||"[]")}))});
  }
  if(action==="save"){
   const start=Number(body.startDelayHours),duration=Number(body.durationHours);
   const allowed=[2,24,48,168];
   const type=String(body.eventType||"");
   if(!allowed.includes(start)||!allowed.includes(duration)||!["ads","referrals"].includes(type))return json({success:false,error:"INVALID_COMPETITION_SETTINGS"},400);
   const enabled=body.enabled?1:0,soon=body.soonLocked?1:0;
   const prizes={
    prize_1:cleanPrize(body.prize1,DEFAULTS.prize_1),prize_2:cleanPrize(body.prize2,DEFAULTS.prize_2),
    prize_3:cleanPrize(body.prize3,DEFAULTS.prize_3),prize_4_6:cleanPrize(body.prize46,DEFAULTS.prize_4_6),
    prize_7_9:cleanPrize(body.prize79,DEFAULTS.prize_7_9)
   };
   await env.DB.prepare(`UPDATE oxide_event_settings SET start_delay_hours=?,duration_hours=?,event_type=?,enabled=?,soon_locked=?,
    prize_1=?,prize_2=?,prize_3=?,prize_4_6=?,prize_7_9=?,updated_at=? WHERE id=1`)
    .bind(start,duration,type,enabled,soon,prizes.prize_1,prizes.prize_2,prizes.prize_3,prizes.prize_4_6,prizes.prize_7_9,now).run();
   const eventNumber=Number((await env.DB.prepare("SELECT COALESCE(MAX(event_number),0) AS n FROM oxide_events").first())?.n||0)+1;
   const startsAt=now+start*3600,endsAt=startsAt+duration*3600;
   await env.DB.prepare("UPDATE oxide_events SET status='cancelled' WHERE status='active'").run();
   await env.DB.prepare("INSERT INTO oxide_events(event_number,event_type,starts_at,ends_at,status,created_at) VALUES(?,?,?,?,?,?)")
    .bind(eventNumber,type,startsAt,endsAt,enabled?"active":"paused",now).run();
  }
  const settings=await env.DB.prepare("SELECT * FROM oxide_event_settings WHERE id=1").first();
  const event=await env.DB.prepare("SELECT * FROM oxide_events ORDER BY id DESC LIMIT 1").first();
  return json({success:true,settings,event});
 }catch(error){console.error("Admin competitions API failed:",error);return json({success:false,error:"ADMIN_COMPETITIONS_FAILED"},500);}
}
