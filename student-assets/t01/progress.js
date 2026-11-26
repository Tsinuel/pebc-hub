/* Shared whole-state local transaction. No browser-only save fallback. */
(function (global) {
  "use strict";
  const LEGACY_KEY = "pebc-mcq-overview-progress-v1";
  async function request(url, options = {}) {
    const response = await fetch(url, {...options, signal:AbortSignal.timeout(10000), cache:"no-store"});
    const data = await response.json();
    if (!response.ok) throw Error(data.error || `Local service error (${response.status}).`);
    return data;
  }
  function download(value, filename = "pebc-study-progress.json") {
    const url = URL.createObjectURL(new Blob([JSON.stringify(value,null,2)], {type:"application/json"}));
    const a = document.createElement("a"); a.href=url; a.download=filename; a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function create({get, adopt, valid, notify, defaults}) {
    const client = {loaded:false, revision:null, dirty:false, saving:null, failed:false,
      profile:null, profiles:[], manifestRevision:null, switching:false};
    let timer;
    let generation=0;
    let lastMessage="";
    const status = message => {lastMessage=message; notify(message, client);};
    client.list = async () => {
      const data=await request("/api/profiles");
      client.profiles=data.profiles; client.manifestRevision=data.revision;
      return data;
    };
    client.load = async () => {
      if (client.dirty || client.saving) throw Error("Export unsaved edits before reloading progress.");
      if (location.protocol === "file:") throw Error("Autosave requires python tools\\student_server.py and http://127.0.0.1:8765/student.html. No browser-only saves.");
      const token=++generation;
      client.loaded=false; status("Loading selected student…");
      await client.list();
      if (token!==generation) return;
      if (!client.profile) {
        const fromUrl=new URL(location.href).searchParams.get("profile");
        client.profile=fromUrl || localStorage.getItem("pebc-study-active-profile-v1") || "my-progress";
      }
      if (!client.profiles.some(p=>p.id===client.profile)) {
        status("Selected student is unavailable. Choose a student; no other student's progress was loaded.");
        throw Error("Selected student no longer exists. Choose a student explicitly.");
      }
      const selected=client.profile;
      const result = await request(`/api/profiles/${selected}/progress`);
      if (token!==generation || selected!==client.profile) return;
      if (result.profile!==selected) throw Error("Student response mismatch. No progress adopted.");
      if (result.state !== null) {
        if (!valid(result.state)) throw Error("Invalid workspace progress; existing data is untouched.");
        adopt(result.state);
      } else adopt(defaults());
      client.revision=result.revision; client.loaded=true; client.failed=false;
      localStorage.setItem("pebc-study-active-profile-v1",selected);
      status(result.state === null ? "Connected · first edit creates this student's progress." : "Loaded selected student's workspace progress.");
      return result;
    };
    client.isAbsent=()=>client.revision===client.profile+":absent";
    client.switch = async id => {
      if (client.switching) throw Error("A student switch is already in progress.");
      client.switching=true;
      try {
        if (!(await client.flush())) throw Error("Student not switched: resolve or export unsaved edits, then reload. No data was moved.");
        client.profile=id; client.loaded=false; client.revision=null;
        adopt(defaults()); status("Switching student…");
        await client.load();
        const url=new URL(location.href);url.searchParams.set("profile",id);
        history.replaceState(null,"",url);
      } finally {client.switching=false;status(lastMessage);}
    };
    client.manage = async action => {
      if (client.switching) throw Error("Wait for the student switch.");
      if (!(await client.flush())) throw Error("Resolve unsaved edits before managing students.");
      const result=await request("/api/profiles",{method:"PUT",headers:{"Content-Type":"application/json","X-Study-Hub":"1","If-Match":client.manifestRevision},body:JSON.stringify(action)});
      client.profiles=result.profiles;client.manifestRevision=result.revision;
      status("Student list updated.");
      return result;
    };
    client.changed = () => {
      if (!client.loaded) throw Error("Progress not loaded. Reconnect before editing.");
      client.dirty=true; clearTimeout(timer);
      status("Unsaved changes · waiting to save…");
      if (!client.failed) timer=setTimeout(client.flush,600);
    };
    client.flush = async () => {
      clearTimeout(timer);
      if (client.saving) {
        await client.saving;
        return client.failed ? false : client.dirty ? client.flush() : true;
      }
      if (!client.dirty || !client.loaded) return !client.dirty;
      const payload=JSON.stringify(get());
      const selected=client.profile, revision=client.revision;
      client.dirty=false; status("Saving to workspace…");
      client.saving=(async()=>{
        try {
          const result=await request(`/api/profiles/${selected}/progress`, {method:"PUT", headers:{"Content-Type":"application/json","X-Study-Hub":"1","If-Match":revision}, body:payload});
          if (result.profile!==selected || client.profile!==selected) throw Error("Student save response mismatch.");
          client.revision=result.revision; client.failed=false;
          status(client.dirty ? "Unsaved changes · saving next update…" : "Saved to selected student's workspace file.");
          // Notification only; never move personal progress into browser storage.
          channel?.postMessage({profile:selected,revision:client.revision});
        } catch(error) {
          client.dirty=true; client.failed=true;
          status("NOT SAVED: "+error.message+" Export unsaved edits. For conflicts, reload and import deliberately.");
        }
      })();
      await client.saving; client.saving=null;
      status(lastMessage);
      return client.failed ? false : client.dirty ? client.flush() : true;
    };
    client.retry = () => {client.failed=false; return client.flush();};
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("pebc-workspace-revision") : null;
    channel?.addEventListener("message", async event => {
      if (!client.loaded || event.data?.profile!==client.profile || event.data?.revision === client.revision) return;
      if (client.dirty || client.saving) {
        client.failed=true; clearTimeout(timer);
        status("Another page saved progress. Your edits are NOT SAVED; export them before reloading.");
      } else {
        try {await client.load();} catch(error) {status("Could not refresh other-page progress: "+error.message);}
      }
    });
    // Also catches updates from a different browser or a missed notification.
    global.addEventListener("focus", async () => {
      if (!client.loaded || client.dirty || client.saving || client.switching) return;
      try {await client.load();} catch(error) {status("Could not refresh progress: "+error.message);}
    });
    global.addEventListener("beforeunload", event => {
      if (client.dirty || client.saving) {event.preventDefault(); event.returnValue="";}
    });
    return client;
  }
  function valid(value) {
    const object=x=>!!x && typeof x==="object" && !Array.isArray(x);
    const statuses=["not-started","in-progress","completed"];
    const number=(n,a,b)=>typeof n==="number" && Number.isFinite(n) && n>=a && n<=b;
    const text=(s,n)=>typeof s==="string" && [...s].length<=n;
    if (!object(value) || value.version!==1 || !object(value.topics) || !object(value.settings) ||
      !["version","topics","settings"].every(k=>Object.hasOwn(value,k)) ||
      Object.keys(value).some(k=>!["version","topics","settings","completion","feedback","learning"].includes(k)) ||
      Object.keys(value.topics).length>200) return false;
    for (const [id,item] of Object.entries(value.topics)) {
      if (!/^T\d{2,3}(?:\.\d+)?$/.test(id) || !object(item) || !statuses.includes(item.status) ||
        !number(item.hours,0,10000) || Object.keys(item).some(k=>!["status","hours","note"].includes(k)) ||
        (item.note!==undefined && !text(item.note,1000))) return false;
    }
    const settings=value.settings;
    if (Object.keys(settings).sort().join()!=="detail,examDate,startDate,weeklyHours" ||
      !number(settings.weeklyHours,1,100) || !["snapshot","plan","full"].includes(settings.detail)) return false;
    for (const key of ["startDate","examDate"]) {
      const s=settings[key];
      if (typeof s!=="string" || (s && (!/^\d{4}-\d{2}-\d{2}$/.test(s) || s.startsWith("0000") ||
        Number.isNaN(Date.parse(s)) || new Date(s).toISOString().slice(0,10)!==s))) return false;
    }
    if (value.completion!==undefined) {
      if (!object(value.completion) || Object.keys(value.completion).length>2000) return false;
      for (const [id,s] of Object.entries(value.completion))
        if (!/^T\d{2,3}(?:\.\d+){1,2}$/.test(id) || !statuses.includes(s)) return false;
    }
    if (value.feedback!==undefined) {
      const f=value.feedback;
      if (!object(f) || Object.keys(f).some(k=>!["topics","weeks"].includes(k))) return false;
      for (const [key,pattern,max] of [["topics",/^T\d{2,3}$/,200],["weeks",/^W(?:0[1-9]|1[0-2])$/,12]]) {
        const items=f[key] ?? {};
        if (!object(items) || Object.keys(items).length>max) return false;
        for (const [id,s] of Object.entries(items)) if (!pattern.test(id) || !text(s,2000)) return false;
      }
    }
    return value.learning===undefined || !!global.T01Learning?.valid(value.learning);
  }
  global.PEBCProgress={create,request,download,valid,LEGACY_KEY};
})(window);
