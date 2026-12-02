import { authorizeAdmin, adminAuthResponse } from "./_lib/admin-auth.js";
import { getVisitor } from "./_lib/session.js";

async function notifyAdminAcquisition(env,DB,userUuid,itemName,itemType,method,now){
  if(!env.TELEGRAM_BOT_TOKEN||!env.TELEGRAM_ADMIN_ID)return;
  try{
    const profile=await DB.prepare("SELECT telegram_user_id,username,first_name,last_name,public_id FROM oxide_profiles WHERE user_uuid=? LIMIT 1").bind(userUuid).first();
    const name=[profile?.first_name,profile?.last_name].filter(Boolean).join(" ")||"بدون اسم";
    const username=profile?.username?"@"+profile.username:"غير محدد";
    const time=new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Algiers",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}).format(new Date(now*1000));
    const message=["🎉 اكتساب جديد — OXIDE HUB","","🎁 النوع: "+itemType,"🏷️ العنصر: "+itemName,"🔓 طريقة الحصول: "+method,"👤 اللاعب: "+name,"🔗 المستخدم: "+username,"🆔 Telegram ID: "+String(profile?.telegram_user_id||"غير متوفر"),"🪪 OX: "+String(profile?.public_id||userUuid),"🕒 الوقت: "+time].join("\n");
    const response=await fetch("https://api.telegram.org/bot"+env.TELEGRAM_BOT_TOKEN+"/sendMessage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:env.TELEGRAM_ADMIN_ID,text:message,disable_web_page_preview:true})});
    const data=await response.json().catch(()=>({}));
    if(!response.ok||!data.ok)console.error("OXIDE acquisition notification failed:",data.description||response.status);
  }catch(error){console.error("OXIDE acquisition notification failed:",error);}
}

const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
async function authorize(request,env,initData=""){
  const auth=await authorizeAdmin(String(initData||request.headers.get("X-Telegram-Init-Data")||""),env);
  if(!auth.ok)return adminAuthResponse(auth);
  if(!auth.owner)return json({success:false,error:"OWNER_ONLY"},403);
  return null;
}
async function ensure(DB){
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_warrior_characters (id TEXT PRIMARY KEY,name TEXT NOT NULL,health INTEGER NOT NULL DEFAULT 100,defense INTEGER NOT NULL DEFAULT 100,strength INTEGER NOT NULL DEFAULT 100,image_key TEXT,image_url TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)").run();
  try{await DB.prepare("ALTER TABLE oxide_warrior_characters ADD COLUMN rarity TEXT NOT NULL DEFAULT 'common'").run();}catch(e){if(!String(e.message||e).toLowerCase().includes("duplicate column"))throw e;}
  for(const [column,definition] of [["unlock_method","TEXT NOT NULL DEFAULT 'points'"],["points_price","INTEGER NOT NULL DEFAULT 0"],["ads_required","INTEGER NOT NULL DEFAULT 3"]]){try{await DB.prepare("ALTER TABLE oxide_warrior_characters ADD COLUMN "+column+" "+definition).run();}catch(e){if(!String(e.message||e).toLowerCase().includes("duplicate column"))throw e;}}
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_warrior_characters(user_uuid TEXT NOT NULL,character_id TEXT NOT NULL,acquired_at INTEGER NOT NULL,PRIMARY KEY(user_uuid,character_id))").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_warrior_equipped(user_uuid TEXT PRIMARY KEY,character_id TEXT NOT NULL,updated_at INTEGER NOT NULL)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_warrior_ad_progress(user_uuid TEXT NOT NULL,character_id TEXT NOT NULL,completed_ads INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL,PRIMARY KEY(user_uuid,character_id))").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS adsgram_pending_offer(user_id TEXT PRIMARY KEY,offer TEXT NOT NULL,created_at INTEGER NOT NULL)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_warrior_character_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL)").run();
  const seeded=await DB.prepare("SELECT value FROM oxide_warrior_character_meta WHERE key='default_seeded'").first();
  if(!seeded){
    const now=Math.floor(Date.now()/1000);
    await DB.prepare("INSERT OR IGNORE INTO oxide_warrior_characters(id,name,health,defense,strength,image_key,image_url,created_at,updated_at) VALUES('default-warrior','المحارب الأساسي',100,100,100,NULL,'/character.gif',?,?)").bind(now,now).run();
    await DB.prepare("INSERT OR REPLACE INTO oxide_warrior_character_meta(key,value) VALUES('default_seeded','1')").run();
  }
}
export async function onRequestGet({request,env}){
  try{
    if(!env.DB)return json({success:false,error:"DATABASE_MISSING"},500);
    await ensure(env.DB);
    const rows=await env.DB.prepare("SELECT id,name,health,defense,strength,rarity,unlock_method AS unlockMethod,points_price AS pointsPrice,ads_required AS adsRequired,image_url AS imageUrl,created_at AS createdAt,updated_at AS updatedAt FROM oxide_warrior_characters ORDER BY CASE WHEN id='default-warrior' THEN 1 ELSE 0 END,created_at DESC").all();
    const userId=await getVisitor(request,env);
    if(!userId)return json({success:true,characters:rows.results||[],owned:[],adProgress:{},points:0,equippedCharacterId:"default-warrior"});
    const [ownedRows,progressRows,balance,equippedRow]=await Promise.all([
      env.DB.prepare("SELECT character_id FROM oxide_user_warrior_characters WHERE user_uuid=?").bind(userId).all(),
      env.DB.prepare("SELECT character_id,completed_ads FROM oxide_user_warrior_ad_progress WHERE user_uuid=?").bind(userId).all(),
      env.DB.prepare("SELECT points FROM users WHERE user_uuid=? AND status='active'").bind(userId).first(),
      env.DB.prepare("SELECT character_id FROM oxide_user_warrior_equipped WHERE user_uuid=?").bind(userId).first()
    ]);
    return json({success:true,characters:rows.results||[],owned:(ownedRows.results||[]).map(x=>x.character_id),adProgress:Object.fromEntries((progressRows.results||[]).map(x=>[x.character_id,Number(x.completed_ads||0)])),points:Number(balance?.points||0),equippedCharacterId:equippedRow?.character_id||"default-warrior"});
  }catch(e){console.error("skin characters list",e);return json({success:false,error:"LOAD_FAILED"},500);}
}
export async function onRequestPost({request,env}){
  let uploadedKey="";
  try{
    if(!env.DB)return json({success:false,error:"DATABASE_MISSING"},500);
    const form=await request.formData();
    const action=String(form.get("action")||"");
    await ensure(env.DB);
    if(action==="start-ad"){
      const userId=await getVisitor(request,env);if(!userId)return json({success:false,error:"NO_TELEGRAM_SESSION"},401);
      const id=String(form.get("id")||"");const character=await env.DB.prepare("SELECT id,unlock_method,ads_required FROM oxide_warrior_characters WHERE id=? AND id<>'default-warrior'").bind(id).first();
      if(!character||character.unlock_method!=="ads")return json({success:false,error:"CHARACTER_NOT_AVAILABLE"},404);
      const owned=await env.DB.prepare("SELECT 1 FROM oxide_user_warrior_characters WHERE user_uuid=? AND character_id=?").bind(userId,id).first();if(owned)return json({success:false,error:"ALREADY_OWNED"},409);
      const progress=await env.DB.prepare("SELECT completed_ads FROM oxide_user_warrior_ad_progress WHERE user_uuid=? AND character_id=?").bind(userId,id).first();
      if(Number(progress?.completed_ads||0)>=Number(character.ads_required))return json({success:false,error:"ADS_COMPLETE"},409);
      const now=Math.floor(Date.now()/1000);await env.DB.prepare("INSERT INTO adsgram_pending_offer(user_id,offer,created_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET offer=excluded.offer,created_at=excluded.created_at").bind(userId,"warrior:"+id,now).run();
      return json({success:true,completedAds:Number(progress?.completed_ads||0),requiredAds:Number(character.ads_required)});
    }
    if(action==="buy"){
      const userId=await getVisitor(request,env);if(!userId)return json({success:false,error:"NO_TELEGRAM_SESSION"},401);
      const id=String(form.get("id")||"");const character=await env.DB.prepare("SELECT id,points_price,unlock_method FROM oxide_warrior_characters WHERE id=? AND id<>'default-warrior'").bind(id).first();
      if(!character)return json({success:false,error:"CHARACTER_NOT_FOUND"},404);
      const owned=await env.DB.prepare("SELECT 1 FROM oxide_user_warrior_characters WHERE user_uuid=? AND character_id=?").bind(userId,id).first();if(owned)return json({success:true,alreadyOwned:true});
      const now=Math.floor(Date.now()/1000),cost=Math.max(0,Number(character.points_price||0)),ref=crypto.randomUUID();
      const results=await env.DB.batch([
        env.DB.prepare("INSERT OR IGNORE INTO oxide_user_warrior_characters(user_uuid,character_id,acquired_at) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM users WHERE user_uuid=? AND status='active' AND points>=?)").bind(userId,id,now,userId,cost),
        env.DB.prepare("UPDATE users SET points=points-?,updated_at=? WHERE user_uuid=? AND status='active' AND points>=? AND changes()=1").bind(cost,now,userId,cost),
        env.DB.prepare("INSERT INTO point_ledger(user_uuid,delta,balance_after,reason,reference_type,reference_id,created_at) SELECT user_uuid,?,points,'warrior_character_purchase','warrior_character',?,? FROM users WHERE user_uuid=? AND changes()=1").bind(-cost,ref,now,userId)
      ]);
      if(Number(results?.[0]?.meta?.changes||0)!==1||Number(results?.[1]?.meta?.changes||0)!==1||Number(results?.[2]?.meta?.changes||0)!==1)return json({success:false,error:"INSUFFICIENT_BALANCE"},409);
      const balance=await env.DB.prepare("SELECT points FROM users WHERE user_uuid=?").bind(userId).first();
      await notifyAdminAcquisition(env,env.DB,userId,(await env.DB.prepare("SELECT name FROM oxide_warrior_characters WHERE id=?").bind(id).first())?.name||id,"شخصية","شراء بعملة OXIDE COINS",now);
      return json({success:true,owned:true,points:Number(balance?.points||0)});
    }
    if(action==="equip"||action==="unequip"){
      const userId=await getVisitor(request,env);if(!userId)return json({success:false,error:"NO_TELEGRAM_SESSION"},401);
      const id=String(form.get("id")||"").trim();if(!id)return json({success:false,error:"INVALID_ID"},400);
      const character=await env.DB.prepare("SELECT id FROM oxide_warrior_characters WHERE id=?").bind(id).first();
      if(!character)return json({success:false,error:"CHARACTER_NOT_FOUND"},404);
      if(action==="equip"){
        if(id!=="default-warrior"){
          const owned=await env.DB.prepare("SELECT 1 FROM oxide_user_warrior_characters WHERE user_uuid=? AND character_id=?").bind(userId,id).first();
          if(!owned)return json({success:false,error:"CHARACTER_NOT_OWNED"},403);
        }
        await env.DB.prepare("INSERT INTO oxide_user_warrior_equipped(user_uuid,character_id,updated_at) VALUES(?,?,?) ON CONFLICT(user_uuid) DO UPDATE SET character_id=excluded.character_id,updated_at=excluded.updated_at").bind(userId,id,Math.floor(Date.now()/1000)).run();
        return json({success:true,equippedCharacterId:id});
      }
      if(id==="default-warrior")return json({success:false,error:"DEFAULT_CANNOT_BE_UNEQUIPPED"},400);
      const current=await env.DB.prepare("SELECT character_id FROM oxide_user_warrior_equipped WHERE user_uuid=?").bind(userId).first();
      if(current?.character_id!==id)return json({success:false,error:"NOT_EQUIPPED"},409);
      await env.DB.prepare("INSERT INTO oxide_user_warrior_equipped(user_uuid,character_id,updated_at) VALUES(?,?,?) ON CONFLICT(user_uuid) DO UPDATE SET character_id=excluded.character_id,updated_at=excluded.updated_at").bind(userId,"default-warrior",Math.floor(Date.now()/1000)).run();
      return json({success:true,equippedCharacterId:"default-warrior"});
    }
    const denied=await authorize(request,env,String(form.get("initData")||""));if(denied)return denied;
    if(action==="count-owners"){
      const id=String(form.get("id")||"").trim();if(!id)return json({success:false,error:"INVALID_ID"},400);
      const exists=await env.DB.prepare("SELECT 1 FROM oxide_warrior_characters WHERE id=?").bind(id).first();if(!exists)return json({success:false,error:"CHARACTER_NOT_FOUND"},404);
      const count=await env.DB.prepare("SELECT COUNT(DISTINCT user_uuid) AS total FROM oxide_user_warrior_characters WHERE character_id=?").bind(id).first();
      return json({success:true,owners:Number(count?.total||0)});
    }
    if(action==="clear-all-acquisitions"){
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_warrior_weapons(user_uuid TEXT NOT NULL,weapon_id TEXT NOT NULL,acquired_at INTEGER NOT NULL,PRIMARY KEY(user_uuid,weapon_id))").run();
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_warrior_equipped_weapon(user_uuid TEXT PRIMARY KEY,weapon_id TEXT NOT NULL,updated_at INTEGER NOT NULL)").run();
      const results=await env.DB.batch([
        env.DB.prepare("DELETE FROM oxide_user_warrior_characters"),
        env.DB.prepare("DELETE FROM oxide_user_warrior_equipped"),
        env.DB.prepare("DELETE FROM oxide_user_warrior_weapons"),
        env.DB.prepare("DELETE FROM oxide_user_warrior_equipped_weapon")
      ]);
      return json({success:true,deletedCharacters:Number(results?.[0]?.meta?.changes||0),deletedWeapons:Number(results?.[2]?.meta?.changes||0)});
    }
    if(action==="upload"){
      if(!env.PLATFORM_MEDIA)return json({success:false,error:"R2_BINDING_MISSING"},500);
      const file=form.get("file");
      if(!file||typeof file.arrayBuffer!=="function"||!file.size||file.size>20*1024*1024)return json({success:false,error:"INVALID_FILE_SIZE"},400);
      const types={"image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/gif":"gif"};
      const ext=types[file.type];if(!ext)return json({success:false,error:"INVALID_IMAGE_TYPE"},400);
      uploadedKey="warrior-characters/"+crypto.randomUUID()+"."+ext;
      await env.PLATFORM_MEDIA.put(uploadedKey,await file.arrayBuffer(),{httpMetadata:{contentType:file.type,cacheControl:"public, max-age=31536000, immutable"}});
      return json({success:true,imageKey:uploadedKey,imageUrl:"/api/skin-character-media?key="+encodeURIComponent(uploadedKey),mediaType:file.type});
    }
    if(action==="save"){
      const id=String(form.get("id")||"").trim();
      const name=String(form.get("name")||"").trim().slice(0,60);
      const health=Number(form.get("health")),defense=Number(form.get("defense")),strength=Number(form.get("strength"));
      const imageKey=String(form.get("imageKey")||"").trim();
      const allowedRarities=["common","uncommon","rare","legendary","very_rare","epic","diamond"];
      const rarity=String(form.get("rarity")||"common");
      const unlockMethod=String(form.get("unlockMethod")||"points"),pointsPrice=Math.floor(Number(form.get("pointsPrice")||0)),adsRequired=Math.floor(Number(form.get("adsRequired")||3));
      if(!["points","ads"].includes(unlockMethod)||!Number.isInteger(pointsPrice)||pointsPrice<0||pointsPrice>100000000||!Number.isInteger(adsRequired)||adsRequired<1||adsRequired>100)return json({success:false,error:"INVALID_UNLOCK_SETTINGS"},400);
      if(!allowedRarities.includes(rarity))return json({success:false,error:"INVALID_RARITY"},400);
      if(!name||![health,defense,strength].every(v=>Number.isInteger(v)&&v>=0&&v<=100000))return json({success:false,error:"INVALID_CHARACTER_DATA"},400);
      if(imageKey&&!/^warrior-characters\/[a-f0-9-]+\.(png|jpg|webp|gif)$/i.test(imageKey))return json({success:false,error:"INVALID_IMAGE"},400);
      const old=id?await env.DB.prepare("SELECT id,image_key,image_url FROM oxide_warrior_characters WHERE id=?").bind(id).first():null;
      if(id&&!old)return json({success:false,error:"CHARACTER_NOT_FOUND"},404);
      const now=Math.floor(Date.now()/1000);
      const key=imageKey||old?.image_key||null;
      const url=imageKey?"/api/skin-character-media?key="+encodeURIComponent(imageKey):(old?.image_url||"/character.gif");
      if(id){
        await env.DB.prepare("UPDATE oxide_warrior_characters SET name=?,health=?,defense=?,strength=?,rarity=?,unlock_method=?,points_price=?,ads_required=?,image_key=?,image_url=?,updated_at=? WHERE id=?").bind(name,health,defense,strength,rarity,unlockMethod,pointsPrice,adsRequired,key,url,now,id).run();
        if(imageKey&&old?.image_key&&old.image_key!==imageKey&&env.PLATFORM_MEDIA)await env.PLATFORM_MEDIA.delete(old.image_key).catch(()=>{});
        return json({success:true,id});
      }
      const newId=crypto.randomUUID();
      await env.DB.prepare("INSERT INTO oxide_warrior_characters(id,name,health,defense,strength,rarity,unlock_method,points_price,ads_required,image_key,image_url,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(newId,name,health,defense,strength,rarity,unlockMethod,pointsPrice,adsRequired,key,url,now,now).run();
      return json({success:true,id:newId});
    }
    if(action==="delete"){
      const id=String(form.get("id")||"").trim();if(!id)return json({success:false,error:"INVALID_ID"},400);
      const row=await env.DB.prepare("SELECT image_key FROM oxide_warrior_characters WHERE id=?").bind(id).first();
      if(!row)return json({success:false,error:"CHARACTER_NOT_FOUND"},404);
      await env.DB.prepare("DELETE FROM oxide_warrior_characters WHERE id=?").bind(id).run();
      if(row.image_key&&env.PLATFORM_MEDIA)await env.PLATFORM_MEDIA.delete(row.image_key).catch(()=>{});
      return json({success:true,deleted:true});
    }
    return json({success:false,error:"INVALID_ACTION"},400);
  }catch(e){console.error("skin characters action",e);if(uploadedKey&&env.PLATFORM_MEDIA)await env.PLATFORM_MEDIA.delete(uploadedKey).catch(()=>{});return json({success:false,error:"ACTION_FAILED"},500);}
}
