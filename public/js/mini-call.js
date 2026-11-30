const MiniCall=(()=>{
  const root=document.getElementById("miniCall"),
        nameEl=root.querySelector(".mc-name"),
        avEl=root.querySelector(".mc-av"),
        icon=avEl.innerHTML,
        timeEl=root.querySelector(".mc-time"),
        endBtn=root.querySelector(".mc-end"),
        box=root.querySelector(".mc-box"),
        state={name:null,withId:null,lastWithId:null,t0:0,timer:null,faceRetry:null};

  // accept / decline buttons, shown only while a call is ringing
  const actions=document.createElement("div");
  actions.style.cssText="display:flex;gap:.5em;justify-content:center;margin-top:.5em";
  box.appendChild(actions);
  const btn=(label,color,fn)=>{
    const b=document.createElement("button");
    b.textContent=label;
    b.style.cssText="padding:.4em .9em;background:rgba(2,24,38,.8);border:1px solid "+color+";color:"+color+";border-radius:2px;cursor:pointer";
    b.onclick=fn;
    return b;
  };

  // fix 2: retry until the partner's character exists (others[id] is created
  // only when their first `state` message arrives)
  function startFaceRetry(){
    clearInterval(state.faceRetry);
    state.faceRetry=setInterval(()=>{
      if(root.hidden||!state.withId){clearInterval(state.faceRetry);return}
      if(window.callFace && window.callFace(avEl,state.withId)){
        setLive(true); clearInterval(state.faceRetry);
      }
    },500);
  }

  const api={
    onEnd:null,
    onOpen:null,
    // a call was accepted: show the live face of the partner
    show(name,img,startedAt,withId){
      if (withId == null) withId = state.lastWithId;   // reopened from main.js without an id
      state.lastWithId = withId;
      state.name=name; state.withId=withId; state.t0=startedAt||Date.now();
      nameEl.textContent=name; root.hidden=false;
      endBtn.style.display=""; actions.replaceChildren();
      if(img){const i=new Image();i.alt=name;i.src=img;avEl.replaceChildren(i)}else avEl.innerHTML=icon;
      setLive(!img && !!window.callFace && window.callFace(avEl, withId));
      startFaceRetry();   // fix 2
      clearInterval(state.timer);tick();state.timer=setInterval(tick,1000);
    },
    // someone is calling us: show accept / decline
    ring(name){
      state.name=name; nameEl.textContent=name; root.hidden=false;
      avEl.innerHTML=icon; setLive(false);
      timeEl.textContent="Incoming call";
      endBtn.style.display="none";
      actions.replaceChildren(
        btn("ACCEPT","#7fe6ff",()=>window.postMessage({type:"call-accept"},"*")),
        btn("DECLINE","#ff9aa5",()=>{window.postMessage({type:"call-decline"},"*");api.hide()})
      );
    },
    hide(){
      clearInterval(state.faceRetry);   // fix 2
      root.hidden=true;clearInterval(state.timer);state.name=null;
      endBtn.style.display=""; actions.replaceChildren();
      if(window.callFace)window.callFace();   // stop the live face
      setLive(false);
    },
    // fix 1: forget the partner id only when the call has really ended
    clearPartner(){ state.lastWithId = null; },
    get active(){return !root.hidden}
  };

  // fix 3: while the live face is on, the whole card must be see-through
  // so the game shows behind it
  const seeThrough=[root,root.querySelector(".mc-box"),root.querySelector(".mc-info"),avEl];
  function setLive(on){
    root.classList.toggle("live",on);
    seeThrough.forEach(e=>{
      if(!e)return;
      e.style.background=on?"transparent":"";
      e.style.backdropFilter=on?"none":"";
      e.style.webkitBackdropFilter=on?"none":"";
    });
    const s=avEl.querySelector("svg");if(s)s.style.visibility=on?"hidden":"";
  }
  function tick(){
    const s=Math.floor((Date.now()-state.t0)/1000),m=String(Math.floor(s/60)).padStart(2,"0"),r=String(s%60).padStart(2,"0");
    timeEl.textContent="On call · "+m+":"+r;
  }
  endBtn.onclick=()=>{const n=state.name;api.hide();if(api.onEnd)api.onEnd(n)};

  // ----- drag -----
  let moved=false,sx=0,sy=0,ox=0,oy=0,dragging=false;
  box.addEventListener("pointerdown",e=>{
    if(e.target.closest(".mc-end")||e.target.closest("button"))return;
    const r=root.getBoundingClientRect();
    dragging=true;moved=false;
    sx=e.clientX;sy=e.clientY;ox=r.left;oy=r.top;
  });
  box.addEventListener("pointermove",e=>{
    if(!dragging)return;
    const dx=e.clientX-sx,dy=e.clientY-sy;
    if(!moved){
      if(Math.hypot(dx,dy)<6)return;
      moved=true;
      box.setPointerCapture(e.pointerId);
    }
    const w=root.offsetWidth,h=root.offsetHeight;
    root.style.transform="none";
    root.style.left=Math.min(Math.max(0,ox+dx),innerWidth-w)+"px";
    root.style.top=Math.min(Math.max(0,oy+dy),innerHeight-h)+"px";
  });
  const stop=()=>{dragging=false;setTimeout(()=>{moved=false},0)};
  box.addEventListener("pointerup",stop);
  box.addEventListener("pointercancel",stop);
  root.querySelector(".mc-info").onclick=()=>{
    if(moved)return;
    if(api.onOpen)api.onOpen(state.name);
  };
  return api;
})();

// ----- call events from the server (sent by game.js) -----
window.addEventListener("call-state", e=>{
  const m=e.detail;
  if(m.type==="incoming-call") MiniCall.ring(m.name);
  else if(m.type==="call-accepted") MiniCall.show(m.name,null,Date.now(),m.withId);
  else if(m.type==="call-ended"||m.type==="call-declined"||m.type==="call-timeout"){
    MiniCall.hide(); MiniCall.clearPartner();
  }
});

// the red End button hangs up on the server
MiniCall.onEnd=()=>window.postMessage({type:"call-hangup"},"*");