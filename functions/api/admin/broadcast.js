import { authorizeAdmin, adminAuthResponse } from "../_lib/admin-auth.js";

function json(data,status=200){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});}
async function telegram(token,method,payload){
 const response=await fetch(`https://api.telegram.org/bot${token}/${method}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
 const data=await response.json().catch(()=>({}));
 if(!response.ok||!data.ok)throw new Error(data.description||"TELEGRAM_SEND_FAILED");
 return data.result;
}
async function ensure(DB){
 await DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_broadcast_jobs(
  id INTEGER PRIMARY KEY AUTOINCREMENT,body TEXT NOT NULL,media_type TEXT,media_file_id TEXT,
  channel_ids TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'queued',total INTEGER NOT NULL DEFAULT 0,
  sent INTEGER NOT NULL DEFAULT 0,failed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,finished_at INTEGER,error_details TEXT NOT NULL DEFAULT ''
 )`).run();
 await DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_broadcast_channels(
  id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,chat_id TEXT NOT NULL UNIQUE,
  enabled INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,photo_file_id TEXT
 )`).run();
 try{await DB.prepare("ALTER TABLE oxide_broadcast_channels ADD COLUMN photo_file_id TEXT").run();}catch{}
 try{await DB.prepare("ALTER TABLE oxide_broadcast_jobs ADD COLUMN channel_ids TEXT NOT NULL DEFAULT '[]'").run();}catch{}
 try{await DB.prepare("ALTER TABLE oxide_broadcast_jobs ADD COLUMN error_details TEXT NOT NULL DEFAULT ''").run();}catch{}
}
async function channelList(DB){
 const r=await DB.prepare("SELECT id,title,chat_id,enabled,created_at,photo_file_id FROM oxide_broadcast_channels ORDER BY id DESC").all();
 return r.results||[];
}
async function sendToUser(token,chatId,body,mediaType,fileId,maintenanceMode=false){
 const reply_markup={inline_keyboard:[[{text:"🚀 افتح بوت OXIDE HUB",url:"https://t.me/OxideHub_bot",style:"success"}]]};
 const extra=maintenanceMode?{}:{reply_markup};
 const announcementBody=maintenanceMode?String(body||""):"📢 هذا إعلان رسمي من إدارة OXIDE HUB\\n\\n"+String(body||"");
 if(mediaType==="photo")return telegram(token,"sendPhoto",{chat_id:chatId,photo:fileId,caption:announcementBody.slice(0,1024)||undefined,...extra});
 if(mediaType==="video")return telegram(token,"sendVideo",{chat_id:chatId,video:fileId,caption:announcementBody.slice(0,1024)||undefined,...extra});
 return telegram(token,"sendMessage",{chat_id:chatId,text:announcementBody,disable_web_page_preview:false,...extra});
}
async function ensureDeliveryStatus(DB){
 await DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_telegram_delivery_status(
  telegram_user_id TEXT PRIMARY KEY,user_uuid TEXT,state TEXT NOT NULL CHECK(state IN ('reachable','blocked')),
  checked_at INTEGER NOT NULL,error_text TEXT
 )`).run();
}
async function saveDeliveryStatus(DB,user,state,errorText=""){
 await ensureDeliveryStatus(DB);
 await DB.prepare(`INSERT INTO oxide_telegram_delivery_status(telegram_user_id,user_uuid,state,checked_at,error_text)
  VALUES(?,?,?,?,?)
  ON CONFLICT(telegram_user_id) DO UPDATE SET user_uuid=excluded.user_uuid,state=excluded.state,
  checked_at=excluded.checked_at,error_text=excluded.error_text`)
  .bind(String(user.chat_id),String(user.user_uuid||""),state,Math.floor(Date.now()/1000),String(errorText).slice(0,500)||null).run();
}
async function notifyBlockedUser(env,user,errorText){
 const DB=env.DB;
 await ensureDeliveryStatus(DB);
 const previous=await DB.prepare("SELECT state FROM oxide_telegram_delivery_status WHERE telegram_user_id=?").bind(String(user.chat_id)).first();
 await saveDeliveryStatus(DB,user,"blocked",errorText);
 if(previous?.state==="blocked")return;
 const [profile,missions,ads,adsgram]=await Promise.all([
  DB.prepare(`SELECT u.points,p.first_name,p.last_name,p.username,u.public_id
   FROM users u LEFT JOIN oxide_profiles p ON p.user_uuid=u.user_uuid
   WHERE u.user_uuid=? LIMIT 1`).bind(String(user.user_uuid)).first().catch(()=>null),
  DB.prepare(`SELECT
    (SELECT COUNT(*) FROM mission_submissions WHERE user_id=? AND status='approved')+
    (SELECT COUNT(*) FROM telegram_channel_claims WHERE user_id=?) AS total`)
   .bind(String(user.user_uuid),String(user.user_uuid)).first().catch(()=>null),
  DB.prepare("SELECT completed_ads FROM reward_ad_cycles WHERE user_id=?").bind(String(user.user_uuid)).first().catch(()=>null),
  DB.prepare("SELECT COUNT(*) AS total FROM adsgram_ad_analytics WHERE user_id=? AND event_type='completion'").bind(String(user.user_uuid)).first().catch(()=>null)
 ]);
 const name=[profile?.first_name,profile?.last_name].filter(Boolean).join(" ")||"غير متوفر";
 const username=profile?.username?"@"+profile.username:"غير متوفر";
 const lines=[
  "🚫 مستخدم حظر بوت OXIDE HUB",
  "🆔 Telegram ID: "+String(user.chat_id),
  "👤 الاسم: "+name,
  "🔗 Username: "+username,
  "🪪 OX ID: "+String(profile?.public_id||"غير متوفر"),
  "💎 رصيد OX: "+String(Number(profile?.points||0)),
  "📋 المهام المكتملة: "+String(Number(missions?.total||0)),
  "📺 إعلانات الدورة: "+String(Number(ads?.completed_ads||0))+"/10",
  "🎬 إعلانات AdsGram المكتملة: "+String(Number(adsgram?.total||0)),
  "🕒 وقت الاكتشاف: "+new Date().toLocaleString("en-GB",{timeZone:"Africa/Algiers",hour12:false}),
  "⚠️ سبب Telegram: "+String(errorText).slice(0,250)
 ];
 const recipient=env.OXIDE_OWNER_TELEGRAM_ID||env.TELEGRAM_ADMIN_ID;
 if(recipient&&env.TELEGRAM_BOT_TOKEN){
  await telegram(env.TELEGRAM_BOT_TOKEN,"sendMessage",{chat_id:String(recipient),text:lines.join("\n")}).catch(e=>console.error("[OXIDE_BLOCK_NOTICE]",e?.message||e));
 }
}
async function runBroadcast(env,jobId,body,mediaType,fileId,channelIds=[],maintenanceMode=false){
 const DB=env.DB;
 try{
  await DB.prepare("UPDATE oxide_broadcast_jobs SET status='sending' WHERE id=?").bind(jobId).run();
  const ids=channelIds.map(Number).filter(Number.isSafeInteger);
  let channels=[];
  if(ids.length){
   const marks=ids.map(()=>"?").join(",");
   const selected=await DB.prepare(`SELECT id,title,chat_id FROM oxide_broadcast_channels WHERE enabled=1 AND id IN (${marks})`).bind(...ids).all();
   channels=selected.results||[];
  }
  const users=await DB.prepare(`SELECT DISTINCT ti.telegram_user_id AS chat_id,ti.user_uuid
   FROM telegram_identities ti INNER JOIN users u ON u.user_uuid=ti.user_uuid
   LEFT JOIN oxide_telegram_delivery_status ds ON ds.telegram_user_id=ti.telegram_user_id
   WHERE u.status='active' AND COALESCE(ds.state,'reachable') <> 'blocked'
   ORDER BY ti.telegram_user_id`).all();
  const recipients=users.results||[];
  const total=recipients.length+channels.length;
  await DB.prepare("UPDATE oxide_broadcast_jobs SET total=? WHERE id=?").bind(total,jobId).run();
  let sent=0,failed=0;const deliveryErrors=[];
  // CHANNELS FIRST: publish to selected channels before processing the user list.
  for(const channel of channels){
   try{
    await sendToUser(env.TELEGRAM_BOT_TOKEN,String(channel.chat_id),body,mediaType,fileId,maintenanceMode);
    sent++;
    deliveryErrors.push("CHANNEL_OK "+channel.title+" ("+channel.chat_id+")");
   }catch(error){
    failed++;
    deliveryErrors.push("CHANNEL "+channel.title+" ("+channel.chat_id+"): "+String(error?.message||error).slice(0,350));
   }
   await DB.prepare("UPDATE oxide_broadcast_jobs SET sent=?,failed=?,error_details=? WHERE id=?")
    .bind(sent,failed,deliveryErrors.join('\\n').slice(0,4000),jobId).run();
   await new Promise(resolve=>setTimeout(resolve,80));
  }
  // Only after channel attempts finish, start sending to private bot users.
  for(const user of recipients){
   try{
    await sendToUser(env.TELEGRAM_BOT_TOKEN,String(user.chat_id),body,mediaType,fileId,maintenanceMode);
    sent++;
    await saveDeliveryStatus(DB,user,"reachable");
   }catch(error){
    failed++;
    const reason=String(error?.message||error);
    deliveryErrors.push("USER "+String(user.chat_id)+": "+reason.slice(0,350));
    if(/bot was blocked by the user/i.test(reason))await notifyBlockedUser(env,user,reason);
   }
   if((sent+failed)%5===0)await DB.prepare("UPDATE oxide_broadcast_jobs SET sent=?,failed=?,error_details=? WHERE id=?")
    .bind(sent,failed,deliveryErrors.join('\\n').slice(0,4000),jobId).run();
   await new Promise(resolve=>setTimeout(resolve,45));
  }
  await DB.prepare("UPDATE oxide_broadcast_jobs SET sent=?,failed=?,error_details=?,status='completed',finished_at=? WHERE id=?")
   .bind(sent,failed,deliveryErrors.join('\\n').slice(0,4000),Math.floor(Date.now()/1000),jobId).run();
 }catch(error){
  const reason=String(error?.message||error||"BROADCAST_FAILED").slice(0,500);
  await DB.prepare("UPDATE oxide_broadcast_jobs SET status='failed',error_details=?,sent=COALESCE(sent,0),finished_at=? WHERE id=?")
   .bind("BROADCAST_WORKER_ERROR: "+reason,Math.floor(Date.now()/1000),jobId).run().catch(()=>{});
 }
}
// Queue a one-time maintenance notice using the same durable broadcast job tracking.
export async function queueMaintenanceBroadcast(context,message){
 const env=context?.env;
 if(!env?.DB||!env?.TELEGRAM_BOT_TOKEN||typeof context.waitUntil!=="function")throw new Error("MAINTENANCE_BROADCAST_UNAVAILABLE");
 await ensure(env.DB);
 const now=Math.floor(Date.now()/1000);
 const created=await env.DB.prepare("INSERT INTO oxide_broadcast_jobs(body,media_type,media_file_id,channel_ids,status,created_at) VALUES(?,NULL,NULL,'[]','queued',?)")
  .bind(String(message||"").slice(0,4000),now).run();
 const jobId=Number(created.meta?.last_row_id||0);
 if(!jobId)throw new Error("MAINTENANCE_BROADCAST_JOB_CREATE_FAILED");
 context.waitUntil(runBroadcast(env,jobId,String(message||"").slice(0,4000),null,null,[],true));
 return {jobId};
}

