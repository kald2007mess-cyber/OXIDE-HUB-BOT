/* OXIDE HUB — 2D skeletal-style samurai rig. Uses the existing separated transparent PNG parts. */
(function(){
 "use strict";
 const ROOT="/BATTLE/SAMURAI/";
 const PARTS=[
  ["left_leg.png","leg left"],["right_leg.png","leg right"],
  ["waist.png","waist"],["torso.png","torso"],["head.png","head"],
  ["left_shoulder.png","shoulder left"],["right_shoulder.png","shoulder right"],
  ["left_forearm.png","forearm left"],["right_forearm.png","forearm right"],
  ["left_hand.png","hand left"],["right_hand.png","hand right"]
 ];
 const CSS=`
 .oxide-samurai-rig{position:absolute;inset:2% 4%;pointer-events:none;overflow:visible;transform-origin:50% 78%;z-index:2}
 .oxide-samurai-rig .part{position:absolute;display:block;object-fit:contain;max-width:none;filter:drop-shadow(0 2px 2px rgba(0,0,0,.38));transform-origin:50% 12%;will-change:transform}
 .oxide-samurai-rig .head{width:42%;height:34%;left:29%;top:0}
 .oxide-samurai-rig .torso{width:66%;height:42%;left:17%;top:27%}
 .oxide-samurai-rig .waist{width:78%;height:34%;left:11%;top:52%}
 .oxide-samurai-rig .leg{width:44%;height:54%;top:59%;transform-origin:50% 8%}
 .oxide-samurai-rig .leg.left{left:13%}.oxide-samurai-rig .leg.right{right:13%}
 .oxide-samurai-rig .shoulder{width:36%;height:33%;top:29%;transform-origin:50% 20%}
 .oxide-samurai-rig .shoulder.left{left:0}.oxide-samurai-rig .shoulder.right{right:0}
 .oxide-samurai-rig .forearm{width:25%;height:40%;top:43%;transform-origin:50% 8%}
 .oxide-samurai-rig .forearm.left{left:0}.oxide-samurai-rig .forearm.right{right:0}
 .oxide-samurai-rig .hand{width:24%;height:25%;top:68%;transform-origin:50% 10%}
 .oxide-samurai-rig .hand.left{left:0}.oxide-samurai-rig .hand.right{right:0}
 .oxide-samurai-rig .part.torso{transform-origin:50% 85%}
 .oxide-samurai-rig.is-idle{animation:oxideRigBreath 2.8s ease-in-out infinite}
 .oxide-samurai-rig.is-attack .shoulder.right,.oxide-samurai-rig.is-attack .forearm.right,.oxide-samurai-rig.is-attack .hand.right{animation:oxideRigPunch .72s cubic-bezier(.18,.72,.25,1) both}
 .oxide-samurai-rig.is-attack .torso{animation:oxideRigTwist .72s ease-out both}
 .oxide-samurai-rig.is-hit{animation:oxideRigRecoil .38s ease-out}
 .oxide-samurai-rig.is-attack.reverse .shoulder.left,.oxide-samurai-rig.is-attack.reverse .forearm.left,.oxide-samurai-rig.is-attack.reverse .hand.left{animation:oxideRigPunch .72s cubic-bezier(.18,.72,.25,1) both}
 @keyframes oxideRigBreath{0%,100%{transform:translateY(0) scaleY(1)}50%{transform:translateY(-2px) scaleY(1.012)}}
 @keyframes oxideRigPunch{0%{transform:rotate(0)}28%{transform:rotate(-62deg)}48%{transform:rotate(-82deg)}72%{transform:rotate(-25deg)}100%{transform:rotate(0)}}
 @keyframes oxideRigTwist{0%,100%{transform:rotate(0)}35%{transform:rotate(8deg) translateX(3px)}55%{transform:rotate(-3deg)}}
 @keyframes oxideRigRecoil{0%{transform:translateX(0) rotate(0)}35%{transform:translateX(-7px) rotate(-7deg)}70%{transform:translateX(3px) rotate(3deg)}100%{transform:translateX(0) rotate(0)}}
 @media(prefers-reduced-motion:reduce){.oxide-samurai-rig,.oxide-samurai-rig .part{animation:none!important}}
 `;
 const style=document.createElement("style");style.textContent=CSS;document.head.appendChild(style);
 function mount(image){
  if(!image||!image.parentElement)return;
  const art=image.parentElement;
  if(art.querySelector(".oxide-samurai-rig"))return;
  const rig=document.createElement("div");rig.className="oxide-samurai-rig is-idle";rig.setAttribute("aria-hidden","true");
  PARTS.forEach(([file,cls])=>{const part=document.createElement("img");part.className="part "+cls;part.alt="";part.draggable=false;part.src=ROOT+file;rig.appendChild(part);});
  art.style.position="relative";image.style.opacity="0";image.style.position="absolute";image.style.inset="0";
  art.appendChild(rig);
 }
 function get(team){return document.querySelector("#"+(team==="red"?"oxideFighterRed":"oxideFighterBlue")+" .oxide-samurai-rig");}
 function attack(attacker,target){
  const rig=get(attacker);if(!rig)return;
  rig.classList.remove("is-attack","reverse");void rig.offsetWidth;
  rig.classList.add("is-attack");if(attacker==="blue")rig.classList.add("reverse");
  setTimeout(()=>rig.classList.remove("is-attack","reverse"),820);
 }
 function hit(team){const rig=get(team);if(!rig)return;rig.classList.remove("is-hit");void rig.offsetWidth;rig.classList.add("is-hit");setTimeout(()=>rig.classList.remove("is-hit"),430);}
 window.OXIDE_SAMURAI_RIG={mount,attack,hit};
})();
