import { authorizeAdmin, adminAuthResponse } from "../_lib/admin-auth.js";

function json(data,status=200){
  return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
}

export async function onRequestPost({request,env}){
  try{
    if(!env.DB) return json({success:false,error:"DATABASE_NOT_CONFIGURED"},500);
    const body=await request.json().catch(()=>({}));
    const auth=await authorizeAdmin(String(body.initData||""),env,"security");
    if(!auth.ok) return adminAuthResponse(auth);

    // telegram-session.js already records each verified account/IP pair here.
    // Read that established table instead of a new table that had no historical rows.
    const groups=await env.DB.prepare(`
      SELECT ip_hash,COUNT(DISTINCT user_uuid) AS user_count,
        MAX(last_seen_at) AS last_seen_at
      FROM oxide_ip_accounts
      WHERE ip_hash IS NOT NULL AND ip_hash <> ''
      GROUP BY ip_hash
      HAVING COUNT(DISTINCT user_uuid)>=2
      ORDER BY last_seen_at DESC
      LIMIT 100
    `).all();

    const output=[];
    for(const group of groups.results||[]){
      const rows=await env.DB.prepare(`
        SELECT a.user_uuid AS userUuid,a.telegram_user_id AS telegramId,
          a.first_seen_at AS firstSeenAt,a.last_seen_at AS lastSeenAt,
          u.public_id AS publicId,p.username AS username,p.first_name AS firstName,
          p.last_name AS lastName
        FROM oxide_ip_accounts a
        LEFT JOIN users u ON u.user_uuid=a.user_uuid
        LEFT JOIN oxide_profiles p ON p.user_uuid=a.user_uuid
        WHERE a.ip_hash=?
        ORDER BY a.last_seen_at DESC
      `).bind(group.ip_hash).all();
      // A profile join can return more than one row for the same account.
      // Keep one entry per stable user UUID so the admin view never repeats users.
      const uniqueUsers=new Map();
      for(const user of rows.results||[]){
        const key=String(user.userUuid||user.telegramId||"");
        if(!key) continue;
        const existing=uniqueUsers.get(key);
        if(!existing || Number(user.lastSeenAt||0)>Number(existing.lastSeenAt||0)){
          uniqueUsers.set(key,{...user,requestCount:0});
        }
      }
      const users=[...uniqueUsers.values()];
      output.push({
        fingerprintLabel:"IP-"+String(group.ip_hash).slice(0,8).toUpperCase(),
        userCount:users.length,
        lastSeenAt:Number(group.last_seen_at||0),
        users
      });
    }
    return json({success:true,groups:output,totalGroups:output.length});
  }catch(error){
    console.error("Admin IP groups API error:",error);
    return json({success:false,error:"ADMIN_IP_GROUPS_FAILED"},500);
  }
}
