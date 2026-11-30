// Notify the OXIDE HUB owner when an admin changes platform visibility.
function actorFrom(initData) {
  try {
    const params = new URLSearchParams(String(initData || ""));
    const user = JSON.parse(params.get("user") || "{}");
    return {id:String(user.id || "غير معروف"),name:[user.first_name,user.last_name].filter(Boolean).join(" ") || "مشرف",username:user.username ? "@"+user.username : ""};
  } catch { return {id:"غير معروف",name:"مشرف",username:""}; }
}
async function recordIpFingerprint(request, env) {
  if (!env.DB || !env.SESSION_SECRET) return;
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/")) return;
  const ip = String(request.headers.get("CF-Connecting-IP") || "").trim();
  if (!ip || ip.length > 80) return;
  try {
    const { getVisitor } = await import("./_lib/session.js");
    const userUuid = await getVisitor(request, env);
    if (!userUuid) return;
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.SESSION_SECRET), {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
    const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(ip)));
    const fingerprint = Array.from(digest, b=>b.toString(16).padStart(2,"0")).join("");
    const now = Math.floor(Date.now()/1000);
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_ip_fingerprints (
      user_uuid TEXT NOT NULL,
      ip_hash TEXT NOT NULL,
      first_seen_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      request_count INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY(user_uuid, ip_hash)
    )`).run();
    await env.DB.prepare(`INSERT INTO oxide_ip_fingerprints(user_uuid,ip_hash,first_seen_at,last_seen_at,request_count)
      VALUES(?,?,?,?,1)
      ON CONFLICT(user_uuid,ip_hash) DO UPDATE SET last_seen_at=excluded.last_seen_at,request_count=oxide_ip_fingerprints.request_count+1`)
      .bind(userUuid,fingerprint,now,now).run();
  } catch (error) {
    console.error("[OXIDE_IP_FINGERPRINT]", error?.message || error);
  }
}

export async function onRequest(context) {
  const request=context.request;
  const response=await context.next();
  await recordIpFingerprint(request, context.env);
  const url=new URL(request.url);
  if(request.method!=="POST" || url.pathname!=="/api/platform-visibility") return response;
  try {
    const result=await response.clone().json();
    if(!response.ok || result?.success!==true) return response;
    const body=await request.clone().json().catch(()=>({}));
    const actor=actorFrom(body.initData);
    const recipient=context.env.OXIDE_OWNER_TELEGRAM_ID || context.env.TELEGRAM_ADMIN_ID;
    const token=context.env.TELEGRAM_BOT_TOKEN;
    if(!recipient || !token) return response;
    const time=new Date().toLocaleString("en-GB",{timeZone:"Africa/Algiers",hour12:false});
    const message=[
      "🛠️ إجراء إداري: تغيير ظهور منصة",
      "👤 المشرف: "+actor.name+(actor.username ? " ("+actor.username+")" : ""),
      "🆔 Telegram ID: "+actor.id,
      "📍 المنصة: "+String(result.platform || body.platform || "غير محددة"),
      "⚙️ الحالة: "+(result.enabled ? "مفعّلة" : "متوقفة"),
      "🕒 الوقت: "+time
    ].join("\n");
    const task=fetch("https://api.telegram.org/bot"+token+"/sendMessage",{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({chat_id:String(recipient),text:message,disable_web_page_preview:true})
    }).then(async r=>{if(!r.ok)throw new Error("OWNER_NOTICE_FAILED_"+r.status);const j=await r.json();if(!j.ok)throw new Error("OWNER_NOTICE_REJECTED");})
      .catch(e=>console.error("[OXIDE_PLATFORM_ADMIN_NOTICE]",e?.message||e));
    if(typeof context.waitUntil==="function") context.waitUntil(task); else await task;
  } catch(e) { console.error("[OXIDE_PLATFORM_ADMIN_AUDIT]",e?.message||e); }
  return response;
}
