/* Standalone T01 shell; shared local progress transaction with the Hub. */
(async function () {
  "use strict";
  const el=id=>document.getElementById(id);
  const defaults=()=>({version:1, topics:{T01:{status:"not-started",hours:0,note:""}}, completion:{},
    feedback:{topics:{},weeks:{}}, settings:{startDate:"",examDate:"",weeklyHours:15,detail:"plan"}});
  let state=defaults();
  const listeners=new Set();
  function adopt(value) {
    state=structuredClone(value);
    state.topics.T01 ??= {status:"not-started",hours:0,note:""};
    state.completion ??= {}; state.feedback ??= {topics:{},weeks:{}};
    state.feedback.topics ??= {}; state.feedback.weeks ??= {};
    refresh();
    listeners.forEach(fn=>fn());
  }
  function refresh() {
    el("topic-hours").value=state.topics.T01.hours;
    el("topic-note").value=state.topics.T01.note || "";
    el("topic-feedback").value=state.feedback.topics.T01 || "";
    for (const [id,key] of [["start-date","startDate"],["exam-date","examDate"],["weekly-hours","weeklyHours"]])
      el(id).value=state.settings[key];
  }
  let shell;
  let wasReady=false;
  const client=PEBCProgress.create({get:()=>state, adopt, defaults, valid:PEBCProgress.valid, notify:(message,c)=>{
    el("connection").textContent=message; el("personal-fields").disabled=!c.loaded;
    el("migrate").hidden=!c.isAbsent();
    shell?.render();
    if(c.profile)el("hub-return").href="/student.html?profile="+encodeURIComponent(c.profile);
    if(wasReady!==c.loaded){wasReady=c.loaded;listeners.forEach(fn=>fn());}
  }});
  shell=PEBCShell.mount(client);
  el("hub-return").onclick=async event=>{
    if(!client.dirty && !client.saving)return;
    event.preventDefault();if(await client.flush())location.href=el("hub-return").href;
  };
  const error=e=>{el("connection").textContent=e.message;};
  const update=fn=>{if (!client.loaded) throw Error("Reconnect before editing."); fn(); client.changed();};
  for (const [id,fn] of [
    ["topic-hours",v=>{const n=Number(v); if(!Number.isFinite(n)||n<0||n>10000)throw Error("Use 0–10000 hours.");state.topics.T01.hours=n;}],
    ["topic-note",v=>state.topics.T01.note=v],
    ["topic-feedback",v=>state.feedback.topics.T01=v],
    ["start-date",v=>state.settings.startDate=v],["exam-date",v=>state.settings.examDate=v],
    ["weekly-hours",v=>{const n=Number(v);if(!Number.isFinite(n)||n<1||n>100)throw Error("Use 1–100 weekly hours.");state.settings.weeklyHours=n;}]
  ]) el(id).addEventListener(id.includes("note")||id.includes("feedback")?"input":"change",()=>{
    try {update(()=>fn(el(id).value));} catch(e){error(e);refresh();}
  });
  el("export").onclick=()=>{if(client.loaded)PEBCProgress.download(state);else error(Error("Load a student before exporting."));};
  el("retry").onclick=async()=>{try {if(client.loaded)await client.retry();else await client.load();listeners.forEach(fn=>fn());}catch(e){error(e);}};
  el("print").onclick=()=>window.print();
  function legacy() {
    const raw=localStorage.getItem(PEBCProgress.LEGACY_KEY);
    if(!raw)throw Error("No legacy progress at this origin. Export it from the original origin instead.");
    const value=JSON.parse(raw);if(!PEBCProgress.valid(value))throw Error("Invalid legacy progress; original retained.");
    return value;
  }
  el("legacy-export").onclick=()=>{try{PEBCProgress.download(legacy(),"pebc-legacy-browser-progress.json");}catch(e){error(e);}};
  el("migrate").onclick=async()=>{
    try {
      if(!client.loaded || !client.isAbsent() || client.dirty || client.saving)throw Error("Migration requires absent, unedited progress for the selected student.");
      const value=legacy();
      const name=client.profiles.find(p=>p.id===client.profile)?.name || client.profile;
      if(!confirm(`Copy the legacy browser record to "${name}" only? Browser original will remain intact. Other origins require JSON export/import.`))return;
      adopt(value);client.changed();await client.flush();
    }catch(e){error(e);}
  };
  el("import").onclick=()=>el("import-file").click();
  el("import-file").onchange=async event=>{
    const selected=client.profile;
    try {
      const file=event.target.files[0];if(!file)return;
      if(!client.loaded)throw Error("Reconnect before importing.");
      if(file.size>262144)throw Error("Backup exceeds 256 KiB.");
      const value=JSON.parse(await file.text());
      if(selected!==client.profile || !client.loaded)throw Error("Student changed while reading the backup. Import cancelled.");
      if(!PEBCProgress.valid(value))throw Error("Invalid v1 backup; existing progress retained.");
      if(!confirm("Replace the active student's progress with this backup? Export their current progress first."))return;
      adopt(value);client.changed();await client.flush();
    }catch(e){error(e);}finally{event.target.value="";}
  };
  el("reset").onclick=async()=>{
    try {
      if(!client.loaded)throw Error("Reconnect before resetting.");
      const name=client.profiles.find(p=>p.id===client.profile)?.name || client.profile;
      if(!confirm(`Reset all progress, settings, feedback and learning records for "${name}" only? Export first. Other students, materials and legacy browser data stay unchanged.`))return;
      adopt(defaults());client.changed();await client.flush();
    }catch(e){error(e);}
  };
  refresh();
  if(location.protocol==="file:"){el("file-warning").hidden=false;error(Error("Not connected · autosave requires the local service."));return;}
  try{await client.load();}catch(e){error(e);}
  await T01Learning.mount({get:()=>state, ready:()=>client.loaded, request:PEBCProgress.request,
    profile:()=>client.profile,
    set:value=>update(()=>{state.learning=value;}),
    completion:(id,value)=>update(()=>{state.completion[id]=value;}),
    subscribe:fn=>listeners.add(fn)});
  try {
    const items=(await PEBCProgress.request("/api/materials")).filter(x=>x.topic==="T01");
    el("pdf-links").replaceChildren();
    for(const item of items){const p=document.createElement("p"),a=document.createElement("a");a.href=item.url;a.textContent=item.title;p.append(a);el("pdf-links").append(p);}
    if(!items.length)el("pdf-links").textContent="T01 PDFs are not available in this copy. Availability does not indicate completion.";
  }catch(e){el("pdf-links").textContent="Reference PDFs unavailable: "+e.message;}
})();
