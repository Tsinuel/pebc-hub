(async function(){
  "use strict";
  const el=id=>document.getElementById(id);
  const node=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
  el("organization").open=!matchMedia("(max-width:650px)").matches;
  // The Library intentionally never downloads a student's personal payload.
  let shell;
  const client={loaded:false,profile:null,profiles:[],manifestRevision:null,switching:false,dirty:false,saving:null,
    flush:async()=>true,
    list:async function(){const r=await PEBCProgress.request("/api/profiles");this.profiles=r.profiles;this.manifestRevision=r.revision;return r;},
    switch:async function(id){
      if(!this.profiles.some(p=>p.id===id))throw Error("Choose an existing student.");
      this.profile=id;this.loaded=true;localStorage.setItem("pebc-study-active-profile-v1",id);
      const u=new URL(location.href);u.searchParams.set("profile",id);history.replaceState(null,"",u);
      shell?.render();el("connection").textContent="Connected · shared library";
    },
    manage:async function(action){
      const r=await PEBCProgress.request("/api/profiles",{method:"PUT",headers:{"Content-Type":"application/json","X-Study-Hub":"1","If-Match":this.manifestRevision},body:JSON.stringify(action)});
      this.profiles=r.profiles;this.manifestRevision=r.revision;return r;
    }};
  shell=PEBCShell.mount(client);
  if(location.protocol==="file:"){el("file-warning").hidden=false;el("connection").textContent="Not connected.";return;}
  try{
    await client.list();
    const id=new URL(location.href).searchParams.get("profile") || localStorage.getItem("pebc-study-active-profile-v1") || "my-progress";
    await client.switch(id);
  }catch(e){el("connection").textContent=e.message;shell.render();}
  let resources=[],timer,sequence=0,category=[],searchResult=null,searchError="",searchPending=false,navigationRevision=0;
  const availabilityLabels={available:"Available",partial:"Partial",missing:"Not in this copy",unreadable:"Unreadable"};
  const compare=(a,b)=>a.localeCompare(b,undefined,{numeric:true,sensitivity:"base"});
  const expanded=new Set(),navigation=new Map();
  function inCategory(r){return !!r && (!category.length || r.subjects.some(path=>category.every((part,i)=>path[i]===part)));}
  function matchesFilters(r){
    const state=el("availability-filter").value,toc=el("navigation-filter").value;
    return inCategory(r) && (!state || r.availability===state) &&
      (!toc || (toc==="included" ? !!r.toc.href : !r.toc.href));
  }
  function renderSubjects(){
    el("subject-tree").replaceChildren();
    const tree=new Map();
    for(const r of resources)for(const path of r.subjects){let branch=tree;for(const part of path){if(!branch.has(part))branch.set(part,new Map());branch=branch.get(part);}}
    function branches(parent,tree,path=[]){
      const list=node("ul");
      for(const [label,children] of [...tree].sort(([a],[b])=>compare(a,b))){
        const item=node("li"),next=[...path,label];
        const count=resources.filter(r=>r.subjects.some(p=>next.every((part,i)=>p[i]===part))).length;
        const button=node("button",`${children.size ? "All in this subject" : label} (${count})`);
        button.type="button";button.setAttribute("aria-label","Show resources in "+next.join(" › "));
        button.dataset.category=JSON.stringify(next);
        button.onclick=()=>{category=next;render();};
        if(children.size){const fold=node("details");fold.append(node("summary",label),button);branches(fold,children,next);item.append(fold);}
        else item.append(button);
        list.append(item);
      }
      parent.append(list);
    }
    branches(el("subject-tree"),tree);
  }
  function resourceCard(r,hits,metadataMatch,key){
    const card=node("details"),summary=node("summary"),body=node("div");
    card.id="resource-"+r.id;card.className="resource-card"+(searchResult ? " hit" : "");
    card.dataset.resource=r.id;body.className="card-body";card.open=expanded.has(key);
    const meta=node("span");meta.className="card-meta";
    const id=node("span",r.id);id.className="id";
    const badge=node("span",availabilityLabels[r.availability]);badge.className="badge";
    meta.append(id,badge,node("span",r.toc.href ? "Navigation included" : "No TOC in this copy"));
    const title=node("h2",r.title);title.className="card-title";
    const author=node("span",(r.authors[0] || "Author not recorded")+(r.authors.length>1 ? ` + ${r.authors.length-1} others` : ""));
    author.className="card-author";
    summary.append(meta,title,author);
    if(r.safety_notice){
      const caution=node("span",r.id==="LIB004" ? "Framework only; check local requirements." : "Verify current guidance; do not rely on this alone.");
      caution.className="card-caution";summary.append(caution);
    }
    if(searchResult){
      const match=node("span",[metadataMatch ? "Reference information match" : "",hits.length ? `${hits.length} navigation matches` : ""].filter(Boolean).join(" · "));
      match.className="card-author";summary.append(match);
    }
    body.append(node("h3",r.title),node("p",r.authors.join("; ") || "Author not recorded"));
    if(r.description)body.append(node("p",r.description));
    if(r.edition)body.append(node("p","Edition / year: "+r.edition));
    if(r.safety_notice){const notice=node("p",r.safety_notice);notice.className="safety-notice";body.append(notice);}
    const tags=node("div");tags.className="tags";
    for(const path of r.subjects){const tag=node("span",path.join(" › "));tag.className="tag";tags.append(tag);}
    body.append(tags);
    if(r.pdf_href || r.pdfs?.length){
      const files=r.pdfs?.length ? r.pdfs : [{label:"Open original PDF",href:r.pdf_href}];
      body.append(node("h3",files.length>1 ? "Local PDFs" : "Local PDF"));
      const links=node("ul");links.className="pdf-links";
      for(const file of files){
        const item=node("li"),label=files.length>1 ? file.label : "Open original PDF";
        if(file.mode==="desktop"){
          const button=node("button",label+" · desktop reader"),status=node("span");
          button.type="button";status.setAttribute("role","status");
          button.onclick=async()=>{
            button.disabled=true;status.textContent=" Opening…";
            try{await PEBCProgress.request(file.href,{method:"POST",headers:{"X-Study-Hub":"1"}});status.textContent=" Opened in your default PDF reader.";}
            catch(error){status.textContent=" Could not open PDF: "+error.message;}
            finally{button.disabled=false;}
          };
          item.append(button,status);
        }else{
          const a=node("a",label);a.href=file.href;a.target="_blank";a.rel="noopener";item.append(a);
        }
        links.append(item);
      }
      body.append(links);
    }else body.append(node("p","Original PDF is not linked in this Study Hub copy."));
    if(hits.length){
      body.append(node("h3","Matching navigation"));
      const list=node("ul");list.className="match-list";
      for(const hit of hits)list.append(node("li",hit.snippet));
      body.append(list);
    }
    const toc=node("details"),tocSummary=node("summary","Table of contents · "+r.toc.status);
    if(r.toc.kind)tocSummary.textContent+=" · "+r.toc.kind.replaceAll("-"," ");
    toc.append(tocSummary);
    const text=node("pre",navigation.get(r.id) || (r.toc.href ? "Open this section to load registered navigation." : "No registered navigation is included. A description is not a source table of contents."));
    text.tabIndex=0;toc.append(text);
    toc.addEventListener("toggle",async()=>{
      if(!toc.open || !r.toc.href || navigation.has(r.id))return;
      const revision=navigationRevision;
      text.textContent="Loading navigation…";
      try{const data=await PEBCProgress.request(r.toc.href);text.textContent=data.text || "No navigation text is available.";if(revision===navigationRevision)navigation.set(r.id,text.textContent);}
      catch(error){text.textContent="Navigation unavailable: "+error.message;}
    });
    card.addEventListener("toggle",()=>{if(card.isConnected){if(card.open)expanded.add(key);else expanded.delete(key);}});
    body.append(toc);card.append(summary,body);return card;
  }
  function groupLabels(r){
    switch(el("group-by").value){
      case "subject":return [...new Set(r.subjects.filter(p=>!category.length || category.every((x,i)=>p[i]===x)).map(p=>p[0]))];
      case "category":return [...new Set(r.subjects.filter(p=>!category.length || category.every((x,i)=>p[i]===x)).map(p=>p.slice(0,2).join(" › ")))];
      case "author":return [r.authors[0] || "Author not recorded"];
      case "edition":return [r.edition || "Edition / year not recorded"];
      case "availability":return [availabilityLabels[r.availability]];
      default:return [""];
    }
  }
  function render(){
    const query=el("library-search").value.trim(),searching=!!query;
    const metadata=new Set(searchResult?.resources || []),hitsById=new Map();
    for(const hit of searchResult?.hits || []){if(!hitsById.has(hit.id))hitsById.set(hit.id,[]);hitsById.get(hit.id).push(hit);}
    const matched=new Set([...metadata,...hitsById.keys()]);
    const rows=resources.filter(r=>matchesFilters(r) && (!searching || matched.has(r.id)));
    rows.sort((a,b)=>compare(a[el("sort-by").value],b[el("sort-by").value]) || compare(a.id,b.id));
    el("resources").hidden=searching;el("search-results").hidden=!searching;
    el("resources").replaceChildren();el("search-results").replaceChildren();
    const target=el(searching ? "search-results" : "resources"),groups=new Map();
    for(const r of rows){
      const labels=groupLabels(r);
      for(const label of labels.length ? labels : ["Uncategorized"]){if(!groups.has(label))groups.set(label,[]);groups.get(label).push(r);}
    }
    for(const [label,items] of [...groups].sort(([a],[b])=>compare(a,b))){
      const section=node("section");section.className="resource-group";
      if(label){
        const heading=node("h2",label+" ");heading.className="group-title";
        const count=node("span",`(${items.length})`);count.className="group-count";heading.append(count);section.append(heading);
      }
      const cards=node("div");cards.className="cards";
      for(const r of items){
        const card=resourceCard(r,hitsById.get(r.id) || [],metadata.has(r.id),(searching ? "search|" : "browse|")+r.id+"|"+label);
        // Multi-subject groupings may repeat a reference; keep DOM IDs unique.
        if(target.querySelector("#resource-"+r.id))card.id+="-"+groups.size+"-"+[...groups.keys()].indexOf(label);
        cards.append(card);
      }
      section.append(cards);target.append(section);
    }
    if(!rows.length)target.append(node("p",searchError ? "Search is unavailable. Retry or clear the search to browse." : searchPending ? "Searching…" : "No resources match. Try another search or clear the filters."));
    el("category-status").textContent=(category.length ? category.join(" › ") : "All subjects")+` · ${rows.length} of ${resources.length} resources`+
      (groups.size>1 && ["subject","category"].includes(el("group-by").value) ? " · References can appear in more than one group." : "");
    for(const button of el("subject-tree").querySelectorAll("button"))button.setAttribute("aria-pressed",String(button.dataset.category===JSON.stringify(category)));
    el("all-subjects").setAttribute("aria-pressed",String(!category.length));
    const included=resources.filter(r=>r.toc.href).length;
    el("search-status").textContent=searchError || (searchPending ? "Searching…" : searching && searchResult ?
      `${searchResult.resources.length} metadata matches; ${searchResult.total} navigation hits. Showing ${searchResult.hits.length} hits, grouped by reference. ${searchResult.searched.length} TOCs searched; ${searchResult.missing.length} not included.` :
      `${resources.length} registered resources · ${included} with searchable navigation.`);
  }
  async function search(){
    const token=++sequence,query=el("library-search").value.trim();
    searchResult=null;searchError="";searchPending=!!query;render();
    if(!query)return;
    try{
      const result=await PEBCProgress.request("/api/library/search?q="+encodeURIComponent(query));
      if(token!==sequence)return;
      searchResult=result;searchPending=false;render();
    }catch(e){if(token===sequence){searchError="Search failed: "+e.message;searchPending=false;render();}}
  }
  async function load(){
    ++sequence;clearTimeout(timer);
    try{const catalog=await PEBCProgress.request("/api/library");resources=catalog.resources;++navigationRevision;navigation.clear();renderSubjects();await search();}
    catch(e){el("search-status").textContent="Library could not be loaded: "+e.message;}
  }
  el("library-search").oninput=()=>{++sequence;clearTimeout(timer);searchResult=null;searchError="";searchPending=!!el("library-search").value.trim();render();timer=setTimeout(search,250);};
  el("refresh").onclick=load;
  el("all-subjects").onclick=()=>{category=[];render();};
  for(const id of ["group-by","sort-by","availability-filter","navigation-filter"])el(id).onchange=render;
  el("clear-filters").onclick=()=>{
    ++sequence;clearTimeout(timer);category=[];searchResult=null;searchError="";searchPending=false;
    el("library-search").value="";el("availability-filter").value="";el("navigation-filter").value="";render();
  };
  await load();
})();
