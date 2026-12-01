const encoder = new TextEncoder();
function hex(bytes){return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");}
async function hmac(keyBytes,message){
 const key=await crypto.subtle.importKey("raw",keyBytes,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 return new Uint8Array(await crypto.subtle.sign("HMAC",key,encoder.encode(message)));
}
function json(data,status=200){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});}
export async function onRequestPost({request,env}){
 try{
  const ownerId=String(env.OXIDE_OWNER_TELEGRAM_ID||env.TELEGRAM_ADMIN_ID||"");
  if(!ownerId||!env.TELEGRAM_BOT_TOKEN)return json({authorized:false},500);
  const body=await request.json();
  const initData=typeof body.initData==="string"?body.initData:"";
  if(!initData||initData.length>8192)return json({authorized:false},400);
  const params=new URLSearchParams(initData),received=params.get("hash")||"",authDate=Number(params.get("auth_date")||0),userRaw=params.get("user");
  const now=Math.floor(Date.now()/1000);
  if(!/^[a-f0-9]{64}$/i.test(received)||!userRaw||!Number.isFinite(authDate)||authDate>now+30||now-authDate>300)return json({authorized:false},403);
  const pairs=[...params.entries()].filter(([k])=>k!=="hash").sort((a,b)=>a[0].localeCompare(b[0]));
  const check=pairs.map(([k,v])=>k+"="+v).join("\n");
  const secret=await hmac(encoder.encode("WebAppData"),env.TELEGRAM_BOT_TOKEN);
  const calculated=hex(await hmac(secret,check));
  const a=encoder.encode(calculated.toLowerCase()),b=encoder.encode(received.toLowerCase());
  let diff=a.length^b.length;for(let i=0;i<Math.min(a.length,b.length);i++)diff|=a[i]^b[i];
  if(diff!==0)return json({authorized:false},403);
  const user=JSON.parse(userRaw);
  if(String(user.id)!==ownerId)return json({authorized:false},403);
  return json({authorized:true});
 }catch{return json({authorized:false},400);}
}
