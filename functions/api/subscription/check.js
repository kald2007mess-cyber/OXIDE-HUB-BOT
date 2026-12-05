import { getVisitor, json } from "../_lib/session.js";
const CHANNELS=[{username:"@OxideHubOfficial",url:"https://t.me/OxideHubOfficial"},{username:"@oxidebeta_hub",url:"https://t.me/oxidebeta_hub"}];
async function isMember(token,chatId,userId){
 const r=await fetch("https://api.telegram.org/bot"+token+"/getChatMember",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:chatId,user_id:Number(userId)})});
 const d=await r.json().catch(()=>({}));
 if(!r.ok||!d.ok){const e=new Error(d.description||"TELEGRAM_API_ERROR");e.description=String(d.description||"");throw e;}
 const s=String(d.result?.status||"");
 return s==="creator"||s==="administrator"||s==="member"||(s==="restricted"&&d.result?.is_member===true);
}
export async function onRequestGet({request,env}){
 try{
  if(!env.DB||!env.SESSION_SECRET||!env.TELEGRAM_BOT_TOKEN)return json({success:false,error:"SERVER_CONFIGURATION_MISSING"},500);
  const uuid=await getVisitor(request,env);if(!uuid)return json({success:false,error:"NO_VISITOR_SESSION"},401);
  const user=await env.DB.prepare("SELECT t.telegram_user_id FROM telegram_identities t JOIN users u ON u.user_uuid=t.user_uuid WHERE t.user_uuid=? AND u.status='active' LIMIT 1").bind(uuid).first();
  if(!user?.telegram_user_id)return json({success:false,error:"TELEGRAM_IDENTITY_NOT_FOUND"},404);
  const channels=[];
  for(const c of CHANNELS){
   try{channels.push({url:c.url,joined:await isMember(env.TELEGRAM_BOT_TOKEN,c.username,user.telegram_user_id)});}
   catch(e){if(/chat not found|not enough rights|administrator rights/i.test(String(e.description||"")))return json({success:false,error:"BOT_NOT_ADMIN_OR_CHANNEL_UNAVAILABLE"},403);throw e;}
  }
  return json({success:true,subscribed:channels.every(c=>c.joined),channels});
 }catch(e){console.error("[OXIDE_SUBSCRIPTION_CHECK]",e?.message||e);return json({success:false,error:"SUBSCRIPTION_CHECK_FAILED"},502);}
}