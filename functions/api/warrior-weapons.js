import { getVisitor } from "./_lib/session.js";
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
async function ensure(DB){
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_warrior_weapons (id TEXT PRIMARY KEY,name TEXT NOT NULL,weapon_type TEXT NOT NULL,damage INTEGER NOT NULL DEFAULT 0,rarity TEXT NOT NULL DEFAULT 'common',unlock_method TEXT NOT NULL DEFAULT 'points',points_price INTEGER NOT NULL DEFAULT 0,ads_required INTEGER NOT NULL DEFAULT 3,hand_rule TEXT NOT NULL,image_key TEXT,image_url TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)").run();
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_warrior_weapons(user_uuid TEXT NOT NULL,weapon_id TEXT NOT NULL,acquired_at INTEGER NOT NULL,PRIMARY KEY(user_uuid,weapon_id))").run();
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_warrior_equipped_weapon(user_uuid TEXT PRIMARY KEY,weapon_id TEXT NOT NULL,updated_at INTEGER NOT NULL)").run();
}
export async function onRequestGet({request,env}){
 try{
  if(!env.DB)return json({success:false,error:"DATABASE_MISSING"},500);
  await ensure(env.DB);
  const rows=await env.DB.prepare("SELECT id,name,weapon_type AS weaponType,damage,rarity,unlock_method AS unlockMethod,points_price AS pointsPrice,ads_required AS adsRequired,hand_rule AS handRule,image_url AS imageUrl FROM oxide_warrior_weapons ORDER BY created_at DESC").all();
  const userId=await getVisitor(request,env);
  if(!userId)return json({success:true,weapons:rows.results||[],owned:[],equippedWeaponId:"",points:0});
  const [owned,equipped,balance]=await Promise.all([
   env.DB.prepare("SELECT weapon_id FROM oxide_user_warrior_weapons WHERE user_uuid=?").bind(userId).all(),
   env.DB.prepare("SELECT weapon_id FROM oxide_user_warrior_equipped_weapon WHERE user_uuid=?").bind(userId).first(),
   env.DB.prepare("SELECT points FROM users WHERE user_uuid=? AND status='active'").bind(userId).first()
  ]);
  return json({success:true,weapons:rows.results||[],owned:(owned.results||[]).map(x=>x.weapon_id),equippedWeaponId:equipped?.weapon_id||"",points:Number(balance?.points||0)});
 }catch(e){console.error("public warrior weapons",e);return json({success:false,error:"LOAD_FAILED"},500);}
}
export async function onRequestPost({request,env}){
 try{
  if(!env.DB)return json({success:false,error:"DATABASE_MISSING"},500);
  await ensure(env.DB);
  const userId=await getVisitor(request,env);if(!userId)return json({success:false,error:"NO_TELEGRAM_SESSION"},401);
  const form=await request.formData(),action=String(form.get("action")||""),id=String(form.get("id")||"").trim();
  if(!id)return json({success:false,error:"INVALID_ID"},400);
  const weapon=await env.DB.prepare("SELECT id,name,unlock_method,points_price FROM oxide_warrior_weapons WHERE id=?").bind(id).first();
  if(!weapon)return json({success:false,error:"WEAPON_NOT_FOUND"},404);
  const now=Math.floor(Date.now()/1000);
  if(action==="buy"){

   const existing=await env.DB.prepare("SELECT 1 FROM oxide_user_warrior_weapons WHERE user_uuid=? AND weapon_id=?").bind(userId,id).first();
   if(existing)return json({success:true,alreadyOwned:true});
   const cost=Math.max(0,Math.floor(Number(weapon.points_price||0))),reference=crypto.randomUUID();
   const results=await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO oxide_user_warrior_weapons(user_uuid,weapon_id,acquired_at) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM users WHERE user_uuid=? AND status='active' AND points>=?)").bind(userId,id,now,userId,cost),
    env.DB.prepare("UPDATE users SET points=points-?,updated_at=? WHERE user_uuid=? AND status='active' AND points>=? AND changes()=1").bind(cost,now,userId,cost),
    env.DB.prepare("INSERT INTO point_ledger(user_uuid,delta,balance_after,reason,reference_type,reference_id,created_at) SELECT user_uuid,?,points,'warrior_weapon_purchase','warrior_weapon',?,? FROM users WHERE user_uuid=? AND changes()=1").bind(-cost,reference,now,userId)
   ]);
   if(Number(results?.[0]?.meta?.changes||0)!==1||Number(results?.[1]?.meta?.changes||0)!==1||Number(results?.[2]?.meta?.changes||0)!==1)return json({success:false,error:"INSUFFICIENT_BALANCE"},409);
   const balance=await env.DB.prepare("SELECT points FROM users WHERE user_uuid=?").bind(userId).first();
   return json({success:true,owned:true,points:Number(balance?.points||0)});
  }
  if(action==="equip"){
   const owned=await env.DB.prepare("SELECT 1 FROM oxide_user_warrior_weapons WHERE user_uuid=? AND weapon_id=?").bind(userId,id).first();
   if(!owned)return json({success:false,error:"WEAPON_NOT_OWNED"},403);
   await env.DB.prepare("INSERT INTO oxide_user_warrior_equipped_weapon(user_uuid,weapon_id,updated_at) VALUES(?,?,?) ON CONFLICT(user_uuid) DO UPDATE SET weapon_id=excluded.weapon_id,updated_at=excluded.updated_at").bind(userId,id,now).run();
   return json({success:true,equippedWeaponId:id});
  }
  if(action==="unequip"){
   const current=await env.DB.prepare("SELECT weapon_id FROM oxide_user_warrior_equipped_weapon WHERE user_uuid=? AND weapon_id=?").bind(userId,id).first();
   if(!current)return json({success:false,error:"WEAPON_NOT_EQUIPPED"},409);
   await env.DB.prepare("DELETE FROM oxide_user_warrior_equipped_weapon WHERE user_uuid=? AND weapon_id=?").bind(userId,id).run();
   return json({success:true,equippedWeaponId:""});
  }
  return json({success:false,error:"INVALID_ACTION"},400);
 }catch(e){console.error("warrior weapon action",e);return json({success:false,error:"ACTION_FAILED"},500);}
}