export async function onRequestPost(context){
 const {request,env}=context;
 try{
  if(!env.DB||!env.TELEGRAM_BOT_TOKEN||!env.TELEGRAM_ADMIN_ID)return json({success:false,error:"SERVER_CONFIGURATION_MISSING"},500);
  const contentType=request.headers.get("Content-Type")||"";
  let initData="",body="",mediaType=null,file=null,channelIds=[];
  if(contentType.includes("application/json")){
   const data=await request.json().catch(()=>({}));
   initData=String(data.initData||"");
   const auth=await authorizeAdmin(initData,env,"broadcast");
   if(!auth.ok)return adminAuthResponse(auth);
   
   await ensure(env.DB);
   const action=String(data.action||"");
   if(action==="channel_list")return json({success:true,channels:await channelList(env.DB)});
   if(action==="channel_save"){
    let input=String(data.chat_id||"").trim();
    try{
     const candidate=input.startsWith("t.me/")?"https://"+input:input;
     const parsed=new URL(candidate);
     if(["t.me","www.t.me"].includes(parsed.hostname.toLowerCase())){
      const segment=parsed.pathname.split("/").filter(Boolean)[0]||"";
      if(/^[A-Za-z0-9_]{5,}$/.test(segment))input="@"+segment;
     }
    }catch{}
    if(/^@[A-Za-z0-9_]{5,}$/i.test(input)){} 
    else if(!/^-100[0-9]{5,}$/.test(input))return json({success:false,error:"INVALID_CHANNEL_LINK"},400);
    let chat;
    try{chat=await telegram(env.TELEGRAM_BOT_TOKEN,"getChat",{chat_id:input});}
    catch(error){return json({success:false,error:"CHANNEL_LOOKUP_FAILED",detail:String(error.message||"").slice(0,180)},400);}
    if(!["channel","supergroup","group"].includes(chat.type))return json({success:false,error:"NOT_A_CHANNEL_OR_GROUP"},400);
    const chatId=String(chat.id);
    const title=String(chat.title||data.title||"Telegram channel").slice(0,100);
    const photoFileId=chat.photo?.big_file_id||chat.photo?.small_file_id||null;
    const now=Math.floor(Date.now()/1000);
    await env.DB.prepare("INSERT INTO oxide_broadcast_channels(title,chat_id,enabled,created_at,photo_file_id) VALUES(?,?,1,?,?) ON CONFLICT(chat_id) DO UPDATE SET title=excluded.title,enabled=1,photo_file_id=excluded.photo_file_id").bind(title,chatId,now,photoFileId).run();
    return json({success:true,channels:await channelList(env.DB)});
   }
   if(action==="channel_toggle"){
    await env.DB.prepare("UPDATE oxide_broadcast_channels SET enabled=? WHERE id=?").bind(Number(data.enabled)?1:0,Number(data.id)).run();
    return json({success:true,channels:await channelList(env.DB)});
   }
   if(action==="channel_delete"){
    await env.DB.prepare("DELETE FROM oxide_broadcast_channels WHERE id=?").bind(Number(data.id)).run();
    return json({success:true,channels:await channelList(env.DB)});
   }
   return json({success:false,error:"INVALID_ACTION"},400);
  }
  if(contentType.includes("multipart/form-data")){
   const form=await request.formData();
   initData=String(form.get("initData")||"");
   body=String(form.get("message")||"").trim();
   file=form.get("media");
   try{channelIds=JSON.parse(String(form.get("channelIds")||"[]"));}catch{channelIds=[];}
   if(!Array.isArray(channelIds))channelIds=[];
  }else{
   const data=await request.json().catch(()=>({}));
   initData=String(data.initData||"");body=String(data.message||"").trim();
  }
  const auth=await authorizeAdmin(initData,env,"broadcast");
  if(!auth.ok)return adminAuthResponse(auth);
  
  if(body.length>4000)return json({success:false,error:"MESSAGE_TOO_LONG"},400);
  if(!body&&!file)return json({success:false,error:"EMPTY_POST"},400);
  let fileId=null;
  if(file&&typeof file==="object"&&typeof file.arrayBuffer==="function"&&file.size>0){
   if(body.length>1024)return json({success:false,error:"CAPTION_TOO_LONG"},400);
   if(file.size>50*1024*1024)return json({success:false,error:"MEDIA_TOO_LARGE"},413);
   if(file.type.startsWith("image/"))mediaType="photo";
   else if(file.type.startsWith("video/"))mediaType="video";
   else return json({success:false,error:"UNSUPPORTED_MEDIA"},400);
   const upload=new FormData();upload.append("chat_id",String(env.TELEGRAM_ADMIN_ID));upload.append(mediaType,file,file.name||("oxide-post."+(mediaType==="photo"?"jpg":"mp4")));
   const response=await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${mediaType==="photo"?"sendPhoto":"sendVideo"}`,{method:"POST",body:upload});
   const result=await response.json().catch(()=>({}));
   if(!response.ok||!result.ok)throw new Error(result.description||"MEDIA_UPLOAD_FAILED");
   const sent=result.result;
   fileId=mediaType==="photo"?sent.photo?.[sent.photo.length-1]?.file_id:sent.video?.file_id;
   if(!fileId)throw new Error("MEDIA_FILE_ID_MISSING");
   // Remove the staging message from the administrator chat after obtaining Telegram's reusable file_id.
   await telegram(env.TELEGRAM_BOT_TOKEN,"deleteMessage",{chat_id:env.TELEGRAM_ADMIN_ID,message_id:sent.message_id}).catch(()=>{});
  }
  await ensure(env.DB);
  const safeChannelIds=channelIds.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0);
  const now=Math.floor(Date.now()/1000);
  const created=await env.DB.prepare("INSERT INTO oxide_broadcast_jobs(body,media_type,media_file_id,channel_ids,status,created_at) VALUES(?,?,?,?,'queued',?)")
   .bind(body,mediaType,fileId,JSON.stringify(safeChannelIds),now).run();
  const jobId=Number(created.meta?.last_row_id||0);
  if(!jobId)return json({success:false,error:"BROADCAST_JOB_CREATE_FAILED"},500);
  // Cloudflare Pages must run delivery in the background; never hold the admin fetch open
  // while Telegram messages are sent to every user.
  if(typeof context?.waitUntil!=="function"){
   await env.DB.prepare("UPDATE oxide_broadcast_jobs SET status='failed',error_details=? WHERE id=?")
    .bind("BACKGROUND_EXECUTION_UNAVAILABLE",jobId).run();
   return json({success:false,error:"BACKGROUND_EXECUTION_UNAVAILABLE",jobId},503);
  }
  context.waitUntil(runBroadcast(env,jobId,body,mediaType,fileId,safeChannelIds));
  const total=await env.DB.prepare("SELECT COUNT(DISTINCT ti.telegram_user_id) AS total FROM telegram_identities ti INNER JOIN users u ON u.user_uuid=ti.user_uuid WHERE u.status='active'").first();
  let channelTotal=0;
  if(safeChannelIds.length){const marks=safeChannelIds.map(()=>"?").join(",");const selected=await env.DB.prepare(`SELECT COUNT(*) AS total FROM oxide_broadcast_channels WHERE enabled=1 AND id IN (${marks})`).bind(...safeChannelIds).first();channelTotal=Number(selected?.total||0);}
  return json({success:true,jobId,total:Number(total?.total||0)+channelTotal,userTotal:Number(total?.total||0),channelTotal,status:"queued"});
 }catch(error){return json({success:false,error:"BROADCAST_FAILED",detail:String(error?.message||"").slice(0,180)},500);}
}
export async function onRequestGet({request,env}){
 try{
  const url=new URL(request.url),initData=url.searchParams.get("initData")||"";
  const auth=await authorizeAdmin(initData,env,"broadcast");
  if(!auth.ok)return adminAuthResponse(auth);
  
  await ensure(env.DB);
  if(url.searchParams.get("action")==="channel_photo"){
   const channelId=Number(url.searchParams.get("id"));
   const channel=await env.DB.prepare("SELECT photo_file_id FROM oxide_broadcast_channels WHERE id=?").bind(channelId).first();
   if(!channel?.photo_file_id)return new Response("Photo unavailable",{status:404});
   const file=await telegram(env.TELEGRAM_BOT_TOKEN,"getFile",{file_id:channel.photo_file_id});
   const imageResponse=await fetch("https://api.telegram.org/file/bot"+env.TELEGRAM_BOT_TOKEN+"/"+file.file_path);
   if(!imageResponse.ok)return new Response("Photo unavailable",{status:404});
   return new Response(imageResponse.body,{headers:{"Content-Type":imageResponse.headers.get("Content-Type")||"image/jpeg","Cache-Control":"private, max-age=3600"}});
  }
  const job=await env.DB.prepare("SELECT id,status,total,sent,failed,created_at,finished_at,error_details FROM oxide_broadcast_jobs ORDER BY id DESC LIMIT 1").first();
  return json({success:true,job:job||null});
 }catch{return json({success:false,error:"BROADCAST_STATUS_FAILED"},500);}
}
