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
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_ip_fingerprints(
      user_uuid TEXT NOT NULL,ip_hash TEXT NOT NULL,first_seen_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,request_count INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY(user_uuid,ip_hash)
    )`).run();
    const groups=await env.DB.prepare(`
      SELECT ip_hash,COUNT(DISTINCT user_uuid) AS user_count,MAX(last_seen_at) AS last_seen_at
      FROM oxide_ip_fingerprints
      GROUP BY ip_hash
      HAVING COUNT(DISTINCT user_uuid)>=2
      ORDER BY last_seen_at DESC
      LIMIT 100
    `).all();
    const output=[];
    for(const group of groups.results||[]){
      const rows=await env.DB.prepare(`
        SELECT f.user_uuid AS userUuid,f.first_seen_at AS firstSeenAt,
          f.last_seen_at AS lastSeenAt,f.request_count AS requestCount,
          u.public_id AS publicId,p.username AS username,p.first_name AS firstName,
          p.last_name AS lastName
        FROM oxide_ip_fingerprints f
        LEFT JOIN users u ON u.user_uuid=f.user_uuid
        LEFT JOIN oxide_profiles p ON p.user_uuid=f.user_uuid
        WHERE f.ip_hash=?
        ORDER BY f.last_seen_at DESC
      `).bind(group.ip_hash).all();
      output.push({
        fingerprintLabel:"IP-"+String(group.ip_hash).slice(0,8).toUpperCase(),
        userCount:Number(group.user_count||0),
        lastSeenAt:Number(group.last_seen_at||0),
        users:rows.results||[]
      });
    }
    return json({success:true,groups:output,totalGroups:output.length});
  }catch(error){
    console.error("Admin IP groups API error:",error);
    return json({success:false,error:"ADMIN_IP_GROUPS_FAILED"},500);
  }
}
