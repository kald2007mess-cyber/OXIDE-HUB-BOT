import { authorizeAdmin, adminAuthResponse } from "./_lib/admin-auth.js";

const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
async function authorize(request,env,initData=""){
  const auth=await authorizeAdmin(String(initData||request.headers.get("X-Telegram-Init-Data")||""),env);
  if(!auth.ok)return adminAuthResponse(auth);
  if(!auth.owner)return json({success:false,error:"OWNER_ONLY"},403);
  return null;
}
async function ensure(DB){
  await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_warrior_weapons (id TEXT PRIMARY KEY,name TEXT NOT NULL,weapon_type TEXT NOT NULL,damage INTEGER NOT NULL DEFAULT 0,rarity TEXT NOT NULL DEFAULT 'common',unlock_method TEXT NOT NULL DEFAULT 'points',points_price INTEGER NOT NULL DEFAULT 0,ads_required INTEGER NOT NULL DEFAULT 3,hand_rule TEXT NOT NULL,image_key TEXT,image_url TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)").run();
}
const types={
  hammer:{label:"مطرقة",hand:"بيد واحدة"},
  pistol:{label:"مسدس",hand:"بيد واحدة"},
  smg:{label:"رشاش",hand:"بكلتا اليدين"},
  assault:{label:"سلاح هجوم",hand:"بكلتا اليدين"},
  sniper:{label:"قناصة",hand:"بيد واحدة + على الكتف"}
};
const rarities=["common","uncommon","rare","very_rare","legendary","epic","diamond"];
export async function onRequestGet({request,env}){
  try{
    const denied=await authorize(request,env);if(denied)return denied;
    if(!env.DB)return json({success:false,error:"DATABASE_MISSING"},500);
    await ensure(env.DB);
    const rows=await env.DB.prepare("SELECT id,name,weapon_type AS weaponType,damage,rarity,unlock_method AS unlockMethod,points_price AS pointsPrice,ads_required AS adsRequired,hand_rule AS handRule,image_url AS imageUrl,created_at AS createdAt,updated_at AS updatedAt FROM oxide_warrior_weapons ORDER BY created_at DESC").all();
    return json({success:true,weapons:rows.results||[]});
  }catch(e){console.error("skin weapons list",e);return json({success:false,error:"LOAD_FAILED"},500);}
}
export async function onRequestPost({request,env}){
  let uploadedKey="";
  try{
    if(!env.DB)return json({success:false,error:"DATABASE_MISSING"},500);
    const form=await request.formData();
    const denied=await authorize(request,env,String(form.get("initData")||""));if(denied)return denied;
    await ensure(env.DB);
    const action=String(form.get("action")||"");
    if(action==="upload"){
      if(!env.PLATFORM_MEDIA)return json({success:false,error:"R2_BINDING_MISSING"},500);
      const file=form.get("file");
      if(!file||typeof file.arrayBuffer!=="function"||!file.size||file.size>20*1024*1024)return json({success:false,error:"INVALID_FILE_SIZE"},400);
      const types={"image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/gif":"gif"};
      const ext=types[file.type];if(!ext)return json({success:false,error:"INVALID_IMAGE_TYPE"},400);
      uploadedKey="warrior-weapons/"+crypto.randomUUID()+"."+ext;
      await env.PLATFORM_MEDIA.put(uploadedKey,await file.arrayBuffer(),{httpMetadata:{contentType:file.type,cacheControl:"public, max-age=31536000, immutable"}});
      return json({success:true,imageKey:uploadedKey,imageUrl:"/api/skin-weapon-media?key="+encodeURIComponent(uploadedKey)});
    }
    if(action==="save"){
      const id=String(form.get("id")||"").trim(),name=String(form.get("name")||"").trim().slice(0,60);
      const weaponType=String(form.get("weaponType")||""),damage=Number(form.get("damage"));
      const rarity=String(form.get("rarity")||"common"),unlockMethod=String(form.get("unlockMethod")||"points");
      const pointsPrice=Math.floor(Number(form.get("pointsPrice")||0)),adsRequired=Math.floor(Number(form.get("adsRequired")||3));
      const imageKey=String(form.get("imageKey")||"").trim();
      if(!name||!types[weaponType]||!Number.isInteger(damage)||damage<0||damage>100000)return json({success:false,error:"INVALID_WEAPON_DATA"},400);
      if(!rarities.includes(rarity)||!["points","ads"].includes(unlockMethod)||!Number.isInteger(pointsPrice)||pointsPrice<0||pointsPrice>100000000||!Number.isInteger(adsRequired)||adsRequired<1||adsRequired>100)return json({success:false,error:"INVALID_UNLOCK_SETTINGS"},400);
      if(imageKey&&!/^warrior-weapons\/[a-f0-9-]+\.(png|jpg|webp|gif)$/i.test(imageKey))return json({success:false,error:"INVALID_IMAGE"},400);
      const old=id?await env.DB.prepare("SELECT id,image_key,image_url FROM oxide_warrior_weapons WHERE id=?").bind(id).first():null;
      if(id&&!old)return json({success:false,error:"WEAPON_NOT_FOUND"},404);
      const now=Math.floor(Date.now()/1000),key=imageKey||old?.image_key||null;
      const url=imageKey?"/api/skin-weapon-media?key="+encodeURIComponent(imageKey):(old?.image_url||"");
      if(!url)return json({success:false,error:"IMAGE_REQUIRED"},400);
      const hand=types[weaponType].hand;
      if(id){
        await env.DB.prepare("UPDATE oxide_warrior_weapons SET name=?,weapon_type=?,damage=?,rarity=?,unlock_method=?,points_price=?,ads_required=?,hand_rule=?,image_key=?,image_url=?,updated_at=? WHERE id=?").bind(name,weaponType,damage,rarity,unlockMethod,pointsPrice,adsRequired,hand,key,url,now,id).run();
        if(imageKey&&old?.image_key&&old.image_key!==imageKey&&env.PLATFORM_MEDIA)await env.PLATFORM_MEDIA.delete(old.image_key).catch(()=>{});
        return json({success:true,id});
      }
      const newId=crypto.randomUUID();
      await env.DB.prepare("INSERT INTO oxide_warrior_weapons(id,name,weapon_type,damage,rarity,unlock_method,points_price,ads_required,hand_rule,image_key,image_url,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(newId,name,weaponType,damage,rarity,unlockMethod,pointsPrice,adsRequired,hand,key,url,now,now).run();
      return json({success:true,id:newId});
    }
    if(action==="count-owners"){
      const id=String(form.get("id")||"").trim();if(!id)return json({success:false,error:"INVALID_ID"},400);
      const exists=await env.DB.prepare("SELECT 1 FROM oxide_warrior_weapons WHERE id=?").bind(id).first();if(!exists)return json({success:false,error:"WEAPON_NOT_FOUND"},404);
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_warrior_weapons(user_uuid TEXT NOT NULL,weapon_id TEXT NOT NULL,acquired_at INTEGER NOT NULL,PRIMARY KEY(user_uuid,weapon_id))").run();
      const count=await env.DB.prepare("SELECT COUNT(DISTINCT user_uuid) AS total FROM oxide_user_warrior_weapons WHERE weapon_id=?").bind(id).first();
      return json({success:true,owners:Number(count?.total||0)});
    }
    if(action==="delete"){
      const id=String(form.get("id")||"").trim();if(!id)return json({success:false,error:"INVALID_ID"},400);
      const row=await env.DB.prepare("SELECT image_key FROM oxide_warrior_weapons WHERE id=?").bind(id).first();
      if(!row)return json({success:false,error:"WEAPON_NOT_FOUND"},404);
      await env.DB.prepare("DELETE FROM oxide_warrior_weapons WHERE id=?").bind(id).run();
      if(row.image_key&&env.PLATFORM_MEDIA)await env.PLATFORM_MEDIA.delete(row.image_key).catch(()=>{});
      return json({success:true,deleted:true});
    }
    return json({success:false,error:"INVALID_ACTION"},400);
  }catch(e){console.error("skin weapons action",e);if(uploadedKey&&env.PLATFORM_MEDIA)await env.PLATFORM_MEDIA.delete(uploadedKey).catch(()=>{});return json({success:false,error:"ACTION_FAILED"},500);}
}
