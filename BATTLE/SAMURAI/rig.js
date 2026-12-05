/* OXIDE HUB — safe fallback while the separated PNG rig alignment is being rebuilt.
   Keeps the original fighter art visible and preserves the existing lunge/GIF hit effects. */
(function(){
 "use strict";
 function mount(image){
  if(!image)return;
  const art=image.parentElement;
  if(art){
   const old=art.querySelector(".oxide-samurai-rig");
   if(old)old.remove();
  }
  image.style.opacity="1";
  image.style.position="";
  image.style.inset="";
  image.style.width="";
  image.style.height="";
  image.style.objectFit="contain";
 }
 function attack(){/* Existing arena lunge + attack GIF remain active. */}
 function hit(){/* Existing victim recoil remains active. */}
 window.OXIDE_SAMURAI_RIG={mount,attack,hit};
})();
