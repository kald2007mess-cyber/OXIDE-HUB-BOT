function out(data,status=200){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});}
function safeFileName(value){return String(value||"download").replace(/[\\r\\n"]/g,"_").replace(/[\\u0000-\\u001f]/g,"_").slice(0,180)||"download";}
function parseRange(header,size){
 if(!header)return null;
 const match=String(header).match(/^bytes=(\\d*)-(\\d*)$/);
 if(!match)return false;
 let start,end;
 if(match[1]===""){
  const suffix=Number(match[2]);if(!Number.isSafeInteger(suffix)||suffix<=0)return false;
  start=Math.max(0,size-suffix);end=size-1;
 }else{
  start=Number(match[1]);end=match[2]===""?size-1:Number(match[2]);
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start)return false;
  end=Math.min(end,size-1);
 }
 return{offset:start,length:end-start+1,end};
}
export async function onRequestGet({request,env}){
 try{
  if(!env.DB||!env.PLATFORM_MEDIA)return out({success:false,error:"STORAGE_UNAVAILABLE"},503);
  const token=String(new URL(request.url).searchParams.get("token")||"");
  if(!/^[a-f0-9]{64}$/.test(token))return out({success:false,error:"INVALID_DOWNLOAD_LINK"},400);
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS platform_download_links (token TEXT PRIMARY KEY,telegram_user_id TEXT NOT NULL,offer TEXT NOT NULL,r2_key TEXT NOT NULL,file_name TEXT NOT NULL,file_size INTEGER NOT NULL,content_type TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL)").run();
  const row=await env.DB.prepare("SELECT r2_key,file_name,file_size,content_type,offer,expires_at FROM platform_download_links WHERE token=?").bind(token).first();
  const now=Math.floor(Date.now()/1000);
  if(!row||Number(row.expires_at)<now)return out({success:false,error:"DOWNLOAD_LINK_EXPIRED"},404);
  if(!["beta","android","ios","beta_pc"].includes(String(row.offer))||!String(row.r2_key).startsWith("platform-delivery/"+row.offer+"/"))return out({success:false,error:"INVALID_DOWNLOAD_TARGET"},403);
  const range=parseRange(request.headers.get("Range"),Number(row.file_size||0));
  if(range===false)return new Response(null,{status:416,headers:{"Content-Range":"bytes */"+Number(row.file_size||0),"Cache-Control":"no-store"}});
  const object=await env.PLATFORM_MEDIA.get(row.r2_key,range?{range:{offset:range.offset,length:range.length}}:undefined);
  if(!object)return out({success:false,error:"FILE_NOT_FOUND"},404);
  const size=Number(row.file_size||object.size||0),headers=new Headers();
  object.writeHttpMetadata(headers);
  headers.set("Content-Type",String(row.content_type||headers.get("Content-Type")||"application/octet-stream"));
  headers.set("Content-Disposition","attachment; filename*=UTF-8''"+encodeURIComponent(safeFileName(row.file_name)));
  headers.set("Cache-Control","private, no-store");
  headers.set("X-Content-Type-Options","nosniff");
  headers.set("Accept-Ranges","bytes");
  headers.set("Content-Length",String(range?range.length:size));
  if(range)headers.set("Content-Range","bytes "+range.offset+"-"+range.end+"/"+size);
  return new Response(object.body,{status:range?206:200,headers});
 }catch(error){
  console.error("Platform public download failed",error);
  return out({success:false,error:"DOWNLOAD_FAILED"},500);
 }
}
export async function onRequestHead(context){
 const response=await onRequestGet(context);
 const headers=new Headers(response.headers);
 return new Response(null,{status:response.status,statusText:response.statusText,headers});
}
