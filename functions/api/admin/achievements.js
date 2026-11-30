import { authorizeAdmin, adminAuthResponse } from "../_lib/admin-auth.js";
function json(data,status=200){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});}
async function auth(request,env,body={}){const a=await authorizeAdmin(String(body.initData||request.headers.get("X-Telegram-Init-Data")||new URL(request.url).searchParams.get("initData")||""),env,"achievements");if(!a.ok)return adminAuthResponse(a);return null;}
const BUILTINS=[
 {id:"legend",name:"الأسطورة",description:"إكمال 10 مهام",image_url:"/assets/achievements/01_legend_blue_crown.png",metric:"missions",target:10,sort_order:1,builtin:1},
 {id:"active",name:"النشاط",description:"إكمال 3 مهام",image_url:"/assets/achievements/02_activity_purple_flame.png",metric:"missions",target:3,sort_order:2,builtin:1},
 {id:"beginner",name:"البداية",description:"إكمال مهمة واحدة",image_url:"/assets/achievements/03_beginner_cyan_eye.png",metric:"missions",target:1,sort_order:3,builtin:1},
 {id:"ads50",name:"صياد الإعلانات",description:"إكمال 50 إعلانًا",image_url:"/assets/achievements/04_ad_hunter_gold_eye.png",metric:"ads",target:50,sort_order:4,builtin:1},
 {id:"referrals10",name:"صانع المجتمع",description:"10 إحالات مؤهلة",image_url:"/assets/achievements/05_community_purple_people.png",metric:"referrals",target:10,sort_order:5,builtin:1},
 {id:"streak7",name:"الاستمرارية",description:"سلسلة 7 أيام",image_url:"/assets/achievements/06_streak_ice_calendar.png",metric:"streak",target:7,sort_order:6,builtin:1}
];
async function ensure(DB){
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_achievements (id TEXT PRIMARY KEY,name TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',image_url TEXT NOT NULL DEFAULT '',metric TEXT NOT NULL DEFAULT 'ads',target INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,active INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)").run();
 await DB.prepare("CREATE TABLE IF NOT EXISTS oxide_user_achievements (user_uuid TEXT NOT NULL,achievement_id TEXT NOT NULL,granted_at INTEGER NOT NULL,grant_source TEXT NOT NULL DEFAULT 'admin',PRIMARY KEY(user_uuid,achievement_id))").run();
 const now=Date.now();
 for(const a of BUILTINS) await DB.prepare("INSERT OR IGNORE INTO oxide_achievements(id,name,description,image_url,metric,target,sort_order,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,1,?,?)").bind(a.id,a.name,a.description,a.image_url,a.metric,a.target,a.sort_order,now,now).run();
}
async function list(DB){
 const rows=await DB.prepare("SELECT * FROM oxide_achievements WHERE active=1 ORDER BY sort_order,id").all();
 return rows.results||[];
}
export async function onRequestGet({request,env}){try{const denied=await auth(request,env);if(denied)return denied;if(!env.DB)return json({success:false,error:"DATABASE_MISSING"},500);await ensure(env.DB);return json({success:true,items:await list(env.DB)});}catch(e){console.error("achievements GET",e);return json({success:false,error:"ACHIEVEMENTS_LOAD_FAILED"},500);}}
export async function onRequestPost({request,env}){
 try{
  if(!env.DB)return json({success:false,error:"DATABASE_MISSING"},500);
  const ct=request.headers.get("content-type")||"";let body={};
  if(ct.includes("multipart/form-data")){const form=await request.formData();body=Object.fromEntries([...form.entries()].filter(([k,v])=>typeof v==="string"));body.file=form.get("file");}
  else body=await request.json().catch(()=>({}));
  const denied=await auth(request,env,body);if(denied)return denied;await ensure(env.DB);
  const action=String(body.action||"");
  if(action==="upload"){
   if(!env.PLATFORM_MEDIA)return json({success:false,error:"R2_BINDING_MISSING"},500);
   const file=body.file;if(!file||typeof file.arrayBuffer!=="function"||!file.size||file.size>15*1024*1024)return json({success:false,error:"INVALID_FILE_SIZE"},400);
   const types={"image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/gif":"gif"};
   const ext=types[file.type];if(!ext)return json({success:false,error:"ACHIEVEMENT_IMAGE_TYPE_INVALID"},400);
   const key="profile-frames/"+crypto.randomUUID()+"."+ext;
   await env.PLATFORM_MEDIA.put(key,await file.arrayBuffer(),{httpMetadata:{contentType:file.type,cacheControl:"public, max-age=31536000, immutable"}});
   return json({success:true,key,url:"/api/profile-frame-media?key="+encodeURIComponent(key),mediaType:file.type});
  }
  if(action==="list"){
   const items=await list(env.DB);
   for(const item of items){const c=await env.DB.prepare("SELECT COUNT(*) AS total FROM oxide_user_achievements WHERE achievement_id=?").bind(item.id).first();item.holders_count=Number(c?.total||0);}
   return json({success:true,items});
  }
  if(action==="holders"){
   const id=String(body.id||"");if(!id)return json({success:false,error:"INVALID_ID"},400);
   const achievement=await env.DB.prepare("SELECT id,metric,target FROM oxide_achievements WHERE id=?").bind(id).first();
   if(!achievement)return json({success:false,error:"ACHIEVEMENT_NOT_FOUND"},404);
   const granted=await env.DB.prepare("SELECT u.public_id AS id,u.user_uuid AS userUuid,p.username,p.first_name AS firstName,p.last_name AS lastName,p.photo_url AS photoUrl,p.telegram_url AS telegramUrl,a.granted_at AS grantedAt,'منح إداري' AS source FROM oxide_user_achievements a JOIN users u ON u.user_uuid=a.user_uuid LEFT JOIN oxide_profiles p ON p.user_uuid=u.user_uuid WHERE a.achievement_id=?").bind(id).all();
   let automatic=[];
   if(achievement.metric==="missions"){
    const r=await env.DB.prepare("SELECT u.public_id AS id,u.user_uuid AS userUuid,p.username,p.first_name AS firstName,p.last_name AS lastName,p.photo_url AS photoUrl,p.telegram_url AS telegramUrl,u.created_at AS grantedAt,'مكتمل تلقائيًا' AS source FROM users u LEFT JOIN oxide_profiles p ON p.user_uuid=u.user_uuid WHERE (SELECT COUNT(DISTINCT mission_id) FROM mission_submissions ms WHERE ms.user_id=u.user_uuid AND ms.status='approved')+(SELECT COUNT(*) FROM telegram_channel_claims tc WHERE tc.user_id=u.user_uuid)>=?").bind(Number(achievement.target)).all();automatic=r.results||[];
   }else if(achievement.metric==="referrals"){
    const r=await env.DB.prepare("SELECT u.public_id AS id,u.user_uuid AS userUuid,p.username,p.first_name AS firstName,p.last_name AS lastName,p.photo_url AS photoUrl,p.telegram_url AS telegramUrl,u.created_at AS grantedAt,'مكتمل تلقائيًا' AS source FROM users u LEFT JOIN oxide_profiles p ON p.user_uuid=u.user_uuid WHERE (SELECT COUNT(*) FROM referrals rr WHERE rr.referrer_id=u.user_uuid AND rr.status='rewarded')>=?").bind(Number(achievement.target)).all();automatic=r.results||[];
   }else if(achievement.metric==="points"){
    const r=await env.DB.prepare("SELECT u.public_id AS id,u.user_uuid AS userUuid,p.username,p.first_name AS firstName,p.last_name AS lastName,p.photo_url AS photoUrl,p.telegram_url AS telegramUrl,u.created_at AS grantedAt,'مكتمل تلقائيًا' AS source FROM users u LEFT JOIN oxide_profiles p ON p.user_uuid=u.user_uuid WHERE u.points>=?").bind(Number(achievement.target)).all();automatic=r.results||[];
   }else if(achievement.metric==="level"){
    const r=await env.DB.prepare("SELECT u.public_id AS id,u.user_uuid AS userUuid,p.username,p.first_name AS firstName,p.last_name AS lastName,p.photo_url AS photoUrl,p.telegram_url AS telegramUrl,u.created_at AS grantedAt,'مكتمل تلقائيًا' AS source FROM users u LEFT JOIN oxide_profiles p ON p.user_uuid=u.user_uuid WHERE u.points>=?").bind(Math.max(0,(Number(achievement.target)-1)*500)).all();automatic=r.results||[];
   }
   const byId=new Map();for(const u of automatic)byId.set(u.userUuid,u);for(const u of (granted.results||[])){const prior=byId.get(u.userUuid);byId.set(u.userUuid,prior?{...prior,source:"مكتمل تلقائيًا + منح إداري"}:u);}
   return json({success:true,holders:[...byId.values()].sort((x,y)=>Number(y.grantedAt||0)-Number(x.grantedAt||0)).slice(0,300)});
  }
  if(action==="save"){
   const name=String(body.name||"").trim().slice(0,70),description=String(body.description||"").trim().slice(0,180),image=String(body.image_url||"").trim(),metric=String(body.metric||"ads"),target=Math.floor(Number(body.target)),sort=Math.floor(Number(body.sort_order)||0),id=String(body.id||"").trim()||("ach_"+crypto.randomUUID().replace(/-/g,"").slice(0,18)),now=Date.now();
   if(!name||!Number.isFinite(target)||target<1||target>100000000||!["ads","referrals","points","level","manual","missions","streak"].includes(metric))return json({success:false,error:"INVALID_ACHIEVEMENT"},400);
   if(image&&!/^\/(?:assets\/|api\/profile-frame-media\?key=)|^https:\/\//i.test(image))return json({success:false,error:"INVALID_IMAGE_URL"},400);
   await env.DB.prepare("INSERT INTO oxide_achievements(id,name,description,image_url,metric,target,sort_order,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,1,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,image_url=excluded.image_url,metric=excluded.metric,target=excluded.target,sort_order=excluded.sort_order,active=1,updated_at=excluded.updated_at").bind(id,name,description,image,metric,target,sort,now,now).run();
   return json({success:true,id});
  }
  if(action==="delete"){
   const id=String(body.id||"");if(!id)return json({success:false,error:"INVALID_ID"},400);
   await env.DB.prepare("UPDATE oxide_achievements SET active=0,updated_at=? WHERE id=?").bind(Date.now(),id).run();return json({success:true});
  }
  if(action==="grant"){
   const target=String(body.user_id||"").trim().toUpperCase(),id=String(body.id||"").trim(),ox=Math.floor(Number(body.ox||0));
   if(!id||!/^OX-(?:\d{5,20}|[A-F0-9]{8})$/.test(target)||!Number.isSafeInteger(ox)||ox<0||ox>1000000)return json({success:false,error:"INVALID_GRANT_DATA"},400);
   const user=await env.DB.prepare("SELECT v.user_id FROM visitors v JOIN users u ON u.user_uuid=v.user_id WHERE UPPER(u.public_id)=? LIMIT 1").bind(target).first();
   if(!user?.user_id)return json({success:false,error:"USER_NOT_FOUND"},404);
   const achievement=await env.DB.prepare("SELECT id,name FROM oxide_achievements WHERE id=? AND active=1").bind(id).first();if(!achievement)return json({success:false,error:"ACHIEVEMENT_NOT_FOUND"},404);
   const now=Math.floor(Date.now()/1000);
   await env.DB.prepare("INSERT INTO oxide_user_achievements(user_uuid,achievement_id,granted_at,grant_source) VALUES(?,?,?,'admin') ON CONFLICT(user_uuid,achievement_id) DO UPDATE SET granted_at=excluded.granted_at,grant_source='admin'").bind(user.user_id,id,now).run();
   if(ox>0){await env.DB.prepare("CREATE TABLE IF NOT EXISTS oxide_notifications (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT NOT NULL,type TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL DEFAULT '',reward_points INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,read_at INTEGER,claimed_at INTEGER,claim_token TEXT)").run();await env.DB.prepare("INSERT INTO oxide_notifications(user_id,type,title,body,reward_points,created_at) VALUES(?,'reward',?,?,?,?)").bind(user.user_id,"🎖️ مكافأة إنجاز: "+achievement.name,"تم منحك الإنجاز مجانًا، وهذه مكافأة OX إضافية لك.",ox,now).run();}
   return json({success:true,granted:true,ox_sent:ox});
  }
  return json({success:false,error:"UNKNOWN_ACTION"},400);
 }catch(e){console.error("admin achievements action",e);return json({success:false,error:"ACHIEVEMENTS_ACTION_FAILED"},500);}
}
