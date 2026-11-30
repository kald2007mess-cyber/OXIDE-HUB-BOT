import { getVisitor } from "./_lib/session.js";

const OFFERS={beta:"beta_ads",android:"android_ads",ios:"ios_ads",beta_pc:"beta_pc_ads"};
// Temporary switch: keep the Yoto integration in the repository, but bypass its gate.
const YOTO_GATE_ENABLED = false;
function out(data,status=200){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});}
async function ensure(DB){
 await DB.prepare("CREATE TABLE IF NOT EXISTS platform_delivery_config (offer TEXT PRIMARY KEY, message TEXT NOT NULL DEFAULT '', files_json TEXT NOT NULL DEFAULT '[]', updated_at INTEGER NOT NULL DEFAULT 0)").run();
 const cols=await DB.prepare("PRAGMA table_info(platform_delivery_config)").all();
 if(!(cols.results||[]).some(c=>c.name==="published"))await DB.prepare("ALTER TABLE platform_delivery_config ADD COLUMN published INTEGER NOT NULL DEFAULT 1").run();if(!(cols.results||[]).some(c=>c.name==="delivery_mode"))await DB.prepare("ALTER TABLE platform_delivery_config ADD COLUMN delivery_mode TEXT NOT NULL DEFAULT 'file'").run();if(!(cols.results||[]).some(c=>c.name==="delivery_url"))await DB.prepare("ALTER TABLE platform_delivery_config ADD COLUMN delivery_url TEXT NOT NULL DEFAULT ''").run();
 await DB.prepare("CREATE TABLE IF NOT EXISTS beta_delivery_config (id INTEGER PRIMARY KEY CHECK(id=1), message TEXT NOT NULL DEFAULT '', files_json TEXT NOT NULL DEFAULT '[]', updated_at INTEGER NOT NULL DEFAULT 0)").run();
 await DB.prepare("INSERT OR IGNORE INTO platform_delivery_config(offer,message,files_json,updated_at) SELECT 'beta',message,files_json,updated_at FROM beta_delivery_config WHERE id=1").run();
 const legacy=await DB.prepare("SELECT message,files_json,updated_at FROM beta_delivery_config WHERE id=1").first();
 const current=await DB.prepare("SELECT message,files_json FROM platform_delivery_config WHERE offer='beta'").first();
 if(legacy&&current&&(!String(current.message||'').trim()||String(current.files_json||'[]')==='[]')&&(String(legacy.message||'').trim()||String(legacy.files_json||'[]')!=='[]')){
  await DB.prepare("UPDATE platform_delivery_config SET message=?,files_json=?,published=1,updated_at=? WHERE offer='beta'").bind(legacy.message||'',legacy.files_json||'[]',Number(legacy.updated_at||Math.floor(Date.now()/1000))).run();
 }
 for(const offer of ['beta','android','ios','beta_pc'])await DB.prepare("INSERT OR IGNORE INTO platform_delivery_config(offer,message,files_json,updated_at) VALUES(?, '', '[]', 0)").bind(offer).run();
 // Repair older BETA rows that contain saved content but were left unpublished by the previous save flow.
 await DB.prepare("UPDATE platform_delivery_config SET published=1 WHERE offer='beta' AND COALESCE(published,0)<>1 AND (TRIM(COALESCE(message,''))<>'' OR (COALESCE(files_json,'[]') NOT IN ('','[]')))").run();
}
function mimeFromName(name){const ext=String(name||"").toLowerCase().split(".").pop();return ({png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",webp:"image/webp",gif:"image/gif",mp4:"video/mp4",webm:"video/webm",mov:"video/quicktime",pdf:"application/pdf",zip:"application/zip"})[ext]||"application/octet-stream";}
async function getRequiredDownloadChannels(DB) {
 await DB.prepare(`CREATE TABLE IF NOT EXISTS platform_download_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,chat_id TEXT NOT NULL,join_url TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL
 )`).run();
 await DB.prepare("CREATE TABLE IF NOT EXISTS platform_download_channel_state (id INTEGER PRIMARY KEY CHECK(id=1), initialized INTEGER NOT NULL DEFAULT 1)").run();
 const state=await DB.prepare("SELECT initialized FROM platform_download_channel_state WHERE id=1").first();
 if(!state){
  const count=await DB.prepare("SELECT COUNT(*) AS total FROM platform_download_channels").first();
  const now=Math.floor(Date.now()/1000);
  if(Number(count?.total||0)===0)await DB.prepare("INSERT INTO platform_download_channels(title,chat_id,join_url,enabled,created_at,updated_at) VALUES('OXIDE HUB','@OxideHubOfficial','https://t.me/OxideHubOfficial',1,?,?)").bind(now,now).run();
  await DB.prepare("INSERT OR IGNORE INTO platform_download_channel_state(id,initialized) VALUES(1,1)").run();
 }
 const result=await DB.prepare("SELECT id,title,chat_id,join_url FROM platform_download_channels WHERE enabled=1 ORDER BY id ASC").all();
 return result.results||[];
}
async function channelMembership(userId,DB,env){
 if(!env.TELEGRAM_BOT_TOKEN)return{error:"TELEGRAM_BOT_TOKEN_MISSING"};
 const channels=await getRequiredDownloadChannels(DB),missing=[],all=[];
 for(const channel of channels){
  const response=await fetch("https://api.telegram.org/bot"+env.TELEGRAM_BOT_TOKEN+"/getChatMember",{
   method:"POST",headers:{"Content-Type":"application/json"},
   body:JSON.stringify({chat_id:String(channel.chat_id),user_id:Number(userId)})
  });
  const data=await response.json().catch(()=>null);
  if(!response.ok||!data?.ok||!data.result)return{error:"CHANNEL_CHECK_UNAVAILABLE"};
  const member=data.result,status=String(member.status||"");
  const joined=["creator","administrator","member"].includes(status)||(status==="restricted"&&member.is_member===true);
  const item={id:Number(channel.id),title:String(channel.title),join_url:String(channel.join_url),joined};
  all.push(item);if(!joined)missing.push(item);
 }
 return{joined:missing.length===0,channels:all,missingChannels:missing};
}
async function authorizedUser(request,env,offer){
 const user=await getVisitor(request,env);if(!user)return{error:out({success:false,error:"NO_TELEGRAM_SESSION"},401)};
 const identity=await env.DB.prepare("SELECT telegram_user_id FROM telegram_identities WHERE user_uuid=? LIMIT 1").bind(user).first();
 if(!identity?.telegram_user_id)return{error:out({success:false,error:"TELEGRAM_ID_NOT_FOUND"},403)};
 const membership=await channelMembership(identity.telegram_user_id,env.DB,env);
 if(membership.error)return{error:out({success:false,error:membership.error},503)};
 if(!membership.joined)return{error:out({success:false,subscriptionRequired:true,error:"CHANNEL_SUBSCRIPTION_REQUIRED",channels:membership.channels||[],missingChannels:membership.missingChannels||[]},403)};
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS oxide_go_access(user_uuid TEXT PRIMARY KEY,source_code TEXT NOT NULL,granted_at INTEGER NOT NULL)").run();
 const pass=await env.DB.prepare("SELECT 1 AS allowed FROM oxide_go_access WHERE user_uuid=?").bind(user).first();
 if(pass)return{user,telegramUserId:String(identity.telegram_user_id),goAccess:true};
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS platform_paid_unlocks(user_uuid TEXT NOT NULL,offer TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(user_uuid,offer))").run();
 const paid=await env.DB.prepare("SELECT 1 AS allowed FROM platform_paid_unlocks WHERE user_uuid=? AND offer=?").bind(user,offer).first();
 if(paid)return{user,telegramUserId:String(identity.telegram_user_id),paidAccess:true};
 const progress=await env.DB.prepare("SELECT "+OFFERS[offer]+" AS completed,cycle_started_at FROM platform_ad_progress WHERE user_id=?").bind(user).first();
 const now=Math.floor(Date.now()/1000);
 if(!progress||now-Number(progress.cycle_started_at||now)>=18000||Number(progress.completed||0)<10)return{error:out({success:false,error:"OFFER_NOT_COMPLETE"},403)};
 return{user,telegramUserId:String(identity.telegram_user_id)};
}
export async function onRequestGet({request,env}){
 try{
  if(!env.DB||!env.PLATFORM_MEDIA||!env.SESSION_SECRET)return out({success:false,error:"SERVER_CONFIGURATION_MISSING"},500);
  const url=new URL(request.url),offer=String(url.searchParams.get("offer")||"").toLowerCase();if(!OFFERS[offer])return out({success:false,error:"INVALID_OFFER"},400);
  await ensure(env.DB);
  const auth=await authorizedUser(request,env,offer);if(auth.error)return auth.error;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS oxide_yoto_unlocks (user_uuid TEXT NOT NULL,offer TEXT NOT NULL,completed_at INTEGER NOT NULL,task_ids_json TEXT NOT NULL DEFAULT '[]',PRIMARY KEY(user_uuid,offer))").run();
  const yotoUnlock=await env.DB.prepare("SELECT 1 AS allowed FROM oxide_yoto_unlocks WHERE user_uuid=? AND offer=?").bind(auth.user,offer).first();
  if(YOTO_GATE_ENABLED&&!yotoUnlock)return out({success:true,yotoRequired:true,offer});
  const row=await env.DB.prepare("SELECT message,files_json,published,delivery_mode,delivery_url FROM platform_delivery_config WHERE offer=?").bind(offer).first();
  if(!row||Number(row.published??1)!==1)return out({success:false,error:"CONTENT_NOT_PUBLISHED"},404);
  const deliveryMode=String(row.delivery_mode||"file"),deliveryUrl=String(row.delivery_url||"");
  if(deliveryMode==="link"&&/^https?:\/\//i.test(deliveryUrl))return out({success:true,offer,message:String(row.message||""),deliveryMode:"link",deliveryUrl,files:[],media:[]});
  let files=[];try{files=JSON.parse(row?.files_json||"[]");}catch{}
  const fileIndex=url.searchParams.get("file");
  if(fileIndex!==null){
   const index=Number(fileIndex);if(!Number.isInteger(index)||index<0||index>=files.length)return out({success:false,error:"FILE_NOT_FOUND"},404);
   const file=files[index];if(!file)return out({success:false,error:"FILE_NOT_FOUND"},404);
   let body=null,size=Number(file.size||0),type=String(file.contentType||mimeFromName(file.name));
   if(file.key&&String(file.key).startsWith("platform-delivery/"+offer+"/")){
    const object=await env.PLATFORM_MEDIA.get(file.key);if(!object)return out({success:false,error:"FILE_NOT_FOUND"},404);
    const headers=new Headers();object.writeHttpMetadata(headers);body=object.body;size=object.size;type=String(file.contentType||headers.get("Content-Type")||type);
   }else if(file.file_id&&env.TELEGRAM_BOT_TOKEN){
    const metaResponse=await fetch("https://api.telegram.org/bot"+env.TELEGRAM_BOT_TOKEN+"/getFile?file_id="+encodeURIComponent(file.file_id));
    const meta=await metaResponse.json().catch(()=>({}));if(!metaResponse.ok||!meta.ok||!meta.result?.file_path)return out({success:false,error:"LEGACY_FILE_NOT_FOUND"},404);
    const fileResponse=await fetch("https://api.telegram.org/file/bot"+env.TELEGRAM_BOT_TOKEN+"/"+meta.result.file_path);
    if(!fileResponse.ok||!fileResponse.body)return out({success:false,error:"LEGACY_FILE_DOWNLOAD_FAILED"},502);
    body=fileResponse.body;size=Number(meta.result.file_size||size);
   }else return out({success:false,error:"FILE_NOT_FOUND"},404);
   const headers=new Headers();headers.set("Content-Type",type);if(size>0)headers.set("Content-Length",String(size));headers.set("Cache-Control","private, no-store");
   const safe=String(file.name||"download").replace(/[\r\n"]/g,"_");
   headers.set("Content-Disposition",(type.startsWith("image/")||type.startsWith("video/"))?"inline; filename*=UTF-8''"+encodeURIComponent(safe):"attachment; filename*=UTF-8''"+encodeURIComponent(safe));
   return new Response(body,{status:200,headers});
  }
  const mediaTypes=/^(image|video)\//i;
  const publicFiles=files.map((f,index)=>({file:f,index})).filter(({file})=>!mediaTypes.test(String(file.contentType||mimeFromName(file.name)))).map(({file})=>({name:file.name,size:Number(file.size||0),contentType:file.contentType||mimeFromName(file.name)}));
  const publicMedia=files.map((f,index)=>({file:f,index})).filter(({file})=>mediaTypes.test(String(file.contentType||mimeFromName(file.name)))).map(({file,index})=>({index,name:file.name,contentType:file.contentType||mimeFromName(file.name)}));
  return out({success:true,offer,message:String(row?.message||""),files:publicFiles,media:publicMedia});
 }catch(error){console.error("Platform delivery fetch failed",error);return out({success:false,error:String(error?.message||"DELIVERY_FAILED").slice(0,180)},500);}
}

export async function onRequestPost({request,env}){
 try{
  if(!env.DB||!env.PLATFORM_MEDIA||!env.SESSION_SECRET||!env.TELEGRAM_BOT_TOKEN)return out({success:false,error:"SERVER_CONFIGURATION_MISSING"},500);
  const url=new URL(request.url),body=await request.json().catch(()=>({}));
  const offer=String(body.offer||url.searchParams.get("offer")||"").toLowerCase();
  const fileIndex=Number(body.fileIndex);
  if(!OFFERS[offer]||!Number.isInteger(fileIndex)||fileIndex<0)return out({success:false,error:"INVALID_FILE_REQUEST"},400);
  await ensure(env.DB);
  const auth=await authorizedUser(request,env,offer);if(auth.error)return auth.error;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS oxide_yoto_unlocks (user_uuid TEXT NOT NULL,offer TEXT NOT NULL,completed_at INTEGER NOT NULL,task_ids_json TEXT NOT NULL DEFAULT '[]',PRIMARY KEY(user_uuid,offer))").run();
  const yotoUnlock=await env.DB.prepare("SELECT 1 AS allowed FROM oxide_yoto_unlocks WHERE user_uuid=? AND offer=?").bind(auth.user,offer).first();
  if(YOTO_GATE_ENABLED&&!yotoUnlock)return out({success:false,error:"YOTO_TASKS_REQUIRED"},403);
  const row=await env.DB.prepare("SELECT message,files_json,published FROM platform_delivery_config WHERE offer=?").bind(offer).first();
  if(!row||Number(row.published??1)!==1)return out({success:false,error:"CONTENT_NOT_PUBLISHED"},404);
  let files=[];try{files=JSON.parse(row.files_json||"[]");}catch{}
  const file=files[fileIndex];
  if(!file||!file.key||!String(file.key).startsWith("platform-delivery/"+offer+"/"))return out({success:false,error:"R2_FILE_NOT_AVAILABLE"},404);
  const object=await env.PLATFORM_MEDIA.head(file.key);
  if(!object)return out({success:false,error:"FILE_NOT_FOUND"},404);
  const tokenBytes=new Uint8Array(32);crypto.getRandomValues(tokenBytes);
  const token=Array.from(tokenBytes,b=>b.toString(16).padStart(2,"0")).join("");
  const now=Math.floor(Date.now()/1000),expiresAt=now+7*86400;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS platform_download_links (token TEXT PRIMARY KEY,telegram_user_id TEXT NOT NULL,offer TEXT NOT NULL,r2_key TEXT NOT NULL,file_name TEXT NOT NULL,file_size INTEGER NOT NULL,content_type TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL)").run();
  await env.DB.prepare("DELETE FROM platform_download_links WHERE expires_at<?").bind(now).run();
  await env.DB.prepare("INSERT INTO platform_download_links(token,telegram_user_id,offer,r2_key,file_name,file_size,content_type,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)")
   .bind(token,String(auth.telegramUserId||""),offer,String(file.key),String(file.name||"download"),Number(object.size||file.size||0),String(file.contentType||mimeFromName(file.name)),now,expiresAt).run();
  const downloadUrl=new URL("/api/platform-download?token="+token,url.origin).toString();
  const bytes=Number(object.size||file.size||0);
  const sizeLabel=bytes>=1073741824?(bytes/1073741824).toFixed(2)+" GB":bytes>=1048576?(bytes/1048576).toFixed(2)+" MB":(bytes/1024).toFixed(1)+" KB";
  const offerTitles={beta:"BETA",beta_pc:"BETA PC",ios:"IOS",android:"ANDROID"};
  const offerTitle=offerTitles[offer]||"OXIDE HUB";
  const textMessage = `📦 <b>OXIDE HUB</b>
━━━━━━━━━━━━━━━━━━
✅ <b>رابط التحميل جاهز</b>

🎮 <b>الإصدار:</b> ${offerTitle}
📦 <b>حجم الملف:</b> ${sizeLabel}

اضغط على الزر الأخضر أدناه لبدء التحميل.`;
  try{
   const tg=await fetch("https://api.telegram.org/bot"+env.TELEGRAM_BOT_TOKEN+"/sendMessage",{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({chat_id:String(auth.telegramUserId||""),text:textMessage,parse_mode:"HTML",reply_markup:{inline_keyboard:[[{text:"⬇️ تنزيل "+offerTitle,style:"success",url:downloadUrl}]]},disable_web_page_preview:true})
   });
   const result=await tg.json().catch(()=>null);
   if(!tg.ok||!result?.ok)throw new Error("TELEGRAM_SEND_FAILED");
  }catch(error){
   await env.DB.prepare("DELETE FROM platform_download_links WHERE token=?").bind(token).run();
   throw error;
  }
  return out({success:true,messageSent:true,fileName:String(file.name||"download"),size:bytes});
 }catch(error){
  console.error("Platform delivery Telegram link failed",error);
  return out({success:false,error:String(error?.message||"TELEGRAM_SEND_FAILED").slice(0,180)},500);
 }
}
