export async function onRequestGet({request,env}){
  try{
    if(!env.PLATFORM_MEDIA)return new Response("Not found",{status:404});
    const key=new URL(request.url).searchParams.get("key")||"";
    if(!/^warrior-characters\/[a-f0-9-]+\.(png|jpg|webp|gif)$/i.test(key))return new Response("Not found",{status:404});
    const object=await env.PLATFORM_MEDIA.get(key);if(!object)return new Response("Not found",{status:404});
    const headers=new Headers();object.writeHttpMetadata(headers);headers.set("Cache-Control","public, max-age=31536000, immutable");headers.set("X-Content-Type-Options","nosniff");
    return new Response(object.body,{headers});
  }catch{return new Response("Not found",{status:404});}
}
