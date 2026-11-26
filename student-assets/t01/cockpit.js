/* Local T01 cockpit, guide v1.3. Reviewed content is not authored here. */
(function (global) {
  "use strict";
  const blank = () => ({version:1, questions:{}, recent:[], cards:{}, errors:[], case:[]});
  const qid = x => typeof x === "string" && /^QT01-\d{3}$/.test(x) && Number(x.slice(-3)) >= 1 && Number(x.slice(-3)) <= 104;
  const leaf = x => typeof x === "string" && /^T01\.[1-6]\.[1-3]$/.test(x);
  const obj = x => !!x && typeof x === "object" && !Array.isArray(x);
  const fields = (x, names) => obj(x) && Object.keys(x).sort().join() === names.split(" ").sort().join();
  const count = (x, max) => Number.isInteger(x) && x >= 0 && x <= max;
  const stamp = x => typeof x === "string" && x.length <= 40 && /(?:Z|[+-]\d\d:\d\d)$/.test(x) && Number.isFinite(Date.parse(x));
  const rev = x => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
  const obs = x => fields(x,"answer correct confidence at revision") && "ABCD".includes(x.answer) && typeof x.answer === "string" && x.answer.length === 1 && typeof x.correct === "boolean" && [null,"guessing","unsure","confident"].includes(x.confidence) && stamp(x.at) && rev(x.revision);
  function valid(x) {
    if (!fields(x,"version questions recent cards errors case") || x.version !== 1 || !obj(x.questions) || Object.keys(x.questions).length > 104) return false;
    for (const [id,v] of Object.entries(x.questions)) if (!qid(id) || !fields(v,"first repeats repeat_correct") || !obs(v.first) || !count(v.repeats,1000000) || !count(v.repeat_correct,v.repeats)) return false;
    if (!Array.isArray(x.recent) || x.recent.length > 200 || !Array.isArray(x.errors) || x.errors.length > 100 || !Array.isArray(x.case) || x.case.length > 100 || !obj(x.cards) || Object.keys(x.cards).length > 24) return false;
    for (const a of x.recent) {
      if (!fields(a,"id answer correct confidence at revision") || !qid(a.id) || !x.questions[a.id]) return false;
      const {id,...o} = a; if (!obs(o)) return false;
    }
    for (const [id,c] of Object.entries(x.cards)) if (!/^CT01-0(?:0[1-9]|1\d|2[0-4])$/.test(id) || !fields(c,"rating due reviews revision") || !["Again","Hard","Good","Easy"].includes(c.rating) || !stamp(c.due) || !count(c.reviews,1000000) || !rev(c.revision)) return false;
    const seen = new Set();
    for (const e of x.errors) {
      if (!fields(e,"id question_id leaf_id reasoning principle at") || typeof e.id !== "string" || !e.id.trim() || e.id.length > 80 || seen.has(e.id) || !qid(e.question_id) || !leaf(e.leaf_id) || !stamp(e.at)) return false;
      seen.add(e.id);
      for (const k of ["reasoning","principle"]) if (typeof e[k] !== "string" || [...e[k]].length > 1000) return false;
    }
    for (const c of x.case) if (!fields(c,"node choice at revision") || !/^N\d{2}$/.test(c.node) || !/^[A-Z]$/.test(c.choice) || !stamp(c.at) || !rev(c.revision)) return false;
    return true;
  }
  function attempt(data,q,answer,confidence,revision,at=new Date().toISOString()) {
    const o = {answer,correct:answer===q.correct,confidence,at,revision};
    if (!obs(o) || !qid(q.id)) throw Error("Invalid attempt.");
    const old = data.questions[q.id];
    if (old) {
      if (old.repeats >= 1000000) throw Error("Repeat count limit reached; export and reset before further tracking.");
      old.repeats++; old.repeat_correct += Number(o.correct);
    } else data.questions[q.id] = {first:o,repeats:0,repeat_correct:0};
    data.recent.push({id:q.id,...o}); data.recent = data.recent.slice(-200);
    return o;
  }
  function rate(data,id,rating,revision,now=Date.now()) {
    const minutes = {Again:10,Hard:1440,Good:4320,Easy:10080};
    if (!(rating in minutes)) throw Error("Invalid card rating.");
    const reviews = (data.cards[id]?.reviews || 0) + 1;
    if (reviews > 1000000) throw Error("Card review limit reached.");
    data.cards[id] = {rating,due:new Date(now+minutes[rating]*60000).toISOString(),reviews,revision};
  }
  function metrics(data) {
    const values = Object.values(data.questions);
    return {firstN:values.length,firstCorrect:values.filter(x=>x.first.correct).length,
      repeatN:values.reduce((s,x)=>s+x.repeats,0),repeatCorrect:values.reduce((s,x)=>s+x.repeat_correct,0)};
  }
  const api = {blank,valid,attempt,rate,metrics};
  global.T01Learning = api;
  if (typeof module !== "undefined") module.exports = api;
  api.mount = async function (bridge) {
    const host = document.getElementById("t01-cockpit");
    const node = (tag,text,cls) => { const n=document.createElement(tag); if(text!==undefined)n.textContent=text; if(cls)n.className=cls; return n; };
    const button = (text,fn) => {const b=node("button",text);b.type="button";b.onclick=()=>{try{fn();}catch(e){status.textContent=e.message;}};return b;};
    const status=node("p","Loading reviewed content…","pilot-status");status.setAttribute("role","status");
    const nav=node("nav",undefined,"pilot-nav");nav.setAttribute("aria-label","T01 learning modes");
    const menu=node("details",undefined,"pilot-menu");menu.open=matchMedia("(min-width: 761px)").matches;
    menu.append(node("summary","Study menu"),nav);
    matchMedia("(min-width: 761px)").addEventListener("change",event=>{menu.open=event.matches;});
    const body=node("section",undefined,"pilot-panel");body.id="topic-content";body.tabIndex=-1;
    host.replaceChildren(menu,body);
    if(location.protocol==="file:"){status.textContent="Interactive tools and autosave require python tools\\student_server.py and http://127.0.0.1:8765/student.html. No browser-only tracking.";return;}
    let content;
    try {content=await bridge.request("/api/learning/T01");}
    catch(e){status.textContent="T01 interactive content unavailable: "+e.message;nav.append(button("Retry content",()=>api.mount(bridge)));return;}
    let mode="Starter",exercise="Cards",session=null,activeCard=null,cardShown=false,caseNode=null,caseFeedback=null,caseSteps=0;
    let selectedStage=content.stages[0].id,selectedLeaf=content.stages[0].children[0].id,hideTitles=false;
    const data=()=>bridge.get().learning || blank();
    const edit=fn=>{
      if(!bridge.ready()) throw Error("Progress not loaded. Reconnect before recording learning.");
      const next=structuredClone(data());fn(next);
      if(!valid(next))throw Error("Invalid learning update; existing progress retained.");
      bridge.set(next);
    };
    const tools=content.tools;
    const questions=content.questions.items;
    const maps=new Map((tools?.map||[]).map(m=>[m.id,m]));
    const allLeaves=content.stages.flatMap(s=>s.children);
    const links=(parent,id)=>{
      const l=allLeaves.find(l=>l.id===id);
      const a=node("a",l?.title || id);a.href="#"+id;
      a.onclick=event=>{event.preventDefault();mode="Detailed Study";selectedLeaf=id;selectedStage=id.split(".").slice(0,2).join(".");render();body.focus();};
      parent.append(a);
    };
    const unavailable=()=>body.append(node("p","Learning tools are unavailable in this copy.","pilot-warning"));
    function renderGraphics() {
      if(!content.graphics?.length)return;
      const box=node("details",undefined,"pilot-graphics");box.append(node("summary","Visual study aids"));
      for(const graphic of content.graphics){
        const figure=node("figure",undefined,"pilot-graphic");
        const svg=graphic.files.find(f=>f.path.endsWith(".svg"));
        const image=node("img");image.src="/api/learning/T01/assets/"+svg.path.split("/").pop();
        image.alt=graphic.title;image.loading="lazy";
        const caption=node("figcaption",graphic.title);
        figure.append(image,caption,node("p",graphic.text_equivalent,"pilot-copy"));
        image.onerror=()=>{image.hidden=true;caption.textContent=graphic.title+" — image unavailable; text equivalent below.";};
        const pdf=graphic.files.find(f=>f.path.endsWith(".pdf"));
        if(pdf){
          const a=node("a","Open full-size / print PDF");
          a.href="/api/learning/T01/assets/"+pdf.path.split("/").pop()+"#zoom=100";
          figure.append(a,node("p","Preview only; use the PDF viewer to zoom. For full-size labels, print the PDF separately on Letter paper at Actual size (100%), not Fit.","pilot-graphic-help"));
        }
        box.append(figure);
      }
      let printGraphicState=null;
      global.addEventListener("beforeprint",()=>{
        const box=host.querySelector(".pilot-graphics");
        if(box){printGraphicState=box.open;box.open=true;}
      });
      global.addEventListener("afterprint",()=>{
        const box=host.querySelector(".pilot-graphics");
        if(box && printGraphicState!==null)box.open=printGraphicState;
        printGraphicState=null;
      });
      body.append(box);
    }
    function renderMap() {
      body.append(node("p","Gather → assess → plan → implement → monitor → revise.","pilot-lead"));
      const hide=node("input");hide.type="checkbox";hide.checked=hideTitles;
      const label=node("label"," Hide labels for recall");label.prepend(hide);
      hide.onchange=()=>{hideTitles=hide.checked;render();};body.append(label);
      const grid=node("ol",undefined,"pilot-map");
      for(const stage of content.stages){
        const card=node("li",undefined,"pilot-stage");
        card.append(button(hideTitles?"Recall stage "+stage.id.split(".")[1]:stage.title,()=>{
          selectedStage=stage.id;selectedLeaf=stage.children[0].id;mode="Detailed Study";render();body.focus();
        }),badge(stage.id));
        const list=node("ul");
        for(const l of stage.children)list.append(node("li",hideTitles?l.id:l.title));
        card.append(list);
        grid.append(card);
      }
      body.append(grid);
      if(!tools)unavailable();
    }
    const badge=id=>node("span",id,"pilot-id");
    function title(parent,text,id) {const h=node("h3",text);if(id)h.append(" ",badge(id));parent.append(h);}
    function renderStudy() {
      const search=node("input");search.type="search";search.placeholder="Find an item or ID";search.setAttribute("aria-label","Search T01 learning items");
      const results=node("div",undefined,"pilot-search-results");
      search.oninput=()=>{
        results.replaceChildren();if(!search.value.trim())return;
        const matches=allLeaves.filter(l=>(l.id+" "+l.title+" "+(maps.get(l.id)?.summary||"")).toLowerCase().includes(search.value.trim().toLowerCase()));
        for(const l of matches)results.append(button(l.title+" · "+l.id,()=>{selectedLeaf=l.id;selectedStage=l.id.split(".").slice(0,2).join(".");render();body.focus();}));
        if(!matches.length)results.append(node("p","No matching learning items."));
      };
      body.append(search,results);
      const stageSelect=node("select");stageSelect.setAttribute("aria-label","Select stage");
      for(const s of content.stages){const o=node("option",s.title);o.value=s.id;stageSelect.append(o);}
      stageSelect.value=selectedStage;
      stageSelect.onchange=()=>{selectedStage=stageSelect.value;selectedLeaf=content.stages.find(s=>s.id===selectedStage).children[0].id;render();};
      const stage=content.stages.find(s=>s.id===selectedStage);
      const leafSelect=node("select");leafSelect.setAttribute("aria-label","Select learning item");
      for(const l of stage.children){const o=node("option",l.title);o.value=l.id;leafSelect.append(o);}
      leafSelect.value=selectedLeaf;leafSelect.onchange=()=>{selectedLeaf=leafSelect.value;render();};
      const selectors=node("div",undefined,"pilot-actions");selectors.append(stageSelect,leafSelect);body.append(selectors);
      const l=allLeaves.find(l=>l.id===selectedLeaf),m=maps.get(l.id);
      title(body,l.title,l.id);
      if(m){
        body.append(node("p",m.summary,"pilot-copy pilot-lead"));
        const recall=node("details");recall.append(node("summary","Recall prompt"),node("p",m.recall_prompt));body.append(recall);
      }else unavailable();
      const plan=content.planning[l.id];
      const tracking=node("label","Study status ");
      const select=node("select");select.setAttribute("aria-label",l.id+" completion status");
      for(const [value,text] of [["not-started","Not started"],["in-progress","In progress"],["completed","Completed"]]){
        const o=node("option",text);o.value=value;select.append(o);
      }
      select.value=bridge.get().completion?.[l.id] || "not-started";select.disabled=!bridge.ready();
      select.onchange=()=>{try{bridge.completion(l.id,select.value);}catch(e){status.textContent=e.message;}};
      tracking.append(select);body.append(tracking);
      const planning=node("details");planning.append(node("summary","Study planning"),node("p",`${plan.scope} High priority · ${plan.hours} estimated hour(s) · prerequisites: ${plan.depends}. Hours are estimates, not exam weights.`));body.append(planning);
      const excerpt=content.explanations?.[l.id];
      if(excerpt){
        const deep=node("details",undefined,"pilot-reference");deep.append(node("summary","Full explanation"),node("p",excerpt,"pilot-copy"));
        body.append(deep);
      }
      const q=questions.find(q=>q.leaf_id===l.id && !data().questions[q.id]) || questions.find(q=>q.leaf_id===l.id);
      body.append(button("Practise this item",()=>{mode="Exercises";exercise="Questions";startSession([q],"learning",0);render();}));
    }
    function startSession(items,type,minutes) {
      if(session?.type==="exam" && !session.ended)throw Error("End the active exam session before starting another question selection.");
      session={items,type,index:0,answers:{},firstIds:new Set(items.filter(q=>!data().questions[q.id]).map(q=>q.id)),ended:false,start:Date.now(),deadline:minutes?Date.now()+minutes*60000:null};
    }
    function feedback(q,o,parent) {
      const h=node("h4",(o.correct?"Correct":"Revisit")+" · best answer "+q.correct);h.append(" ",badge(q.id));parent.append(h);
      parent.append(node("p",q.rationale,"pilot-copy"));
      for(const [letter,why] of Object.entries(q.distractors))parent.append(node("p",letter+" — "+why,"pilot-copy"));
      links(parent,q.leaf_id);
      if(!o.correct) {
        parent.append(node("p","Revisit the linked item. Explain your mistake, then try an unseen question."));
        parent.append(button("Create personal error note",()=>{
          edit(d=>{
            if(d.errors.length>=100)throw Error("Notebook full (100). Export, then delete an entry before adding.");
            d.errors.push({id:"E-"+Date.now()+"-"+Math.random().toString(16).slice(2,10),question_id:q.id,leaf_id:q.leaf_id,reasoning:"",principle:"",at:new Date().toISOString()});
          });mode="Review";render();
        }));
      }
    }
    function renderQuestions() {
      const type=mode==="Exam"?"exam":"learning";
      if(session && session.type!==type)session=null;
      body.append(node("p",content.questions.count+" practice questions · "+(type==="exam"?"Answers stay hidden until you finish. T01-only practice, not a validated PEBC simulation.":"Choose an answer, then see the explanation.")));
      if(!session){
        const minutes=node("input");minutes.type="number";minutes.min=0;minutes.max=270;minutes.value=0;minutes.setAttribute("aria-label","Session minutes; zero means untimed");
        const label=node("label","Practice minutes (0 = untimed) ");label.append(minutes);
        const choose=node("select");choose.setAttribute("aria-label","Question selection");
        for(const v of ["All reviewed","Unseen only",...allLeaves.map(l=>l.id)]){const o=node("option",allLeaves.find(l=>l.id===v)?.title || v);o.value=v;choose.append(o);}
        const sets=content.questions.sets || [];
        for(const set of sets.filter(s=>s.mode==="both" || s.mode===type)){
          const o=node("option",`${set.title} (${set.question_ids.length} questions)`);o.value="set:"+set.id;choose.append(o);
        }
        if(type==="exam")body.append(label);
        body.append(choose,button(type==="exam"?"Start exam":"Start questions",()=>{
          const mins=Number(minutes.value);if(!Number.isInteger(mins)||mins<0||mins>270)throw Error("Use 0–270 whole minutes.");
          const chosenSet=sets.find(s=>"set:"+s.id===choose.value);
          const qs=questions.filter(q=>chosenSet?chosenSet.question_ids.includes(q.id):choose.value==="All reviewed" || (choose.value==="Unseen only"?!data().questions[q.id]:q.leaf_id===choose.value));
          if(!qs.length)throw Error("No questions in this selection; all items may already be seen.");
          startSession(qs,type,type==="exam"?mins:0);render();
        }));
        return;
      }
      if(session.ended){
        const answered=Object.entries(session.answers);
        body.append(node("p",`${answered.filter(([,o])=>o.correct).length}/${answered.length} correct in this session; ${session.items.length-answered.length} unanswered. ${Math.round((Date.now()-session.start)/60000)} elapsed minutes. Accuracy does not certify mastery.`));
        const first=answered.filter(([id])=>session.firstIds.has(id)),repeat=answered.filter(([id])=>!session.firstIds.has(id));
        body.append(node("p",`This session: first observations ${first.filter(([,o])=>o.correct).length}/${first.length}; repeat observations ${repeat.filter(([,o])=>o.correct).length}/${repeat.length}.`));
        const gaps=new Map();
        for(const [id,o] of answered){const leafId=questions.find(q=>q.id===id).leaf_id;const counts=gaps.get(leafId)||{n:0,wrong:0};counts.n++;counts.wrong+=Number(!o.correct);gaps.set(leafId,counts);}
        const gapBox=node("details");gapBox.append(node("summary","Review by formal learning gap (primary mappings only)"));
        for(const [leafId,counts] of gaps){const p=node("p",`${counts.wrong} incorrect of ${counts.n} observations — `);links(p,leafId);gapBox.append(p);}body.append(gapBox);
        for(const [id,o] of answered){const d=node("details");d.append(node("summary",id+" — "+(o.correct?"correct":"revisit")+" — confidence "+(o.confidence||"not supplied")));feedback(questions.find(q=>q.id===id),o,d);body.append(d);}
        body.append(button("New session",()=>{session=null;render();}));return;
      }
      const q=session.items[session.index],answer=session.answers[q.id];
      const progress=node("p","Question "+(session.index+1)+" of "+session.items.length+" · "+(data().questions[q.id]?"previously seen":"first observation"));progress.append(" ",badge(q.id));body.append(progress);
      const timer=node("p");timer.id="pilot-timer";body.append(timer);
      const form=node("fieldset");form.disabled=!bridge.ready()||!!answer;form.append(node("legend",q.stem));
      for(const [id,t] of Object.entries(q.options)){
        const label=node("label",undefined,"pilot-option"),radio=node("input");radio.type="radio";radio.name="t01-answer";radio.value=id;label.append(radio," "+id+". "+t);form.append(label);
      }
      const conf=node("select");conf.setAttribute("aria-label","Optional confidence");
      for(const c of ["","guessing","unsure","confident"]){const o=node("option",c||"Confidence (optional)");o.value=c;conf.append(o);}form.append(conf);
      form.append(button("Submit answer",()=>{
        if(session.deadline && Date.now()>=session.deadline){session.ended=true;render();throw Error("Practice time ended; unsubmitted answer not recorded.");}
        const selected=form.querySelector("input:checked");if(!selected)throw Error("Choose an answer before reveal.");
        let o;edit(d=>{o=attempt(d,q,selected.value,conf.value||null,content.questions.revision);});session.answers[q.id]=o;render();
      }));body.append(form);
      if(answer && session.type==="learning")feedback(q,answer,body);
      if(answer && session.type==="exam")body.append(node("p","Answer recorded; explanation hidden until session ends."));
      const actions=node("div",undefined,"pilot-actions");
      actions.append(button("Previous",()=>{session.index=Math.max(0,session.index-1);render();}),button("Next / skip",()=>{session.index=Math.min(session.items.length-1,session.index+1);render();}),button("Finish and review",()=>{session.ended=true;render();}));
      body.append(actions);
    }
    function renderCards() {
      body.append(node("h3","Recall cards"));
      const schedule=node("details");schedule.append(node("summary","How ratings schedule review"),node("p","Again: 10 minutes · Hard: 1 day · Good: 3 days · Easy: 7 days. Unseen or changed cards are due now. Self-ratings do not certify mastery or change completion."));body.append(schedule);
      if(!tools){unavailable();return;}
      const due=tools.cards.filter(c=>!data().cards[c.id] || data().cards[c.id].revision!==content.tools_revision || Date.parse(data().cards[c.id].due)<=Date.now());
      body.append(node("p",due.length+" due/unseen of "+tools.cards.length));
      const select=node("select");select.setAttribute("aria-label","Select recall card");
      for(const c of tools.cards){const o=node("option",c.id+" — "+c.leaf_id);o.value=c.id;select.append(o);}
      if(!activeCard)activeCard=(due[0]||tools.cards[0]).id;
      select.value=activeCard;select.onchange=()=>{activeCard=select.value;cardShown=false;render();};body.append(select);
      const c=tools.cards.find(c=>c.id===activeCard);
      body.append(node("p",c.front,"pilot-copy pilot-lead"),badge(c.id));links(body,c.leaf_id);
      if(!cardShown)body.append(button("Recall, then reveal",()=>{cardShown=true;render();}));
      else {
        body.append(node("p",c.back,"pilot-copy"));
        for(const r of ["Again","Hard","Good","Easy"])body.append(button(r,()=>{
          edit(d=>rate(d,c.id,r,content.tools_revision));activeCard=null;cardShown=false;render();
        }));
      }
      if(data().cards[c.id])body.append(node("p","Next due: "+new Date(data().cards[c.id].due).toLocaleString()+"; reviews "+data().cards[c.id].reviews));
    }
    function renderCase() {
      body.append(node("h3","Branching case"));
      if(!tools){unavailable();return;}
      const c=tools.case;if(!caseNode)caseNode=c.start;
      const n=c.nodes.find(n=>n.id===caseNode);
      body.append(node("h4",c.title),node("p","A simplified reasoning exercise, not a prediction of a real patient's outcome."));
      if(caseFeedback){
        body.append(node("p",caseFeedback.feedback,"pilot-copy"));
        body.append(button("Continue",()=>{caseNode=caseFeedback.next;caseFeedback=null;render();}));return;
      }
      title(body,n.title,n.id);body.append(node("p",n.prompt,"pilot-copy"));
      for(const choice of n.choices)body.append(button(choice.id+". "+choice.text,()=>{
        if(caseSteps>=100)throw Error("Session branch limit reached; restart the case.");
        edit(d=>{d.case.push({node:n.id,choice:choice.id,at:new Date().toISOString(),revision:content.tools_revision});d.case=d.case.slice(-100);});
        caseSteps++;caseFeedback=choice;render();
      }));
      if(!n.choices.length)body.append(node("p","End of reviewed branch. No completion or mastery inferred."));
      body.append(button("Restart case",()=>{caseNode=c.start;caseFeedback=null;caseSteps=0;render();}));
    }
    function renderReview() {
      if(session?.type==="exam" && !session.ended){
        body.append(node("p","Exam performance, explanations and error-notebook review are hidden until this session ends."));
        body.append(button("Finish and review",()=>{session.ended=true;mode="Exam";render();}));
        return;
      }
      const d=data(),m=metrics(d);
      body.append(node("h3","Study now"));
      body.append(node("p",`First answers: ${m.firstCorrect}/${m.firstN} correct · repeats: ${m.repeatCorrect}/${m.repeatN}. Small samples and repeat accuracy do not certify mastery.`));
      const rule=node("details");rule.append(node("summary","Why these suggestions?"),node("p","Stable order: due/unseen or changed card, unseen question, latest retained mistake, then explanation/case. Suggestions are optional and never change your plan. First answers persist by stable ID even after content changes; repeats are seen-item performance, not fresh transfer. Completion and logged hours stay separate."));body.append(rule);
      const due=tools?.cards.find(c=>!d.cards[c.id] || d.cards[c.id].revision!==content.tools_revision || Date.parse(d.cards[c.id].due)<=Date.now());
      if(due)body.append(button("Review a due card",()=>{mode="Exercises";exercise="Cards";activeCard=due.id;cardShown=false;render();}));
      const fresh=questions.find(q=>!d.questions[q.id]);
      if(fresh)body.append(button("Try an unseen question",()=>{mode="Exercises";exercise="Questions";startSession([fresh],"learning",0);render();}));
      const misses=d.recent.filter(o=>!o.correct),last=misses.at(-1);
      if(last){const q=questions.find(q=>q.id===last.id);body.append(node("p",`Evidence: ${misses.length} incorrect observations among ${d.recent.length} retained recent attempts; latest ${last.id}, confidence ${last.confidence||"not supplied"}.`));if(q)links(body,q.leaf_id);else body.append(node("p","This recorded item is not in the currently reviewed cohort; history retained."));}
      else body.append(node("p","No mistakes in retained recent history; absence of evidence is not mastery."));
      body.append(button("Revisit an explanation",()=>{mode="Detailed Study";render();}),button("Try the case",()=>{mode="Exercises";exercise="Case";render();}));
      body.append(node("h3","Personal error notebook (separate from Planner feedback)"));
      const limits=node("details");limits.append(node("summary","Notebook & history limits"),node("p","Create entries from question feedback. Up to 100 entries, 1000 characters per field; 200 recent attempts and 100 case choices retained. First answers, repeat totals and schedules persist until reset. JSON export includes all records. Whole progress limit: 256 KiB; export and shorten notes if full."));body.append(limits);
      for(const e of d.errors){
        const box=node("details");box.append(node("summary",e.question_id+" — "+e.leaf_id));links(box,e.leaf_id);
        for(const [key,title] of [["reasoning","My reasoning / misunderstood concept"],["principle","Corrected principle in my own words"]]){
          const label=node("label",title),input=node("textarea");input.value=e[key];input.maxLength=1000;input.disabled=!bridge.ready();
          input.oninput=()=>{try{edit(d=>{d.errors.find(x=>x.id===e.id)[key]=input.value;});}catch(error){status.textContent=error.message;}};label.append(input);box.append(label);
        }
        box.append(button("Delete entry",()=>{if(confirm("Delete this personal error entry?")){edit(d=>{d.errors=d.errors.filter(x=>x.id!==e.id);});render();}}));
        body.append(box);
      }
      const details=node("details");details.append(node("summary","Recent attempts, confidence and revision"));
      for(const a of [...d.recent].reverse())details.append(node("p",`${a.id}: ${a.answer}, ${a.correct?"correct":"incorrect"}, ${a.confidence||"no confidence"}, ${a.at}; revision ${a.revision.slice(0,12)}`));
      body.append(details);
      const firsts=node("details");firsts.append(node("summary","Per-item first versus repeat observations"));
      for(const [id,item] of Object.entries(d.questions)){
        firsts.append(node("p",`${id}: first ${item.first.correct?"correct":"incorrect"} (${item.first.answer}), confidence ${item.first.confidence||"not supplied"}, ${item.first.at}, revision ${item.first.revision.slice(0,12)}; repeats ${item.repeat_correct}/${item.repeats} correct. First denominator = 1; repeat denominator = ${item.repeats}.`));
      }body.append(firsts);
    }
    function render() {
      const priorLabel=host.contains(document.activeElement)?document.activeElement.getAttribute("aria-label"):null;
      body.replaceChildren();nav.replaceChildren();
      body.dataset.mode=mode;
      status.textContent=bridge.ready()?"": "Progress not loaded · recording disabled. Reconnect below.";
      for(const name of ["Starter","Detailed Study","Exercises","Exam","Review"]){
        const b=button(name,()=>{mode=name;if(!matchMedia("(min-width: 761px)").matches)menu.open=false;render();body.focus();});
        b.setAttribute("aria-pressed",String(mode===name));if(mode===name)b.setAttribute("aria-current","page");nav.append(b);
      }
      body.append(node("h2",mode),status);
      if(!bridge.ready()) return; // Do not show stale personal review/session data.
      if(content.safety_qualifications?.length){
        const safety=node("aside",undefined,"pilot-warning");
        for(const warning of content.safety_qualifications)safety.append(node("p",warning));
        body.append(safety);
      }
      if(session?.type==="exam" && !session.ended && mode!=="Exam"){
        body.append(node("p","Finish the active exam before opening hints or review."));
        body.append(button("Return to exam",()=>{mode="Exam";render();}),button("Finish and review",()=>{session.ended=true;mode="Exam";render();}));return;
      }
      if(mode==="Starter"){
        renderMap();
        renderGraphics();
        const facts=node("details");facts.append(node("summary","Blueprint & roadmap"),node("p","Clinical Care: official approximate domain weight 50%. High priority; T01 planning estimate 15 h, not a topic weight. No prerequisites. Supports T02–T10 and T18. W1 gathering/assessment; W2 planning/implementation; W3 monitoring/revision; W8 and W11–12 full-cycle review."));body.append(facts);
      }
      if(mode==="Detailed Study"){
        renderStudy();
      }
      if(mode==="Exercises"){
        const choices=node("div",undefined,"pilot-actions");choices.setAttribute("aria-label","Exercise type");
        for(const name of ["Cards","Case","Questions"]){const b=button(name,()=>{exercise=name;render();});b.setAttribute("aria-pressed",String(exercise===name));choices.append(b);}body.append(choices);
        if(exercise==="Cards")renderCards();
        if(exercise==="Case")renderCase();
        if(exercise==="Questions")renderQuestions();
      }
      if(mode==="Exam")renderQuestions();
      if(mode==="Review")renderReview();
      if(priorLabel)for(const control of body.querySelectorAll("[aria-label]"))if(control.getAttribute("aria-label")===priorLabel){control.focus();break;}
    }
    // No autosave fallback: all edits use the shared revision-protected progress transaction.
    let student=bridge.profile?.();
    bridge.subscribe(()=>{
      if(bridge.profile?.()!==student){
        student=bridge.profile?.();session=null;activeCard=null;cardShown=false;
        caseNode=null;caseFeedback=null;caseSteps=0;mode="Starter";
      }
      render();
    });
    const timer=setInterval(()=>{
      if(!host.isConnected){clearInterval(timer);return;}
      if(!session||session.ended)return;
      const label=document.getElementById("pilot-timer");
      if(label)label.textContent=session.deadline?"Remaining practice time: "+Math.max(0,Math.ceil((session.deadline-Date.now())/1000))+" seconds":"Untimed; elapsed "+Math.floor((Date.now()-session.start)/1000)+" seconds";
      if(session.deadline && Date.now()>=session.deadline){session.ended=true;render();}
    },1000);
    render();
  };
})(typeof window !== "undefined" ? window : globalThis);
