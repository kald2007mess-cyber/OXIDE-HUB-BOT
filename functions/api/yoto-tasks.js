import { getVisitor, json } from "./_lib/session.js";

const OFFERS = new Set(["beta", "android", "ios", "beta_pc"]);
const API = "https://yotofiles.com/api/v1";

async function identityFor(request, env, offer) {
  if (!env.DB || !env.SESSION_SECRET) return { response: json({ success:false,error:"SERVER_CONFIGURATION_MISSING" },500) };
  if (!env.YOTO_API_KEY) return { response: json({ success:false,error:"YOTO_NOT_CONFIGURED" },503) };
  if (!OFFERS.has(offer)) return { response: json({ success:false,error:"INVALID_OFFER" },400) };
  const userUuid = await getVisitor(request, env);
  if (!userUuid) return { response: json({ success:false,error:"NO_TELEGRAM_SESSION" },401) };
  const identity = await env.DB.prepare("SELECT telegram_user_id FROM telegram_identities WHERE user_uuid=? LIMIT 1").bind(userUuid).first();
  if (!identity?.telegram_user_id) return { response: json({ success:false,error:"TELEGRAM_ID_NOT_FOUND" },403) };
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS oxide_yoto_unlocks (user_uuid TEXT NOT NULL,offer TEXT NOT NULL,completed_at INTEGER NOT NULL,task_ids_json TEXT NOT NULL DEFAULT '[]',PRIMARY KEY(user_uuid,offer))").run();
  return { userUuid, telegramId:String(identity.telegram_user_id) };
}

async function getTasks(env, telegramId) {
  const url = API + "/get_tasks?user_id=" + encodeURIComponent(telegramId) + "&limit=5";
  const response = await fetch(url, { headers: { "X-Api-Key": env.YOTO_API_KEY, "Accept":"application/json" } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) {
    const code = data?.error?.code || "YOTO_API_UNAVAILABLE";
    throw Object.assign(new Error(code), { status: response.status || 503 });
  }
  return data;
}

async function saveUnlock(DB, userUuid, offer, taskIds) {
  await DB.prepare("INSERT INTO oxide_yoto_unlocks(user_uuid,offer,completed_at,task_ids_json) VALUES(?,?,?,?) ON CONFLICT(user_uuid,offer) DO UPDATE SET completed_at=excluded.completed_at,task_ids_json=excluded.task_ids_json")
    .bind(userUuid, offer, Math.floor(Date.now()/1000), JSON.stringify(taskIds || [])).run();
}

export async function onRequestGet({ request, env }) {
  try {
    const offer = String(new URL(request.url).searchParams.get("offer") || "").toLowerCase();
    const auth = await identityFor(request, env, offer);
    if (auth.response) return auth.response;
    const unlocked = await env.DB.prepare("SELECT 1 AS allowed FROM oxide_yoto_unlocks WHERE user_uuid=? AND offer=?").bind(auth.userUuid, offer).first();
    if (unlocked) return json({ success:true, unlocked:true, offer });
    const data = await getTasks(env, auth.telegramId);
    if (data.status === "captcha_required") {
      return json({ success:true, captchaRequired:true, message:data.message || "Complete the Yoto verification.", captchaLink:data.captcha?.link || "", offer });
    }
    if (data.all_completed === true) {
      const taskIds = (data.tasks || []).map(task => String(task.id || "")).filter(Boolean);
      await saveUnlock(env.DB, auth.userUuid, offer, taskIds);
      return json({ success:true, unlocked:true, allCompleted:true, offer });
    }
    return json({
      success:true, offer, tasks:Array.isArray(data.tasks) ? data.tasks : [],
      allCompleted:false, count:Number(data.count || 0)
    });
  } catch (error) {
    console.error("Yoto task fetch failed:", error);
    const status = Number(error?.status) >= 400 && Number(error?.status) < 600 ? Number(error.status) : 503;
    return json({ success:false,error:String(error?.message || "YOTO_API_UNAVAILABLE") },status);
  }
}

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json().catch(() => ({}));
    const offer = String(body.offer || "").toLowerCase();
    const auth = await identityFor(request, env, offer);
    if (auth.response) return auth.response;
    const existing = await env.DB.prepare("SELECT 1 AS allowed FROM oxide_yoto_unlocks WHERE user_uuid=? AND offer=?").bind(auth.userUuid, offer).first();
    if (existing) return json({ success:true,unlocked:true,allCompleted:true,offer });
    const tasksData = await getTasks(env, auth.telegramId);
    if (tasksData.status === "captcha_required") {
      return json({ success:true,captchaRequired:true,message:tasksData.message || "Complete the Yoto verification.",captchaLink:tasksData.captcha?.link || "",offer });
    }
    const taskIds = (Array.isArray(tasksData.tasks) ? tasksData.tasks : []).map(task => String(task.id || "")).filter(Boolean);
    if (tasksData.all_completed === true) {
      await saveUnlock(env.DB, auth.userUuid, offer, taskIds);
      return json({ success:true,unlocked:true,allCompleted:true,offer });
    }
    if (!taskIds.length) return json({ success:false,error:"YOTO_NO_TASKS_AVAILABLE",tasks:[] },409);
    const response = await fetch(API + "/check_task", {
      method:"POST",
      headers:{"X-Api-Key":env.YOTO_API_KEY,"Content-Type":"application/json","Accept":"application/json"},
      body:JSON.stringify({ user_id:Number(auth.telegramId), task_ids:taskIds })
    });
    const checked = await response.json().catch(() => ({}));
    if (!response.ok || !checked.ok) {
      const code = checked?.error?.code || "YOTO_CHECK_UNAVAILABLE";
      return json({ success:false,error:code }, response.status >= 400 && response.status < 600 ? response.status : 503);
    }
    if (checked.status === "captcha_required") {
      return json({ success:true,captchaRequired:true,message:checked.message || "Complete the Yoto verification.",captchaLink:checked.captcha?.link || "",offer });
    }
    if (checked.all_completed === true) {
      await saveUnlock(env.DB, auth.userUuid, offer, taskIds);
      return json({ success:true,unlocked:true,allCompleted:true,offer,results:checked.results || [] });
    }
    return json({ success:true,unlocked:false,allCompleted:false,offer,results:checked.results || [] });
  } catch (error) {
    console.error("Yoto task verification failed:", error);
    const status = Number(error?.status) >= 400 && Number(error.status) < 600 ? Number(error.status) : 503;
    return json({ success:false,error:String(error?.message || "YOTO_CHECK_UNAVAILABLE") },status);
  }
}
