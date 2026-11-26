/* Shared navigation and explicit student selection; stores only an ID in browser. */
(function(global){
  "use strict";
  function node(tag,text){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;}
  function mount(client){
    document.body.classList.add("has-shell");
    const aside=node("aside");aside.className="hub-sidebar";aside.setAttribute("aria-label","Student Hub navigation and student");
    aside.append(node("h2","PEBC Student Hub"));
    const toggle=node("button","Navigation & student");toggle.className="sidebar-toggle";toggle.type="button";toggle.setAttribute("aria-expanded","false");
    const body=node("div");body.className="sidebar-body";body.id="hub-sidebar-body";toggle.setAttribute("aria-controls",body.id);
    const compact=matchMedia("(max-width:1000px)");body.hidden=compact.matches;
    toggle.onclick=()=>{body.hidden=!body.hidden;toggle.setAttribute("aria-expanded",String(!body.hidden));};
    compact.addEventListener("change",()=>{body.hidden=compact.matches;toggle.setAttribute("aria-expanded",String(!body.hidden));});
    aside.append(toggle,body);document.body.prepend(aside);
    const active=node("p");active.className="profile-name";active.setAttribute("aria-live","polite");
    const label=node("label","Student");const select=node("select");select.id="active-student";label.htmlFor=select.id;
    const message=node("p");message.setAttribute("role","status");
    aside.insertBefore(active,toggle);
    body.append(label,select);
    const manage=node("details");manage.append(node("summary","Manage students"));
    const create=node("button","New"),rename=node("button","Rename"),remove=node("button","Delete"),refresh=node("button","Refresh list");
    for(const b of [create,rename,remove,refresh])b.type="button";
    manage.append(create,rename,remove,refresh,node("p","Local names, not accounts. Anyone using this workspace can access every student. Deleted profiles are hidden; files remain for manual recovery."));
    body.append(manage,message);
    const nav=node("nav");nav.setAttribute("aria-label","Main navigation");body.append(nav);
    function link(parent,title,url){const a=node("a",title);a.dataset.route=url;parent.append(a);return a;}
    const hub=node("details");hub.open=true;hub.append(node("summary","Main Hub"));nav.append(hub);
    link(hub,"Snapshot","/student.html#snapshot");
    const plan=node("details");plan.append(node("summary","Study plan"));hub.append(plan);
    for(const [title,id] of [["Blueprint","blueprint"],["Topics","topics"],["Weekly sequence","roadmap"],["Backup & settings","settings"]])link(plan,title,"/student.html#"+id);
    const study=node("details");study.open=true;study.append(node("summary","Study"));nav.append(study);
    const studyLinks=node("div");studyLinks.textContent="Checking available topics…";study.append(studyLinks);
    link(nav,"Library","/library");
    body.append(node("p","Study aid, not an official PEBC publication."));
    function render(){
      active.textContent=client.loaded ? "Active: "+(client.profiles.find(p=>p.id===client.profile)?.name || "Unavailable") : "Student progress not loaded";
      select.replaceChildren();
      if(!client.profiles.some(p=>p.id===client.profile)){const opt=node("option","Choose student");opt.value="";select.append(opt);}
      for(const p of client.profiles){const opt=node("option",p.name);opt.value=p.id;opt.selected=p.id===client.profile;select.append(opt);}
      select.disabled=client.switching;
      for(const b of [create,rename,remove])b.disabled=client.switching || !client.manifestRevision;
      remove.disabled ||= client.profile==="my-progress";
      for(const a of aside.querySelectorAll("a[data-route]")){
        const u=new URL(a.dataset.route,location.origin);if(client.profile)u.searchParams.set("profile",client.profile);a.href=u.pathname+u.search+u.hash;
        a.onclick=async e=>{
          if(!client.dirty && !client.saving)return;
          e.preventDefault();
          if(await client.flush())location.href=a.href;else message.textContent="Resolve unsaved edits before leaving this student.";
        };
      }
    }
    const attempt=async fn=>{try{await fn();message.textContent="";}catch(e){message.textContent=e.message;}render();};
    select.onchange=()=>{const id=select.value;if(id)attempt(()=>client.switch(id));};
    create.onclick=()=>attempt(async()=>{const name=prompt("New student's display name (1–80 characters)");if(name===null)return;const result=await client.manage({action:"create",name});await client.switch(result.created);});
    rename.onclick=()=>attempt(async()=>{const name=prompt("Student display name",client.profiles.find(p=>p.id===client.profile)?.name);if(name!==null)await client.manage({action:"rename",id:client.profile,name});});
    remove.onclick=()=>attempt(async()=>{
      const id=client.profile,name=client.profiles.find(p=>p.id===id)?.name;
      if(!confirm(`Delete "${name}" from the student list? Export this student's JSON first. Files remain for manual recovery, but the student is no longer accessible in the app.`))return;
      await client.manage({action:"delete",id,confirm:id});await client.switch("my-progress");
    });
    refresh.onclick=()=>attempt(()=>client.list());
    PEBCProgress.request("/api/study").then(items=>{
      studyLinks.replaceChildren();
      for(const item of items)link(studyLinks,item.title+" · "+item.id,item.url);
      if(!items.length)studyLinks.textContent="No interactive topics available in this copy.";
      render();
    }).catch(e=>{studyLinks.textContent="Topics unavailable: "+e.message;});
    // The page remains explicitly bound to its displayed student. Other tabs
    // receive revision notifications only for that ID, never another's state.
    render();
    return {render};
  }
  global.PEBCShell={mount};
})(window);
