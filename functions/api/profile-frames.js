import { getVisitor, json } from "./_lib/session.js";
async function ensure(DB){
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_profile_frames (id TEXT PRIMARY KEY,name TEXT NOT NULL,type TEXT NOT NULL DEFAULT 'normal',unlock_method TEXT NOT NULL DEFAULT 'points',points_price INTEGER NOT NULL DEFAULT 0,ads_required INTEGER NOT NULL DEFAULT 0,image_key TEXT NOT NULL,image_url TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)").run();
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_frames (user_uuid TEXT NOT NULL,frame_id TEXT NOT NULL,acquired_at INTEGER NOT NULL,PRIMARY KEY(user_uuid,frame_id))").run();
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_frame_settings (user_uuid TEXT PRIMARY KEY,equipped_frame_id TEXT,updated_at INTEGER NOT NULL)").run();
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_frame_ad_progress (user_uuid TEXT NOT NULL,frame_id TEXT NOT NULL,completed_ads INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL,PRIMARY KEY(user_uuid,frame_id))").run();
 await DB.prepare("CREATE TABLE IF NOT EXISTS point_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT,user_uuid TEXT NOT NULL,delta REAL NOT NULL,balance_after REAL NOT NULL,reason TEXT NOT NULL,reference_type TEXT NOT NULL,reference_id TEXT NOT NULL,created_at INTEGER NOT NULL)").run();
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_frame_revocations (user_uuid TEXT NOT NULL,frame_id TEXT NOT NULL,revoked_at INTEGER NOT NULL,PRIMARY KEY(user_uuid,frame_id))").run();
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_frame_gift_codes (id INTEGER PRIMARY KEY AUTOINCREMENT,code TEXT NOT NULL UNIQUE,frame_id TEXT NOT NULL,max_uses INTEGER NOT NULL,used_count INTEGER NOT NULL DEFAULT 0,active INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL)").run();
 await DB.prepare("UPDATE oxide_frame_gift_codes SET active=0 WHERE frame_id IN (SELECT id FROM oxide_profile_frames WHERE LOWER(image_url) LIKE '%.gif%' OR LOWER(image_key) LIKE '%.gif%')").run();
 await DB.prepare("DELETE FROM oxide_user_frames WHERE frame_id IN (SELECT id FROM oxide_profile_frames WHERE LOWER(image_url) LIKE '%.gif%' OR LOWER(image_key) LIKE '%.gif%')").run();
 await DB.prepare("DELETE FROM oxide_user_frame_ad_progress WHERE frame_id IN (SELECT id FROM oxide_profile_frames WHERE LOWER(image_url) LIKE '%.gif%' OR LOWER(image_key) LIKE '%.gif%')").run();
 await DB.prepare("UPDATE oxide_user_frame_settings SET equipped_frame_id=NULL,updated_at=? WHERE equipped_frame_id IN (SELECT id FROM oxide_profile_frames WHERE LOWER(image_url) LIKE '%.gif%' OR LOWER(image_key) LIKE '%.gif%')").bind(Math.floor(Date.now()/1000)).run();
 await DB.prepare("DELETE FROM oxide_profile_frames WHERE LOWER(image_url) LIKE '%.gif%' OR LOWER(image_key) LIKE '%.gif%'").run();
}
async function current(request,env){if(!env.DB||!env.SESSION_SECRET)return {error:json({success:false,error:"SERVER_CONFIGURATION_MISSING"},500)};const user=await getVisitor(request,env);if(!user)return {error:json({success:false,error:"NO_TELEGRAM_SESSION"},401)};await ensure(env.DB);return {user};}
export async function onRequestGet({request,env}){try{const c=await current(request,env);if(c.error)return c.error;const [frames,owned,revoked,equipped,user,progress]=await Promise.all([env.DB.prepare("SELECT id,name,type,unlock_method,points_price,ads_required,image_url FROM oxide_profile_frames WHERE active=1 ORDER BY CASE type WHEN 'featured' THEN 0 ELSE 1 END,created_at DESC").all(),env.DB.prepare("SELECT frame_id FROM oxide_user_frames WHERE user_uuid=?").bind(c.user).all(),env.DB.prepare("SELECT frame_id FROM oxide_frame_revocations WHERE user_uuid=?").bind(c.user).all(),env.DB.prepare("SELECT equipped_frame_id FROM oxide_user_frame_settings WHERE user_uuid=?").bind(c.user).first(),env.DB.prepare("SELECT points FROM users WHERE user_uuid=? AND status='active'").bind(c.user).first(),env.DB.prepare("SELECT frame_id,completed_ads FROM oxide_user_frame_ad_progress WHERE user_uuid=?").bind(c.user).all()]);const adProgress={};for(const row of progress.results||[])adProgress[row.frame_id]=Number(row.completed_ads||0);return json({success:true,frames:frames.results||[],owned:(owned.results||[]).map(x=>x.frame_id),revoked:(revoked.results||[]).map(x=>x.frame_id),equipped:equipped?.equipped_frame_id||"",points:Number(user?.points||0),adProgress});}catch(e){console.error("profile frames get",e);return json({success:false,error:"FRAMES_LOAD_FAILED"},500);}}
export async function onRequestPost({request,env}){try{const c=await current(request,env);if(c.error)return c.error;const body=await request.json().catch(()=>({})),action=String(body.action||""),id=String(body.id||"");if(!id)return json({success:false,error:"INVALID_FRAME_ID"},400);const frame=await env.DB.prepare("SELECT id,name,type,unlock_method,points_price,ads_required FROM oxide_profile_frames WHERE id=? AND active=1").bind(id).first();if(!frame)return json({success:false,error:"FRAME_NOT_AVAILABLE"},404);const now=Math.floor(Date.now()/1000);
if(action==="buy"){
 const revoked=await env.DB.prepare("SELECT 1 FROM oxide_frame_revocations WHERE user_uuid=? AND frame_id=?").bind(c.user,id).first();
 if(revoked)return json({success:false,error:"FRAME_REVOKED"},403);
 if(frame.unlock_method!=="points")return json({success:false,error:"USE_AD_UNLOCK"},400);
 if(Number(frame.points_price)<=0)return json({success:false,error:"FRAME_PRICE_NOT_SET"},400);
 const already=await env.DB.prepare("SELECT 1 FROM oxide_user_frames WHERE user_uuid=? AND frame_id=?").bind(c.user,id).first();
 if(already)return json({success:true,alreadyOwned:true});
 const price=Number(frame.points_price);
 const debit=await env.DB.prepare("UPDATE users SET points=points-?,updated_at=? WHERE user_uuid=? AND status='active' AND points>=? AND NOT EXISTS(SELECT 1 FROM oxide_user_frames WHERE user_uuid=? AND frame_id=?)").bind(price,now,c.user,price,c.user,id).run();
 if(Number(debit?.meta?.changes||0)!==1){
  const ownedNow=await env.DB.prepare("SELECT 1 FROM oxide_user_frames WHERE user_uuid=? AND frame_id=?").bind(c.user,id).first();
  if(ownedNow)return json({success:true,alreadyOwned:true});
  return json({success:false,error:"INSUFFICIENT_POINTS"},400);
 }
 const grant=await env.DB.prepare("INSERT OR IGNORE INTO oxide_user_frames(user_uuid,frame_id,acquired_at) VALUES(?,?,?)").bind(c.user,id,now).run();
 
 if(Number(grant?.meta?.changes||0)!==1){
  await env.DB.prepare("UPDATE users SET points=points+?,updated_at=? WHERE user_uuid=? AND status='active'").bind(price,now,c.user).run();
  return json({success:false,error:"FRAME_ALREADY_OWNED"},409);
 }
 await env.DB.batch([
  env.DB.prepare("INSERT INTO point_ledger(user_uuid,delta,balance_after,reason,reference_type,reference_id,created_at) SELECT user_uuid,?,points,'profile_frame_purchase','profile_frame',?,? FROM users WHERE user_uuid=?").bind(-price,id,now,c.user),
  env.DB.prepare("INSERT INTO visitors(user_id,progress,points,cycle_started_at,created_at) SELECT user_uuid,0,points,?,? FROM users WHERE user_uuid=? ON CONFLICT(user_id) DO UPDATE SET points=excluded.points").bind(now,now,c.user)
 ]);
 const user=await env.DB.prepare("SELECT points FROM users WHERE user_uuid=?").bind(c.user).first();
 return json({success:true,points:Number(user?.points||0)});
}
if(action==="claim"){const revoked=await env.DB.prepare("SELECT 1 FROM oxide_frame_revocations WHERE user_uuid=? AND frame_id=?").bind(c.user,id).first();if(revoked)return json({success:false,error:"FRAME_REVOKED"},403);if(frame.unlock_method!=="ads"||Number(frame.ads_required)!==0)return json({success:false,error:"NOT_FREE_FRAME"},400);await env.DB.prepare("INSERT OR IGNORE INTO oxide_user_frames(user_uuid,frame_id,acquired_at) VALUES(?,?,?)").bind(c.user,id,now).run();return json({success:true,unlocked:true});}
if(action==="equip"){const revoked=await env.DB.prepare("SELECT 1 FROM oxide_frame_revocations WHERE user_uuid=? AND frame_id=?").bind(c.user,id).first();if(revoked)return json({success:false,error:"FRAME_REVOKED"},403);let owned=await env.DB.prepare("SELECT 1 FROM oxide_user_frames WHERE user_uuid=? AND frame_id=?").bind(c.user,id).first();if(!owned){const purchase=await env.DB.prepare("SELECT 1 FROM point_ledger p WHERE p.user_uuid=? AND p.reason='profile_frame_purchase' AND p.reference_type='profile_frame' AND p.reference_id=? AND NOT EXISTS(SELECT 1 FROM oxide_frame_revocations r WHERE r.user_uuid=p.user_uuid AND r.frame_id=p.reference_id) LIMIT 1").bind(c.user,id).first();if(purchase){await env.DB.prepare("INSERT OR IGNORE INTO oxide_user_frames(user_uuid,frame_id,acquired_at) VALUES(?,?,?)").bind(c.user,id,now).run();owned=await env.DB.prepare("SELECT 1 FROM oxide_user_frames WHERE user_uuid=? AND frame_id=?").bind(c.user,id).first();}}if(!owned)return json({success:false,error:"FRAME_NOT_OWNED"},403);await env.DB.prepare("INSERT INTO oxide_user_frame_settings(user_uuid,equipped_frame_id,updated_at) VALUES(?,?,?) ON CONFLICT(user_uuid) DO UPDATE SET equipped_frame_id=excluded.equipped_frame_id,updated_at=excluded.updated_at").bind(c.user,id,now).run();return json({success:true,equipped:id});}
if(action==="unequip"){await env.DB.prepare("INSERT INTO oxide_user_frame_settings(user_uuid,equipped_frame_id,updated_at) VALUES(?,NULL,?) ON CONFLICT(user_uuid) DO UPDATE SET equipped_frame_id=NULL,updated_at=excluded.updated_at").bind(c.user,now).run();return json({success:true,equipped:""});}
return json({success:false,error:"INVALID_ACTION"},400);
}catch(e){console.error("profile frames post",e);return json({success:false,error:"FRAME_ACTION_FAILED"},500);}}
