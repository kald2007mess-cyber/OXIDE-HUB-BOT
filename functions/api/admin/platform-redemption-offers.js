import { authorizeAdmin, adminAuthResponse } from "../_lib/admin-auth.js";

function json(data,status=200){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});}
const PLATFORMS=["android","beta","ios","beta_pc"];
async function ensureTable(DB){
  await DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_platform_redemption_offers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    platform TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    image_data TEXT NOT NULL DEFAULT '',
    cost_type TEXT NOT NULL DEFAULT 'coins',
    cost_amount INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`).run();
}
async function authorize(request,env,body={}){
  const auth=await authorizeAdmin(String(body.initData||new URL(request.url).searchParams.get("initData")||""),env,"redemption_offers");
  return auth.ok?null:adminAuthResponse(auth);
}
export async function onRequestGet({request,env}){
  try{
    const denied=await authorize(request,env);if(denied)return denied;
    await ensureTable(env.DB);
    const result=await env.DB.prepare("SELECT id,platform,name,description,image_data,cost_type,cost_amount,active,sort_order FROM oxide_platform_redemption_offers ORDER BY CASE platform WHEN 'android' THEN 1 WHEN 'beta' THEN 2 WHEN 'ios' THEN 3 ELSE 4 END,sort_order,id").all();
    return json({success:true,offers:result.results||[]});
  }catch{return json({success:false,error:"PLATFORM_OFFERS_LOAD_FAILED"},500);}
}
export async function onRequestPost({request,env}){
  try{
    const body=await request.json().catch(()=>({}));
    const denied=await authorize(request,env,body);if(denied)return denied;
    await ensureTable(env.DB);
    const action=String(body.action||"");
    if(action==="delete"){
      const id=Number(body.id);
      if(!Number.isSafeInteger(id)||id<1)return json({success:false,error:"INVALID_ID"},400);
      await env.DB.prepare("DELETE FROM oxide_platform_redemption_offers WHERE id=?").bind(id).run();
      return json({success:true,deleted:true});
    }
    if(action!=="save")return json({success:false,error:"INVALID_ACTION"},400);
    const id=Number(body.id||0),platform=String(body.platform||"").toLowerCase();
    const name=String(body.name||"").trim().slice(0,80);
    const description=String(body.description||"").trim().slice(0,500);
    const imageData=String(body.imageData||"");
    const costType=String(body.costType||"coins");
    const costAmount=Number(body.costAmount);
    const sortOrder=Number(body.sortOrder||0);
    if(!PLATFORMS.includes(platform)||!name||!Number.isSafeInteger(costAmount)||costAmount<1||costAmount>100000000||!Number.isSafeInteger(sortOrder)||sortOrder<0||!["coins","ad"].includes(costType))return json({success:false,error:"INVALID_PLATFORM_OFFER"},400);
    if(imageData&&(!/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(imageData)||imageData.length>3500000))return json({success:false,error:"INVALID_IMAGE_DATA"},400);
    const now=Math.floor(Date.now()/1000);
    if(id>0){
      await env.DB.prepare("UPDATE oxide_platform_redemption_offers SET platform=?,name=?,description=?,image_data=?,cost_type=?,cost_amount=?,sort_order=?,active=1,updated_at=? WHERE id=?").bind(platform,name,description,imageData,costType,costAmount,sortOrder,now,id).run();
      return json({success:true,id});
    }
    const made=await env.DB.prepare("INSERT INTO oxide_platform_redemption_offers(platform,name,description,image_data,cost_type,cost_amount,active,sort_order,created_at,updated_at) VALUES(?,?,?,?,?,?,1,?,?,?) RETURNING id").bind(platform,name,description,imageData,costType,costAmount,sortOrder,now,now).first();
    return json({success:true,id:Number(made.id)});
  }catch{return json({success:false,error:"PLATFORM_OFFER_SAVE_FAILED"},500);}
}
