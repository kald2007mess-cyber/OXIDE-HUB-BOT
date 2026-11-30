import { getVisitor, json } from "./_lib/session.js";

async function ensure(DB){
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_profile_frames (id TEXT PRIMARY KEY,name TEXT NOT NULL,type TEXT NOT NULL DEFAULT 'normal',unlock_method TEXT NOT NULL DEFAULT 'points',points_price INTEGER NOT NULL DEFAULT 0,ads_required INTEGER NOT NULL DEFAULT 0,image_key TEXT NOT NULL,image_url TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)").run();
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_frames (user_uuid TEXT NOT NULL,frame_id TEXT NOT NULL,acquired_at INTEGER NOT NULL,PRIMARY KEY(user_uuid,frame_id))").run();
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_frame_gift_codes (id INTEGER PRIMARY KEY AUTOINCREMENT,code TEXT NOT NULL UNIQUE,frame_id TEXT NOT NULL,max_uses INTEGER NOT NULL,used_count INTEGER NOT NULL DEFAULT 0,active INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL)").run();
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_frame_gift_claims (id INTEGER PRIMARY KEY AUTOINCREMENT,code_id INTEGER NOT NULL,user_uuid TEXT NOT NULL,claimed_at INTEGER NOT NULL,UNIQUE(code_id,user_uuid))").run();
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_notifications (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT NOT NULL,type TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL DEFAULT '',reward_points INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,read_at INTEGER,claimed_at INTEGER,claim_token TEXT)").run();
 try{await DB.prepare("ALTER TABLE oxide_notifications ADD COLUMN frame_id TEXT").run();}catch(e){if(!/duplicate column/i.test(String(e?.message||"")))throw e;}
 try{await DB.prepare("ALTER TABLE oxide_notifications ADD COLUMN frame_id TEXT").run();}catch(e){if(!/duplicate column/i.test(String(e?.message||"")))throw e;}
}

export async function onRequestPost({request,env}){
 try{
  if(!env.DB||!env.SESSION_SECRET)return json({success:false,error:"SERVER_CONFIGURATION_MISSING"},500);
  const user=await getVisitor(request,env);if(!user)return json({success:false,error:"NO_TELEGRAM_SESSION"},401);
  const body=await request.json().catch(()=>({})),code=String(body.code||"").trim().toUpperCase();
  if(!/^OXF-[A-Z0-9]{12}$/.test(code))return json({success:false,error:"INVALID_CODE"},400);
  await ensure(env.DB);
  const now=Math.floor(Date.now()/1000),token=crypto.randomUUID();
  const existing=await env.DB.prepare("SELECT 1 FROM oxide_user_frames WHERE user_uuid=? AND frame_id=(SELECT frame_id FROM oxide_frame_gift_codes WHERE code=? AND active=1)").bind(user,code).first();
  if(existing)return json({success:false,error:"FRAME_ALREADY_OWNED"},409);
  const result=await env.DB.batch([
   env.DB.prepare(`INSERT OR IGNORE INTO oxide_frame_gift_claims(code_id,user_uuid,claimed_at)
    SELECT id,?,? FROM oxide_frame_gift_codes
    WHERE code=? AND active=1 AND used_count<max_uses
      AND NOT EXISTS(SELECT 1 FROM oxide_frame_gift_claims c WHERE c.code_id=oxide_frame_gift_codes.id AND c.user_uuid=?)
      AND EXISTS(SELECT 1 FROM oxide_profile_frames f WHERE f.id=oxide_frame_gift_codes.frame_id AND f.active=1)
   `).bind(user,now,code,user),
   env.DB.prepare(`UPDATE oxide_frame_gift_codes SET used_count=used_count+1
    WHERE code=? AND EXISTS(SELECT 1 FROM oxide_frame_gift_claims c JOIN oxide_frame_gift_codes g ON g.id=c.code_id WHERE g.code=? AND c.user_uuid=?)
   `).bind(code,code,user),
   env.DB.prepare(`INSERT INTO oxide_notifications(user_id,type,title,body,reward_points,created_at,frame_id)
    SELECT c.user_uuid,'frame_gift','🎁 رسالة من فريق دعم OXIDE HUB — إطار هدية',
      'مرحبًا بك! أرسل لك فريق دعم OXIDE HUB هذا الإطار كهدية. يمكنك استلامه لإضافته إلى مجموعتك، أو اختيار تجهيز لارتدائه مباشرة من حسابك.',
      0,?,g.frame_id
    FROM oxide_frame_gift_claims c JOIN oxide_frame_gift_codes g ON g.id=c.code_id
    WHERE g.code=? AND c.user_uuid=?
   `).bind(now,code,user)
  ]);
  if(Number(result?.[0]?.meta?.changes||0)!==1){
   const row=await env.DB.prepare("SELECT g.max_uses,g.used_count,EXISTS(SELECT 1 FROM oxide_frame_gift_claims c WHERE c.code_id=g.id AND c.user_uuid=?) AS used FROM oxide_frame_gift_codes g WHERE g.code=? AND g.active=1").bind(user,code).first();
   if(!row)return json({success:false,error:"CODE_NOT_FOUND"},404);
   if(Number(row.used))return json({success:false,error:"CODE_ALREADY_USED"},409);
   if(Number(row.used_count)>=Number(row.max_uses))return json({success:false,error:"CODE_EXHAUSTED"},409);
   return json({success:false,error:"CODE_NOT_AVAILABLE"},409);
  }
  const gift=await env.DB.prepare("SELECT f.name FROM oxide_frame_gift_codes g JOIN oxide_profile_frames f ON f.id=g.frame_id WHERE g.code=?").bind(code).first();
  return json({success:true,notificationCreated:true,frameName:gift?.name||""});
 }catch(e){console.error("redeem frame code",e);return json({success:false,error:"FRAME_CODE_REDEEM_FAILED"},500);}
}
