const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
export async function onRequestGet({env}){
 try{
  if(!env.DB)return json({success:false,error:"DATABASE_MISSING"},500);
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS oxide_warrior_weapons (id TEXT PRIMARY KEY,name TEXT NOT NULL,weapon_type TEXT NOT NULL,damage INTEGER NOT NULL DEFAULT 0,rarity TEXT NOT NULL DEFAULT 'common',unlock_method TEXT NOT NULL DEFAULT 'points',points_price INTEGER NOT NULL DEFAULT 0,ads_required INTEGER NOT NULL DEFAULT 3,hand_rule TEXT NOT NULL,image_key TEXT,image_url TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)").run();
  const rows=await env.DB.prepare("SELECT id,name,weapon_type AS weaponType,damage,rarity,hand_rule AS handRule,image_url AS imageUrl FROM oxide_warrior_weapons ORDER BY created_at DESC").all();
  return json({success:true,weapons:rows.results||[]});
 }catch(e){console.error("public warrior weapons",e);return json({success:false,error:"LOAD_FAILED"},500);}
}
