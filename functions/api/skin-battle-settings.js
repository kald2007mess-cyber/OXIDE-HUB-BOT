import { authorizeAdmin, adminAuthResponse } from "./_lib/admin-auth.js";

const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
async function ensure(DB){
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_battle_settings (key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL)").run();
 await DB.prepare("INSERT OR IGNORE INTO oxide_battle_settings(key,value,updated_at) VALUES('requirements_enabled','1',?)").bind(Math.floor(Date.now()/1000)).run();
}
export async function onRequestGet({env}){
 try{
  if(!env.DB)return json({success:false,error:"DATABASE_MISSING"},500);
  await ensure(env.DB);
  const row=await env.DB.prepare("SELECT value FROM oxide_battle_settings WHERE key='requirements_enabled'").first();
  return json({success:true,enabled:String(row?.value??"1")==="1"});
 }catch{return json({success:false,error:"BATTLE_SETTINGS_LOAD_FAILED"},500);}
}
export async function onRequestPost({request,env}){
 try{
  if(!env.DB)return json({success:false,error:"DATABASE_MISSING"},500);
  const body=await request.json().catch(()=>({}));
  const auth=await authorizeAdmin(String(body.initData||request.headers.get("X-Telegram-Init-Data")||""),env);
  if(!auth.ok)return adminAuthResponse(auth);
  if(!auth.owner)return json({success:false,error:"OWNER_ONLY"},403);
  if(typeof body.enabled!=="boolean")return json({success:false,error:"INVALID_VALUE"},400);
  await ensure(env.DB);
  await env.DB.prepare("UPDATE oxide_battle_settings SET value=?,updated_at=? WHERE key='requirements_enabled'").bind(body.enabled?"1":"0",Math.floor(Date.now()/1000)).run();
  return json({success:true,enabled:body.enabled});
 }catch{return json({success:false,error:"BATTLE_SETTINGS_SAVE_FAILED"},500);}
}
