import { authorizeAdmin, adminAuthResponse } from "../_lib/admin-auth.js";

function json(data,status=200){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});}

export async function onRequestPost({request,env}){
 try{
  if(!env.DB)return json({success:false,error:"DATABASE_NOT_CONFIGURED"},500);
  const body=await request.json().catch(()=>({}));
  const auth=await authorizeAdmin(String(body.initData||""),env,"users");
  if(!auth.ok)return adminAuthResponse(auth);
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_telegram_delivery_status(
   telegram_user_id TEXT PRIMARY KEY,user_uuid TEXT,state TEXT NOT NULL CHECK(state IN ('reachable','blocked')),
   checked_at INTEGER NOT NULL,error_text TEXT
  )`).run();
  const [reachable,blocked,all]=await Promise.all([
   env.DB.prepare("SELECT COUNT(*) AS total FROM oxide_telegram_delivery_status WHERE state='reachable'").first(),
   env.DB.prepare("SELECT COUNT(*) AS total FROM oxide_telegram_delivery_status WHERE state='blocked'").first(),
   env.DB.prepare("SELECT COUNT(DISTINCT ti.telegram_user_id) AS total FROM telegram_identities ti INNER JOIN users u ON u.user_uuid=ti.user_uuid WHERE u.status='active'").first()
  ]);
  return json({success:true,reachable:Number(reachable?.total||0),blocked:Number(blocked?.total||0),registered:Number(all?.total||0)});
 }catch(error){
  console.error("Admin Telegram delivery stats failed:",error);
  return json({success:false,error:"TELEGRAM_DELIVERY_STATS_FAILED"},500);
 }
}
