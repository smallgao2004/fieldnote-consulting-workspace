(() => {
  const root = document.querySelector("#app");
  const s = {page:"projects",section:"summary",projects:[],project:null,data:null,assessment:null,nodes:[],comments:[],versions:[],role:null,activeNode:"input",strategies:[],strategy:null,text_overrides:[],historyVersion:null,selected:null,hits:[]};
  const state = s;
  let pendingFiles=[];
  let pendingSourceLinks=[];
  let resultTab="images";
  let displayTab="images";
  let displayCollapsed=localStorage.getItem("fieldnote-display-nav")==="closed";
  let pagesCollapsed=localStorage.getItem("fieldnote-page-nav")==="closed";
  let qaOpen=false;
  let qaChats=[];
  let qaChatId=null;
  const qaDrafts=new Map();
  let qaCreating=false;
  let qaError="";
  let qaModel=null;
  let qaRequest=0;
  let qaInboxContext="";
  const qaPending=new Set();
  let workTool="research";
  let managerTab="images";
  let openRequestId=null;
  let committeeTab="images";
  let committeeDetailsOpen=false;
  let committeeFullscreen=false;
  let imageIndex=0;
  let salesUpdate=Promise.resolve();
  let salesNeedsRefresh=false;
  let openCommentId=null;
  let committeeUnits=null;
  let committeeRequest=0;
  let railCollapsed=localStorage.getItem("fieldnote-rail")==="collapsed"||(!localStorage.getItem("fieldnote-rail")&&innerWidth<=650);
  const expandedOverviewProjects=new Set();
  let archiveExpanded=false;
  const railMin=190;
  const railMax=()=>Math.max(railMin,Math.min(520,Math.floor(innerWidth*.45)));
  const railDefault=()=>innerWidth<=1000?190:innerWidth<=1200?215:242;
  let railWidth=Number(localStorage.getItem("fieldnote-rail-width"))||0;
  function syncRailWidth(){
    const px=Math.min(railMax(),Math.max(railMin,railWidth||railDefault()));
    document.documentElement.style.setProperty("--fn-rail-width",px+"px");
    const handle=root.querySelector(".rail-resize");
    handle?.setAttribute("aria-valuenow",px);
    handle?.setAttribute("aria-valuemax",railMax());
    return px;
  }
  function resizeRail(width,commit=true){
    railWidth=width===0?0:Math.min(railMax(),Math.max(railMin,Math.round(width)));
    syncRailWidth();
    if(commit)localStorage.setItem("fieldnote-rail-width",String(railWidth));
  }
  syncRailWidth();
  window.addEventListener("resize",syncRailWidth);
  root.addEventListener("pointerdown",e=>{
    const handle=e.target.closest(".rail-resize");
    if(!handle||e.button!==0||railCollapsed)return;
    e.preventDefault();
    const startX=e.clientX,width=syncRailWidth();
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing-rail");
    handle.onpointermove=ev=>resizeRail(Math.max(railMin,width+ev.clientX-startX),false);
    handle.onlostpointercapture=()=>{
      document.body.classList.remove("resizing-rail");
      handle.onpointermove=null;
      resizeRail(railWidth);
    };
  });
  root.addEventListener("dblclick",e=>{if(e.target.closest(".rail-resize"))resizeRail(0);});
  root.addEventListener("keydown",e=>{
    if(!e.target.matches(".rail-resize"))return;
    const width=syncRailWidth();
    const values={ArrowLeft:width-12,ArrowRight:width+12,Home:railMin,End:railMax(),Enter:0};
    if(Object.hasOwn(values,e.key)){e.preventDefault();resizeRail(values[e.key]);}
  });
  let demoProjects=null;
  let openingDemo=false;
  const slideNodes=[["recommendation","sales","net","breakeven"],["market_change","market-card-0","market-card-1","market-card-2","scope"],["sales","net","breakeven","investment","contribution"],["scope","verification","recommendation"]];
  const roles = {
    consultant:["咨询顾问","收集并处理各方意见，维护分析，决定是否修改并保存新版本。"],
    manager:["项目经理","重点审阅证据来源、统计口径、组织方法与推导链路。"],
    committee:["委员会","重点查看立项建议、成立条件、不同销量输入的结果和待决问题。"]
  };
  const esc = value => String(value == null ? "" : value).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const escapeHtml = esc;
  function visibleProjectTitle(){
    return s.project?.demo_archive?s.project.title.replace("三方确认归档示例","三方确认案例"):s.project?.title||"";
  }
  const fmt = value => new Intl.NumberFormat("zh-CN").format(value);
  const cash = value => (value>0?"+":value<0?"−":"")+new Intl.NumberFormat("zh-CN",{maximumFractionDigits:4}).format(Math.abs(value)/10000)+" 万元";
  function netContribution(units,contributionPerUnit,oneTimeCost,assessment=null) {
    const values=assessment?.scenario_values;
    return values&&Object.hasOwn(values,units)?values[units]:units*contributionPerUnit-oneTimeCost;
  }
  function buildThirdSlideFigures(assessment,data) {
    const contribution=assessment.contribution_per_unit_yuan;
    const cost=assessment.one_time_cost_yuan;
    const current=assessment.sales_units;
    const assumptions=(data&&data.assumptions)||{};
    const candidates=[];
    if(Number.isFinite(assumptions.expected_incremental_units)) candidates.push(assumptions.expected_incremental_units);
    if(Number.isFinite(assumptions.downside_incremental_units)) candidates.push(assumptions.downside_incremental_units);
    const seen=new Set();
    const figures=[];
    for(const units of candidates){
      if(units===current||seen.has(units)) continue;
      seen.add(units);
      figures.push([units,netContribution(units,contribution,cost,assessment)]);
    }
    figures.push([current,netContribution(current,contribution,cost,assessment)]);
    return figures;
  }
  function resolveSalesPreset(preset,assessment,data) {
    const assumptions=(data&&data.assumptions)||{};
    if(preset==="expected") return assumptions.expected_incremental_units;
    if(preset==="breakeven") return assessment&&assessment.break_even_units;
    if(preset==="downside") return assumptions.downside_incremental_units;
    return undefined;
  }
  async function api(url,method="GET",body=null) {
    if(body&&s.project)body={project_id:s.project.id,role:s.role||"consultant",...body};
    const response=await fetch(url,{method,headers:body?{"Content-Type":"application/json"}:{},body:body?JSON.stringify(body):undefined});
    const payload=await response.json();
    if(!response.ok) throw Error(payload.error||"操作失败");
    return payload;
  }
  function toast(message,bad=false) {
    document.querySelector(".toast")?.remove();
    const node=document.createElement("div");
    node.className=bad?"toast error":"toast";
    node.textContent=message;
    document.body.append(node);
    setTimeout(()=>node.remove(),2800);
  }
  function progressMarkup() {
    const progress=s.progress||{};
    const stage=progress.stage||"draft";
    const current={draft:0,pending:1,returned:1,approved:2,confirmed:3,exported:3,delivery:3,completed:4}[stage]??0;
    const deliveryLabel={confirmed:"待生成交付",exported:"待发送交付",delivery:"交付确认中",completed:"交付已确认"}[stage];
    const steps=["顾问准备",stage==="returned"?"退回修改":"经理审阅","委员会确认",deliveryLabel||"最终交付","项目结束"];
    return '<div class="project-progress" role="group" aria-label="项目进度">'+steps.map((label,i)=>
      '<span role="button" tabindex="0" data-workspace-view="'+(s.role!=="consultant"?(i===3&&s.final_report?"files":"overview"):i===current?nextAction()[0]:["desk","report","chat","files","overview"][i])+'" class="'+(i===current?"progress-current":i<current?"progress-done":"")+'" '+(i===current?'aria-current="step"':'')+'>'+label+'</span>').join("")+
      (progress.approved_at&&["pending","returned"].includes(stage)?'<small>已有批准稿</small>':'')+'</div>';
  }

  function renderProgress() {
    const slot=root.querySelector("[data-project-progress]");
    if(slot) slot.innerHTML=progressMarkup();
  }

  async function refreshProgress() {
    const id=s.project?.id,role=s.role;
    if(!id) return;
    const result=await api("/api/progress?project="+encodeURIComponent(id));
    if(s.project?.id!==id||s.role!==role) return;
    if(role==="consultant"&&!result.final_report&&!s.historyVersion&&(result.review_id!== (s.manager_review?.id||null)||result.progress.stage!==(s.manager_review?.status||"draft"))){
      const fresh=await api("/api/project?id="+encodeURIComponent(id)+"&role=consultant");
      if(s.project?.id!==id||s.role!==role)return;
      for(const k of ["manager_review","approved_report","comments","projects"])s[k]=fresh[k];
      if(!qaOpen&&!root.querySelector("textarea:focus,input:focus"))render();
    }
    if((role==="manager"||role==="committee")&&!s.final_report&&!result.final_report){
      const latest=role==="manager"?result.review_id:result.approval_id;
      const seen=role==="manager"?s.manager_review?.id:s.approved_report?.id;
      if((latest||null)!==(seen||null)||role==="manager"&&result.progress.stage!==(s.manager_review?.status||"draft")){
        const response=await api("/api/role","POST",{project_id:id,role});
        if(s.role!==role||s.project?.id!==id)return;
        Object.assign(s,response);
        if(!qaOpen)render();
      }
    }
    const before=s.final_report, after=result.final_report;
    if(before&&(!after||before.id===after.id&&(
      before.exported_at&&!after.exported_at||before.sent_at&&!after.sent_at||
      Object.keys(before.receipts||{}).some(role=>!after.receipts?.[role])))) return;
    applyProgress(result);
    if(pendingFinalRender){
      const input=root.querySelector("#committee-sales-units,#live-sales-units");
      if(s.final_report&&input) input.disabled=true;
      root.querySelectorAll('[data-action="committee-confirm"],#work-assumptions button,#manager-review button').forEach(button=>button.disabled=true);
      if(!root.querySelector("textarea:focus,input:focus")&&!document.querySelector(".scrim")) render();
    }
    renderProgress();
    renderInboxBadge();
    updateRailStatus();
  }

  let pendingFinalRender=false;
  function applyProgress(result) {
    const previous=s.final_report;
    Object.assign(s,result);
    updateRailStatus();
    const final=s.final_report;
    if(final&&previous?.id!==final.id){
      s.historyVersion=null;
      s.committee_report=null;
      committeeRequest++;
      if(s.role==="consultant") toast("委员会已确认成果。请在项目待办查看通知。");
    }
    if(final?.sent_at&&!previous?.sent_at&&needsFinalReceipt()) toast("收到顾问的最终交付，请查看后确认。");
    if(final?.completed_at&&!previous?.completed_at) toast("双方已确认最终交付，项目已结束。");
    if(previous?.id!==final?.id||previous?.exported_at!==final?.exported_at||previous?.sent_at!==final?.sent_at||
        previous?.completed_at!==final?.completed_at||Object.keys(previous?.receipts||{}).length!==Object.keys(final?.receipts||{}).length) pendingFinalRender=true;
  }

  function needsFinalReceipt() {
    return ["manager","committee"].includes(s.role)&&!!s.final_report?.sent_at&&!s.final_report.receipts?.[s.role];
  }

  function finalNoticeKey() {
    return "fieldnote-final-read:"+s.project?.id+":"+s.final_report?.id;
  }

  function hasFinalNotice() {
    return s.role==="consultant"&&!!s.final_report&&!s.final_report.completed_at&&!localStorage.getItem(finalNoticeKey());
  }

  function panel(title,note,body,actions="") {
    return '<section class="panel"><header class="panel-head"><div><h2>'+title+'</h2><p>'+note+'</p></div>'+actions+'</header><div class="panel-body">'+body+'</div></section>';
  }
  // Consultant desk, role navigation and project-specific filing.
  let desk, saved=Promise.resolve(), msgOpen=true, composeOpen=false;
  function resetDesk(){
    desk={pid:s.project.id,mode:"ask",draft:"",preview:null,grouped:!!Object.keys(s.workbench?.groups||{}).length,
      folders:new Map(),drawing:false,busy:false,link:null,board:false,undo:[],review:false,previewHistory:[]};
  }
  function reviewReady(){return s.role==="consultant"||!!(s.final_report||(s.role==="committee"?s.approved_report:s.manager_review));}
  function unreadTotal(){
    return qaInboxContext===s.project?.id+":"+s.role?qaChats.reduce((n,c)=>n+c.messages.filter((_,i)=>questionUnread(c,i)).length,0):0;
  }
  function unreadAll(){return unreadBadge(unreadTotal());}
  const chatBadge=()=>'<span data-team-count>'+unreadAll()+'</span>';
  const destinations={journey:["项目全过程","clock"],desk:["工作区","agent"],report:["展示区","report"],overview:["项目待办","home"],data:["资料与核验","data"],code:["分析与计算","logic"],graph:["资料关系图","graph"],files:["文件与交付","files"],history:["版本记录","clock"],strategy:["资料整理方式","files"],dependencies:["原始推导与检索","graph"],sources:["原始资料","data"],reasoning:["推导过程","logic"],edit:["修订报告","report"],tools:["研究与导出工具","files"],chat:["项目沟通","chat"]};
  function route(key,label="",cls="text-button"){
    return '<button type="button" class="'+cls+'" data-workspace-view="'+key+'">'+esc(label||destinations[key][0])+'</button>';
  }
  const workOrder=["sources","strategy","data","code","reasoning","graph","dependencies","tools","history","files"];
  const manualRail=new Map();
  function groupOpen(key,initial){
    if(["materials","journey"].includes(key))return manualRail.get(s.project?.id+":"+key)===true;
    return localStorage.getItem("fn-group-"+key)==="open"||initial&&localStorage.getItem("fn-group-"+key)!=="closed";
  }
  function group(key,title,body,initial=true){
    return '<details class="nav-group '+(key==="more"?"rail-more":"")+'" data-fold="'+key+'" '+(groupOpen(key,initial)?"open":"")+'><summary>'+title+'<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg></summary>'+body+'</details>';
  }
  function displayNavigation(current=activeWorkspaceView()){
    if(!reviewReady())return "";
    const basic=["report","reasoning","graph","sources"];
    const keys=basic.concat(s.role==="consultant"?workOrder.filter(x=>!basic.includes(x)):["history","files"]);
    const names={report:"报告图片",graph:"资料关系图",strategy:"整理方式",dependencies:"推导检索",tools:"研究与导出"};
    return '<nav class="show-tabs" aria-label="项目展示">'+keys.map(k=>'<button type="button" data-workspace-view="'+k+'" '+(current===k?'aria-current="page"':'')+'>'+esc(names[k]||destinations[k][0])+'</button>').join("")+'</nav>';
  }
  function reportDownloads(){
    if(s.final_report?.files?.length){
      return '<div class="report-downloads">'+s.final_report.files.map(n=>'<a class="generated-file" href="/api/final-file?'+esc(new URLSearchParams({project:s.project.id,name:n}))+'"><strong>'+esc(s.final_report.replacements?.[n]?.name||n)+'</strong><small>最终交付 · 打开或下载 ↗</small></a>').join("")+'</div>';
    }
    if(s.role==="consultant")return generatedDeliverables(false);
    const m=s.role==="manager",r=m?s.manager_review:s.approved_report;
    return r?reviewLinks(r,m?"submitted":"approved"):"";
  }
  function projectNav(view,role){
    const item=(k,label)=>projectNavButton((label||destinations[k][0])+(k==="chat"?chatBadge():k==="overview"?'<span data-todo-badge>'+todoBadge()+'</span>':""),destinations[k][1],k,view===k);
    const title='<div class="rail-project-label">'+esc(visibleProjectTitle())+'</div>';
    const active=s.page==="desk"&&!qaOpen;
    if(role!=="consultant"){
      const section=role==="manager"?"审阅与批准":"决策与确认";
      return title+'<nav class="project-destinations"><div class="review-parent">'+item("overview",section)+
        '<button data-desk="expand" aria-label="'+(desk.review?"收起":"展开")+section+'" aria-expanded="'+desk.review+'"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7"><path d="m5 8 5 5 5-5"/></svg></button></div>'+
        (desk.review?'<div class="review-children">'+(reviewReady()?item("report",role==="manager"?"报告与批注":"报告详情")+item("graph","依据与关系")+item("sources")+item("files")+item("history"):'<p>等待'+(role==="manager"?"顾问送审":"经理批准")+'</p>')+'</div>':"")+item("chat")+"</nav>";
    }
    const build=item("desk","顾问工作台")+item("report","展示区")+item("overview")+
      group("more","更多工具",workOrder.map(k=>item(k)).join(""),false);
    const process='<details class="nav-group journey-group" data-fold="journey" '+(groupOpen("journey",false)?"open":"")+'><summary><button type="button" data-workspace-view="journey">项目全过程</button><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg></summary>'+route("journey","全过程记录","rail-process-link")+route("history","版本记录","rail-process-link")+route("files","文件与交付","rail-process-link")+'</details>';
    return '<nav class="project-destinations consultant-groups">'+group("build","项目构建",build)+process+'</nav>'+
      (active?group("materials","项目资料 · "+listFiles().length,fileTree(),false):"");
  }
  function listFiles(){return s.project.source_files||[];}
  function fileTree(){
    const t={dirs:new Map(),files:[]};
    listFiles().forEach((f,i)=>{
      let dir=t;
      const path=desk.grouped?(s.workbench.groups[f.path]||"未分类").split("/"):f.path.split("/").slice(0,-1);
      for(const part of path.filter(Boolean)){
        if(!dir.dirs.has(part))dir.dirs.set(part,{dirs:new Map(),files:[]});
        dir=dir.dirs.get(part);
      }
      dir.files.push(i);
    });
    desk.index=new Map();
    function show(dir,path){
      let html="";
      for(const [name,d] of dir.dirs){
        const key=path+name+"/";
        desk.index.set(key,d);
        html+='<details data-tree="'+esc(key)+'" '+(desk.folders.get(key)===false?"":"open")+'><summary><button type="button" data-folder="'+esc(key)+'">'+railIcon("files")+esc(name)+'</button></summary>'+show(d,key)+'</details>';
      }
      return html+dir.files.map(fileButton).join("");
    }
    return '<section class="file-tree"><div><strong>资料目录</strong><button data-desk="classify">AI 分类</button></div><select aria-label="目录视图" id="file-kind"><option value="raw">原始目录</option><option value="group" '+(desk.grouped?"selected":"")+'>项目分类</option></select><div class="tree-list">'+(show(t,"")||'<small>可从下方对话框补充资料</small>')+'</div></section>';
  }
  function fileButton(i){
    const f=listFiles()[i];
    return '<button class="file-row '+(desk.preview===i?"active":"")+'" title="'+esc(f.path)+'" data-file="'+i+'">'+railIcon("report")+'<span>'+esc(f.name)+'</span></button>';
  }
  function previewHtml(){
    const id=desk.preview;
    if(id===null)return "";
    let html="",title="";
    if(typeof id==="string"){
      const dir=desk.index.get(id);
      if(!dir)return "";
      title=id;
      html=[...dir.dirs.keys()].map(n=>'<button class="file-row" data-folder="'+esc(id+n+"/")+'">'+railIcon("files")+esc(n)+'</button>').join("")+dir.files.map(fileButton).join("");
    }else{
      const f=listFiles()[id];if(!f)return "";
      const url="/api/source?"+new URLSearchParams({project:s.project.id,path:"sources/"+f.path,role:s.role});
      title=f.name;
      html='<p>'+esc(f.path)+'</p><a target="_blank" href="'+esc(url)+'&download=1">下载原件 ↗</a>'+
        '<form id="assign-group"><input aria-label="项目分类" list="group-list" placeholder="分类或子类，用 / 分隔" maxlength="80" value="'+esc(s.workbench.groups[f.path]||"")+'"><datalist id="group-list">'+[...new Set(Object.values(s.workbench.groups))].map(x=>'<option value="'+esc(x)+'"></option>').join("")+'</datalist><button>归类</button></form>'+
        (f.extension===".pdf"?'<iframe title="PDF 预览" src="'+esc(url)+'"></iframe>':'')+'<pre id="source-preview">正在读取…</pre>';
    }
    return '<aside class="desk-preview"><header><button type="button" class="preview-back" data-desk="preview-back">← 返回上一步</button><strong title="'+esc(title)+'">'+esc(title)+'</strong><button data-desk="close" aria-label="关闭预览">×</button></header>'+html+'</aside>';
  }
  function nextAction(){
    if(s.final_report)return ["files",s.final_report.completed_at?"查看已签收的交付文件":s.final_report.sent_at?"查看签收进度":s.final_report.exported_at?"发送最终文件":"生成最终交付文件"];
    if(s.manager_review?.status==="returned")return ["edit","按经理意见修订报告"];
    if(s.manager_review?.status==="pending")return ["chat","跟进经理审阅意见"];
    if(s.manager_review?.status==="approved")return ["chat","跟进委员会确认"];
    if(s.pipeline?.status==="verified")return ["report","查看报告并提交给项目经理"];
    if(s.pipeline?.status==="review_failed")return ["edit","查看复核意见并修订报告"];
    if(s.pipeline?.status==="confirmed")return ["code","核对计算方法并生成报告"];
    return ["data","核对关键数据，再生成报告"];
  }
  function nextPanel(full){
    if(s.final_report?.completed_at)return "";
    const [key,name]=nextAction();
    return '<section class="desk-next"><button type="button" data-workspace-view="'+key+'"><small>下一步</small><strong>'+esc(name)+'　→</strong></button>'+
      (full?'<div>'+["report","data","code","graph","chat","files"].map(k=>route(k,k==="report"?"报告与批注":"")).join("")+'</div>':"")+'</section>';
  }
  function reviewMaterial(key){
    const m=s.role==="manager",r=m?s.manager_review:s.approved_report;
    if(key==="history")return pageHeading("版本记录","仅列出已流转的版本。")+
      [[s.manager_review,"顾问送审稿","submitted_at","submitted"],[s.approved_report,"经理批准稿","approved_at","approved"],[s.final_report,"委员会确认稿","confirmed_at",""]].filter(([v])=>v).map(([v,t,k,stage])=>panel(t,esc(v[k]),stage?reviewLinks(v,stage):route("files"))).join("");
    return pageHeading("文件与交付","查看当前身份收到的文件。")+(s.final_report?finalPanel():"")+(r?reviewLinks(r,m?"submitted":"approved")+reviewFiles(r.results,"result")+reviewFiles(r.process,"process"):"");
  }
  function tourBoardPreview(){
    if(!activeTour()||guide.step<4||guide.step>8||!s.workbench.board.nodes.length)return "";
    const w=s.workbench;
    return '<section class="tour-board-preview"><header><strong>正在搭建的工作白板</strong><button data-desk="board">打开白板 ↗</button></header><div>'+w.board.nodes.map((n,i)=>'<article><small>想法 '+(i+1)+'</small><p>'+esc(n.text)+'</p>'+(w.steps[i]?'<span class="'+(w.steps[i].result?"complete":"")+'">'+(w.steps[i].result?"✓ 已执行":"待执行")+'</span>':"")+'</article>').join("")+'</div></section>';
  }
  function turnMarkup(turns){
    return turns.map(t=>'<div class="desk-turn"><div>'+esc(t.question)+'</div><strong>项目助手</strong><small>'+esc((t.replay?"实测回放 · ":"")+t.at)+'</small><p>'+esc(t.answer)+'</p></div>').join("");
  }
  function journey(){
    const o=s.origin||{},w=s.workbench,r=s.pipeline,m=s.manager_review,a=s.approved_report,f=s.final_report;
    const check=r.check||s.data.review_record;
    const block=(n,title,at,body,links="")=>'<section><i>'+n+'</i><header><h2>'+title+'</h2><time>'+esc(at||"")+'</time></header>'+body+'<div class="walk-links">'+links+'</div></section>';
    const row=(k,t)=>'<div class="walk-row"><small>'+esc(k)+'</small><div>'+esc(t||"未填写")+'</div></div>';
    const detail=(title,html)=>'<details><summary>'+esc(title)+'</summary>'+html+'</details>';
    const summary=x=>x?.assessment?.sales_units!=null?fmt(x.assessment.sales_units)+" 辆 · "+cash(x.assessment.net_contribution_yuan)+" · "+x.assessment.recommendation:x?.data?.report_sections?.[0]?.body||"";
    const chats=qaInboxContext===s.project.id+":"+s.role?qaChats:s.recorded_chats||[];
    const threads=chats.map(c=>detail(c.title+" · "+c.participants.map(k=>roles[k][0]).join("、"),c.messages.map(t=>row(roles[t.role][0]+" "+t.created_at,(t.forwarded_from?"转发 · ":"")+t.text)+(t.answer?row("项目助手",[...new Set(t.answer.blocks)].join("\n")):"")).join(""))).join("");
    const comments=s.comments.map(c=>row(roles[c.role]?.[0]||"批注",(c.selected_text?"「"+c.selected_text+"」 ":"")+c.text)+(c.messages?.length?c.messages.map(t=>row(roles[t.role]?.[0]||"回复",t.text)).join(""):c.reply?row("回复",c.reply):"")).join("");
    return '<article class="journey"><header><div><small>'+esc(f?.completed_at?"已完成 · 项目全过程":"项目全过程")+'</small><h1>'+esc(visibleProjectTitle())+'</h1></div>'+(f?route("files","查看交付文件 ↗","button-secondary"):route("desk","回到工作区"))+'</header>'+
      (f?'<div class="walk-result"><strong>委员会确认</strong><span>'+esc(summary(f))+'</span>'+route("report","查看报告 →")+'</div>':"")+
      block("01","新建项目",o.at,'<p>先写客户要做的决定和判断标准，或直接放入资料。项目名可以自动生成。</p>'+
        row("项目名称",o.title||"自动命名 · "+s.project.title)+row("研究问题",o.question||"从资料识别")+row("补充说明",o.description)+row("原始资料",(o.files||[]).join("、"))+(o.links?.length?row("网页链接",o.links.map(x=>x.url||x).join("、")):""),route("sources","查看原件"))+
      block("02","顾问工作台与白板","",'<p>先分类，核对来源。把问题写成白板想法，连成步骤，再逐项执行，检查方法与结果。</p>'+
        (w.replay_loaded?'<p class="replay-caption">原项目未保存当时的工作台对话。带“实测回放”的记录来自同一批原件的后续模型实测，含重新分类和调整计划的过程。</p>':"")+
        '<div class="walk-map">'+w.steps.map((x,i)=>'<button data-desk="canvas" data-focus-step="'+i+'"><small>步骤 '+(i+1)+'</small>'+esc(x.task)+'</button>').join("")+'</div>'+
        (w.turns.length?detail("工作台完整对话 · "+w.turns.length+" 轮",turnMarkup(w.turns)):"")+
        (w.events?.length?detail("手动操作记录",w.events.map(t=>row(t.at,t.text)).join("")):""),
        '<button data-desk="canvas">打开工作白板 ↗</button><button data-desk="log">进入工作台对话 →</button>')+
      block("03","确认数据、运行计算与复核",r.confirmed_at,
        row("核对清单",r.facts.length+" 项 · "+(r.confirmed_at?"已确认":"详见资料与核验"))+
        (r.code?detail("查看计算逻辑",'<pre>'+esc(r.code)+'</pre>'):"")+
        (check?.note?row(check.model||"复核",check.note+" "+(check.at||"")):row("复核","暂无独立复核记录"))+
        (r.plan?detail("资料分析计划",row("分析建议",r.plan)):"")+
        (r.history?.length?detail("处理记录 · "+r.history.length,r.history.map(t=>row(t.at,t.text)).join("")):"")+
        detail("报告版本 · "+s.versions.length,s.versions.map(v=>row(v.label,v.description)).join("")),route("data")+route("code")+route("history"))+
      block("04","批注与项目沟通","",comments+threads||"<p>建项后即可选择参与者，发送消息或转发讨论。</p>",route("chat","打开项目沟通"))+
      block("05","送审与经理意见",m?.submitted_at,m?row("送审结论",summary(m))+row("经理意见",m.note||"待审阅")+(a?row("经理批准",a.approved_at):""):"<p>独立复核通过后，由顾问提交给项目经理。</p>",route("report","查看报告与批注"))+
      block("06","委员会确认与交付",f?.confirmed_at,f?row("确认结论",summary(f))+row("交付文件",f.files?.join("、")||"待生成")+(f.sent_at?row("发送时间",f.sent_at):"")+Object.entries(f.receipts||{}).map(([k,v])=>row(roles[k]?.[0]+"签收",v)).join(""):"<p>经理批准后，由委员会确认最终版本。</p>",route("files"))+'</article>';
  }

  function pendingNotes(){
    return s.comments.filter(c=>!c.resolved&&!c.confirmed_at&&c.selected_text);
  }
  function deskPage(){
    const w=s.workbench,notes=pendingNotes();
    const mode=(k,title)=>'<option value="'+k+'" '+(desk.mode===k?"selected":"")+'>'+title+'</option>';
    const pending=desk.notes&&notes.length?'<div class="desk-notes">'+notes.map(annotationRow).join("")+'</div>':"";
    const turns=turnMarkup(w.turns);
    const running=s.pipeline?.job?.status==="running";
    const intro=s.final_report&&!turns?journey():'<div class="desk-intro">'+railIcon("agent")+'<h1>这次要解决什么问题？</h1><p>'+esc(s.project.question||s.data.question)+'</p></div>';
    const addingExample=activeTour()&&guide.step===1&&!listFiles().length;
    const attachment=addingExample?'<button type="button" class="desk-attach tour-attach" data-guide-upload title="添加本次体验的 5 份示例原件">＋ 文件</button>':'<label class="desk-attach" title="补充项目资料">＋ 文件<input hidden type="file" multiple id="desk-upload"></label>';
    const attached=activeTour()&&listFiles().length?'<div class="desk-file-event"><small>已添加 '+listFiles().length+' 份原件</small><div>'+listFiles().map((f,i)=>'<button type="button" data-file="'+i+'" title="'+esc(f.path)+'">'+railIcon("files")+esc(f.name)+'</button>').join("")+'</div></div>':"";
    const composer='<form id="desk-form"><textarea maxlength="2000" rows="2" placeholder="'+(desk.mode==="classify"?"描述分类规则，例如按来源和用途分组":desk.mode==="plan"?"写下工作目标和步骤，AI 会结合白板拟定流程":"说说手头的资料、想法或要交给 AI 的工作…")+'">'+esc(desk.draft)+'</textarea><footer>'+attachment+'<select aria-label="工作方式" id="desk-mode">'+mode("ask","项目对话")+mode("plan","梳理流程")+mode("classify","资料分类")+'</select><button type="button" data-desk="board">'+railIcon("graph")+(desk.board?"回到对话":"工作白板")+'</button><button class="go" '+(desk.busy?"disabled":"")+'>'+(desk.busy?"处理中…":"发送 ↑")+'</button></footer></form>';
    root.innerHTML=workspaceRail("project")+'<main class="create-workspace desk-main '+(desk.full&&desk.board?"immersive":"")+'">'+projectHeader()+'<div class="desk-grid"><section class="desk-center"><div class="desk-body">'+(desk.board?"":projectReturnNote())+pending+
      (desk.board?boardHtml():(attached+turns||intro)+tourBoardPreview())+(desk.busy?'<p class="busy-label">项目助手正在处理…</p>':"")+'</div>'+
      (s.project.demo_archive?'<div class="desk-hints"><button data-desk="board">'+(desk.board?"回到对话":"工作白板")+'</button></div>':composer)+'</section>'+previewHtml()+'</div></main>';
    const preview=root.querySelector("#source-preview");
    if(preview)api("/api/workbench","POST",{action:"preview",path:listFiles()[desk.preview].path}).then(r=>preview.textContent=r.text||"暂无可提取文字，请下载原件查看。").catch(e=>preview.textContent=e.message);
    if(desk.busy||s.project.demo_archive)root.querySelectorAll(".whiteboard button:not([data-desk=inspect],[data-desk=fit],[data-desk=plus],[data-desk=minus],[data-desk=full],[data-desk=dismiss],[data-workspace-view],[data-file]),.whiteboard textarea,#assign-group input,#assign-group button,#desk-form textarea,#desk-form select,#desk-upload,#desk-form .go").forEach(el=>el.disabled=true);
    if(desk.board){scaleBoard();paintBoard();}
    else if(turns){const el=root.querySelector(".desk-body");if(!desk.fromStart&&(!w.replay_loaded||!w.turns.at(-1)?.replay))el.scrollTop=el.scrollHeight;desk.fromStart=false;}
    prefill();
    if(s.project.demo_archive)root.querySelectorAll(".desk-notes form,.desk-notes .comment-card button,.file-tree [data-desk=classify]").forEach(n=>n.remove());
  }
  function paintDesk(){if(s.page==="desk"&&!qaOpen&&s.role==="consultant")deskPage();}
  function stepPos(i){
    const row=Math.floor(i/3);
    return {x:32+(row%2?2-i%3:i%3)*284,y:206+row*211};
  }
  function boardHtml(){
    const w=s.workbench,b=w.board,steps=w.steps,read=s.project.demo_archive;
    const tools=id=>read?"":'<button data-edge="'+id+'">'+(desk.link===id?"取消":desk.link?"连到这里":"连线")+'</button>';
    const nodes=b.nodes.map(n=>'<article class="idea" data-idea="'+esc(n.id)+'" style="left:'+n.x+'px;top:'+n.y+'px"><header><span>⠿　分析思路</span>'+tools(esc(n.id))+(read?"":'<button aria-label="删除想法" data-remove="'+esc(n.id)+'">×</button>')+'</header>'+(n.image?'<img src="'+esc(n.image)+'">':'')+'<textarea rows="3" maxlength="1000" placeholder="写下想法或图片说明">'+esc(n.text)+'</textarea></article>').join("");
    const cards=steps.map((t,i)=>{
      const id="task_"+i,p=b.positions?.[id]||stepPos(i);
      return '<article class="idea task-card '+(t.result?"ran":"")+'" data-idea="'+id+'" style="left:'+p.x+'px;top:'+p.y+'px"><header><span>步骤 '+String(i+1).padStart(2,"0")+'　'+(t.derived?"确认稿":t.replay?"实测回放":t.result?"已执行":"待执行")+'</span>'+tools(id)+(read?"":'<button aria-label="删除步骤" data-drop="'+i+'">×</button>')+'</header><textarea maxlength="200" rows="3" data-task="'+i+'">'+esc(t.task)+'</textarea><button class="step-info" data-desk="inspect" data-index="'+i+'">'+esc(t.result||"查看任务详情")+'</button></article>';
    }).join("");
    const next=steps.findIndex(x=>!x.result);
    const btn=(k,t)=>'<button data-desk="'+k+'">'+t+'</button>';
    const step=steps[desk.inspect];
    const detail=step?'<aside class="step-detail"><header><strong>步骤 '+(desk.inspect+1)+'</strong>'+btn("dismiss","← 返回上一步")+'</header><h3>'+esc(step.task)+'</h3>'+
      ["action","method","result"].map((k,j)=>'<b>'+["做了什么","如何得到","阶段结果"][j]+'</b><p>'+esc(step[k]||"待执行")+'</p>').join("")+
      listFiles().map((f,i)=>(step.task+(step.method||"")).includes(f.name)?'<button data-file="'+i+'">'+esc(f.name)+' ↗</button>':"").join("")+
      '<small>'+esc(step.model||"")+' '+esc(step.at||"")+(step.replay?" · 同资料实测，供参考":!step.derived&&step.result&&step.revision!==s.pipeline.revision?" · 数据版本已变化，请核对":"")+'</small>'+
      (step.replay&&desk.inspect===2?'<p>全国零售数据无法直接证明本车型增量。部分月应单列，还需渠道预测与对照车型证据。</p>':"")+'</aside>':"";
    return '<section class="whiteboard"><div class="board-tools"><strong>工作白板</strong>'+
      (read?"":btn("idea","＋ 想法")+btn("addtask","＋ 步骤")+btn("pen",desk.drawing?"结束手写":"手写")+btn("undo","撤销")+btn("plan","AI 梳理流程")+
      (next>=0?btn("step","执行第 "+(next+1)+" 步")+btn("all","依次执行"):""))+
      btn("full",desk.full?"退出全屏":"全屏工作")+'</div>'+
      '<div class="board-viewport"><div class="board-scroll"><div class="board-paper"><canvas width="2000" height="1200"></canvas>'+nodes+cards+
      (!steps.length&&!b.nodes.length&&!b.ink.length?'<div class="board-empty"><strong>'+esc(s.project.question)+'</strong><p>添加想法或步骤，或让 AI 根据 '+listFiles().length+' 份原件梳理流程。</p></div>':"")+
      '</div></div>'+detail+'<div class="zoom-bar">'+btn("minus","−")+btn("fit","适应画布")+btn("plus","＋")+'<small id="scale"></small></div></div>'+
      '<footer><span>'+(read?"只读回放 · 点击步骤结果查看依据":desk.drawing?"在空白处手写，结束后可拖动画布":"拖动标题移动卡片，拖动空白平移 · 点击步骤结果查看依据")+'</span></footer></section>';
  }
  function scaleBoard(fit=false){
    const paper=root.querySelector(".board-paper");if(!paper)return;
    const view=paper.parentElement,nodes=[...paper.querySelectorAll(".idea")];
    if(fit||!desk.zoom){
      let w=860,h=420;
      for(const n of nodes){w=Math.max(w,n.offsetLeft+n.offsetWidth+28);h=Math.max(h,n.offsetTop+n.offsetHeight+44);}
      for(const line of s.workbench.board.ink)for(const [x,y] of line){w=Math.max(w,x+24);h=Math.max(h,y+24);}
      desk.zoom=Math.max(.15,Math.min(1.22,(view.clientWidth-10)/w,(view.clientHeight-8)/h));
      desk.scroll=[0,0];
    }
    paper.style.zoom=desk.zoom;
    view.scrollTo(...(desk.scroll||[0,0]));
    root.querySelector("#scale").textContent=Math.round(desk.zoom*100)+"%";
    view.onscroll=()=>{if(view.isConnected)desk.scroll=[view.scrollLeft,view.scrollTop];};
  }
  function paintBoard(){
    const canvas=root.querySelector(".board-paper canvas");if(!canvas)return;
    const ctx=canvas.getContext("2d"),w=s.workbench,b=w.board;
    const elements=[...canvas.parentElement.querySelectorAll(".idea")];
    let width=2000,height=1200;
    for(const n of elements){width=Math.max(width,n.offsetLeft+320);height=Math.max(height,n.offsetTop+320);}
    for(const l of b.ink)for(const [x,y] of l){width=Math.max(width,x+20);height=Math.max(height,y+20);}
    if(canvas.width<width)canvas.width=width+200;
    if(canvas.height<height)canvas.height=height+200;
    ctx.clearRect(0,0,canvas.width,canvas.height);ctx.strokeStyle="#436961";ctx.lineWidth=2;ctx.lineCap="round";
    b.ink.forEach(line=>{ctx.beginPath();line.forEach(([x,y])=>ctx.lineTo(x,y));ctx.stroke();});
    const connect=(x,y,color,dash=false)=>{
      const a=root.querySelector('[data-idea="'+CSS.escape(x)+'"]'),z=root.querySelector('[data-idea="'+CSS.escape(y)+'"]');
      if(!a||!z)return;
      const center=n=>[n.offsetLeft+n.offsetWidth/2,n.offsetTop+n.offsetHeight/2];
      const [ax,ay]=center(a),[zx,zy]=center(z),dx=zx-ax,dy=zy-ay;
      const k=Math.max(Math.abs(dx)/(z.offsetWidth/2+3),Math.abs(dy)/(z.offsetHeight/2+3));
      if(k<=1)return;
      const tx=zx-dx/k,ty=zy-dy/k,angle=Math.atan2(dy,dx);
      ctx.strokeStyle=color;ctx.setLineDash(dash?[4,5]:[]);
      ctx.beginPath();ctx.moveTo(ax,ay);ctx.lineTo(tx,ty);ctx.stroke();ctx.setLineDash([]);ctx.beginPath();
      for(const t of [-.5,.5]){ctx.moveTo(tx,ty);ctx.lineTo(tx-9*Math.cos(angle+t),ty-9*Math.sin(angle+t));}ctx.stroke();
    };
    w.steps.forEach((t,i)=>{
      if(i)connect("task_"+(i-1),"task_"+i,"#368375");

    });
    for(const [x,y] of b.edges)connect(x,y,"#587bc0",y.startsWith("task_"));
  }

  function checkpoint(){
    const w=s.workbench;
    desk.undo.push(structuredClone({board:w.board,steps:w.steps}));
    if(desk.undo.length>20)desk.undo.shift();
  }
  function saveDesk(){
    const w=s.workbench,id=s.project.id;
    if(s.project.demo_archive)return;
    const payload=structuredClone({action:"save",board:w.board,groups:w.groups,tasks:w.steps.map(x=>x.task),role:"consultant",project_id:id});
    const note=root.querySelector("#save-state");if(note)note.textContent="正在保存…";
    saved=saved.then(async()=>{
      const result=await api("/api/workbench","POST",{...payload,revision:w.revision});
      w.revision=result.revision;w.events=result.events||[];
      const current=desk.pid===id?root.querySelector("#save-state"):null;
      if(current)current.textContent="已保存";
    }).catch(e=>{if(note)note.textContent="未保存";toast(e.message,true);});
    return saved;
  }
  function changeDesk(){saveDesk();paintDesk();}
  function newIdea(image="",text=""){
    checkpoint();
    const b=s.workbench.board,n=b.nodes.length;
    const scroll=root.querySelector(".board-scroll");
    b.nodes.push({id:"n"+Date.now(),x:32+n%3*284,y:n<3?40:240+Math.ceil(s.workbench.steps.length/3)*211+Math.floor((n-3)/3)*260,text,image});
    changeDesk();
    const last=[...root.querySelectorAll(".idea:not(.task-card)")].pop();
    last?.scrollIntoView({block:"nearest",inline:"nearest"});last?.querySelector("textarea").focus({preventScroll:true});
  }
  async function deskAI(op,text,all=false){
    if(activeTour()&&tourPrompts[guide.step])return guidedBuild(guide.step,root.querySelector("#desk-form textarea")?.value||text);
    if(desk.busy||s.project.demo_archive)return;
    const d=desk,id=s.project.id;
    if(op==="plan"&&s.workbench.steps.length&&!confirm("按最新要求重新梳理流程？会替换白板上的现有步骤，项目对话仍保留。"))return;
    d.busy=true;paintDesk();
    try{
      await saved;
      do{
        if(d!==desk||s.role!=="consultant")break;
        const index=s.workbench.steps.findIndex(x=>!x.result),w=s.workbench;
        if(op==="step"&&index<0)break;
        const q=op==="step"?"执行第 "+(index+1)+" 步，"+w.steps[index].task:text;
        const result=await api("/api/workbench","POST",{project_id:id,role:"consultant",action:op,revision:w.revision,text:q,index,focus:listFiles()[d.preview]?.path});
        if(d!==desk||s.project?.id!==id||s.role!=="consultant")break;
        Object.assign(w,result);s.workbench=w;
        d.draft="";d.mode="ask";
        if(op==="classify")d.grouped=true;
        if(op==="plan"){d.board=true;d.zoom=null;d.inspect=null;}
        paintDesk();
      }while(all);
    }catch(e){toast(e.message,true);}
    finally{d.busy=false;if(d===desk)paintDesk();}
  }
  function editTask(i,val){
    const w=s.workbench;
    checkpoint();
    if(val===null){
      const b=w.board;desk.inspect=null;
      const rename=id=>id.startsWith("task_")&&Number(id.slice(5))>i?"task_"+(Number(id.slice(5))-1):id;
      b.edges=b.edges.filter(e=>!e.includes("task_"+i)).map(e=>e.map(rename));
      b.positions=Object.fromEntries(Object.entries(b.positions||{}).filter(([id])=>id!=="task_"+i).map(([id,v])=>[rename(id),v]));
      w.steps.splice(i,1);
    }
    else w.steps[i]={task:val};
    w.steps=w.steps.map((x,j)=>j<i?x:{task:x.task});
    changeDesk();
  }
  function previewSnapshot(){
    const body=root.querySelector(".desk-body"),board=root.querySelector(".board-scroll");
    return {preview:desk.preview,board:desk.board,full:desk.full,inspect:desk.inspect,zoom:desk.zoom,bodyTop:body?.scrollTop||0,boardLeft:board?.scrollLeft||0,boardTop:board?.scrollTop||0};
  }
  function openDeskPreview(value){
    (desk.previewHistory??=[]).push(previewSnapshot());
    desk.preview=value;desk.full=false;desk.fromStart=true;paintDesk();
  }
  function backDeskPreview(all=false){
    const history=desk.previewHistory||[];
    const prev=all?history[0]:history.pop();
    if(all)desk.previewHistory=[];
    if(prev){Object.assign(desk,{preview:prev.preview,board:prev.board,full:prev.full,inspect:prev.inspect,zoom:prev.zoom});}
    else desk.preview=null;
    desk.fromStart=true;paintDesk();
    requestAnimationFrame(()=>{
      const body=root.querySelector(".desk-body"),board=root.querySelector(".board-scroll");
      if(body)body.scrollTop=prev?.bodyTop||0;
      if(board){board.scrollLeft=prev?.boardLeft||0;board.scrollTop=prev?.boardTop||0;}
    });
  }
  function deskClick(el){
    const {desk:act,file,folder,edge,remove,drop}=el.dataset;
    if(act==="expand"){desk.review=!desk.review;root.querySelector(".workspace-rail").outerHTML=workspaceRail("project");return;}
    if(act==="assistant"){assistantChat();return;}
    if(act==="journey")return goWorkspace("journey");
    if(act==="log"||act==="canvas"){
      desk.inspect=el.hasAttribute("data-focus-step")?Number(el.dataset.focusStep):null;desk.board=act==="canvas";desk.full=false;desk.fromStart=true;return goWorkspace("desk");
    }
    if(act==="notes"){desk.notes=!desk.notes;paintDesk();if(desk.notes)root.querySelector(".desk-body").scrollTop=0;return;}
    if(act==="inspect"||act==="dismiss"){desk.inspect=act==="inspect"?Number(el.dataset.index):null;paintDesk();return;}
    if(act==="full"){desk.notes=false;desk.full=!desk.full;desk.zoom=null;paintDesk();return;}
    if(["plus","minus","fit"].includes(act)){
      desk.zoom=Math.max(.12,Math.min(2,desk.zoom*(act==="plus"?1.18:1/1.18)));
      scaleBoard(act==="fit");return;
    }
    if(act==="preview-back"||act==="close"){backDeskPreview(act==="close");return;}
    if(s.project?.demo_archive&&!["close","board"].includes(act)&&file===undefined&&folder===undefined)return toast("归档示例只读。");
    if(desk.busy&&act!=="close"&&act!=="board"){toast("请等当前工作完成。");return;}
    if(file!==undefined){openDeskPreview(Number(file));return;}
    if(folder!==undefined){desk.folders.set(folder,true);openDeskPreview(folder);return;}
    const w=s.workbench,b=w.board;
    if(edge!==undefined){
      if(desk.link&&desk.link!==edge){
        checkpoint();
        const i=b.edges.findIndex(([a,z])=>a===desk.link&&z===edge);
        if(i>=0)b.edges.splice(i,1);else b.edges.push([desk.link,edge]);
        desk.link=null;changeDesk();
      }else{desk.link=desk.link?null:edge;paintDesk();}
      return;
    }
    if(remove!==undefined){checkpoint();b.nodes=b.nodes.filter(n=>n.id!==remove);b.edges=b.edges.filter(e=>!e.includes(remove));desk.link=null;changeDesk();return;}
    if(drop!==undefined){editTask(Number(drop),null);return;}
    if(act==="close")desk.preview=null;
    if(act==="board"){desk.full=false;desk.notes=false;desk.board=!desk.board;}
    if(act==="pen")desk.drawing=!desk.drawing;
    if(act==="idea")return newIdea();
    if(act==="undo"){const old=desk.undo.pop();if(old){Object.assign(w,old);desk.link=null;changeDesk();}return;}
    if(act==="addtask"){if(w.steps.length>=12)return toast("最多支持 12 步。",true);editTask(w.steps.length,"待补充的工作要求");const input=[...root.querySelectorAll("[data-task]")].pop();input?.select();return;}
    if(activeTour()&&tourPrompts[guide.step]&&["step","all","plan"].includes(act)){desk.board=false;paintDesk();root.querySelector("#desk-form textarea")?.focus();return;}
    if(act==="step"||act==="all")return void deskAI("step","",act==="all");
    if(act==="classify"||act==="plan"){
      desk.mode=act;
      if(act==="plan"&&desk.board)return void deskAI("plan",desk.draft||"依据白板、项目目标与现有资料梳理工作流程");
      desk.board=false;
    }
    paintDesk();
    if(act==="classify"||act==="plan")root.querySelector("#desk-form textarea")?.focus();
  }
  document.addEventListener("click",event=>{
    const el=event.target.closest("[data-desk],[data-folder],[data-file],[data-edge],[data-remove],[data-drop]");
    if(!el)return;
    event.preventDefault();event.stopImmediatePropagation();deskClick(el);
  },true);
  document.addEventListener("toggle",e=>{
    const el=e.target;
    if(!el.isConnected)return;
    if(el.matches('[data-fold="materials"],[data-fold="journey"]'))manualRail.set(s.project?.id+":"+el.dataset.fold,el.open);
    else if(el.matches("[data-fold]"))localStorage.setItem("fn-group-"+el.dataset.fold,el.open?"open":"closed");
    if(el.matches("details[data-tree]"))desk?.folders.set(el.dataset.tree,el.open);
    if(el.matches(".overview-archive"))archiveExpanded=el.open;
    if(el.matches(".rail-archive"))localStorage.setItem("fn-archived",el.open?"on":"off");
    else if(el.matches(".rail-finished"))localStorage.setItem("fn-finished",el.open?"on":"off");
    else if(el.matches("details.rail-history"))manualRail.set("recent",el.open);
    if(el.matches("#team-msg"))msgOpen=el.open;
    if(el.matches("#team-create")){composeOpen=el.open;qaCreating=el.open;}
  },true);
  document.addEventListener("input",e=>{
    if(e.target.matches("#desk-form textarea"))desk.draft=e.target.value;
    if(e.target.matches(".idea:not(.task-card) textarea"))s.workbench.board.nodes.find(n=>n.id===e.target.closest(".idea").dataset.idea).text=e.target.value;
  });
  document.addEventListener("keydown",e=>{
    if(e.key==='Escape'&&committeeFullscreen){committeeFullscreen=false;root.querySelector('.committee-details')?.classList.remove('is-fullscreen');const b=root.querySelector('[data-committee-fullscreen]');if(b)b.textContent='全屏展示';return;}
    if(e.key==="Escape"&&desk?.full&&root.querySelector(".board-paper")){desk.full=false;desk.zoom=null;paintDesk();return;}
    if(e.target.matches(".project-progress [role=button]")&&["Enter"," "].includes(e.key)){e.preventDefault();e.target.click();}
    if(e.target.matches("#desk-form textarea")&&e.key==="Enter"&&!e.shiftKey&&!e.isComposing){e.preventDefault();e.target.form.requestSubmit();}
  });
  document.addEventListener("submit",e=>{
    if(e.target.id==="assign-group"){
      e.preventDefault();
      if(desk.busy)return;
      const f=listFiles()[desk.preview],value=e.target.querySelector("input").value.trim();
      if(value)s.workbench.groups[f.path]=value;else delete s.workbench.groups[f.path];
      desk.grouped=true;changeDesk();
    }
    if(e.target.id==="desk-form"){
      e.preventDefault();
      const text=desk.draft.trim(),op=desk.mode!=="ask"?desk.mode:/分类|归类|分组|整理目录/.test(text)?"classify":/梳理流程|制定计划|规划步骤/.test(text)?"plan":"ask";
      if(!text&&op==="ask")return;
      void deskAI(op,text||(op==="plan"?"根据项目目标和白板梳理工作流程":"按资料内容和用途分类"));
    }
  },true);
  document.addEventListener("change",async e=>{
    const el=e.target;
    if(el.id==="file-kind"){desk.grouped=el.value==="group";if(typeof desk.preview==="string")desk.preview=null;paintDesk();}
    if(el.id==="desk-mode"){desk.mode=el.value;paintDesk();root.querySelector("#desk-form textarea")?.focus();}
    if(el.matches(".idea:not(.task-card) textarea"))saveDesk();
    if(el.matches("[data-task]")&&el.value.trim()!==s.workbench.steps[Number(el.dataset.task)]?.task)editTask(Number(el.dataset.task),el.value.trim()||"待补充的工作要求");
    if(el.id==="desk-upload"&&el.files.length){
      const d=desk;
      try{
        await saved;
        const files=await encodeFiles(el.files,30000000);
        if(d!==desk)return;
        const result=await api("/api/desk-upload","POST",{files});
        if(d===desk&&s.role==="consultant"){Object.assign(s,result);paintDesk();toast("资料已添加，请重新核对。");}
      }catch(err){toast(err.message,true);}
    }
  });
  document.addEventListener("paste",e=>{
    if(!root.querySelector(".board-paper")||desk.busy||s.project.demo_archive)return;
    const f=[...e.clipboardData.files].find(x=>x.type.startsWith("image/"));
    if(!f){if(!e.target.matches("textarea,input")){const txt=e.clipboardData.getData("text");if(txt)newIdea("",txt.slice(0,1000));}return;}
    e.preventDefault();const d=desk;
    createImageBitmap(f).then(img=>{
      const c=document.createElement("canvas"),k=Math.min(1,1000/Math.max(img.width,img.height));c.width=img.width*k;c.height=img.height*k;
      const ctx=c.getContext("2d");ctx.fillStyle="white";ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(img,0,0,c.width,c.height);
      if(d===desk&&root.querySelector(".board-paper"))newIdea(c.toDataURL("image/jpeg",.82));
    }).catch(()=>toast("图片读取失败",true));
  });
  document.addEventListener("pointerdown",e=>{
    const paper=e.target.closest(".board-paper");
    if(!paper||e.target.closest("button,textarea"))return;
    const idea=e.target.closest(".idea"),view=paper.parentElement;
    const sx=e.clientX,sy=e.clientY,z=desk.zoom,startX=view.scrollLeft,startY=view.scrollTop;
    const pan=!idea&&!desk.drawing;
    if(!pan&&(desk.busy||s.project.demo_archive))return;
    e.preventDefault();
    const b=s.workbench.board,rect=paper.getBoundingClientRect(),id=idea?.dataset.idea,points=[];
    let node,changed=false;
    paper.setPointerCapture(e.pointerId);
    paper.onpointermove=ev=>{
      const dx=ev.clientX-sx,dy=ev.clientY-sy;
      if(pan){view.scrollTo(startX-dx,startY-dy);return;}
      if(!changed){
        checkpoint();changed=true;
        if(idea){
          node=b.nodes.find(n=>n.id===id);
          if(!node){b.positions??={};node=b.positions[id]={};}
        }else b.ink.push(points);
      }
      const coord=v=>Math.max(0,Math.min(5000,Math.round(v)));
      if(node){
        node.x=coord((sx-rect.left)/z-ox+dx/z);node.y=coord((sy-rect.top)/z-oy+dy/z);
        idea.style.left=node.x+"px";idea.style.top=node.y+"px";
      }else points.push([coord((ev.clientX-rect.left)/z),coord((ev.clientY-rect.top)/z)]);
      paintBoard();
    };
    const ox=(sx-rect.left)/z-(idea?.offsetLeft||0),oy=(sy-rect.top)/z-(idea?.offsetTop||0);
    paper.onpointerup=paper.onpointercancel=()=>{paper.onpointermove=null;if(changed)saveDesk();};
  });

  function deliveryAction(){
    if(s.project?.demo_archive||!s.final_report||s.final_report.completed_at)return "";
    if(s.role==="consultant")return !s.final_report.exported_at?'<button class="button-primary" data-action="final-export">生成交付文件</button>':!s.final_report.sent_at?'<button class="button-primary" data-action="final-send">交付项目</button>':route("files","查看签收进度","button-secondary");
    return needsFinalReceipt()?'<button class="button-primary" data-action="final-ack">确认收到交付</button>':route("files","查看交付文件","button-secondary");
  }
  function annotationComparison(comment){
    const changes=comment.revision?.changes||[];
    if(!changes.length)return '';
    return '<div class="annotation-comparison" aria-label="批注修改前后对照">'+changes.map(change=>
      '<div class="annotation-change"><section class="before"><small>修改前</small><p>'+esc(change.before)+'</p></section><section class="after"><small>修改后</small><p>'+esc(change.after)+'</p></section></div>').join('')+'</div>';
  }
  function annotationRow(comment){
    const closed=comment.confirmed_at||comment.resolved;
    return '<article class="annotation-row" data-comment-row="'+esc(comment.id)+'"><div class="annotation-row-heading"><button type="button" class="annotation-locate" data-locate-comment="'+esc(comment.id)+'"><span>'+esc(comment.text)+'</span><small>'+esc(roles[comment.role]?.[0]||'批注')+' · '+esc(closed?'已完成':comment.reply?'已回复 · 待提出者确认':'待处理')+'</small><i aria-hidden="true">↗</i></button>'+
      (s.role==='consultant'&&!closed?'<button type="button" class="annotation-ai-button" data-comment-ai="'+esc(comment.id)+'">交给 AI</button>':'')+'</div>'+
      (comment.reply?'<p class="annotation-row-reply"><small>顾问回复</small>'+esc(comment.reply)+'</p>':'')+annotationComparison(comment)+
      '<div class="annotation-row-actions"><button type="button" class="text-button" data-locate-comment="'+esc(comment.id)+'">回到原文</button>'+
      (comment.revision?'<button type="button" class="text-button" data-comment-original="'+esc(comment.id)+'">查看修改前原稿</button>':'')+
      (comment.role===s.role&&!closed?'<button type="button" class="text-button" data-confirm-request="'+esc(comment.id)+'">结束批注</button>':'')+'</div></article>';
  }
  function annotationList(){
    const all=s.comments.filter(c=>[c.role,requestRecipient(c)||'consultant'].includes(s.role));
    const active=all.filter(c=>!c.confirmed_at&&!c.resolved),closed=all.filter(c=>c.confirmed_at||c.resolved);
    return pageHeading('项目批注','点击批注，直接回到原文。')+'<section class="annotation-list">'+
      (active.map(annotationRow).join('')||'<div class="empty-note">没有待处理批注。</div>')+'</section>'+
      (closed.length?'<details class="annotation-history"><summary>已完成 · '+closed.length+'</summary>'+closed.map(annotationRow).join('')+'</details>':'');
  }

  // Navigation snapshots contain view state only; going back never undoes project edits.
  let navigationEntries=[],navigationIndex=-1,navigationRestoring=false,navigationBusy=false;
  const navigationSession=Math.random().toString(36).slice(2);
  let navigationSequence=0;
  function navigationView(){
    if(!s.project)return null;
    return {project:s.project.id,role:s.role,page:s.page,section:s.section,resultTab,workTool,
      managerTab,committeeTab,committeeDetailsOpen,imageIndex,activeNode:s.activeNode,
      historyVersion:s.historyVersion,annotationOrigin,annotationOriginLabel,openCommentId,openRequestId,
      qaOpen,qaChatId,composeOpen,committeeFullscreen,
      desk:{board:desk.board,full:desk.full,inspect:desk.inspect,preview:desk.preview,zoom:desk.zoom,
        previewHistory:structuredClone(desk.previewHistory||[]),notes:desk.notes},
      scroll:[scrollX,scrollY],bodyTop:root.querySelector('.desk-body')?.scrollTop||0,
      boardScroll:[root.querySelector('.board-scroll')?.scrollLeft||0,root.querySelector('.board-scroll')?.scrollTop||0]};
  }
  function navigationKey(view){
    if(!view)return '';
    return JSON.stringify([view.project,view.role,view.qaOpen?'chat':view.page,
      view.qaOpen?'':view.page==='base'?view.resultTab:view.section,
      view.historyVersion?.id||'',!!view.annotationOrigin,view.openCommentId||'',
      view.page==='base'&&view.resultTab==='project-work'?view.workTool:'',
      view.role==='committee'&&view.page==='work'?view.committeeTab:'',view.role==='committee'&&view.page==='work'?view.committeeDetailsOpen:false]);
  }
  function saveNavigationPosition(){
    const current=navigationView(),entry=navigationEntries[navigationIndex];
    if(entry&&navigationKey(entry.view)===navigationKey(current))entry.view=current;
  }
  document.addEventListener('click',saveNavigationPosition,true);
  function trackWorkspaceNavigation(){
    const view=navigationView();
    if(!view){navigationEntries=[];navigationIndex=-1;return;}
    const current=navigationEntries[navigationIndex];
    if(!current||current.view.project!==view.project||current.view.role!==view.role){
      navigationEntries=[{id:++navigationSequence,view}];navigationIndex=0;
      history.replaceState({fieldnoteNavigation:navigationSession,id:navigationEntries[0].id},'');
    }else if(!navigationRestoring&&navigationKey(view)!==navigationKey(current.view)){
      navigationEntries.splice(navigationIndex+1);
      navigationEntries.push({id:++navigationSequence,view});navigationIndex++;
      history.pushState({fieldnoteNavigation:navigationSession,id:navigationEntries[navigationIndex].id},'');
    }
  }
  async function restoreWorkspaceNavigation(index){
    if(navigationBusy)return;
    const entry=navigationEntries[index];if(!entry)return;
    const view=entry.view;
    if(view.project!==s.project?.id||view.role!==s.role)return;
    navigationBusy=true;
    try{
      await saved;
      if(s.historyVersion?.id!==view.historyVersion?.id){
        const path=view.historyVersion?'/api/version?id='+encodeURIComponent(view.historyVersion.id):
          '/api/project?'+new URLSearchParams({id:view.project,role:view.role});
        const fresh=await api(path);
        if(view.project!==s.project?.id||view.role!==s.role)return;
        Object.assign(s,fresh);
      }
      closeQuestions();
      Object.assign(s,{page:view.page,section:view.section,role:view.role,activeNode:view.activeNode,historyVersion:view.historyVersion});
      resultTab=view.resultTab;workTool=view.workTool;managerTab=view.managerTab;committeeTab=view.committeeTab;
      committeeDetailsOpen=view.committeeDetailsOpen;committeeFullscreen=view.committeeFullscreen||false;imageIndex=view.imageIndex;
      annotationOrigin=view.annotationOrigin;annotationOriginLabel=view.annotationOriginLabel;
      openCommentId=view.openCommentId;openRequestId=view.openRequestId;
      qaOpen=view.qaOpen;qaChatId=view.qaChatId;composeOpen=view.composeOpen;
      Object.assign(desk,view.desk,{fromStart:true,scroll:view.boardScroll});
      navigationIndex=index;navigationRestoring=true;
      render();
      requestAnimationFrame(()=>{
        scrollTo(...view.scroll);
        const body=root.querySelector('.desk-body'),board=root.querySelector('.board-scroll');
        if(body)body.scrollTop=view.bodyTop;
        if(board)board.scrollTo(...view.boardScroll);
      });
      if(qaOpen)void refreshQuestions().catch(error=>toast(error.message,true));
    }finally{navigationRestoring=false;navigationBusy=false;}
  }
  async function workspaceBack(){
    if(navigationBusy)return;
    if(desk.preview!==null&&desk.preview!==undefined&&s.page==='desk'&&!qaOpen){backDeskPreview();return;}
    if(s.page==='desk'&&desk.full&&!qaOpen){desk.full=false;paintDesk();return;}
    if(navigationIndex>0){saveNavigationPosition();history.back();return;}
    if(activeTour()&&guide.step>0){await tourAction('previous');return;}
    leaveProject('home');
  }
  window.addEventListener('popstate',event=>{
    const target=event.state?.fieldnoteNavigation===navigationSession?
      navigationEntries.findIndex(entry=>entry.id===event.state.id):-1;
    if(target>=0){void restoreWorkspaceNavigation(target).catch(error=>toast(error.message,true));return;}
    void loadProjects().catch(error=>toast(error.message,true));
  });

  function projectHeader(actions="",tabs=""){
    const options=Object.entries(roles).map(([key,role])=>'<option value="'+key+'" '+(key===s.role?"selected":"")+'>'+role[0]+'</option>').join("");
    const delivery="";
    return '<header class="project-header"><div class="project-titlebar"><div class="project-heading"><button class="back-project" data-action="workspace-back">← 返回上一步</button><strong title="'+esc(visibleProjectTitle())+'">'+esc(visibleProjectTitle())+'</strong></div><div class="project-primary-tools">'+
      deliveryAction()+'<button type="button" data-workspace-view="annotations">批注'+'<span data-annotation-badge>'+unreadBadge(actionableComments().length)+'</span>'+'</button><button type="button" data-action="configure-qa">项目 API</button><button type="button" data-desk="assistant">'+railIcon("agent")+'项目助手</button><button type="button" data-workspace-view="chat">'+railIcon("chat")+'项目沟通'+chatBadge()+'</button>'+delivery+
      '<label class="project-identity" for="review-role">身份<select id="review-role">'+options+'</select></label></div></div>'+
      '<div class="project-contextbar"><div data-project-progress>'+progressMarkup()+'</div><div class="context-actions"><button class="clear-trace" data-action="clear-selection" disabled>取消选择</button>'+actions+'</div></div>'+coach()+'</header>';
  }
  async function loadProjects() {
    const params=new URLSearchParams(location.search);
    // Legacy public links pointed to a removable working copy of the completed case.
    if(params.get("project")==="project-b30f43fc"){
      const listing=await api("/api/projects?role="+(roles[params.get("identity")]?params.get("identity"):"consultant"));
      if(!listing.projects.some(p=>p.id===params.get("project"))&&listing.examples?.archived){
        params.set("project",listing.examples.archived.id);
        if(!roles[params.get("identity")])params.set("identity","consultant");
      }
    }
    if(params.get("project")&&roles[params.get("identity")]){
      await openProject(params.get("project"),params.get("identity"));
      if(!guide&&params.get("view")==="report")await goWorkspace("report");
      return;
    }
    const listingRole=roles[params.get("identity")]?params.get("identity"):null;
    const result=await api("/api/projects"+(listingRole?"?role="+listingRole:""));
    demoProjects=result.examples||null;
    s.projects=result.projects;s.project=null;s.role=listingRole;s.page="home";render();
    if(params.get("tour")==="start")return openDraftDemo();
    const invite=new URLSearchParams(location.search);
    const projectId=invite.get("project");
    const invitedRole=invite.get("identity");
    if(projectId){await openProject(projectId);if(invitedRole&&roles[invitedRole])await enterRole(invitedRole);}
  }
  function workspaceRail(active) {
    const view=activeWorkspaceView(), role=s.role||"consultant";
    const nav=s.project?projectNav(view,role):"";
    const label=railCollapsed?"展开侧栏":"收起侧栏";
    return '<aside class="workspace-rail'+(railCollapsed?' is-collapsed':'')+'"><div class="rail-brand-row"><a class="workspace-brand" href="/" data-action="projects"><i>F</i><span>FIELDNOTE<small>咨询项目工作区</small></span></a><button type="button" class="rail-toggle" data-action="toggle-rail" aria-expanded="'+(!railCollapsed)+'" title="'+label+'" aria-label="'+label+'"><span class="rail-icon" aria-hidden="true"></span></button></div>'+
      '<nav class="rail-main"><button data-action="projects" class="rail-destination">'+railIcon("home")+'<span>所有项目</span></button><button data-action="new-project" class="rail-destination">'+railIcon("new")+'<span>新建项目</span></button></nav>'+nav+
      railProjects()+'<div class="rail-resize" role="separator" aria-orientation="vertical" aria-label="调整侧栏宽度" title="拖动调整宽度，双击恢复默认" tabindex="0" aria-valuemin="'+railMin+'" aria-valuemax="'+railMax()+'" aria-valuenow="'+syncRailWidth()+'"></div>'+
      '<footer><span class="local-status"></span><span>本地项目工作区</span></footer></aside>';
  }

  const railStages={
    draft:["准备中","draft"],pending:["经理审阅中","review"],returned:["退回修改","returned"],
    approved:["待委员会确认","review"],confirmed:["待生成交付","delivery"],
    exported:["待发送交付","delivery"],delivery:["待双方确认交付","delivery"],completed:["已结束","done"]
  };

  function railStatusLegend() {
    const labels={draft:"准备中",review:"审阅或待委员会确认",returned:"退回修改",delivery:"最终交付阶段",done:"已结束"};
    return '<section class="rail-legend" aria-labelledby="rail-legend-title"><h2 id="rail-legend-title">状态图例</h2><ul>'+
      Object.entries(labels).map(([tone,label])=>'<li><span class="rail-status" data-tone="'+tone+'" aria-hidden="true"></span>'+label+'</li>').join("")+'</ul></section>';
  }

  function railStatus(project) {
    if(project.id===s.project?.id&&s.progress?.stage) return railStages[s.progress.stage]||railStages.draft;
    if(project.progress?.stage) return railStages[project.progress.stage]||railStages.draft;
    const status=project.status||"";
    if(/已结束/.test(status)) return railStages.completed;
    if(/最终交付待/.test(status)) return railStages.delivery;
    if(/委员会已确认|已确认最终版本/.test(status)) return railStages.confirmed;
    if(/退回/.test(status)) return railStages.returned;
    if(/已批准/.test(status)) return railStages.approved;
    if(/待.*审阅/.test(status)) return railStages.pending;
    return railStages.draft;
  }

  function railProjects(){
    const count=s.projects.filter(p=>p.archived_at).length;
    const finished=s.projects.filter(p=>!p.archived_at&&railStatus(p)[1]==="done").length;
    return '<div class="rail-lists"><details class="rail-history" '+(manualRail.get("recent")?"open":"")+'><summary>进行中</summary>'+(recentProjects(false)||'<p>暂无项目</p>')+'</details>'+
      (finished?'<details class="rail-history rail-finished" '+(localStorage.getItem("fn-finished")==="off"?"":"open")+'><summary>已完成 · '+finished+'</summary>'+recentProjects(false,true)+'</details>':"")+
      (count?'<details class="rail-history rail-archive" '+(localStorage.getItem("fn-archived")==="on"?"open":"")+'><summary>已归档 · '+count+'</summary>'+recentProjects(true)+'</details>':"")+'</div>';
  }
  function projectMenuButton(project,cls){
    if(s.role&&s.role!=="consultant")return "";
    return '<button type="button" class="'+cls+'" data-project-menu="'+esc(project.id)+'" aria-label="'+esc(project.title)+'的项目操作" title="项目操作" aria-haspopup="menu" aria-expanded="false">⋯</button>';
  }
  function recentProjects(archived=false,finished=false) {
    return s.projects.filter(p=>!!p.archived_at===archived&&(archived||(railStatus(p)[1]==="done")===finished)).map(project=>{
      const id=esc(project.id), title=esc(project.title);
      const [label,tone]=railStatus(project);
      return '<div class="rail-project-row" data-project-row="'+id+'"><button type="button" data-open="'+id+'" class="rail-project '+(project.id===s.project?.id?"current":"")+'">'+
        '<span class="rail-status" data-tone="'+tone+'" title="'+label+'" role="img" aria-label="'+label+'"></span><span class="rail-project-title" title="'+title+'">'+(project.collaboration_demo?"沟通改稿 · "+esc(project.id.slice(-5).toUpperCase()):project.example_copy?"体验副本 · "+esc(project.id.slice(-5).toUpperCase()):title)+'</span></button>'+
        projectMenuButton(project,"rail-project-menu")+'</div>';
    }).join("");
  }

  function updateRailStatus() {
    if(!s.project||!s.progress?.stage) return;
    const dot=root.querySelector('[data-open="'+CSS.escape(s.project.id)+'"] .rail-status');
    if(!dot) return;
    const [label,tone]=railStatus(s.project);
    dot.dataset.tone=tone;
    dot.title=label;
    dot.setAttribute("aria-label",label);
  }

  let projectMenuTrigger=null;
  function dismissProjectMenu(restoreFocus=false) {
    const menu=document.querySelector("#recent-project-menu");
    if(!menu) return;
    menu.remove();
    projectMenuTrigger?.setAttribute("aria-expanded","false");
    if(restoreFocus) projectMenuTrigger?.focus();
    projectMenuTrigger=null;
  }

  function showProjectMenu(row, x, y) {
    dismissProjectMenu();
    projectMenuTrigger=row.querySelector("[data-project-menu]");
    const project=s.projects.find(p=>p.id===row.dataset.projectRow);
    if(!projectMenuTrigger||!project)return;
    projectMenuTrigger.setAttribute("aria-expanded","true");
    const archived=!!project.archived_at;
    const icon=path=>'<svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="'+path+'"/></svg>';
    const archive=archived?"M4 10a8 8 0 1 1 2 8 M4 4v6h6":"M3 4h18v5H3z M5 9v11h14V9 M10 13h4";
    document.body.insertAdjacentHTML("beforeend",'<div id="recent-project-menu" class="recent-project-menu" role="menu" aria-label="项目操作">'+
      '<button type="button" role="menuitem" data-manage="'+(archived?"restore":"archive")+'" data-id="'+esc(project.id)+'">'+icon(archive)+(archived?"恢复项目":"归档项目")+'</button>'+
      '<button type="button" role="menuitem" data-manage="delete" data-id="'+esc(project.id)+'">'+icon("M3 6h18 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7")+'删除项目</button></div>');
    const menu=document.querySelector("#recent-project-menu");
    menu.style.left=Math.max(8,Math.min(x,innerWidth-menu.offsetWidth-8))+"px";
    menu.style.top=Math.max(8,Math.min(y,innerHeight-menu.offsetHeight-8))+"px";
    menu.firstElementChild.focus({preventScroll:true});
  }

  async function manageProject(id,op) {
    const project=s.projects.find(item=>item.id===id);
    if(!project)return;
    if(op==="delete"&&!window.confirm("确认删除「"+project.title+"」？删除后无法从工作区恢复。仅想收起项目时，请选择归档。"))return;
    const result=await api("/api/projects/"+encodeURIComponent(id)+"/"+op,"POST",{project_id:id,role:s.role||"consultant"});
    s.projects=result.projects;
    const current=s.project?.id===id;
    if(current&&op!=="delete")s.project.archived_at=s.projects.find(p=>p.id===id)?.archived_at;
    if(current&&op==="delete")leaveProject("home");
    else if(s.page==="home")render();
    else {
      const rail=root.querySelector(".rail-lists");
      if(rail)rail.outerHTML=railProjects();
    }
    toast(({delete:"项目已删除。",archive:"已移至「已归档」，可右键恢复。",restore:"项目已恢复。"})[op]);
  }

  function overviewIdentity(){
    const role=s.role||'consultant';
    return '<label class="project-identity overview-identity" for="review-role">切换身份<select id="review-role" aria-label="切换身份">'+
      Object.entries(roles).map(([key,value])=>'<option value="'+key+'" '+(key===role?'selected':'')+'>'+value[0]+'</option>').join('')+'</select></label>';
  }
  async function switchOverviewIdentity(role){
    if(!roles[role])return;
    s.role=role;
    const url=new URL(location.href);url.searchParams.set('identity',role);
    history.replaceState(null,'',url.pathname+url.search);
    render();
    await refreshProjectOverview();
  }
  function projectOverview() {
    const projects=s.projects.filter(p=>!p.archived_at);
    const archives=s.projects.filter(p=>p.archived_at);
    const active=projects.filter(project=>project.progress?.stage!=="completed").length;
    const card=project=>{
      const progress=project.progress||{}, stage=progress.stage||"draft";
      const [label,tone]=railStatus(project);
      const next={
        draft:"顾问核验资料与测算，准备送审。",
        pending:"等待项目经理审阅汇报，可批准或退回。",
        returned:"经理已退回，等待顾问修订并重新送审。",
        approved:"经理已批准，等待委员会核对销量并锁定成果。",
        confirmed:"委员会已锁定结果，等待顾问生成最终文件。",
        exported:"最终文件已生成，等待顾问发送给两方。",
        delivery:"交付已发送。项目经理和委员会均确认后结束。",
        completed:"两方已确认最终交付，可查看项目成果和过程。"
      }[stage]||"";
      const milestones=[
        ["顾问送审",progress.submitted_at,"尚未送审"],
        ["经理批准",progress.approved_at,stage==="returned"?"已退回":"待批准"],
        ["委员会锁定",progress.confirmed_at,"待锁定"],
        ["顾问发送交付",progress.sent_at,progress.exported_at?"已生成，待发送":"待生成"],
        ["项目经理签收",progress.receipts?.manager,"待确认"],
        ["委员会签收",progress.receipts?.committee,"待确认"]
      ];
      const history=milestones.map(([name,date,fallback])=>'<div><dt>'+name+'</dt><dd class="'+(date?"overview-done":"")+'">'+esc(date||fallback)+'</dd></div>').join("");
      const note=project.question?'<p class="overview-question">'+esc(project.question)+'</p>':"";
      const result=project.sales_units==null?"":'<p class="overview-trial">当前销量 <strong>'+fmt(project.sales_units)+' 辆</strong> <span>三年净贡献 <strong>'+cash(project.net_contribution_yuan)+'</strong></span></p>';
      const id=esc(project.id), expanded=expandedOverviewProjects.has(project.id);
      return '<article class="overview-card" data-project-row="'+id+'"><div class="overview-card-heading"><h2><button type="button" class="overview-toggle" data-overview-toggle="'+id+'" aria-expanded="'+expanded+'" aria-controls="overview-details-'+id+'"><span class="overview-chevron" aria-hidden="true"></span><span><span class="overview-status"><span class="rail-status" data-tone="'+tone+'" aria-hidden="true"></span>'+label+'</span><span class="overview-title">'+esc(project.title)+(project.example_copy?'<small class="copy-code">副本 '+esc(project.id.slice(-5).toUpperCase())+'</small>':"")+'</span></span></button></h2>'+
        '<button type="button" class="button-secondary" data-open="'+id+'">'+(stage==="completed"?"查看项目":"进入项目")+'</button>'+projectMenuButton(project,"overview-menu")+'</div>'+
        '<div class="overview-details" id="overview-details-'+id+'"'+(expanded?'':' hidden')+'>'+
        note+result+'<p class="overview-next">'+next+'</p><dl class="overview-milestones">'+history+'</dl>'+
        (progress.completed_at?'<p class="overview-ended">项目结束于 '+esc(progress.completed_at)+'</p>':"")+'</div></article>';
    };
    const cards=projects.map(card).join("");
    const archived=archives.length?'<details class="overview-archive" '+(archiveExpanded?"open":"")+'><summary>已归档 · '+archives.length+'</summary>'+archives.map(card).join("")+'</details>':"";
    root.innerHTML=workspaceRail("home")+'<main class="create-workspace"><header class="workspace-header"><span>工作区 <b>/</b> 项目总览 '+(s.role?" · "+roles[s.role][0]:"")+'</span>'+overviewIdentity()+'</header>'+
      '<div class="create-wrap overview-wrap"><section class="overview-heading"><div><h1>项目总览</h1><p data-project-count>共 <strong>'+projects.length+'</strong> 个项目 · 进行中 '+active+' · 已结束 '+(projects.length-active)+'</p></div>'+
      '<button type="button" class="button-primary" data-action="new-project">＋ 新建项目</button></section>'+
      demoProjectOverview()+'<div class="overview-list">'+(cards||'<div class="overview-empty"><h2>暂无项目</h2><p>点击上方「新建项目」开始。</p></div>')+'</div>'+
      archived+'</div></main>';
  }

  function demoProjectOverview() {
    if(!demoProjects) return "";
    // The completed sample remains available as a result showcase. Only its old archive label is removed.
    const archived=demoProjects.archived;
    const complete=s.projects.find(p=>p.id==="project-b30f43fc"&&!p.archived_at&&p.progress?.stage==="completed")||archived;
    const completeTitle=(complete?.title||"").replace("归档示例","案例");
    return '<section class="overview-examples" aria-labelledby="overview-examples-title">'+
      '<h2 id="overview-examples-title">展示项目</h2><div class="overview-examples-grid">'+
      '<article class="overview-example"><p class="overview-status"><span class="rail-status" data-tone="draft" aria-hidden="true"></span>准备中</p>'+
      '<h3>'+esc(demoProjects.draft_title)+'</h3><p>从空白项目开始，每次操作均由你点击，逐步完成搭建、审阅与交付。</p>'+
      '<button type="button" class="button-secondary" data-action="open-draft-demo"'+(openingDemo?' disabled':'')+'>'+(openingDemo?"正在创建…":"创建体验副本")+'</button></article>'+
      '<article class="overview-example collaboration-example"><p class="overview-status"><span class="rail-status" data-tone="review" aria-hidden="true"></span>沟通与改稿</p><h3>沟通和修改体验</h3><p>从经理发起沟通开始，体验原文批注、顾问回复、AI 改稿、前后对照和重新确认。</p><button type="button" class="button-secondary" data-collaboration="create">创建沟通和修改体验副本</button></article>'+
      (complete?'<article class="overview-example"><p class="overview-status"><span class="rail-status" data-tone="done" aria-hidden="true"></span>已结束</p>'+
      '<h3>'+esc(completeTitle)+'</h3><p>查看已完成的项目报告、原始资料、评审记录与最终交付文件。</p>'+
      '<div class="sample-links"><button class="button-primary" data-sample="report" data-open="'+esc(complete.id)+'">打开项目</button><button class="button-secondary" data-sample="report" data-open="'+esc(complete.id)+'">查看报告</button>'+""+'</div></article>':'')+'</div></section>';
  }

  let collaborationGuide=null,collaborationStatus=null,collaborationBusy=false,creatingCollaboration=false;
  const collaborationSteps=[
    ['manager','chat','发起项目沟通','先看右侧的新建对话。名称、参与者和“参与者留言”已选好，请点击创建。','找到新建对话'],
    ['manager','chat','经理发送修改背景','消息已填在输入框。请亲自点击发送，消息才会交给顾问。','到输入框发送'],
    ['consultant','chat','顾问查看并回复','新消息首次打开会突出显示。回复已填好，请亲自发送，体验身份间的沟通。','到输入框回复'],
    ['manager','report','在报告原文旁批注','选择示例原文后，批注内容会填好。请点击“提交选区批注”，意见才会保存。','选择示例原文'],
    ['consultant','annotations','顾问定位批注原文','点击这条批注，直接回到原文。编号可展开、收起；处理入口在原文旁。','定位批注原文'],
    ['consultant','annotations','向 AI 说明怎么改','修改要求已填好，但尚未发送。请亲自点击发送，再查看建议；可以继续补充要求。','打开批注处理对话'],
    ['consultant','annotations','查看建议并应用修改','先检查建议文字，再点击“应用到报告并校验”。预设演练只改措辞，数据和计算不变。','查看并应用修改'],
    ['consultant','report','顾问重新提交报告','改稿已保存成新版本。请点击“重新提交给项目经理”，经理才能看到这一版。','找到重新送审按钮'],
    ['manager','report','经理核对修改并结束批注','在批注下核对修改前后，点击“回到原文”定位，再由提出者点击“结束批注”。已回复事项不再计入提醒。','打开这条批注'],
    ['manager','chat','结束本次沟通','对话和双方回复仍然保留。点击“结束沟通”，它会移入可收起的“已完成”。','找到结束沟通'],
    ['manager','overview','确认修改后的报告','审阅说明已准备好。核对后请点击“批准并提供给委员会”，完成这一轮改稿流转。','找到批准按钮'],
    ['consultant','overview','沟通和修改体验完成','这一轮沟通、原文批注、顾问回复、修改、重新送审和确认均有记录。项目还可以继续进入委员会与交付阶段。','结束本次体验']
  ];
  const collaborationKey=id=>'fieldnote-collaboration-tour:'+id;
  const activeCollaboration=()=>collaborationGuide?.id===s.project?.id&&!!s.project?.collaboration_demo;
  function saveCollaboration(){if(collaborationGuide)localStorage.setItem(collaborationKey(collaborationGuide.id),JSON.stringify(collaborationGuide));}
  function restoreCollaboration(id){
    collaborationGuide=null;collaborationStatus=null;
    if(!s.project?.collaboration_demo)return;
    try{collaborationGuide=JSON.parse(localStorage.getItem(collaborationKey(id)));}catch{}
    if(!collaborationGuide||!collaborationSteps[collaborationGuide.step])collaborationGuide={id,step:0,paused:false};
  }
  function collaborationCoach(){
    if(!activeCollaboration())return '';
    const g=collaborationGuide,[role,view,title,body,label]=collaborationSteps[g.step];
    if(g.paused)return '<button class="tour-resume" data-collaboration="resume">'+(g.finished?'查看沟通和修改体验记录':'继续沟通和修改体验')+' →</button>';
    const done=(collaborationStatus?.frontier||0)>g.step;
    return '<section class="coach collaboration-coach" data-collaboration-coach aria-label="沟通和修改体验引导"><span class="tour-index">'+(g.step+1)+' / '+collaborationSteps.length+'</span><div><strong>'+roles[role][0]+' · '+title+'</strong><p>'+body+'</p><small>独立体验副本 · 默认使用预设改稿演练，自由修改要求需配置项目 API</small></div><div class="tour-actions">'+
      (g.step>0?'<button type="button" class="button-secondary" data-collaboration="previous">← 上一步</button>':'')+
      '<button type="button" class="button-secondary" data-collaboration="'+(g.step===11?'finish':done?'next':'locate')+'">'+(g.step===11?'结束体验':done?'下一步 →':label)+'</button>'+
      '<button type="button" class="text-button" data-collaboration="pause">暂停</button></div></section>';
  }
  async function refreshCollaboration(){
    if(!activeCollaboration())return;
    const id=s.project.id,role=s.role;
    const status=await api('/api/collaboration-demo?'+new URLSearchParams({project:id,role}));
    if(!activeCollaboration()||s.project.id!==id)return;
    collaborationStatus=status;
    const coach=root.querySelector('[data-collaboration-coach]');
    if(coach)coach.outerHTML=collaborationCoach();
    collaborationPrefill();collaborationModal();
  }
  async function createCollaborationDemo(button){
    if(creatingCollaboration)return;creatingCollaboration=true;
    const progress=()=>{
      if(button?.isConnected)button.textContent=window.FIELDNOTE_BROWSER&&!FIELDNOTE_BROWSER.booted?
        FIELDNOTE_BROWSER.progress+' · 准备体验副本':'正在准备报告副本…';
    };
    if(button)button.disabled=true;
    progress();window.addEventListener('fieldnote-runtime-status',progress);
    try{
      const response=await api('/api/demo-project','POST',{mode:'collaboration',role:'consultant'});
      collaborationGuide={id:response.project.id,step:0,paused:false};saveCollaboration();
      await openProject(response.project.id,'manager');
    }finally{window.removeEventListener('fieldnote-runtime-status',progress);creatingCollaboration=false;if(button?.isConnected){button.disabled=false;button.textContent='创建沟通和修改体验副本';}}
  }
  function collaborationPrefill(){
    if(!activeCollaboration()||(collaborationGuide.paused&&!collaborationGuide.finished)||!collaborationStatus)return;
    const n=collaborationGuide.step,v=collaborationStatus;
    if(s.role!==collaborationSteps[n][0])return;
    const set=(selector,value)=>{const input=root.querySelector(selector);if(input&&!input.value){input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));}};
    if(n===0){
      set('#qa-create [name=title]',v.chat_title);
      const mode=root.querySelector('#qa-create [name=mode][value=message]');if(mode)mode.checked=true;
      const person=root.querySelector('#qa-create [name=participants][value=consultant]');if(person)person.checked=true;
    }
    if((n===1||n===2)&&v.frontier>n){
      const input=root.querySelector('#qa-question'),send=root.querySelector('#project-qa-form .button-primary');
      if(input){input.value='';input.readOnly=true;}
      if(send){send.disabled=true;send.textContent='此步已发送';}
    }
    if((n===1||n===2)&&v.frontier<=n){
      const input=root.querySelector('#qa-question'),send=root.querySelector('#project-qa-form .button-primary');
      if(input){input.readOnly=false;const wrong=n===1?v.reply:v.message;if(input.value===wrong){input.value='';const chat=currentChat();if(chat)qaDrafts.delete(qaDraftKey(chat));}}
      if(send){send.disabled=false;send.textContent='发送 ↑';}
      set('#qa-question',n===1?v.message:v.reply);
      const mode=root.querySelector('#project-qa-form [name=mode]');if(mode)mode.value='message';
    }
    if(n===10)set('#manager-review [name=note]','原文修改与批注已核对，计算输入和结果保留，同意将修订稿提供给委员会。');
  }

  function collaborationModal(){
    const panel=document.querySelector('#comment-ai-panel');if(!panel||!activeCollaboration()||collaborationGuide.paused||!collaborationStatus)return;
    const n=collaborationGuide.step;
    if(![5,6].includes(n))return;
    const input=panel.querySelector('textarea');
    if(n===5&&input&&!input.value&&!panel.querySelector('.comment-ai-turn')){
      input.value=collaborationStatus.ask;input.dispatchEvent(new Event('input',{bubbles:true}));
    }
    let hint=panel.querySelector('[data-collaboration-modal]');
    if(!hint){hint=document.createElement('div');hint.dataset.collaborationModal='';hint.className='collaboration-modal-note';panel.querySelector('.comment-ai-context').after(hint);}
    const done=(collaborationStatus.frontier||0)>n;
    hint.innerHTML='<small>预设演练 · 不调用实时模型，也不会自动发送</small><p>'+(n===5?'请检查输入框中的修改要求，由你点击发送。也可在项目 API 配置模型后自由提问。':'请检查建议，再手动应用；本次执行代码和业务规则校验，未进行实时 AI 独立复核。')+'</p>'+
      (done?'<button type="button" class="button-secondary" data-collaboration="next">下一步 →</button>':'');
    const apply=panel.querySelector('[data-ai-apply]');if(apply&&s.project.collaboration_demo)apply.textContent='应用到报告并校验';
  }
  async function visitCollaboration(){
    if(!activeCollaboration())return;
    const g=collaborationGuide;g.paused=false;saveCollaboration();
    const [role,view]=collaborationSteps[g.step];
    if(s.role!==role)await enterRole(role);
    if(!activeCollaboration())return;
    await refreshCollaboration();
    if(view==='chat'){
      if(!qaOpen)await openQuestions(collaborationStatus.chat_id);else await refreshQuestions();
      if(collaborationStatus.chat_id){qaChatId=collaborationStatus.chat_id;composeOpen=false;}
      else if(g.step===0){composeOpen=true;qaCreating=true;}
      renderQuestionContent();
    }else await goWorkspace(view);
    collaborationPrefill();
    if([5,6].includes(g.step)&&collaborationStatus.comment_id){
      await openCommentAI(collaborationStatus.comment_id);collaborationModal();
    }
  }
  async function collaborationLocate(){
    const g=collaborationGuide,v=collaborationStatus;if(!g||!v)return;
    const n=g.step;
    if(n===3){
      await goWorkspace('report');imageIndex=0;renderBaseContent();
      const line=[...root.querySelectorAll('#slide-text span')].find(el=>el.textContent.includes(v.quote));
      if(line){
        const start=line.textContent.indexOf(v.quote),range=document.createRange();
        range.setStart(line.firstChild,start);range.setEnd(line.firstChild,start+v.quote.length);
        getSelection().removeAllRanges();getSelection().addRange(range);
      }
      s.selected={selected_text:v.quote,target_id:'recommendation',anchor:'recommendation',section:'images',workspace_view:'report',report_page:0,version_id:''};
      openAnnotationDialog();const input=document.querySelector('#annotation-form textarea');if(input)input.value=v.annotation;return;
    }
    if(n===4||n===8){
      if(n===8){await goWorkspace('report');openCommentId=v.comment_id;showInlineComment();drawPins();}
      else await openInlineComment(v.comment_id);
      collaborationPrefill();return;
    }
    if(n===5||n===6){await openCommentAI(v.comment_id);collaborationModal();return;}
    const selectors={0:'#qa-create',1:'#qa-question',2:'#qa-question',7:'[data-action=submit-generated]',9:'[data-chat-lifecycle=complete]',10:'#manager-review'};
    let target=root.querySelector(selectors[n]);
    if(!target){await visitCollaboration();target=root.querySelector(selectors[n]);}
    target?.scrollIntoView({block:'center'});if(target?.tagName==='TEXTAREA')target.focus();
  }
  document.addEventListener('click',event=>{
    const button=event.target.closest('[data-collaboration]');if(!button)return;
    event.preventDefault();event.stopImmediatePropagation();
    const act=button.dataset.collaboration;
    if(act==='create'){void createCollaborationDemo(button).catch(error=>toast(error.message,true));return;}
    if(collaborationBusy||!activeCollaboration())return;
    collaborationBusy=true;
    void (async()=>{
      const g=collaborationGuide;
      if(act==='pause'||act==='finish'){
        g.paused=true;g.finished=act==='finish';saveCollaboration();document.querySelector('#comment-ai-panel')?.close();render();return;
      }
      await refreshCollaboration();
      if(act==='previous')g.step=Math.max(0,g.step-1);
      if(act==='next'){
        if(collaborationStatus.frontier<=g.step){toast('请先完成当前页面中的操作。');return;}
        g.step=Math.min(collaborationSteps.length-1,g.step+1);
      }
      if(act==='locate'){await collaborationLocate();return;}
      document.querySelector('#comment-ai-panel')?.close();
      saveCollaboration();await visitCollaboration();
    })().catch(error=>toast(error.message,true)).finally(()=>{collaborationBusy=false;});
  },true);


  // A guided copy starts empty. Sending always uses an explicit project control.
  let guide=null,template=null,tourBusy=false;
  const tourPrompts={
    2:"按客户委托、测算输入、市场证据、汇报模板分类，每个文件只归入一类。",
    3:"将核对财务输入、比较销量情景、验证车型需求证据这三个想法放到工作白板。",
    4:"按白板想法规划三个步骤，写清每一步使用的原件。",
    5:"执行第 1 步，核对一次性投入、单辆贡献和三年增量销量的来源与单位。",
    6:"执行第 2 步，比较基准与下行情景，计算回本销量及净贡献。",
    7:"执行第 3 步，列出车型需求证据缺口，单列部分月资料。"
  };
  const tourSteps=[
    ["consultant","new","设置项目 API","先选择全项目共用的 API。项目名称和问题已填好，创建后将进入空白工作台。","创建项目"],
    ["consultant","desk","导入原始资料","点击对话框下方的“＋ 文件”，添加本次体验的 5 份示例原件。","找到＋文件"],
    ["consultant","desk","整理项目资料","分类要求已填入输入框，请阅读后亲自点击发送。","发送分类要求"],
    ["consultant","desk","写下分析想法","想法已填好。发送后才会出现在白板中，可以修改这些想法。","发送分析想法"],
    ["consultant","desk","规划工作流程","现在只有想法。发送下方要求后，白板才会生成三个待执行步骤。","发送流程要求"],
    ["consultant","desk","执行第一步","要求已填好。请发送，查看财务输入的来源和单位。","发送第一步"],
    ["consultant","desk","执行第二步","请发送，比较基准与下行销量，查看回本线和净贡献。","发送第二步"],
    ["consultant","desk","执行第三步","请发送，梳理证据缺口。全国零售和部分月资料的适用范围需要单独确认。","发送第三步"],
    ["consultant","data","确认关键数据","核对清单已填好。勾选确认后，点击页面中的“保存核对”。","查看核对操作"],
    ["consultant","code","执行代码与独立复核","检查代码和计算范围，点击下方“执行代码并复核”。体验按原件重新计算，并标明历史独立复核记录。","查看计算操作"],
    ["consultant","report","审阅项目报告","报告现在已经生成。可查看依据、选中文字批注，或打开工作台继续调整。","继续体验送审"],
    ["consultant","report","顾问提交送审","点击报告页面的“提交给项目经理”。项目沟通和批注始终可以单独使用。","找到送审按钮"],
    ["manager","overview","项目经理审阅","审阅说明已填好。请点击页面上的“批准并提供给委员会”，也可以退回修改。","找到审阅操作"],
    ["committee","overview","委员会试算","将销量改为 24,000 辆并点击“试算”。报告会展示 −2,400 万元的净贡献。","找到试算操作"],
    ["committee","overview","委员会确认","确认当前下行情景后，点击页面上的“确认最终版本”。","找到确认按钮"],
    ["consultant","files","生成交付成果","点击文件页面的“生成最终交付文件”，得到报告、汇报和提纲。","找到生成按钮"],
    ["consultant","files","顾问交付","检查文件后，点击“发送给项目经理和委员会”。","找到交付按钮"],
    ["manager","files","项目经理签收","文件页面提供独立的确认按钮，请检查后点击签收。","找到签收按钮"],
    ["committee","files","委员会签收","请点击文件页面的确认按钮。两方签收后，项目才会结束。","找到签收按钮"],
    ["consultant","files","项目完成","报告、汇报和提纲已交付并由两方签收，可以下载和检查最终文件。","结束体验"]
  ];
  const tourKey=id=>"fieldnote-build:"+id;
  const activeTour=()=>guide&&!guide.paused&&guide.id===s.project?.id&&s.project.guided_from_zero;
  function coach(){
    if(activeCollaboration())return collaborationCoach();
    if(!guide||guide.id!==(s.project?.id||""))return "";
    const [role,view,title,body,label]=tourSteps[guide.step];
    if(guide.paused)return '<button class="tour-resume" data-tour="resume">继续体验 · '+title+' →</button>';
    const current=guide.step===0||!guide.id||s.role===role&&activeWorkspaceView()===view;
    const completed=guide.id&&guide.step<(guide.frontier??guide.step);
    const button=completed?"下一步":guide.step===0?"查看 API 设置":current?(tourPrompts[guide.step]?"到输入框发送":label):"回到当前步骤";
    const back=guide.id&&guide.step>0?'<button type="button" data-tour="previous" class="button-secondary">← 上一步</button>':"";
    return '<section class="coach" aria-label="体验引导"><span class="tour-index">'+(guide.step+1)+' / '+tourSteps.length+'</span><div><strong>'+roles[role][0]+' · '+title+'</strong><p>'+body+(completed?' <span class="tour-completed">此步已完成，内容已保留。</span>':"")+'</p></div><div class="tour-actions">'+back+'<button type="button" data-tour="'+(completed?"next":current?"locate":"resume")+'" class="button-secondary">'+button+' →</button><button type="button" class="text-button" data-tour="pause">'+(guide.id?"暂停":"退出")+'</button></div></section>';
  }
  function saveTour(){if(guide?.id)localStorage.setItem(tourKey(guide.id),JSON.stringify(guide));}
  function saveTourDraft(){
    if(!activeTour())return;
    const input=root.querySelector("#desk-form textarea");
    if(input&&tourPrompts[guide.step]){guide.drafts??={};guide.drafts[guide.step]=input.value;}
  }
  function restoreTour(id){
    guide=null;
    if(!s.project.guided_from_zero)return;
    try{guide=JSON.parse(localStorage.getItem(tourKey(id)));}catch{}
    if(!guide&&!s.final_report?.completed_at)guide={id,step:s.project.tour_stage||1};
    if(guide&&(!tourSteps[guide.step]||guide.id!==id))guide=null;
  }
  function guideStep(){
    if(!guide?.id)return 0;
    const f=s.final_report;
    if(f)return f.completed_at?19:!f.exported_at?15:!f.sent_at?16:!f.receipts?.manager?17:18;
    if(s.progress.stage==="approved")return guide.step===14?14:13;
    if(s.progress.stage==="pending")return 12;
    if(s.pipeline?.status==="verified")return guide.step>=11?11:10;
    if(s.pipeline?.status==="confirmed")return 9;
    return s.project.tour_stage||1;
  }
  async function openDraftDemo(){
    if(openingDemo)return;
    openingDemo=true;
    try{
      template=await api("/api/demo-template");
      if(s.page!=="home")return;
      leaveProject("projects");s.role=null;guide={id:"",step:0};projectsPage();
      history.replaceState(null,"","?tour=start");
    }finally{openingDemo=false;}
  }
  function tourForm(){
    const form=root.querySelector("#create-project");
    for(const field of ["title","question","description"]){form.elements[field].value=template[field];form.elements[field].readOnly=true;}
    form.querySelector(".create-files").innerHTML='<h2>项目资料</h2><p class="empty-note">先建立空白项目，下一步由你点击导入示例原件。</p>';
    form.querySelector(".create-actions").innerHTML=guide.id?'<span>已创建的项目和处理结果会保留。</span><button type="submit" class="button-primary">保存并返回项目 →</button>':'<span>本次操作只创建空白体验副本。</span><button type="submit" class="button-primary">创建空白项目 →</button>';
    root.querySelector(".create-intro").innerHTML='<h1>'+(guide.id?"项目设置":"从零搭建咨询项目")+'</h1>'+coach();
  }
  function prefill(){
    collaborationPrefill();
    if(!activeTour())return;
    const n=guide.step;
    const completed=n<(guide.frontier??n);
    if(tourPrompts[n]){
      const input=root.querySelector("#desk-form textarea");
      if(input&&!input.value.trim()){input.value=guide.drafts?.[n]??tourPrompts[n];desk.draft=input.value;}
      if(input&&completed){input.readOnly=true;const send=root.querySelector("#desk-form .go");if(send){send.disabled=true;send.textContent="已发送";}}
    }
    if(n===8||n===9){
      root.querySelectorAll('[data-ledger-field="confirmed"],#ledger-all').forEach(el=>el.checked=true);
      const scope=root.querySelector("#pipeline-scope");
      if(scope&&!scope.value)scope.value=template?.scope_note||guide.scope||"";
      if(n===9)root.querySelectorAll("#pipeline-confirm").forEach(el=>el.checked=true);
    }
    if(completed&&[8,9].includes(n))root.querySelectorAll("[data-pipeline-action]").forEach(b=>b.disabled=true);
    const note=root.querySelector('#manager-review [name="note"]');
    if(n===12&&note&&!note.value)note.value="财务计算与部分月口径已核对，车型增量证据作为立项前条件。";
    if(n===13){const input=root.querySelector("#committee-sales-units");if(input)input.value=24000;}
    if(n===9){
      const button=root.querySelector('[data-pipeline-action="generate"]');
      if(button){button.dataset.pipelineAction="tour-review";button.textContent="执行代码并复核";}
    }
  }
  async function visitStep(){
    const g=guide;if(!g?.id||s.project?.id!==g.id)return;
    g.paused=false;
    g.frontier=Math.max(g.frontier??g.step,guideStep());
    if(!g.backtracking)g.step=g.frontier;
    g.backtracking=g.step<g.frontier;
    saveTour();
    const [role,view]=tourSteps[g.step];
    if(s.role!==role)await enterRole(role);
    if(guide!==g||s.project?.id!==g.id)return;
    if(g.step===0){
      if(!template)template=await api("/api/demo-template");
      s.page="projects";projectsPage();
      const info=await api("/api/project-qa/status?"+new URLSearchParams({project:g.id,role:s.role}));
      if(guide===g&&g.step===0&&info.custom){
        const form=root.querySelector("#create-project");
        for(const key of ["base_url","model","reviewer"])form.elements[key].value=info[key]||"";
        form.querySelector(".api-config").open=true;
      }
      return;
    }
    desk.board=false;desk.full=false;desk.fromStart=true;desk.preview=null;
    desk.draft=g.drafts?.[g.step]??tourPrompts[g.step]??"";
    await goWorkspace(view);
    prefill();
  }
  async function tourDid(kind){
    if(!activeTour())return false;
    const expected={upload:1,confirm:8,review:9,submit:11,approve:12,trial:13,lock:14,export:15,send:16,ackManager:17,ackCommittee:18};
    if(expected[kind]!==guide.step)return false;
    guide.step++;guide.frontier=Math.max(guide.frontier??0,guide.step);guide.backtracking=false;
    saveTour();await visitStep();return true;
  }
  async function guidedBuild(stage,text=""){
    const g=guide;if(!activeTour()||tourBusy)return;
    if(g.step<(g.frontier??g.step))return toast("这一步已完成，可点击下一步继续。");
    saveTourDraft();
    tourBusy=true;desk.busy=true;paintDesk();
    try{
      const response=await api("/api/demo-build","POST",{stage,text,revision:s.workbench.revision});
      if(guide!==g)return;
      Object.assign(s,response);if(stage===2)desk.grouped=true;g.step=stage+1;g.frontier=Math.max(g.frontier??0,g.step);g.backtracking=false;saveTour();desk.busy=false;
      await visitStep();
    }catch(e){toast(e.message,true);}
    finally{tourBusy=false;desk.busy=false;paintDesk();}
  }
  async function tourAction(kind){
    const g=guide;if(!g||tourBusy||desk?.busy)return;
    saveTourDraft();
    if(kind==="previous"||kind==="next"){
      g.frontier=Math.max(g.frontier??g.step,guideStep());
      g.step=kind==="previous"?Math.max(0,g.step-1):Math.min(g.frontier,g.step+1);
      g.backtracking=g.step<g.frontier;
      saveTour();return visitStep();
    }
    if(kind==="pause"){if(!g.id){leaveProject("home");return refreshProjectOverview();}g.paused=true;saveTour();render();return;}
    if(kind==="resume")return visitStep();
    if(kind==="locate"){
      if(g.step===0){root.querySelector(".project-api-setup")?.scrollIntoView({block:"center"});return;}
      if(g.step===10){g.step=11;g.frontier=Math.max(g.frontier??0,11);g.backtracking=false;saveTour();return visitStep();}
      if(g.step===19){localStorage.removeItem(tourKey(g.id));guide=null;render();return;}
      const selectors={1:"[data-guide-upload]",8:"#pipeline-confirm",9:"#pipeline-code",11:'[data-action="submit-generated"]',12:"#manager-review",13:"#committee-sales-units",14:'[data-action="committee-confirm"]',15:'[data-action="final-export"]',16:'[data-action="final-send"]',17:'[data-action="final-ack"]',18:'[data-action="final-ack"]'};
      const el=root.querySelector(tourPrompts[g.step]?"#desk-form textarea":selectors[g.step]);
      if(el){el.scrollIntoView({block:"center"});el.focus({preventScroll:true});}
    }
  }
  document.addEventListener("click",e=>{
    const button=e.target.closest("[data-tour]");
    if(button){e.preventDefault();e.stopImmediatePropagation();void tourAction(button.dataset.tour);}
    const upload=e.target.closest("[data-guide-upload]");
    if(upload){e.preventDefault();void guidedBuild(1);}
  },true);

  async function refreshProjectOverview() {
    const listingRole=s.role;
    const {projects,examples=null}=await api("/api/projects"+(listingRole?"?role="+listingRole:""));
    if(s.role!==listingRole||s.page!=="home"||(JSON.stringify(s.projects)===JSON.stringify(projects)&&JSON.stringify(demoProjects)===JSON.stringify(examples))) return;
    if(root.querySelector(".overview-wrap :focus-visible")||document.querySelector("#recent-project-menu,.scrim")) return;
    s.projects=projects;
    demoProjects=examples;
    render();
  }

  function projectsPage() {
    root.innerHTML=workspaceRail("new")+
      '<main class="create-workspace"><header class="workspace-header"><button type="button" class="text-button" data-action="workspace-back">← 返回上一步</button><span>工作区 <b>/</b> 新建项目</span></header>'+
      '<div class="create-wrap"><section class="create-intro"><h1>新建咨询项目</h1><p>放入客户资料，或先写下问题。AI 梳理后，由你确认关键数据与分析方法。</p></section>'+
      '<form id="create-project" class="create-form"><section class="create-fields" aria-label="项目设定">'+
      '<label>项目名称 <small>选填，可自动命名</small><input name="title" maxlength="100" placeholder="例如：2028 年燃油 SUV 改款立项评估"></label>'+
      '<label>研究问题与汇报要求<textarea name="question" rows="3" maxlength="1000" placeholder="客户需要做什么决定？你希望报告回答什么？"></textarea></label>'+
      '<section class="project-api-setup"><h2>项目 API</h2><p>全项目共用，顾问、项目经理和委员会均使用这里的设置。</p><details class="api-config"><summary>使用系统 API · 展开可设置自有 API</summary>'+apiFields()+'</details><small>创建后仍可在项目顶部查看和调整。</small></section><details><summary>补充项目说明 <span>选填</span></summary><label class="sr-only" for="project-description">项目说明</label><textarea id="project-description" name="description" rows="2" placeholder="受众、项目背景或审阅重点"></textarea></details></section>'+
      '<section class="create-files" aria-labelledby="create-files-heading"><h2 id="create-files-heading">项目资料</h2><div class="upload-zone" id="project-drop"><span class="upload-symbol" aria-hidden="true">↑</span><div><strong>拖入原始资料</strong><small>支持文本、表格、Word、PDF、PPT 和 JSON，无需整理成固定格式。</small></div><div class="upload-choices"><label class="upload-choice">选择文件<input id="project-files" type="file" multiple accept=".json,.md,.txt,.csv,.tsv,.html,.htm,.xml,.pptx,.docx,.xlsx,.pdf"></label><label class="upload-choice">选择文件夹<input id="project-folder" type="file" webkitdirectory multiple></label></div></div>'+
      '<div id="folder-preview" class="upload-list" aria-live="polite"></div>'+
      '<details class="optional-resources"><summary>网页链接与 PPT 模板（选填）</summary><div class="project-link-fields"><label for="project-source-links">网页链接 <small>选填</small></label><div class="project-link-entry"><input id="project-source-links" type="text" inputmode="url" maxlength="2048" autocomplete="off" spellcheck="false" placeholder="粘贴网页链接" aria-describedby="project-link-hint"><button type="button" class="upload-choice" data-action="add-source-link">添加</button></div><small id="project-link-hint" role="status">最多添加 20 个，创建后可在「原始资料」查看。</small><div id="project-link-list" class="upload-list" aria-label="已添加的网页链接"></div></div>'+
      '<div class="template-row"><div><strong>PPT 模板</strong><small id="selected-template">选填 · 默认沿用站内报告图片的版式</small></div><label class="upload-choice">选择模板<input id="project-template" type="file" accept=".pptx"></label></div></details></section>'+
      '<footer class="create-actions"><span id="create-status" role="status"></span><button type="submit" class="button-primary">创建项目并识别资料 <span aria-hidden="true">↗</span></button></footer></form>'+
      '<div class="workflow-note"><div><strong>确认依据后生成</strong><span>自动识别资料，关键数据与公式由顾问确认</span></div><div><strong>随时沟通与送审</strong><span>建项即可沟通，复核后的报告进入经理审阅与委员会确认</span></div></div></div></main>';
    pendingFiles=[];
    pendingSourceLinks=[];
    if(guide?.step===0&&template){root.querySelector("main").classList.add("tour-start");tourForm();}
  }

  function leaveProject(page) {
    guide=null;closeQuestions();
    if(page==="home"&&s.page!=="home") expandedOverviewProjects.clear();
    if(s.role==="consultant")s.role=null;
    s.project=null;
    s.page=page;
    s.historyVersion=null;
    history.replaceState(null,"",location.pathname+(s.role?"?identity="+s.role:""));
    render();
    window.scrollTo(0,0);
  }
  function newProjectPage() {
    leaveProject("projects");
  }
  function sourceRows() {
    return (s.data.market_cards||[]).map(source=>'<div class="source-row"><span class="source-id">'+esc(source.id||"资料")+'</span><div><strong>'+esc(source.report||source.metric||"导入的市场资料")+'</strong><p>'+esc(source.metric||"")+' · '+esc(source.period||"时期未标")+' · '+esc(source.unit||"单位未标")+'</p></div>'+(source.source_url?'<a href="'+esc(source.source_url)+'" target="_blank" rel="noopener">原文 ↗</a>':'')+'</div>').join("");
  }
  function projectFileRows(files=s.project.source_files||[]) {
    return files.map(file=>'<a class="project-file-row" href="/api/source?role='+s.role+'&project='+encodeURIComponent(s.project.id)+'&path='+encodeURIComponent('sources/'+file.path)+'" target="_blank"><span>'+esc(file.extension.replace(".","").toUpperCase())+'</span><strong>'+esc(file.path)+'</strong><small>'+fmt(file.size)+' B　·　打开原件 ↗</small></a>').join("")||'<p class="empty-note">本项目尚未导入文件夹资料。</p>';
  }
  function artifactGroup(files,title,kind) {
    if(!files?.length) return '<section class="artifact-group"><h3>'+title+'</h3><p class="empty-note">尚未提交。</p></section>';
    return '<section class="artifact-group"><h3>'+title+'</h3>'+files.map((file,index)=>{const url=file.generated?'/api/generated?project='+encodeURIComponent(s.project.id)+'&name='+encodeURIComponent(file.name):'/api/source?role='+s.role+'&project='+encodeURIComponent(s.project.id)+'&path='+encodeURIComponent('submissions/'+(kind==='process'?'process':'result')+'/'+file.path);let preview='';if(file.extension==='.pptx'&&file.text){const pages=file.text.split(/(?=〔第 \d+ 页〕)/).map((text,pageIndex)=>'<article class="pptx-page-preview annotatable" data-content-id="artifact-'+kind+'-'+index+'-page-'+pageIndex+'" data-node="submission-'+(kind==='process'?'process':'result')+'-'+(index+1)+'"><small>汇报页 '+(pageIndex+1)+'</small><pre>'+esc(text.replace(/^〔第 \d+ 页〕\s*/,'').trim())+'</pre></article>').join('');preview='<div class="pptx-report-preview">'+pages+'</div>';}else if(file.text){preview='<pre class="artifact-text">'+esc(file.text)+'</pre>';}else if(file.extension==='.pdf'){preview='<iframe class="artifact-pdf" src="'+url+'"></iframe>';}else{preview='<p class="empty-note">此格式在页面中提供原件查看与下载。</p>';}return '<article class="artifact-card annotatable" data-content-id="artifact-'+kind+'-'+index+'" data-node="submission-'+(kind==='process'?'process':'result')+'-'+(index+1)+'"><header><strong>'+esc(file.name)+'</strong><a href="'+url+'" target="_blank" rel="noopener">打开原件 ↗</a></header>'+preview+'<small>'+fmt(file.size)+' B'+(file.generated?' · 由资料研究流程生成':'')+'</small></article>';}).join('')+'</section>';
  }
  function consultantDeliverables() {
    const submissions=s.submissions||{};
    const upload='<form id="submission-update-form" class="upload-pair"><label>分析过程与依据<input id="update-process-files" type="file" multiple accept=".pdf,.pptx,.docx,.md,.txt,.csv,.json"></label><label>汇报结果<input id="update-result-files" type="file" multiple accept=".pdf,.pptx,.docx,.md,.txt"></label><button class="button-primary">保存材料</button></form>';
    return pageHeading("提交材料","上传汇报和底稿。保存后到「项目待办」送审。")+
      (s.historyVersion?"":upload)+reviewFiles(submissions.process,"process")+
      reviewFiles((submissions.results||[]).filter(file=>!file.generated),"result");
  }

  function generatedDeliverables(showSubmit=true) {
    const files=s.submissions?.generated||[];
    if(!files.length) return '<p class="empty-note">尚未从原始资料生成汇报。可在“资料研究与汇报生成”中选择资料、填写研究要求并生成汇报。</p>';
    return '<div class="report-downloads">'+files.map(file=>'<a class="generated-file" href="/api/generated?project='+encodeURIComponent(s.project.id)+'&case='+encodeURIComponent(s.data.case_id)+'&name='+encodeURIComponent(file.name)+(s.historyVersion?'&version='+encodeURIComponent(s.historyVersion.id):'')+'" target="_blank"><strong>'+esc(file.name)+'</strong><small>打开或下载</small></a>').join('')+'</div>'+(showSubmit&&s.role==='consultant'?sendForReviewButton():'');
  }
  function reportPreview() {
    if(!s.assessment) return artifactGroup(s.submissions?.results,'顾问提交的汇报结果','result');
    const a=s.assessment,data=s.data,market=data.market_cards||[];
    const comparable=market.length>1&&market.every(card=>card.metric===market[0].metric&&card.unit===market[0].unit&&typeof card.value==='number');
    const marketChart=comparable?'<div class="report-market-chart annotatable" data-content-id="report-market-chart" data-node="market">'+market.map((card,index)=>'<div class="report-market-bar"><span>'+esc(card.id||'资料 '+(index+1))+' · '+esc(card.period||'时期未注明')+'</span><i><b style="width:'+card.value/Math.max(...market.map(item=>item.value))*100+'%"></b></i><strong>'+fmt(card.value)+' '+esc(card.unit)+'</strong></div>').join('')+'</div>':'';
    const cards=market.map((card,index)=>'<article class="report-evidence annotatable" data-content-id="report-market-'+index+'" data-node="market"><header><strong>'+esc(card.id||'资料 '+(index+1))+' · '+esc(card.report||card.metric||'市场证据')+'</strong><b>'+esc(card.value??'待核对')+' '+esc(card.unit||'')+'</b></header><p>'+esc(card.metric||'统计对象未注明')+' · '+esc(card.period||'时期未注明')+'</p><a href="'+esc(card.source_url||'#')+'" target="_blank" rel="noopener">'+esc(card.source_url||'来源待补')+'</a></article>').join('');
    const records=s.project.scenarios||[];
    const salesRows=[['盈亏平衡',a.break_even_units,0],...records.map(item=>[fmt(item.sales_units)+' 辆销量',item.sales_units,item.net_contribution_yuan])];
    const maxSales=Math.max(...salesRows.map(item=>item[1]),1);
    const scenarioRows=salesRows.map((item,index)=>'<div class="report-sales-row annotatable" data-content-id="report-sales-'+index+'" data-node="'+(index===0?'breakeven':'sales')+'"><span>'+esc(item[0])+'</span><span class="report-bar"><i style="width:'+item[1]/maxSales*100+'%"></i></span><strong>'+fmt(item[1])+' 辆</strong><b class="'+(item[2]<0?'negative':'positive')+'">'+cash(item[2])+'</b></div>').join('');
    return '<div class="report-document"><article class="report-slide annotatable" data-content-id="report-slide-1" data-node="recommendation"><header><span>01 / 决策建议</span><small>第 1 页 · 预算建议与成立条件</small></header><h2>'+esc(a.recommendation)+' · '+esc(data.question||'改款预算建议')+'</h2><p>'+esc(a.condition)+'</p><div class="report-kpis"><div><small>当前销量输入</small><strong>'+fmt(a.sales_units)+' 辆</strong></div><div><small>三年净贡献</small><strong class="'+(a.net_contribution_yuan<0?'negative':'positive')+'">'+cash(a.net_contribution_yuan)+'</strong></div><div><small>盈亏平衡销量</small><strong>'+fmt(a.break_even_units)+' 辆</strong></div></div><small>判断依据：项目原始资料中的客户假设、已核验市场证据及顾问复核规则。</small></article><article class="report-slide" data-content-id="report-slide-2" data-node="market"><header><span>02 / 市场证据</span><small>统计对象、时期、单位与出处随数据展示</small></header>'+marketChart+'<div class="report-evidence-list">'+(cards.length?cards:'<p class="empty-note">暂无结构化市场证据卡。请从资料原件核验并补录证据。</p>')+'</div><p class="scope-note annotatable" data-content-id="report-market-scope">全国乘用车数据说明整体市场背景，不能单独证明燃油 SUV 细分需求或目标车型的增量销量。部分月资料须保留具体覆盖区间。</p></article><article class="report-slide" data-content-id="report-slide-3" data-node="net"><header><span>03 / 销量与财务试算</span><small>上市后三年相对维持现款的累计增量销量</small></header><div class="report-sales-chart">'+scenarioRows+'</div><p class="formula-row annotatable" data-content-id="report-formula" data-node="breakeven">盈亏平衡销量 = 向上取整（'+fmt(a.one_time_cost_yuan)+' 元 ÷ '+fmt(a.contribution_per_unit_yuan)+' 元／辆）= '+fmt(a.break_even_units)+' 辆。净贡献 = 销量 × 单辆增量贡献 − 一次性投入。</p><small>客户测算来源 '+esc(data.input_source||'项目内客户测算文件')+'。金额为万元显示，单位及计算口径见公式。</small></article><article class="report-slide" data-content-id="report-slide-4" data-node="recommendation"><header><span>04 / 立项前核实</span><small>证据核验结果将触发的决定调整</small></header><div class="report-action-row annotatable" data-content-id="report-check-1"><strong>燃油 SUV 细分需求</strong><p>补充同口径的规模和趋势数据。若细分需求弱于整体乘用车背景，降低销量预期并重算。</p></div><div class="report-action-row annotatable" data-content-id="report-check-2"><strong>目标车型真实增量</strong><p>核实现款销量基线、改款前后对照及竞品证据。若可验证增量低于 '+fmt(a.break_even_units)+' 辆，财务净贡献转负。</p></div><div class="report-action-row annotatable" data-content-id="report-check-3"><strong>投入、单辆贡献和经销商预测</strong><p>核对财务口径和预测依据，修订源头输入后重新生成汇报。</p></div></article></div>';
  }
  function reportWorkspace() {
    const actions=s.historyVersion?"":'<div class="review-links">'+
      (s.assessment?'<button class="button-secondary" data-section="analysis">调整测算</button>':'<button class="button-secondary" data-section="research">生成汇报</button>')+
      sendForReviewButton()+'</div>';
    return pageHeading("当前汇报","核对正文和交付文件，再提交给项目经理。")+
      projectReturnNote()+actions+panel("汇报文件","",generatedDeliverables(false))+
      panel("汇报预览","可选中文字添加批注。",reportPreview());
  }

  const displayTabs=[["images","报告图片"],["reasoning","推导过程"],["graph","资料关系图"],["sources","原始资料"]];
  function resultTabs(tabs,selected) {
    return tabs.map(([id,label])=>'<button type="button" data-result-tab="'+id+'" aria-pressed="'+(selected===id)+'">'+label+(id==="todo"?'<span data-request-inbox>'+requestInboxBadge()+'</span>':'')+'</button>').join("");
  }

  function liveSalesForm(display=false) {
    if((s.role&&!(display&&s.role==="consultant"))||!s.assessment||s.final_report) return "";
    const presets=[["expected","基准"],["breakeven","回本"],["downside","下行"]];
    const buttons=presets.map(([key,label])=>{
      const value=resolveSalesPreset(key,s.assessment,s.data);
      const disabled=Number.isFinite(value)?"":" disabled";
      return '<button type="button" class="sales-preset" data-sales-preset="'+key+'"'+disabled+'>'+label+'</button>';
    }).join("");
    return '<form class="live-sales" id="live-sales"><label for="live-sales-units">销量试算</label><input id="live-sales-units" name="units" type="number" min="0" max="999999999" step="1" required value="'+esc(s.assessment.sales_units)+'"><span>辆</span><div class="live-sales-presets" role="group" aria-label="一键试算">'+buttons+'</div></form>';
  }

  function projectBase(){
    const report=shownReport();
    const sales=s.role==="consultant"&&resultTab==="images"?liveSalesForm(true):"";
    root.innerHTML=workspaceRail("project")+'<main class="create-workspace result-workspace">'+projectHeader(sales)+
      '<div class="result-wrap">'+(annotationOrigin?'<div class="origin-banner"><span>'+(annotationOriginLabel.startsWith('批注修改预览')?'':'批注原文 · ')+esc(annotationOriginLabel)+'</span>'+route("report","返回当前报告")+(s.role==="consultant"&&!s.final_report?route("edit","修改当前报告"):"")+'</div>':"")+'<section class="result-content" id="result-content"></section><section class="result-exports"></section></div></main>';
    renderBaseContent();
  }

  function renderBaseContent(){
    trackWorkspaceNavigation();
    salesNeedsRefresh=false;
    const content=root.querySelector("#result-content");
    if(!content)return;
    const report=shownReport(),general=generalProject(report);
    let html="";
    if(resultTab==="annotations")html=annotationList();
    else if(s.role!=="consultant"&&!reviewReady())html=pageHeading("等待上一步提交","现在可以通过项目沟通联系参与者。");
    else if(s.role!=="consultant"&&["files","history"].includes(resultTab))html=reviewMaterial(resultTab);
    else if(resultTab==="journey")html=journey();
    else if(resultTab==="ledger")html=ledgerMarkup();
    else if(resultTab==="code")html=pipelineCodeMarkup();
    else if(resultTab==="edit")html=pipelineEditMarkup();
    else if(resultTab==="files")html=pipelineFilesMarkup();
    else if(resultTab==="history")html=consultantHistory();
    else if(resultTab==="final")html=finalPanel();
    else if(resultTab==="todo")html=consultantTodo();
    else if(resultTab==="project-work")html=consultantProjectWork();
    else if(resultTab==="images"&&s.project.guided_from_zero&&s.pipeline?.status!=="verified"&&!s.final_report&&!s.manager_review)html=pageHeading("报告尚未生成","先在工作台逐步处理资料，再核验输入、运行代码与复核。")+route("desk","回到工作台","button-primary");
    else if(resultTab==="images")html=(s.role==="consultant"&&!s.final_report?'<div class="report-workbar"><div><h1>展示区</h1><p>选中文字可批注；双击文字可直接修改。</p></div><div><button class="button-secondary" data-workspace-view="desk">返回工作区</button><button class="button-secondary" data-action="toggle-report-edit" aria-pressed="'+(reportEditing?'true':'false')+'" '+(canEditReport()?'':'disabled')+'>'+(reportEditing?'结束修改':'直接修改')+'</button><button class="button-secondary" data-workspace-view="data">核对数据</button>'+sendForReviewButton()+'</div></div>':'')+
      (report.assessment||general?reportImageViewer():artifactGroup(s.submissions?.results,"汇报结果","result"));
    else if(resultTab==="reasoning")html=pageHeading("推导过程","查看上游输入、执行公式与结论之间的关系。")+baseReasoning(report.nodes||s.nodes);
    else if(resultTab==="graph")html=pageHeading("资料关系图","选中一个节点，查看它采用了哪些依据、影响了哪些结果。")+sourceGraph();
    else if(resultTab==="sources")html=pageHeading("原始资料","查看完整原件、原始链接和资料出处。")+'<form id="search-form" class="source-search"><label for="project-search">在本项目中查找</label><div><input id="project-search" name="query" required placeholder="输入关键词、证据编号或数据"><button class="button-secondary">查找依据</button></div></form>'+baseSources();
    else if(resultTab==="comments")html=baseInbox();
    const withTabs=["images","reasoning","graph","sources","ledger","code","files","history","project-work","edit"].includes(resultTab);
    content.innerHTML=(withTabs?displayNavigation():"")+html;
    const current=content.querySelector('.show-tabs [aria-current="page"]');
    if(current)current.parentElement.scrollLeft=Math.max(0,current.offsetLeft-current.parentElement.clientWidth+current.offsetWidth+18);
    if(resultTab==="images"&&(report.assessment||general))showReportImages(report);
    if(activeTour()&&guide.step>=10&&resultTab==="images")content.querySelector(".show-tabs")?.insertAdjacentHTML("afterend",pipelineCheckMarkup());
    prefill();
    if(s.project.demo_archive&&!qaOpen)content.querySelectorAll("form:not(#search-form):not(.response-form):not([data-request-follow-up]),[data-forward],[data-qa-forward]").forEach(n=>n.remove());
    const downloads=root.querySelector(".result-exports");
    downloads.hidden=resultTab!=="images"||!reviewReady();
    downloads.innerHTML=downloads.hidden?"":(deliveryAction()?'<div class="delivery-inline">'+deliveryAction()+'</div>':"")+reportDownloads();
    highlightResult();showInlineComment();prepareContentAnchors();
    root.querySelectorAll("[data-workspace-view]").forEach(b=>{
      if(b.classList.contains("rail-destination")){b.classList.toggle("current",b.dataset.workspaceView===activeWorkspaceView());b.setAttribute("aria-current",b.dataset.workspaceView===activeWorkspaceView()?"page":"false");}
    });
  }

  function disclosure(action,label,collapsed,id) {
    return '<button type="button" class="view-disclosure" data-action="'+action+'" aria-controls="'+id+'" aria-expanded="'+!collapsed+'">'+(collapsed?"展开":"收起")+label+'</button>';
  }

  function legacyDisplayNavigation() {
    const label=displayTabs.find(([id])=>id===resultTab)?.[1]||"";
    return '<div class="display-navigation"><nav id="display-navigation" class="result-subtabs" aria-label="项目展示内容" '+(displayCollapsed?"hidden":"")+'>'+resultTabs(displayTabs,resultTab)+'</nav>'+
      (displayCollapsed?'<span class="view-current">'+esc(label)+'</span>':'')+disclosure("toggle-display-nav","展示导航",displayCollapsed,"display-navigation")+'</div>';
  }

  function answerParagraphs(answer){
    // Suppress repetitions that differ only by a leading source attribution.
    const seen=new Set();
    return answer.blocks.filter(line=>{
      const text=line.trim().replace(/^(?:委员会确认稿|经理批准稿|顾问送审稿|送审稿|最终报告)(?:明确)?(?:指出|显示|表明)[，,：:]/,"").replace(/^(?:委员会最终确认的|委员会确认的)/,"").replace(/\s+/g,"");
      if(seen.has(text))return false;
      seen.add(text);return true;
    });
  }
  function questionReference(ref) {
    let control="";
    if(ref.path){
      const generated=ref.path.startsWith("generated/");
      const query=new URLSearchParams({role:s.role,project:s.project.id,[generated?"name":"path"]:generated?ref.path.slice(10):ref.path});
      control='<a href="/api/'+(generated?"generated":"source")+'?'+esc(query)+'" target="_blank" rel="noopener">打开文件 ↗</a>';
    } else if(ref.node&&s.role==="consultant") control='<button class="text-button" type="button" data-qa-node="'+esc(ref.node)+'">查看推导 ↗</button>';
    else if(ref.comment&&s.role==="consultant") control='<button class="text-button" type="button" data-qa-comment="'+esc(ref.comment)+'">查看沟通 ↗</button>';
    else if(ref.tab&&s.role==="consultant") control='<button class="text-button" type="button" data-result-tab="'+esc(ref.tab)+'">查看成果 ↗</button>';
    if(/^https?:\/\//i.test(ref.url||"")) control+='<a href="'+esc(ref.url)+'" target="_blank" rel="noopener">查看原文 ↗</a>';
    return '<section class="qa-reference"><header><strong>'+esc(ref.label)+'</strong><span class="qa-reference-links">'+control+'</span>'+'</header><p>'+esc(ref.excerpt)+'</p>'+
      (ref.source?'<small>'+esc(ref.source)+'</small>':'')+'</section>';
  }

  function qaDraftKey(chat) {
    return s.project.id+":"+s.role+":"+chat.id;
  }

  function questionInboxBadge() {
    if(qaInboxContext!==s.project?.id+":"+s.role) return "";
    return unreadBadge(qaChats.filter(item=>questionUnread(item)).length);
  }

  function questionUnread(chat, index=null) {
    const key="fieldnote-qa-read:"+qaDraftKey(chat);
    if(s.project?.demo_archive&&!localStorage.getItem(key)){
      const ended=s.final_report?.completed_at||"";
      const historical=chat.messages.reduce((n,m,i)=>m.created_at&&ended&&m.created_at<=ended?i:n,-1);
      if(historical>=0)localStorage.setItem(key,String(historical));
    }
    const seen=Number(localStorage.getItem(key)??-1);
    const incoming=message=>message.role!==s.role||!!message.answer;
    return index===null?chat.messages.some((message,i)=>incoming(message)&&i>seen):
      index>seen&&incoming(chat.messages[index]);
  }

  function currentChat() {
    return qaChats.find(chat=>chat.id===qaChatId);
  }

  function renderQuestionPage() {
    root.innerHTML=workspaceRail("project")+'<main class="create-workspace result-workspace">'+projectHeader(
      '')+'<div class="result-wrap"><section class="project-qa" id="qa-workspace"></section></div></main>';
    renderQuestionContent();
  }

  let qaHighlightedKey='',qaHighlightIndices=new Set();
  const discussionModeKey=chat=>'fieldnote-discussion-mode:'+qaDraftKey(chat);
  function discussionMode(chat){return localStorage.getItem(discussionModeKey(chat))||chat.mode||'ask';}
  function discussionGroupOpen(status){return localStorage.getItem('fieldnote-discussion-group:'+s.project.id+':'+s.role+':'+status)!=='closed'&&(status==='active'||localStorage.getItem('fieldnote-discussion-group:'+s.project.id+':'+s.role+':'+status)==='open');}
  function renderQuestionContent(){
    const content=root.querySelector('#qa-workspace');if(!content)return;
    if(!qaChatId&&!composeOpen&&qaChats.length)qaChatId=(qaChats.find(c=>questionUnread(c)&&!c.completed_at)||qaChats.find(c=>questionUnread(c))||qaChats.find(c=>!c.completed_at)||qaChats[0]).id;
    const chat=currentChat(),busy=chat&&qaPending.has(chat.id);
    if(chat&&!composeOpen){
      const key=qaDraftKey(chat);
      if(qaHighlightedKey!==key){qaHighlightedKey=key;qaHighlightIndices=new Set();}
      chat.messages.forEach((m,i)=>{if(questionUnread(chat,i))qaHighlightIndices.add(i);});

    }
    const people=items=>items.map(k=>roles[k][0]).join('、');
    const listItem=c=>'<button type="button" class="discussion-item '+(c.id===qaChatId&&!composeOpen?'current':'')+'" data-qa-chat="'+esc(c.id)+'"><strong>'+esc(c.title)+(questionUnread(c)?'<i aria-label="新消息"></i>':'')+'</strong><small>'+esc(c.mode==='message'?'参与者留言':'问项目助手')+' · '+esc(people(c.participants))+'</small></button>';
    const list=[['active','进行中'],['completed','已完成']].map(([key,label])=>{
      const items=qaChats.filter(c=>!!c.completed_at===(key==='completed'));
      return '<details class="discussion-group" data-discussion-group="'+key+'" '+(discussionGroupOpen(key)?'open':'')+'><summary>'+label+' <small>'+items.length+'</small></summary>'+items.map(listItem).join('')+(items.length?'':'<p class="discussion-none">暂无对话</p>')+'</details>';
    }).join('');
    const create='<form id="qa-create" class="discussion-create"><h2>新建项目对话</h2><label>对话名称<input name="title" maxlength="80" placeholder="想讨论什么？" required></label><fieldset class="discussion-mode-choice"><legend>对话方式</legend><label><input type="radio" name="mode" value="ask" checked>问项目助手</label><label><input type="radio" name="mode" value="message">参与者留言</label></fieldset><fieldset><legend>参与者</legend>'+Object.entries(roles).map(([role,info])=>'<label><input type="checkbox" name="participants" value="'+role+'" '+(role===s.role?'checked disabled':'')+'>'+esc(info[0])+(role===s.role?'（你）':'')+'</label>').join('')+'</fieldset><p class="audience-hint">只选择自己时，仅当前身份可见。对话方式会保留，进入后也可以手动切换。</p><div><button class="button-primary">创建对话</button><button type="button" class="button-secondary" data-action="cancel-qa-create">取消</button></div></form>';
    const firstNew=qaHighlightIndices.size?Math.min(...qaHighlightIndices):-1;
    const messages=chat?.messages.map((m,i)=>(i===firstNew?'<div class="discussion-new-divider">以下为新消息</div>':'')+'<article class="discussion-turn '+(m.role===s.role?'mine':'')+(qaHighlightIndices.has(i)?' is-new':'')+'"><div class="discussion-message"><header><small>'+esc(roles[m.role][0])+(qaHighlightIndices.has(i)?' · 新消息':'')+'</small><button type="button" class="text-button" data-qa-forward="'+i+'" aria-label="转发这条消息">转发</button></header><p>'+esc(m.text)+'</p>'+(m.forwarded_from?'<small>转发自 '+esc(m.forwarded_from.title)+'</small>':'')+'</div>'+(m.answer?'<div class="discussion-answer"><strong>项目助手</strong>'+answerParagraphs(m.answer).map(t=>'<p>'+esc(t)+'</p>').join('')+(m.answer.references?.length?'<details class="qa-references"><summary>查看依据 · '+m.answer.references.length+'</summary>'+m.answer.references.map(questionReference).join('')+'</details>':'')+'</div>':'')+'</article>').join('')||'';
    const mode=chat?discussionMode(chat):'ask';
    const stateAction=chat?.creator===s.role?'<button type="button" class="button-secondary" data-chat-lifecycle="'+(chat.completed_at?'reopen':'complete')+'">'+(chat.completed_at?'重新打开':chat.mode==='message'?'结束沟通':'归档对话')+'</button>':'';
    const composer=chat?.completed_at?'<footer class="discussion-closed">这段对话已完成，记录保留。'+(chat.creator===s.role?'需要继续时可重新打开。':'由发起者重新打开后可继续。')+'</footer>':'<form id="project-qa-form" class="discussion-composer"><textarea id="qa-question" name="question" rows="3" maxlength="1000" placeholder="'+(mode==='message'?'给参与者留言…':'关于这个项目，想问助手什么？')+'" required>'+esc(chat&&qaDrafts.get(qaDraftKey(chat))||'')+'</textarea><footer><label><select name="mode" aria-label="发送方式"><option value="ask" '+(mode==='ask'?'selected':'')+'>问项目助手</option><option value="message" '+(mode==='message'?'selected':'')+'>参与者留言</option></select></label><span id="qa-status" role="status">'+(busy?'正在核对项目依据…':'')+'</span><button class="button-primary" '+(busy?'disabled':'')+'>发送 ↑</button></footer></form>';
    const thread=chat?'<header class="discussion-heading"><div><h2>'+esc(chat.title)+'</h2><small>'+esc(people(chat.participants))+' · '+(chat.completed_at?'已完成':chat.participants.length===1?'当前身份可见':'共同查看')+'</small></div>'+stateAction+'</header><div class="discussion-log">'+(messages||'<div class="discussion-empty"><strong>'+(mode==='message'?'给参与者留言':'向项目助手提问')+'</strong><p>'+(mode==='message'?'留言只发送给选定的参与者，助手不会自动回复。':'助手会结合这个项目的资料和处理记录回答。')+'</p></div>')+'</div>'+composer:'<div class="discussion-empty"><h2>项目沟通</h2><p>新建一段对话，选择沟通方式和参与者。</p><button class="button-primary" data-action="new-qa-chat">新建对话</button></div>';
    content.innerHTML='<header class="qa-page-head"><h1>项目沟通</h1><button class="text-button" data-action="read-all" '+(unreadAll()?'':'hidden')+'>全部标为已读</button></header><p class="qa-error" role="status">'+esc(qaError)+'</p><div class="discussion-layout"><aside class="discussion-sidebar"><button class="button-secondary discussion-new" data-action="new-qa-chat">＋ 新建对话</button>'+list+'</aside><section class="discussion-main">'+(composeOpen?create:thread)+'</section></div>';
    renderInboxBadge();collaborationPrefill();
    const highlight=content.querySelector('.discussion-new-divider');
    if(highlight)highlight.scrollIntoView({block:'nearest'});
    const paintedKey=chat?qaDraftKey(chat):null;
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      if(chat&&qaOpen&&!composeOpen&&qaHighlightedKey===paintedKey&&!document.hidden&&document.hasFocus()&&!document.querySelector('dialog[open],.scrim')){
        markThread(chat);renderInboxBadge();
      }
    }));
  }

  function apiFields(model={}){
    return '<div class="api-fields"><p>全项目成员共用。主模型用于工作台和项目助手；生成正式报告前，需另外配置不同的模型独立复核。</p>'+
      '<label>服务地址<input type="url" name="base_url" value="'+esc(model.base_url||"")+'" placeholder="https://api.openai.com/v1"></label>'+
      '<label>主模型 ID<input name="model" value="'+esc(model.custom?model.model:"")+'" placeholder="服务商提供的模型名称"></label>'+
      '<label>独立复核模型 ID<input name="reviewer" value="'+esc(model.reviewer||"")+'" placeholder="选填；正式报告生成前需配置"></label>'+
      '<label>API Key<input name="api_key" type="password" autocomplete="new-password" placeholder="已保存的密钥可留空沿用"></label></div>';
  }
  async function createGuidedProject(form){
    if(tourBusy)return;
    tourBusy=true;
    const button=form.querySelector('[type="submit"]');button.disabled=true;
    try{
      const values=Object.fromEntries(new FormData(form));
      const config=Object.fromEntries(["base_url","model","api_key","reviewer"].map(k=>[k,values[k]?.trim()||""]));
      const g=guide;
      if(g.id){
        if(Object.values(config).some(Boolean)){
          if(!config.base_url||!config.model)throw Error("请补齐项目 API 的服务地址和主模型。");
          await api("/api/project-qa/settings","POST",{...config,project_id:g.id,role:"consultant"});
        }
        g.step=1;g.backtracking=(g.frontier??1)>1;saveTour();await visitStep();return;
      }
      const payload={role:"consultant"};
      if(Object.values(config).some(Boolean)){
        if(!config.base_url||!config.model||!config.api_key)throw Error("请补齐项目 API 的服务地址、主模型和密钥。");
        payload.project_ai=config;
      }
      const response=await api("/api/demo-project","POST",payload);
      g.id=response.project.id;g.step=1;g.frontier=1;g.scope=template.scope_note;saveTour();
      await openProject(g.id,"consultant");
    }catch(e){toast(e.message,true);}
    finally{tourBusy=false;button.disabled=false;}
  }
  async function showModelSettings(){
    const pid=s.project.id,role=s.role;
    if(document.querySelector("#qa-settings"))return;
    if(role!=="consultant"){
      const info=await api("/api/project-qa/status?project="+encodeURIComponent(pid));
      if(s.project?.id!==pid)return;
      document.body.insertAdjacentHTML("beforeend",'<div class="scrim"><section class="dialog"><header><h2>项目 API</h2><button class="close-button" data-action="close-dialog">×</button></header><p>主模型 '+esc(info.model||"尚未设置")+'</p><p>独立复核 '+esc(info.active_reviewer||"尚未设置")+'</p><p>全项目共用，由咨询顾问管理。请切换为咨询顾问后修改。</p></section></div>');return;
    }
    document.body.insertAdjacentHTML("beforeend",'<div class="scrim"><section class="dialog api-settings-dialog" role="dialog" aria-modal="true" aria-labelledby="qa-settings-title"><header><h2 id="qa-settings-title">项目 API</h2><button type="button" class="text-button" data-action="close-dialog">← 返回上一步</button></header><form class="qa-form" id="qa-settings" autocomplete="off"><small data-api-info>全项目成员共用，测试通过后保存并启用。</small>'+apiFields()+'<p class="qa-error" role="status"></p><div><button class="button-primary">测试连接并启用</button><button type="submit" class="button-secondary" value="reset" formnovalidate hidden>恢复系统默认</button></div></form></section></div>');
    const form=document.querySelector("#qa-settings");
    form.insertAdjacentHTML("afterbegin",'<p class="api-transport" data-api-transport role="status"></p>');
    form.querySelectorAll("input").forEach(input=>input.addEventListener("input",()=>form.dataset.changed="true",{once:true}));
    try{
      const info=await api("/api/project-qa/status?project="+encodeURIComponent(pid));
      if(!form.isConnected||s.project?.id!==pid)return;
      form.querySelector("[data-api-info]").textContent=(info.custom?"已保存项目 API":"尚未设置项目 API")+(info.model?" · "+info.model:"");
      if(!form.dataset.changed){
        for(const key of ["base_url","model","reviewer"])form.elements[key].value=(key==="model"&&!info.custom?"":info[key])||"";
      }
      form.querySelector('[value="reset"]').hidden=!info.custom;
    }catch(error){if(form.isConnected)form.querySelector(".qa-error").textContent=error.message;}
  }

  function configIsSchool(form){
    try{return new URL(form.elements.base_url.value).hostname==='aiapi.usst.edu.cn';}catch{return false;}
  }
  async function submitModelSettings(event) {
    event.preventDefault();
    const form=event.target;
    const button=event.submitter||form.querySelector("button");
    const notice=form.querySelector(".qa-error");
    button.disabled=true;
    const reset=button.value==="reset";button.textContent="正在处理…";
    notice.textContent="";notice.classList.add("is-progress");
    try {
      const config=Object.fromEntries(new FormData(form));
      if(!reset&&window.FIELDNOTE_BROWSER){
        notice.textContent='正在检查连接方式…';
        const connection=await FIELDNOTE_BROWSER.connectAPI(config.base_url);
        const transport=form.querySelector('[data-api-transport]');
        if(transport)transport.textContent=connection.local?'通过这台电脑的本地连接服务访问学校 API':'浏览器直接连接 API';
        const pending=()=>{notice.textContent=FIELDNOTE_BROWSER.booted?'正在验证主模型与复核模型，请稍候…':FIELDNOTE_BROWSER.progress+'；环境就绪后会自动测试 API。';};
        pending();window.addEventListener('fieldnote-runtime-status',pending);
        try{await FIELDNOTE_BROWSER.ready;}finally{window.removeEventListener('fieldnote-runtime-status',pending);}
      }
      notice.textContent=reset?'正在恢复配置…':'正在验证主模型'+(config.reviewer?'及独立复核模型':'')+'…';
      qaModel=await api("/api/project-qa/settings","POST",reset?{reset:true}:config);
      qaRequest++;
      await refreshPipeline(false);
      form.reset();
      if(form.isConnected) removeDialog();
      const status=root.querySelector("#qa-model-status");
      if(status) status.textContent="AI 模型 · "+qaModel.model;
      toast(reset?"已恢复系统默认模型":"项目 API 已启用 · "+qaModel.model+(qaModel.active_reviewer?" · 独立复核已连接":" · 独立复核待配置"));
    } catch(error) {
      notice.classList.remove("is-progress");notice.textContent=error.message;
      if(configIsSchool(form)&&window.FIELDNOTE_BROWSER&&!form.querySelector('[data-connector-download]')){
        const link=document.createElement('a');link.href='local-api-bridge.zip';link.download='FIELDNOTE_学校API本地连接.zip';
        link.dataset.connectorDownload='';link.textContent='下载学校 API 本地连接服务';link.className='api-connector-download';
        notice.after(link);
      }
    } finally {
      button.disabled=false;
      button.textContent=reset?"恢复系统默认":"测试连接并启用";
    }
  }

  async function refreshQuestions() {
    const {project,role}=s;
    const token=++qaRequest;
    const query=new URLSearchParams({project:project.id,role});
    const [listing,model]=await Promise.all([api("/api/project-qa/chats?"+query),qaOpen?api("/api/project-qa/status?"+query):Promise.resolve(qaModel)]);
    if(token!==qaRequest||s.project?.id!==project.id||s.role!==role) return;
    const context=project.id+":"+role;
    if(context===qaInboxContext&&JSON.stringify(listing.chats)===JSON.stringify(qaChats)&&JSON.stringify(model)===JSON.stringify(qaModel)) return;
    const editing=qaOpen&&((composeOpen&&root.querySelector('#qa-create input[name="title"]')?.value)||root.querySelector("#qa-question")?.value||root.querySelector(".qa-references[open]")||root.querySelector(".request-list :focus"));
    const previousUnread=context===qaInboxContext?unreadTotal():null;
    qaInboxContext=context;
    qaChats=listing.chats;
    if(previousUnread!==null&&!qaOpen&&unreadTotal()>previousUnread)toast('项目沟通有新消息');
    qaModel=model;
    renderInboxBadge();
    if(!qaOpen&&s.page==='base'&&resultTab==='todo'&&!root.querySelector('textarea:focus,input:focus')&&!window.getSelection()?.toString())renderBaseContent();
    if(editing)return;
    if(qaChatId&&!currentChat()) qaChatId=null;
    renderQuestionContent();
  }

  async function sendQuestion(event) {
    event.preventDefault();
    const form=event.target;
    const creating=form.id==="qa-create";

    const chat=currentChat();
    const formData=new FormData(form);
    const id=s.project.id, role=s.role;
    const action=creating?"create":formData.get("mode")||event.submitter?.value||"ask";
    const draftKey=chat?qaDraftKey(chat):null;
    const pending=creating?"create":chat?.id;
    if(!pending||qaPending.has(pending)) return;
    const payload=creating?{title:formData.get("title"),mode:formData.get("mode")||"ask",participants:formData.getAll("participants")}:
      {chat_id:chat.id,question:formData.get("question")};
    qaPending.add(pending);
    qaRequest++;
    form.querySelectorAll('button').forEach(button=>button.disabled=true);
    const status=form.querySelector("#qa-status");
    if(status) status.textContent=action==="ask"?"正在整理项目依据…":"正在发送…";
    let updated;
    try {
      updated=(await api("/api/project-qa","POST",{action,project_id:id,role,...payload})).chat;
    } catch(error) {
      if(qaOpen&&s.project?.id===id&&s.role===role){
        qaError=error.message;
        const notice=root.querySelector(".qa-error");
        if(notice) notice.textContent=qaError;
      }
    } finally {
      qaPending.delete(pending);
      form.querySelectorAll('button').forEach(button=>button.disabled=false);
      if(status) status.textContent="";
    }
    if(updated&&!creating&&qaDrafts.get(draftKey)===payload.question) qaDrafts.delete(draftKey);
    if(!updated||!qaOpen||s.project?.id!==id||s.role!==role) return;
    qaChats=creating?[...qaChats,updated]:qaChats.map(item=>item.id===updated.id?updated:item);
    if(creating){
      qaCreating=false;composeOpen=false;msgOpen=true;
      qaChatId=updated.id;
    }
    qaError="";
    if(qaChatId===updated.id){
      renderQuestionContent();
      root.querySelector("#qa-question")?.focus({preventScroll:true});
    }
  }

  const commentAIDrafts=new Map(),commentAIPending=new Set();
  async function openCommentAI(id){
    if(s.role!=='consultant')return;
    const existing=document.querySelector('#comment-ai-panel');
    if(existing){if(existing.open&&existing.dataset.comment===id)return;existing.close();existing.remove();}
    const comment=s.comments.find(c=>c.id===id);if(!comment)return;
    const pid=s.project.id,key=pid+':'+id;
    const panel=document.createElement('dialog');panel.id='comment-ai-panel';panel.dataset.comment=id;
    panel.setAttribute('aria-labelledby','comment-ai-title');
    panel.innerHTML='<header><div><small>项目批注</small><h2 id="comment-ai-title">AI 处理批注</h2></div><button type="button" class="text-button" data-ai-close>← 返回原文</button></header>'+
      '<div class="comment-ai-context"><p>'+esc(comment.text)+'</p>'+(comment.selected_text?'<details><summary>原文</summary><blockquote>'+esc(comment.selected_text)+'</blockquote></details>':'')+'</div>'+
      '<div class="comment-ai-log" aria-live="polite"></div><p class="comment-ai-status" role="status"></p><div class="comment-ai-actions"></div>'+
      '<form class="comment-ai-composer"><textarea name="text" rows="3" maxlength="3000" required placeholder="告诉 AI 具体怎么改，也可以继续补充要求…"></textarea><footer><small>结合这条批注和项目资料</small><button class="button-primary">发送 ↑</button></footer></form>';
    document.body.append(panel);panel.showModal();
    const log=panel.querySelector('.comment-ai-log'),notice=panel.querySelector('.comment-ai-status'),actions=panel.querySelector('.comment-ai-actions'),form=panel.querySelector('form'),input=form.elements.text;
    input.value=commentAIDrafts.get(key)||'';input.oninput=()=>commentAIDrafts.set(key,input.value);
    let info=null,pollTimer;
    panel.onclose=()=>{clearTimeout(pollTimer);panel.remove();};
    panel.querySelector('[data-ai-close]').onclick=()=>panel.close();
    function error(err){notice.classList.add('is-error');notice.textContent=err.message;}
    function display(){
      if(!panel.isConnected||!info)return;
      log.innerHTML=info.messages.map(m=>'<div class="comment-ai-turn '+(m.role==='user'?'mine':'')+'"><small>'+(m.role==='user'?'你':'项目 AI')+'</small><p>'+esc(m.text)+'</p></div>').join('')+
        (info.proposal?.replacement?'<div class="comment-ai-proposal"><small>建议替换为</small><p>'+esc(info.proposal.replacement)+'</p></div>':'');
      const running=info.proposal?.status==='running',busy=commentAIPending.has(key)||running;
      form.querySelector('button').disabled=input.disabled=busy||info.closed;
      if(!notice.classList.contains('is-error'))notice.textContent=busy?(running?'正在应用修改并独立复核…':'AI 正在结合原文整理修改建议…'):info.proposal?.result||
        (info.signed?'已签收项目可保存处理建议并回复，原报告保留。':info.proposal&&!info.can_apply?'可继续讨论，或将处理建议回复给提出者。':'');
      actions.innerHTML=info.proposal&&!info.closed?'<button type="button" class="button-secondary" data-ai-reply '+(busy?'disabled':'')+'>保存建议并回复</button>'+
        (info.can_apply?'<button type="button" class="button-primary" data-ai-apply '+(busy?'disabled':'')+'>应用到报告并复核</button>':''):'';
      log.scrollTop=log.scrollHeight;collaborationModal();
      if(running){clearTimeout(pollTimer);pollTimer=setTimeout(()=>load().catch(error),1200);}
    }
    async function load(){
      info=await api('/api/comment-ai?'+new URLSearchParams({project:pid,comment:id,role:'consultant'}));display();
      if(info.proposal?.status==='applied'){
        const response=await api('/api/project?'+new URLSearchParams({id:pid,role:'consultant'}));
        if(s.project?.id===pid&&s.role==='consultant'){
          Object.assign(s,response);annotationOrigin=null;openCommentId=id;if(s.page==='base'){resultTab='images';render();}renderInboxBadge();
        }
      }
    }
    async function send(text){
      if(commentAIPending.has(key))return;
      commentAIPending.add(key);notice.classList.remove('is-error');display();
      try{
        info=await api('/api/comment-ai','POST',{project_id:pid,role:'consultant',comment_id:id,action:'ask',text});
        input.value='';commentAIDrafts.delete(key);
      }catch(err){error(err);}
      finally{commentAIPending.delete(key);display();input.focus();if(activeCollaboration())void refreshCollaboration().catch(()=>{});}
    }
    form.onsubmit=e=>{e.preventDefault();const text=input.value.trim();if(text)void send(text);};
    input.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();form.requestSubmit();}};
    actions.onclick=async e=>{
      const button=e.target.closest('button');if(!button||button.disabled)return;
      const action=button.hasAttribute('data-ai-apply')?'apply':'reply';button.disabled=true;notice.classList.remove('is-error');
      try{
        info=await api('/api/comment-ai','POST',{project_id:pid,role:'consultant',comment_id:id,action,
          text:action==='reply'?[info.proposal.answer,info.proposal.replacement?'建议文字：'+info.proposal.replacement:''].filter(Boolean).join('\n\n'):undefined});
        display();
        if(action==='apply')await load();
        if(activeCollaboration())await refreshCollaboration();
        if(action==='reply'){
          await refreshRequests();toast('已将处理建议回复给批注提出者');panel.close();
        }
      }catch(err){error(err);button.disabled=false;}
    };
    try{await load();}
    catch(err){error(err);}
    if(panel.isConnected)input.focus();
    collaborationModal();
  }

  const assistantDraft=new Map(),agentPending=new Set();
  function assistantChat(){
    if(document.querySelector("#agent-panel"))return;
    const pid=s.project.id,role=s.role,key=pid+":"+role;
    const scope=role==="consultant"?"可参考原件、白板、核验和审阅记录":!reviewReady()?"当前可参考项目进度和已参与的沟通":role==="manager"?"可参考送审稿、依据和审阅记录":"可参考批准稿、决策依据和交付记录";
    const panel=document.createElement("dialog");
    panel.id="agent-panel";
    panel.setAttribute("aria-labelledby","agent-heading");
    const prompts=role==="consultant"?["有哪些数据还要核对？","结论是怎么得出的？"]:!reviewReady()?["当前进度如何？","我有哪些待办？"]:role==="manager"?["哪些结论还缺证据？","梳理关键假设和风险"]:["最终建议是什么？","哪些条件会改变结论？"];
    panel.innerHTML='<header><div><h2 id="agent-heading">'+railIcon("agent")+'项目助手</h2><small>'+esc(visibleProjectTitle())+'</small></div><button type="button" class="agent-back" aria-label="返回上一步，关闭项目助手">← 返回上一步</button></header>'+
      '<div class="agent-log" aria-live="polite"></div><form id="private-ask"><div>'+prompts.map(q=>'<button type="button" class="agent-prompt">'+q+'</button>').join("")+'</div><textarea required rows="3" maxlength="1000" aria-label="询问项目助手" placeholder="关于这个项目，你想了解什么？"></textarea>'+
      '<footer><small>仅当前身份可见 · '+esc(roles[role][0])+'</small><button class="button-primary">提问 ↑</button></footer></form>';
    document.body.append(panel);
    const log=panel.querySelector(".agent-log"),form=panel.querySelector("form"),input=form.querySelector("textarea"),send=form.querySelector(".button-primary");
    input.value=assistantDraft.get(key)||"";
    input.oninput=()=>assistantDraft.set(key,input.value);
    panel.onclose=()=>panel.remove();
    panel.onclick=e=>{
      if(e.target.closest("header>button,[data-qa-node],[data-qa-comment],[data-result-tab]"))panel.close();
      if(e.target.classList.contains("agent-prompt")){input.value=e.target.textContent;input.oninput();input.focus();}
      if(e.target===panel&&e.clientX<panel.getBoundingClientRect().left)panel.close();
    };
    const current=shownReport(),assessment=current?.assessment;
    const summary=assessment?.sales_units!=null?fmt(assessment.sales_units)+" 辆 · "+cash(assessment.net_contribution_yuan)+" · "+assessment.recommendation:
      current?.data?.report_sections?.[0]?.body||current?.data?.question||"当前还没有收到可审阅的报告。";
    const label=s.final_report?"委员会确认稿":role==="manager"?"顾问送审稿":role==="committee"?"经理批准稿":"当前工作稿";
    const preview='<div class="agent-brief"><small>'+esc(label)+'</small><p>'+esc(summary)+'</p></div>';
    function display(messages){
      log.innerHTML=preview+'<p class="agent-context">'+scope+'。回答会列出引用的项目依据。'+'</p>'+
        messages.map(({text,answer})=>'<p class="agent-q">'+esc(text)+'</p><article><b>项目助手</b>'+answerParagraphs(answer).map(b=>'<p>'+esc(b)+'</p>').join("")+
          (answer.references?.length?'<details><summary>回答依据 · '+answer.references.length+'</summary>'+answer.references.map(questionReference).join("")+'</details>':"")+'</article>').join("");
      if(agentPending.has(key))log.insertAdjacentHTML("beforeend",'<p>正在核对项目依据…</p>');
      log.scrollTop=log.scrollHeight;
    }
    let messages=[],loaded=false;
    function error(err){const p=document.createElement("p");p.className="qa-error";p.textContent=err.message;log.append(p);log.scrollTop=log.scrollHeight;}
    const refresh=async()=>{
      const result=await api("/api/assistant?"+new URLSearchParams({project:pid,role}));
      messages=result.messages;loaded=true;display(messages);send.disabled=agentPending.has(key);
    };
    panel.showModal();input.focus();send.disabled=true;
    refresh().catch(error);
    input.onkeydown=e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.isComposing){e.preventDefault();form.requestSubmit();}};
    form.onsubmit=async e=>{
      e.preventDefault();const question=input.value.trim();
      if(!question||agentPending.has(key)||!loaded)return;
      agentPending.add(key);send.disabled=input.disabled=true;display(messages);
      try{
        const result=await api("/api/project-qa","POST",{action:"assistant",project_id:pid,role,question});
        messages.push(result.message);input.value="";assistantDraft.delete(key);
      }catch(err){agentPending.delete(key);display(messages);error(err);return;}
      finally{
        agentPending.delete(key);send.disabled=input.disabled=false;input.focus();
        if(!panel.open)document.querySelector("#agent-panel")?.dispatchEvent(new Event("agent-update"));
      }
      display(messages);
    };
    panel.addEventListener("agent-update",()=>refresh().catch(error));
  }
  function openQuestions(chatId=null) {
    if(qaOpen){if(chatId&&qaChatId!==chatId){qaChatId=chatId;composeOpen=false;qaHighlightedKey='';}renderQuestionContent();return refreshQuestions();}
    qaChats=[];
    qaChatId=chatId;
    qaModel=null;
    qaOpen=true;msgOpen=true;qaHighlightedKey='';qaHighlightIndices=new Set();
    render();
    window.scrollTo(0,0);
    return refreshQuestions().catch(error=>toast(error.message,true));
  }

  function closeQuestions() {
    qaOpen=false;composeOpen=false;
    qaCreating=false;
    qaError="";
    qaRequest++;
  }

  function refreshSalesContent() {
    if(salesNeedsRefresh&&s.page==="base") { salesNeedsRefresh=false; renderBaseContent(); }
  }

  function saveSales(input) {
    if(!input.reportValidity()) return;
    const projectId=s.project.id;
    const caseId=s.data.case_id;
    const units=input.valueAsNumber;
    salesUpdate=salesUpdate.then(async()=>{
      if(s.project?.id!==projectId||s.data.case_id!==caseId||s.assessment.sales_units===units) return;
      const response=await api("/api/current-sales","POST",{project_id:projectId,case_id:caseId,sales_units:units});
      if(s.page!=="base"||s.project?.id!==projectId||s.data.case_id!==caseId) return;
      Object.assign(s,response,{role:"consultant"});
      if(input.valueAsNumber===units) input.value=String(s.assessment.sales_units);
      salesNeedsRefresh=true;
      if(!window.getSelection()?.toString().trim()&&!document.querySelector(".annotation-dialog")) refreshSalesContent();
    }).catch(error=>{
      toast(error.message,true);
      if(input.isConnected&&input.valueAsNumber===units) input.value=String(s.assessment.sales_units);
    });
  }

  function applySalesPreset(button) {
    if(!button||button.disabled) return;
    const form=button.closest("#live-sales");
    const input=form&&form.querySelector("#live-sales-units");
    if(!input) return;
    const value=resolveSalesPreset(button.dataset.salesPreset,s.assessment,s.data);
    if(!Number.isFinite(value)){toast("当前资料缺少该试算口径。",true);return;}
    input.value=String(value);
    if(input.reportValidity()) saveSales(input);
  }

  function nodeDetail(node) {
    const url=node.url&&/^https?:\/\//i.test(node.url)?'<a href="'+esc(node.url)+'" target="_blank" rel="noopener">查看来源 ↗</a>':'';
    return '<strong>'+esc(node.label)+'</strong><p>'+esc(node.description)+'</p><small>依据　'+esc(node.source)+'</small>'+url;
  }

  function baseSources() {
    const interpreted=(s.final_report?.nodes||s.nodes).find(node=>node.id==="requirements");
    return '<article class="graph-detail" data-node="input"><h2>原始研究要求</h2><p>'+esc(s.final_report?.data.question||s.data.question)+'</p></article>'+
      (interpreted?'<article class="graph-detail" data-node="requirements"><h2>需求解读</h2>'+nodeDetail(interpreted)+'</article>':'')+
      '<article class="graph-detail"><h2>原始文件</h2>'+projectFileRows()+projectSourceLinks()+'</article>'+
      '<article class="graph-detail"><h2>报告方法参考</h2><p>采用投资评估中的维持现状对照、敏感性分析和决策门槛，并按分析复核指南保留输入、计算及限制。</p><a href="https://www.gov.uk/government/publications/the-green-book-appraisal-and-evaluation-in-central-government" target="_blank" rel="noopener">HM Treasury · The Green Book ↗</a><a href="https://www.gov.uk/government/publications/the-aqua-book-guidance-on-producing-quality-analysis-for-government" target="_blank" rel="noopener">HM Treasury · The Aqua Book ↗</a></article>';
  }

  function projectSourceLinks() {
    const links=s.project.source_links||[];
    return links.length?'<section class="project-links"><h3>指定网页链接</h3><ul>'+links.map(link=>
      '<li><a href="'+esc(link)+'" target="_blank" rel="noopener noreferrer">'+esc(link)+'</a></li>').join("")+'</ul></section>':"";
  }

  function baseReasoning(nodes=s.nodes,interactive=true) {
    const steps=nodes.filter(node=>!node.id.startsWith("source-file-"));
    return '<div class="trace-steps">'+steps.map((node,index)=>{
      const parents=nodes.filter(item=>item.children?.includes(node.id));
      return '<article class="graph-detail trace-step" data-node="'+esc(node.id)+'"><header><span>'+String(index+1).padStart(2,"0")+'</span>'+(interactive?'<button type="button" data-focus-node="'+esc(node.id)+'">定位此步</button>':'')+'</header>'+
        nodeDetail(node)+(parents.length?'<div class="trace-inputs">直接依据 '+parents.map(item=>interactive?'<button type="button" data-focus-node="'+esc(item.id)+'">'+esc(item.label)+'</button>':'<span>'+esc(item.label)+'</span>').join("")+'</div>':'')+'</article>';
    }).join("")+'</div>';
  }

  function resultNodeIds(nodes) {
    const selected=nodes.find(node=>node.id===s.activeNode);
    const upstream=nodes.filter(node=>node.children?.includes(s.activeNode));
    const downstream=nodes.filter(node=>selected?.children?.includes(node.id));
    return new Set([s.activeNode,...upstream.map(node=>node.id),...downstream.map(node=>node.id),
      ...downstream.flatMap(node=>node.children||[]),
      ...nodes.filter(node=>upstream.some(parent=>node.children?.includes(parent.id))).map(node=>node.id)]);
  }

  function highlightResult() {
    const clear=root.querySelector('[data-action="clear-selection"]');
    if(clear) clear.disabled=!s.activeNode;
    const review=root.querySelector("#manager-content");
    const committee=root.querySelector("#committee-detail-content");
    const content=committee||review||root.querySelector("#result-content");
    if(!content) return;
    const ids=resultNodeIds(s.final_report?.nodes||(committee?(s.committee_report||s.approved_report)?.nodes:review?s.manager_review.nodes:s.nodes)||[]);
    content.querySelectorAll("[data-node]").forEach(element=>{
      element.classList.toggle("trace-active",element.dataset.node===s.activeNode);
      element.classList.toggle("trace-related",ids.has(element.dataset.node)&&element.dataset.node!==s.activeNode);
    });
  }

  function locateResult() {
    const content=root.querySelector("#committee-detail-content, #manager-content, #result-content");
    const exact=content?.querySelector('[data-node="'+CSS.escape(s.activeNode)+'"]');
    (exact||content?.querySelector(".trace-related"))?.scrollIntoView({block:"nearest"});
  }

  function baseInbox() {
    if(!s.comments.length) return '<p class="empty-note">选中报告、推导或关系图中的文字，即可留下批注。</p>';
    return '<div class="base-inbox">'+s.comments.slice().reverse().map(item=>
      '<article class="graph-detail"><header><button type="button" class="button-secondary" data-locate-comment="'+esc(item.id)+'">查看原位 · '+esc(item.target_label)+'</button><small>'+esc(roles[item.role]?.[0]||"项目草稿")+' · '+esc(item.version_label)+'</small></header><blockquote>'+esc(item.selected_text||item.target_label)+'</blockquote><p>'+esc(item.text)+'</p><small>'+(item.resolved?'已处理':item.reply?'已回复 · 待处理':'待处理')+'</small></article>'
    ).join("")+'</div>';
  }

  function inlineComment(item) {
    const fields={sales:"三年累计增量销量（辆）",contribution:"单辆增量贡献（元）",investment:"一次性投入（元）"};
    const field=fields[item.target_id];
    const value={sales:s.assessment?.sales_units,contribution:s.assessment?.contribution_per_unit_yuan,investment:s.assessment?.one_time_cost_yuan}[item.target_id];
    const suggestion=suggestedValue(item.text,item.target_id);
    const wording=s.assessment&&["recommendation","slide1"].includes(item.target_id);
    const repair=wording&&item.resolved&&item.replacement_text;

    const condition=s.assessment?.condition.includes(item.selected_text||"\0");
    let editor='';
    if(field) editor='<label>'+field+'<input type="number" min="'+(item.target_id==="contribution"?1:0)+'" step="1" name="value" value="'+esc(suggestion)+'" placeholder="'+esc(value)+'" required></label><button class="button-primary">确认修改并重算</button>';
    if(wording) editor='<details class="wording-editor"><summary>修改措辞</summary><label>修改范围<select name="wording_field"><option value="recommendation">立项建议</option><option value="condition" '+(condition?"selected":"")+'>成立条件</option><option value="all">立项建议和成立条件</option></select></label><label>最终文字或替换指令<textarea name="wording_text" rows="2" maxlength="300" placeholder="直接填写最终文字，或输入「把旧词改为新词」"></textarea></label><small>统一替换会在所选范围内查找原词，并同步到报告和导出。</small><button class="button-primary" type="submit">应用到原版本</button></details>';

    const followup='<details class="wording-editor"><summary>记录处理方式</summary><label>后续怎么改或需核实什么<textarea name="note" rows="2" maxlength="1200">'+esc(item.review_note||"")+'</textarea></label><button class="button-secondary" type="button" data-followup="'+esc(item.id)+'">保存待处理说明</button><button class="button-secondary" type="button" data-reply-inline="'+esc(item.id)+'">发送回复</button></details>';
    const form=s.role==="consultant"&&(!item.resolved||repair)?'<form data-apply-base="'+esc(item.id)+'">'+editor+(!item.resolved?followup+'<button class="button-secondary" type="button" data-dismiss-base="'+esc(item.id)+'">维持现状</button>':'')+'</form>':'';
    const revised=item.replacement_text?'<p class="revised-wording"><strong>最终措辞</strong> '+esc(item.replacement_text)+'</p>':'';
    return '<aside class="inline-comment graph-detail" aria-label="原位批注"><header><h2>原位批注</h2><button type="button" data-action="close-inline-comment">关闭</button></header><blockquote>'+esc(item.selected_text||item.target_label)+'</blockquote><p>'+esc(item.text)+'</p>'+form+revised+(item.reply?'<p class="trace-reply"><strong>回复</strong> '+esc(item.reply)+'</p>':'')+'</aside>';
  }

  function compactInlineComment(item){
    const owner=item.role===s.role,closed=item.resolved||item.confirmed_at;
    return '<aside class="inline-comment compact-inline" data-inline-comment="'+esc(item.id)+'"><header><small>'+esc(roles[item.role]?.[0]||'批注')+'</small><button type="button" class="text-button" data-action="close-inline-comment" aria-label="收起批注">×</button></header><p>'+esc(item.text)+'</p>'+
      (item.reply?'<p class="compact-reply"><small>回复</small>'+esc(item.reply)+'</p>':'')+annotationComparison(item)+
      '<div class="compact-comment-actions"><button type="button" data-locate-comment="'+esc(item.id)+'">回到原文</button>'+(item.revision?'<button type="button" data-comment-original="'+esc(item.id)+'">修改前原稿</button>':'')+(s.role==='consultant'&&!closed?'<button type="button" data-comment-ai="'+esc(item.id)+'">交给 AI 处理</button>':'')+
      (!closed?'<button type="button" data-comment-reply="'+esc(item.id)+'">回复</button>':'')+
      (owner&&!closed?'<button type="button" data-confirm-request="'+esc(item.id)+'">结束批注</button>':'')+'</div></aside>';
  }
  function showInlineComment() {
    root.querySelectorAll('.inline-comment').forEach(el=>el.remove());
    root.querySelector('.comment-origin')?.classList.remove('comment-origin');
    if(s.page==='base'&&resultTab==='annotations')return;
    const item=s.comments.find(comment=>comment.id===openCommentId);
    if(!item)return;
    const layer=root.querySelector('#slide-text');
    const target=[...root.querySelectorAll('[data-node="'+CSS.escape(item.target_id)+'"]')]
      .find(el=>!el.closest('nav,button')&&item.selected_text&&el.textContent.includes(item.selected_text));
    if(!layer&&target)target.classList.add('comment-origin');
    const container=layer?.closest('.report-image')||target?.closest('.trace-step,.graph-columns,.graph-detail')||
      root.querySelector('#committee-detail-content,#manager-content,#result-content,.desk-body,#qa-workspace,#content-body');
    container?.insertAdjacentHTML(layer?'beforeend':'afterbegin',compactInlineComment(item));
  }
  function toggleInlineComment(id){
    const same=openCommentId===id&&!!root.querySelector('[data-inline-comment="'+CSS.escape(id)+'"]');
    openCommentId=same?null:id;showInlineComment();drawPins();
  }
  function showCommentReply(id){
    const item=s.comments.find(c=>c.id===id);if(!item)return;
    const owner=item.role===s.role;
    const form=owner?'<form class="response-form" data-request-follow-up="'+esc(id)+'"><textarea name="text" required rows="3" maxlength="3000" placeholder="回复或补充说明…"></textarea><button class="button-primary">发送回复</button></form>':replyForm(item);
    document.body.insertAdjacentHTML('beforeend','<div class="scrim"><section class="dialog compact-reply-dialog" role="dialog" aria-modal="true"><header><h2>回复批注</h2><button class="text-button" data-action="close-dialog">返回原文</button></header><p>'+esc(item.text)+'</p>'+form+'</section></div>');
    document.querySelector('.compact-reply-dialog textarea')?.focus();
  }

  function locateCommentText(comment,container=root){
    const text=comment.selected_text?.trim();if(!text)return;
    container.querySelectorAll('.comment-origin').forEach(el=>el.classList.remove('comment-origin'));
    const target=[...container.querySelectorAll('p,pre,li,blockquote,h1,h2,h3,strong,span')]
      .filter(el=>!el.closest('button,nav,header,form,.context-comment')&&el.textContent.includes(text))
      .sort((a,b)=>a.textContent.length-b.textContent.length)[0];
    if(target){for(let el=target.parentElement;el&&el!==container;el=el.parentElement)if(el.tagName==='DETAILS')el.open=true;target.classList.add('comment-origin');target.scrollIntoView({block:'center'});}
  }
  async function openContextComment(comment){
    const view=comment.workspace_view;
    if(comment.source_path&&window.FIELDNOTE_BROWSER){
      await goWorkspace('sources');openCommentId=comment.id;
      await FIELDNOTE_BROWSER.showSource(comment.source_path,null,true);
      locateCommentText(comment,document.querySelector('.browser-source-reader'));return true;
    }
    if(!['journey','desk','chat','data','code','tools','strategy','dependencies','history','files'].includes(view))return false;
    if(view==='desk'&&s.role!=='consultant')return false;
    if(view==='chat')openQuestions(comment.chat_id);else await goWorkspace(view);
    if(view==='chat'){
      await refreshQuestions();qaChatId=comment.chat_id;qaHighlightedKey='';renderQuestionContent();
    }else if(view==='desk'){
      desk.board=!!comment.desk_board;desk.inspect=comment.desk_step??null;paintDesk();
    }
    openCommentId=comment.id;
    const container=root.querySelector('#result-content,.desk-body,#qa-workspace,#content-body');
    locateCommentText(comment,container||root);showInlineComment();return true;
  }
  async function openInlineComment(id,originalSnapshot=false) {
    const selected=s.comments.find(c=>c.id===id);if(!selected)return;
    if(activeCollaboration()&&collaborationGuide.step===4&&collaborationStatus?.comment_id===id){
      await api('/api/collaboration-demo','POST',{action:'viewed'});await refreshCollaboration();
    }
    if(await openContextComment(selected))return;
    annotationOrigin=null;
    if(originalSnapshot){
      const origin=await api("/api/comment-origin?"+new URLSearchParams({project:s.project.id,role:s.role,comment:id}));
      annotationOrigin=origin.report;annotationOriginLabel=origin.label;
      if(!annotationOrigin)toast('这条早期批注没有保存原稿快照。');
    }else if(s.role!=='consultant'&&selected.revision){
      // A replied annotation may precede formal resubmission. Preview only its
      // published changes; never expose the consultant's unrelated draft.
      const preview=structuredClone(shownReport());let changed=false;
      for(const change of selected.revision.changes||[]){
        const section=preview.data?.report_sections?.[change.section];
        if(section&&change.field&&section[change.field]===change.before){section[change.field]=change.after;changed=true;}
        if(preview.assessment){
          for(const field of ['recommendation','condition'])if(preview.assessment[field]?.includes(change.before)&&change.before){
            preview.assessment[field]=preview.assessment[field].replace(change.before,change.after);changed=true;
          }
        }
        if(selected.display_anchor){
          preview.data.display_edits=(preview.data.display_edits||[]).filter(e=>e.page!==selected.display_anchor.page||e.key!==selected.display_anchor.key);
          preview.data.display_edits.push({page:selected.display_anchor.page,key:selected.display_anchor.key,source:change.before,text:change.after});changed=true;
        }
      }
      if(changed){annotationOrigin=preview;annotationOriginLabel='批注修改预览 · 正式送审状态见审阅与批准';}
    }
    closeQuestions();s.page="base";s.historyVersion=null;
    const original=["images","graph","sources","reasoning"].includes(selected.section)?selected.section:selected.workspace_view==='overview'?"images":"reasoning";
    resultTab=original;openCommentId=id;s.activeNode=original==="images"?"":selected.target_id;
    imageIndex=selected.report_page??Math.max(0,slideNodes.findIndex(nodes=>nodes.includes(selected.target_id)));
    render();
    (root.querySelector(".pin-area,.comment-origin")||root.querySelector(".inline-comment"))?.scrollIntoView({block:"center"});
  }
  function suggestedValue(text,node) {
    const unit=node==="sales"?"辆":node==="investment"||node==="contribution"?"元":null;
    if(!unit) return "";
    const pattern=new RegExp("([0-9][0-9,，]*(?:[.][0-9]+)?)\\s*(万|亿)?\\s*"+unit,"g");
    const candidates=[...text.matchAll(pattern)];
    if(candidates.length!==1||!/(?:改|调|按|设|换|用)/.test(text)) return "";
    const [,amount,magnitude]=candidates[0];
    const value=Number(amount.replace(/[,，]/g,""))*(magnitude==="万"?10000:magnitude==="亿"?100000000:1);
    return Number.isSafeInteger(value)?value:"";
  }

  let slideTitles=["预算建议与成立条件","市场证据与统计口径","销量试算与盈亏平衡","立项前需要核实的问题"];

  function drawPins(){
    const layer=root.querySelector("#slide-text");
    if(!layer)return;
    const stage=layer.parentElement,lines=[...layer.children],box=layer.getBoundingClientRect(),used=[];
    stage.querySelectorAll(".pin,.pin-area").forEach(n=>n.remove());
    if(!box.width)return;
    const norm=t=>t.replace(/\s+/g,"");
    for(const c of s.comments){
      if(c.resolved||c.confirmed_at||!c.selected_text||c.report_page!=null&&c.report_page!==imageIndex||c.recipient&&!c.span)continue;
      if(s.historyVersion&&c.version_id&&c.version_id!==s.historyVersion.id)continue;
      const original=annotationOrigin&&!annotationOriginLabel.startsWith('批注修改预览');
      const quote=original?c.selected_text:c.current_text||c.selected_text;
      const q=norm(quote);
      if(!q)continue;
      const range=document.createRange();
      let valid=false;
      if(c.span&&quote===c.selected_text){
        const [a,i,b,j]=c.span;
        if(lines[a]?.firstChild&&lines[b]?.firstChild&&i<=lines[a].textContent.length&&j<=lines[b].textContent.length){
          range.setStart(lines[a].firstChild,i);range.setEnd(lines[b].firstChild,j);
          valid=norm(range.toString())===q;
        }
      }
      if(!valid){
        // A selection may wrap differently after an edit. Search across fragments,
        // retaining a map back to DOM text offsets.
        let joined='',positions=[];
        lines.forEach(line=>{for(let j=0;j<line.textContent.length;j++){
          const ch=line.textContent[j];if(/\s/.test(ch))continue;
          joined+=ch;positions.push([line,j]);
        }});
        const at=joined.indexOf(q);
        if(at>=0){
          const [a,i]=positions[at],[b,j]=positions[at+q.length-1];
          range.setStart(a.firstChild,i);range.setEnd(b.firstChild,j+1);valid=true;
        }
      }
      if(!valid&&!original&&c.display_anchor?.page===imageIndex){
        const anchored=lines.filter(l=>l.dataset.editKey===c.display_anchor.key);
        if(anchored.length){range.setStart(anchored[0].firstChild,0);range.setEnd(anchored.at(-1).firstChild,anchored.at(-1).textContent.length);valid=true;}
      }
      if(!valid)continue;
      const rects=[...range.getClientRects()].filter(r=>r.width>0);
      if(!rects.length)continue;
      const done=c.resolved||c.confirmed_at;
      for(const r of rects){
        const mark=document.createElement("i");
        mark.className="pin-area"+(done?" done":"");
        Object.assign(mark.style,{left:r.left-box.left+"px",top:r.top-box.top+"px",width:r.width+"px",height:r.height+"px"});
        stage.append(mark);
      }
      const end=rects.at(-1),pin=document.createElement("button");
      let x=Math.min(box.width-23,end.right-box.left+4),y=Math.max(1,end.top-box.top-13);
      while(used.some(p=>Math.abs(p.x-x)<23&&Math.abs(p.y-y)<23)){
        x+=24;if(x>box.width-23){x=Math.min(box.width-23,end.right-box.left+4);y+=24;}
      }
      used.push({x,y});pin.className="pin"+(done?" done":"");
      pin.style.left=x+"px";pin.style.top=y+"px";pin.textContent=used.length;
      pin.title=(done?"已处理 · ":"待处理 · ")+c.text;
      pin.setAttribute("aria-label","批注 "+used.length+" "+pin.title);
      pin.dataset.commentPin=c.id;
      pin.setAttribute('aria-expanded',String(openCommentId===c.id&&!!root.querySelector('[data-inline-comment="'+CSS.escape(c.id)+'"]')));
      pin.onclick=()=>toggleInlineComment(c.id);
      stage.append(pin);
    }
    if(!layer.observed){layer.observed=true;const ro=new ResizeObserver(()=>layer.isConnected?drawPins():ro.disconnect());ro.observe(layer);}
  }

  let reportEditing=false;
  function canEditReport(){return s.role==='consultant'&&!s.final_report&&!s.historyVersion&&!annotationOrigin;}
  function displayText(report,page,key,source){
    return report.data?.display_edits?.find(e=>e.page===page&&e.key===key&&e.source===source)?.text??source;
  }
  function openReportEditor(span,fragments){
    if(!canEditReport()||root.querySelector('.report-inline-editor'))return;
    const fragment=fragments.find(f=>f.key===span.dataset.editKey);if(!fragment)return;
    const layer=span.parentElement,stage=layer.parentElement,pid=s.project.id,page=imageIndex,revision=s.report_revision;
    const parts=[...layer.children].filter(el=>el.dataset.editKey===fragment.key);
    const first=parts[0].getBoundingClientRect(),last=parts.at(-1).getBoundingClientRect(),bounds=stage.getBoundingClientRect();
    const editor=document.createElement('form');editor.className='report-inline-editor';
    const left=Math.max(0,Math.min(first.left-bounds.left,bounds.width-180));
    Object.assign(editor.style,{left:left+'px',top:Math.max(0,first.top-bounds.top-8)+'px',width:Math.min(bounds.width-left-8,Math.max(320,bounds.width-left-20))+'px'});
    editor.innerHTML='<textarea aria-label="直接修改报告文字" required maxlength="5000"></textarea><footer><span role="status"></span><button type="button" class="button-secondary" data-cancel>取消</button><button class="button-primary">保存修改</button></footer>';
    const input=editor.querySelector('textarea'),notice=editor.querySelector('[role=status]'),save=editor.querySelector('.button-primary');
    input.value=fragment.value;input.style.minHeight=Math.max(64,last.bottom-first.top+22)+'px';
    editor.querySelector('[data-cancel]').onclick=()=>editor.remove();
    editor.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();editor.remove();}else if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();editor.requestSubmit();}};
    editor.onsubmit=async e=>{
      e.preventDefault();if(save.disabled)return;
      save.disabled=true;notice.textContent='正在保存…';
      try{
        const response=await api('/api/report-edit','POST',{project_id:pid,role:'consultant',revision,page,key:fragment.key,source:fragment.source,text:input.value,node:fragment.node});
        if(s.project?.id===pid&&s.role==='consultant'){
          Object.assign(s,response);annotationOrigin=null;renderBaseContent();renderInboxBadge();
        }
        editor.remove();toast('修改已保存');
      }catch(error){notice.textContent=error.message;save.disabled=false;}
    };
    stage.append(editor);getSelection()?.removeAllRanges();input.focus();input.setSelectionRange(0,input.value.length);
  }
  function reportImageViewer() {
    slideTitles=generalProject(shownReport())?(shownReport().data.report_sections||[]).map(s=>s.title):["预算建议与成立条件","市场证据与统计口径","销量试算与盈亏平衡","立项前需要核实的问题"];
    return '<div class="report-page-toolbar">'+disclosure("toggle-page-nav","报告目录",pagesCollapsed,"report-page-navigation")+
      '<span class="view-current" id="report-toolbar-page"></span></div><div class="image-layout'+(pagesCollapsed?" pages-collapsed":"")+'"><nav id="report-page-navigation" aria-label="报告页" class="image-pages" '+(pagesCollapsed?"hidden":"")+'>'+slideTitles.map((title,index)=>
      '<button type="button" data-report-image="'+index+'"><span>0'+(index+1)+'</span>'+title+'</button>').join("")+
      '</nav><figure class="report-image"><div class="slide-stage"><img id="report-picture" width="1440" height="810" alt=""><div id="slide-text" class="slide-text"></div></div><figcaption><span id="image-title"></span><a id="image-download" download>下载 PNG</a></figcaption></figure></div>';
  }

  function showReportImages(report) {
    const picture=document.querySelector("#report-picture");
    if(!picture) return;
    const title=slideTitles[imageIndex];
    const {url,description,fragments}=drawReportImage(imageIndex,report);
    picture.src=url;
    picture.alt=description;
    const layer=document.querySelector('#slide-text');layer.classList.toggle('is-editing',reportEditing&&canEditReport());
    layer.innerHTML=fragments.map(({text,x,y,size,width,weight,node,key})=>
      '<span data-edit-key="'+esc(key)+'" data-node="'+esc(node)+'" style="left:'+x/14.4+'%;top:'+(y-size*.84)/8.1+'%;font-size:'+size/14.4+'cqw;font-weight:'+weight+';width:'+Math.max(width,4)/14.4+'%">'+esc(text)+'</span>'
    ).join("");
    layer.ondblclick=event=>{const span=event.target.closest('[data-edit-key]');if(span&&canEditReport()){event.preventDefault();removeSelectionButton();openReportEditor(span,fragments);}};
    layer.onclick=event=>{const span=event.target.closest('[data-edit-key]');if(span&&reportEditing&&canEditReport()){event.preventDefault();openReportEditor(span,fragments);}};
    drawPins();
    const caption=(imageIndex+1)+" / "+slideTitles.length+"　"+title;
    document.querySelector("#image-title").textContent=caption;
    document.querySelector("#report-toolbar-page").textContent=caption;
    const download=document.querySelector("#image-download");
    download.href=url;
    download.download="分析报告-"+(imageIndex+1)+"-"+title+".png";
    root.querySelectorAll("[data-report-image]").forEach(button=>{
      button.setAttribute("aria-pressed",String(Number(button.dataset.reportImage)===imageIndex));
    });
    highlightResult();
  }

  function drawReportImage(index,report=s,exportLayout=false) {
    const canvas=document.createElement("canvas");
    canvas.width=1440;
    canvas.height=810;
    const ctx=canvas.getContext("2d");
    if(generalProject(report))return drawGeneralImage(index,report,exportLayout);
    const {assessment,data,nodes}=report;
    const projectTitle=visibleProjectTitle();
    const sales=fmt(assessment.sales_units)+" 辆";
    const threshold=fmt(assessment.break_even_units)+" 辆";
    const notes=[];
    const fragments=[];
    const elements=[];
    let blockNumber=0;
    function box(x,y,w,h,color) {
      ctx.fillStyle=color;
      ctx.fillRect(x,y,w,h);
      if(exportLayout) elements.push({kind:"box",x,y,w,h,color:color==="#fff"?"#ffffff":color});
    }
    function write(value,x,y,{size=25,weight=450,color="#1c2230",width=1240,lines=2,node="slide"+(index+1)}={}) {
      const source=String(value),key='block-'+blockNumber++;
      const valueText=displayText(report,index,key,source);
      ctx.font=weight+" "+size+'px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.fillStyle=color;
      function line(text) {
        ctx.fillText(text,x,y);
        if(!text) return;
        const metrics=ctx.measureText(text);
        fragments.push({text,x,y,size,width:metrics.width,weight,node,key,source,value:valueText});
        if(exportLayout){
          const top=y-(metrics.fontBoundingBoxAscent||size);
          elements.push({kind:"text",text,x,y:top,w:Math.min(canvas.width-x,metrics.width+8),
            h:Math.min(canvas.height-top,size*1.42),color,size,weight});
        }
      }
      let row="", rowCount=1;
      for(const char of valueText) {
        if(char!=="\n"&&ctx.measureText(row+char).width<=width){row+=char;continue;}
        if(rowCount===lines){line(row+"…");return;}
        line(row);
        y+=size*1.42;
        rowCount++;
        row=char==="\n"?"":char;
      }
      line(row);
    }
    function item(label,detail,y,node) {
      box(74,y-39,1292,108,"#f4f5f8");
      write(label,99,y,{size:24,weight:650,lines:1,node});
      write(detail,99,y+39,{size:22,color:"#485266",width:1225,node});
      notes.push(label+" "+detail);
    }
    box(0,0,1440,810,"#fff");
    box(0,0,1440,9,"#343858");
    write(projectTitle,74,74,{size:22,color:"#47516b",lines:1});
    write(slideTitles[index],74,154,{size:52,weight:720,lines:1});
    box(74,191,1292,2,"#e2e5ed");
    if(index===0) {
      write(assessment.recommendation,74,281,{size:62,weight:700,color:"#393e75",node:"recommendation"});
      write(assessment.condition,74,354,{size:28,width:1240,lines:3,node:"recommendation"});
      [["累计增量销量",sales,"sales"],["三年净贡献",cash(assessment.net_contribution_yuan),"net"],["盈亏平衡销量",threshold,"breakeven"]].forEach(([label,value,node],i)=>{
        const x=74+i*440;
        box(x,501,412,152,"#f1f2f9");
        write(label,x+24,549,{size:21,color:"#535d74",node});
        write(value,x+24,610,{size:38,weight:670,lines:1,width:366,node});
        notes.push(label+" "+value);
      });
      notes.unshift(assessment.recommendation+" "+assessment.condition);
    }
    if(index===1) {
      const cards=(data.market_cards||[]).slice(0,3);
      const comparison=nodes.find(node=>node.id==="market_change");
      const chart=cards.length>=3&&/%/.test(comparison?.description||"")&&Number(cards[0].value)>0&&Number(cards[1].value)>=0;
      if(chart){
        const max=Math.max(cards[0].value,cards[1].value);
        const delta=(cards[1].value/cards[0].value-1)*100;
        const change=(delta>0?"+":"")+delta.toFixed(1)+"%";
        write(cards[0].metric+"（"+cards[0].unit+"）｜可比整月变化 "+change,74,247,{size:26,weight:650,node:"market_change"});
        cards.slice(0,2).forEach((card,i)=>{
          const y=324+i*86;
          write(card.id+"　"+card.period,74,y,{size:23,weight:620,node:"market-card-"+i});
          box(467,y-20,567,24,"#ecedf5");
          box(467,y-20,567*card.value/max,24,i?"#393e75":"#6668a6");
          write(fmt(card.value)+" "+card.unit,1080,y,{size:23,weight:650,node:"market-card-"+i});
          notes.push(card.period+" "+fmt(card.value)+" "+card.unit);
        });
        const card=cards[2];
        item(card.id+"　"+card.metric+"　"+fmt(card.value)+" "+card.unit,card.period+"　｜　"+card.report,514,"market-card-2");
        write("来源：中国汽车流通协会。部分月扫描按实际覆盖日期单独列示。",74,642,{size:22,color:"#485266",node:"market_change"});
      } else {
        cards.forEach((card,i)=>{
          const label=(card.id?card.id+"　":"")+(card.metric||card.report||"市场资料")+"　"+fmt(card.value)+" "+(card.unit||"");
          item(label,(card.period||"时期未标")+"　｜　"+(card.report||"来源未标"),254+i*120,"market-card-"+i);
        });
        if(comparison) write(comparison.description,74,622,{size:22,color:"#485266",node:"market_change"});
      }
      write(data.report_sections?.[2]?.body||"全国乘用车数据用于描述整体市场。燃油 SUV 细分市场和车型增量仍需独立核验。",74,675,{size:20,lines:2,color:"#485266",node:"scope"});
    }
    if(index===2) {
      const figures=buildThirdSlideFigures(assessment,data);
      const max=Math.max(assessment.break_even_units,...figures.map(row=>row[0]),1);
      figures.forEach(([units,net],i)=>{
        const y=248+i*92;
        write(fmt(units)+" 辆"+(units===assessment.sales_units?" · 当前":""),74,y,{size:27,weight:620,lines:1,node:units===assessment.sales_units?"sales":"slide3"});
        box(365,y-22,660,25,"#ecedf5");
        box(365,y-22,660*units/max,25,net<0?"#a55d74":"#6668a6");
        const amount=cash(net);
        write(amount,1090,y,{size:25,weight:650,node:units===assessment.sales_units?"net":"slide3"});
        notes.push(fmt(units)+" 辆 "+amount);
      });
      write("盈亏平衡　"+threshold,74,556,{size:26,weight:650,node:"breakeven"});
      if(data.model){
        const code=data.model.code.split("\n");
        write(code.find(line=>line.startsWith("breakeven"))||"",74,601,{size:21,node:"breakeven"});
        write(code.find(line=>line.startsWith("net"))+" = "+cash(assessment.net_contribution_yuan),74,648,{size:21,node:"net"});
        write("执行代码、输入依据与独立复核记录均保存在本项目。",74,694,{size:21,node:"net"});
      }else{
      write("向上取整（"+fmt(assessment.one_time_cost_yuan)+" 元 ÷ "+fmt(assessment.contribution_per_unit_yuan)+" 元/辆）",74,601,{size:22,node:"breakeven"});
      write("三年净贡献 = "+sales+" × "+fmt(assessment.contribution_per_unit_yuan)+" 元/辆 − "+fmt(assessment.one_time_cost_yuan)+" 元 = "+cash(assessment.net_contribution_yuan),74,648,{size:22,node:"net"});
      write("每变动 1,000 辆，三年净贡献变动 "+cash(assessment.contribution_per_unit_yuan*1000).replace("+","")+"。",74,694,{size:22,node:"net"});
      }
    }
    if(index===3&&data.report_sections?.[3]?.body){
      write("顾问核实计划",74,267,{size:27,weight:650,node:"verification"});
      write(data.report_sections[3].body,74,331,{size:28,width:1240,lines:6,node:"verification"});
      write(data.review_record?.ok?"已通过独立 AI 复核，最终由项目团队审阅确认。":"关键事实和成立条件仍须核实。",74,655,{size:22,color:"#485266",node:"scope"});
    }
    else if(index===3) {
      item("市场团队｜燃油 SUV 细分需求","核对分级别燃油 SUV 零售与竞品改款案例，评估目标细分的需求。",264,"scope");
      item("产品与渠道团队｜目标车型增量","核实现款销量基线、订单、库存、折扣和改款归因。低于 "+threshold+" 时净贡献为负。",394,"verification");
      item("财务团队｜单辆贡献与一次性投入","复核变动成本、成交价和投入明细，按复核结果重算后再交委员会。",524,"verification");
    }
    box(74,727,1292,2,"#e2e5ed");
    write(index===1?"来源：项目市场证据卡。报告原文与原始资料见项目成果页。":"客户模拟测算 · 上市后三年相对维持现款的累计增量销量",74,764,{size:19,color:"#5a6377",lines:1});
    write(String(index+1)+" / 4",1290,764,{size:19,color:"#5a6377",lines:1});
    if(exportLayout) return elements;
    return {url:canvas.toDataURL("image/png"),description:slideTitles[index]+"。"+notes.join("。"),fragments};
  }

  function sourceGraph() {
    const nodes=s.final_report?.nodes||s.nodes||[];
    if(!nodes.length) return '<p class="empty-note">暂无资料节点。</p>';
    const selected=nodes.find(node=>node.id===s.activeNode);
    const upstream=nodes.filter(node=>node.children?.includes(selected?.id));
    const downstream=(selected?.children||[]).map(id=>nodes.find(node=>node.id===id)).filter(Boolean);
    const files=nodes.filter(node=>node.id.startsWith("source-file-"));
    const output=nodes.filter(node=>node.kind==="report");
    const groups=[["原始资料",files],["证据与假设",nodes.filter(node=>!files.includes(node)&&!output.includes(node)&&node.kind!=="calculation"&&node.kind!=="decision")],["计算与判断",nodes.filter(node=>node.kind==="calculation"||node.kind==="decision")],["汇报结果",output]];
    const labels=list=>list.map(node=>'<button data-node="'+esc(node.id)+'">'+esc(node.label)+'</button>').join("")||'<span>无</span>';
    return '<div class="trace-legend"><span><i></i>当前定位</span><span><i></i>关联节点</span></div><div class="graph-columns">'+groups.filter(group=>group[1].length).map(([label,items])=>'<section><h2>'+label+'</h2>'+items.map(node=>'<div class="graph-node" data-node="'+esc(node.id)+'"><span>'+esc(node.label)+'</span><button type="button" data-focus-node="'+esc(node.id)+'" aria-label="查看 '+esc(node.label)+'">↗</button></div>').join("")+'</section>').join("")+'</div>'+
      (selected?'<article class="graph-detail" data-node="'+esc(selected.id)+'">'+nodeDetail(selected)+'<div><strong>上游</strong>'+labels(upstream)+'</div><div><strong>下游</strong>'+labels(downstream)+'</div></article>':'');
  }
  function navItems() {
    const items = [["summary","工作台"],["deliverables","当前汇报"],["comments","审阅意见"],...(s.assessment?[["analysis","调整测算"]]:[])];
    const more=s.role==="consultant"?'<details class="consultant-more" '+(["materials","dependencies","research","submissions","strategy","results"].includes(s.section)?"open":"")+'><summary>资料与工具</summary>'+
      [["research","研究与生成"],["submissions","上传提交材料"],...(s.assessment?[["materials","资料与证据"],["dependencies","推导关系"],["strategy","资料整理方式"]]:[]),["results","版本记录"]].map(([id,label])=>'<button class="side-link '+(s.section===id?"active":"")+'" data-section="'+id+'">'+label+'</button>').join("")+'</details>':"";
    return '<aside class="sidebar"><div class="sidebar-project"><span class="eyebrow">'+roles[s.role][0]+' / 工作区</span><strong>'+esc(visibleProjectTitle())+'</strong><button class="text-button" data-action="project-base">项目基座</button></div><nav>'+items.map(item=>'<button class="side-link '+(s.section===item[0]?'active':'')+'" data-section="'+item[0]+'">'+item[1]+(item[0]==="comments" ? '<span data-request-inbox>'+requestInboxBadge()+'</span>' : '')+'</button>').join("")+'</nav>'+more+'<div class="sidebar-bottom"><span>'+s.versions.length+' 个版本 · '+s.comments.length+' 条批注</span><button class="text-button" data-action="projects">返回主页</button></div></aside>';
  }

  function pageHeading(title, description) {
    return '<header class="content-heading"><div><span class="eyebrow">'+roles[s.role][0]+' / '+esc(visibleProjectTitle())+'</span><h1>'+title+'</h1><p>'+description+'</p></div>'+(s.historyVersion?'<span class="readonly-pill">历史版本只读</span>':'')+'</header>';
  }

  function metrics() {
    const a = s.assessment;
    if(!a) return '<div class="empty-note">顾问尚未从研究资料生成测算结果。</div>';
    return '<div class="metric-strip"><div><span>三年累计增量</span><strong>'+fmt(a.sales_units)+' <small>辆</small></strong></div><div><span>三年净贡献</span><strong class="'+(a.net_contribution_yuan<0?'negative':'positive')+'">'+cash(a.net_contribution_yuan)+'</strong></div><div><span>盈亏平衡销量</span><strong>'+fmt(a.break_even_units)+' <small>辆</small></strong></div></div>';
  }

  function recommendation() {
    const a=s.assessment;
    if(!a) return '<section class="decision-block"><span>待审阅状态</span><h2>尚未形成项目立项判断</h2><p>当前项目仅保存了顾问提交材料。请先查看过程与汇报结果，或在“资料研究与汇报生成”中按研究要求生成草稿。</p></section>';
    return '<section class="decision-block annotatable" data-content-id="decision" data-node="recommendation"><span>当前立项判断</span><h2>'+esc(a.recommendation)+'</h2><p>'+esc(a.condition)+'</p><small>达到盈亏平衡后，仍需核验燃油 SUV 细分需求和目标车型增量。</small></section>';
  }

  function scenarioTable() {
    const a=s.assessment,x=s.data.assumptions;
    if(!a||!x.one_time_cost_yuan) return '<p class="empty-note">尚无可展示的销量测算。</p>';
    const scenarios=s.project.scenarios||[];
    const rows=[["盈亏平衡线",a.break_even_units,0],...scenarios.map(item=>[fmt(item.sales_units)+' 辆销量',item.sales_units,item.net_contribution_yuan]),["当前销量",a.sales_units,a.net_contribution_yuan]];
    const max=Math.max(...rows.map(row=>row[1]));
    return '<div class="scenario-table">'+rows.map((row,index)=>'<div class="scenario-row annotatable" data-content-id="scenario-'+index+'" data-node="'+(index===rows.length-1?'sales':'assumptions')+'"><span>'+row[0]+'</span><span class="bar-track"><i style="width:'+row[1]/max*100+'%"></i></span><strong>'+fmt(row[1])+' 辆</strong><b class="'+(row[2]<0?'negative':'positive')+'">'+cash(row[2])+'</b></div>').join("")+'</div><p class="source-note">来源：项目文件夹内客户测算 JSON。净贡献 = 累计增量销量 × 单辆贡献 − 一次性投入。单位：辆、万元。</p>';
  }

  let workChecks=[];
  function researchGeneratorPanel() {
    const cards=s.data?.market_cards||[];
    const originals=s.project.source_files||[];
    const sourceFiles=originals.filter(file=>file.path!==s.project.template_path);
    const template=s.project.template_path;
    const templateHint=template?'<a class="text-button" href="/api/source?'+esc(new URLSearchParams({project:s.project.id,path:"sources/"+template}))+'" target="_blank" rel="noopener">'+esc(template.split("/").at(-1))+' ↗</a>':"站内报告图片版式（默认）";
    const process=s.submissions?.process||[];
    const results=(s.submissions?.results||[]).filter(file=>!file.generated);
    const extras='<div class="research-upload-summary"><div><strong>分析底稿</strong>'+(process.length?reviewFiles(process,"process"):"<p>尚未上传</p>")+'</div><div><strong>顾问上传的汇报</strong>'+(results.length?reviewFiles(results,"result"):"<p>尚未上传</p>")+'</div><button type="button" class="text-button" data-project-tool="submissions">补充材料 ↗</button></div>';
    const uploaded=panel("已上传资料",sourceFiles.length+" 份原始资料 · "+(process.length+results.length)+" 份顾问补充材料",
      '<div class="project-file-list">'+projectFileRows(sourceFiles)+'</div><div class="research-template-status">PPT 版式　'+templateHint+'</div>'+extras);
    const rows=cards.map((card,i)=>{
      const check=workChecks[i]||s.data.evidence_checks?.find(item=>item.id===card.id);
      const partial=/部分月/.test(card.period||"");
      const caveat=partial?"仅覆盖标注区间，可说明同期整体市场；与整月分开。":"同对象、单位和覆盖期的数据才可直接比较。";
      const conflict=cards.some(other=>other!==card&&card.period===other.period&&card.metric===other.metric&&(card.unit!==other.unit||card.value!==other.value));
      const link=/^https?:\/\//i.test(card.source_url||"")?'<a href="'+esc(card.source_url)+'" target="_blank" rel="noopener">查看出处 ↗</a>':'';
      return '<article class="research-evidence"><header><strong>'+esc(card.metric||"统计对象待查")+'</strong><b>'+esc(card.value)+' '+esc(card.unit)+'</b></header><p>'+esc(card.period)+' · '+esc(card.report)+'</p><p>'+caveat+' 立项仍需燃油 SUV 细分需求及车型增量证据。</p>'+(conflict?'<p class="scope-note">同一对象及覆盖期出现数值或单位差异，比较前请复核原文定义。</p>':'')+'<small>'+esc(check?.status||"待核对")+' · '+esc(check?.location||card.locator||"")+'</small>'+(check?.excerpt?'<blockquote>'+esc(check.excerpt)+'</blockquote>':'')+link+'</article>';
    }).join("");
    return uploaded+'<div class="research-grid">'+panel("市场证据核验","按当前证据卡检索原文片段，核对数值、单位和统计时期。",
      '<div class="review-links"><button class="button-secondary" data-action="check-evidence">检索本地资料</button><button class="button-primary" data-action="check-online">检索协会网页</button></div>'+
      (rows||'<p class="empty-note">请先导入含市场证据卡的客户资料。</p>'))+
      panel("研究设置","可直接使用已上传资料，也可选择新文件夹。",
      '<form id="research-form" class="work-form"><label>研究问题<textarea name="question" rows="4" required>'+esc(s.data?.question||s.project.question||"")+'</textarea></label>'+
      '<label>资料文件夹<input id="research-files" type="file" webkitdirectory multiple></label><div id="research-folder-preview" class="folder-preview">可包含客户测算 JSON 与市场资料</div>'+
      '<label>导出版式<select name="template_mode"><option value="current">沿用当前版式</option><option value="default">使用站内报告版式</option></select></label>'+
      '<label>替换模板（选填）<input id="research-template" type="file" accept=".pptx"></label>'+
      '<button type="button" class="button-secondary" data-action="run-research" '+(s.final_report?"disabled":"")+'>生成汇报</button></form>')+'</div>';
  }

  function workDecision() {
    const a=s.final_report?.assessment||s.assessment;
    if(!a) return '<p class="empty-note">请先导入客户测算资料。</p>';
    const fields=[["sales_units","三年累计增量销量（辆）",a.sales_units,0],["contribution_per_unit_yuan","单辆增量贡献（元）",a.contribution_per_unit_yuan,1],["one_time_cost_yuan","一次性投入（元）",a.one_time_cost_yuan,0]];
    const form='<form id="work-assumptions" class="work-form"><div class="work-assumptions-grid">'+fields.map(([name,label,value,min])=>'<label>'+label+'<input type="number" required min="'+min+'" step="1" max="999999999999" name="'+name+'" value="'+value+'"></label>').join("")+'</div><button class="button-primary">应用假设并重新生成</button></form>';
    return panel("调整测算假设","销量口径为上市后三年相对维持现款的累计增量。",s.final_report?'<p>委员会已确认，最终结果已锁定。</p>':form)+
      panel("立项建议与关键门槛","净贡献＝累计增量销量 × 单辆贡献 − 一次性投入。",committeeResult(a)+
        '<p class="scope-note">全国乘用车零售数据只描述市场背景。立项仍需验证燃油 SUV 细分需求、现款销量基线及可归因的改款增量。</p>');
  }

  function workExport() {
    return panel("四页汇报与提纲","模板依次展示预算建议、市场证据、销量试算和待核实事项。",
      '<div class="review-links">'+(!s.final_report&&s.assessment?'<button class="button-primary" data-action="work-export">重新生成 PPT 和提纲</button>':'')+
      '<button class="button-secondary" data-result-tab="images">查看报告图片</button></div>'+
      (s.final_report?'<p>最终文件请从「最终导出」获取。</p>':generatedDeliverables(false)));
  }

  function evidenceRows() {
    return (s.data.market_cards||[]).map((card,index)=>'<article class="evidence-row annotatable" data-content-id="'+esc(card.id||"evidence-"+index)+'" data-node="market"><span class="evidence-id">'+esc(card.id||"资料")+'</span><div><strong>'+esc(card.report||card.metric||"导入的市场资料")+'</strong><p>'+esc(card.metric||"")+' · '+esc(card.period||"时期未标")+' · '+esc(card.unit||"单位未标")+'</p></div><b>'+esc(typeof card.value==="number"?card.value.toLocaleString("zh-CN"):card.value??"待核对")+' '+esc(card.unit||"")+'</b>'+(card.source_url?'<a href="'+esc(card.source_url)+'" target="_blank" rel="noopener">来源 ↗</a>':"")+'</article>').join("")||'<p class="empty-note">当前文件未提供可直接展示的结构化市场证据。请打开原件核验内容，顾问确认后再引用。</p>';
  }

  function evidenceLimit() {
    const partial=(s.data.market_cards||[]).find(card=>/部分月|至\s*10-18|10 月 1 日至 18 日/.test(card.period||""));
    const detail=partial?'来源 '+(partial.id||"")+" 覆盖 "+partial.period+"，属于部分月。统计对象为 "+(partial.metric||"资料中标注的市场对象")+"。":"请依据已导入资料中的统计对象、时期和单位核验市场证据适用范围。";
    return '<p class="scope-note annotatable" data-content-id="market-scope">'+esc(detail)+' 整体市场资料不能直接证明燃油 SUV 细分市场或具体车型的销量变化。</p>';
  }

  function methodChain() {
    const stages=[["01","原始资料","研究问题、JSON 客户输入、协会网页"],["02","证据整理","统计对象、时期、数值、单位及来源位置"],["03","计算过程","投入、单辆增量贡献、销量假设及盈亏计算"],["04","判断规则","当前建议所依赖的条件及证据限制"],["05","项目结果","各身份视图、批注回复、版本和导出结果"]];
    return '<div class="method-chain">'+stages.map(item=>'<button class="method-row annotatable" data-content-id="method-'+item[0]+'" data-node="'+(["input","market","assumptions","recommendation","outline"][Number(item[0])-1])+'"><span>'+item[0]+'</span><div><strong>'+item[1]+'</strong><p>'+item[2]+'</p></div><b>→</b></button>').join("")+'</div>';
  }

  function forwardButton(comment,index=-1) {
    if(!s.role||![comment.role,requestRecipient(comment)||"consultant"].includes(s.role)) return "";
    return '<button type="button" class="text-button request-forward" data-forward="'+esc(comment.id)+'" data-message-index="'+index+'">转发</button>';
  }

  function requestAttachments(comment,files) {
    const links=(files||[]).map(file=>{
      const query=new URLSearchParams({project:s.project.id,comment:comment.id,file:file.path});
      return '<li><a href="/api/reply-attachment?'+esc(query)+'">'+esc(file.name)+'</a></li>';
    }).join("");
    return links?'<ul class="reply-files">'+links+'</ul>':"";
  }

  function commentCard(comment) {
    const threaded=requestRecipient(comment);
    if(threaded) return requestCard(comment);
    const disposition=comment.resolved?(comment.disposition==="modified"?"已应用修改":"已回复"):"等待咨询顾问处理";
    const context=comment.selected_text?'<blockquote>“'+esc(comment.selected_text)+'”</blockquote>':'';
    const replacement=comment.replacement_text?'<div class="replacement-result"><small>咨询顾问的修改</small><p>'+esc(comment.replacement_text)+'</p></div>':'';
    const attachments=(comment.reply_files||[]).map(file=>{
      const query=new URLSearchParams({project:s.project.id,comment:comment.id,file:file.path});
      return '<li><a href="/api/reply-attachment?'+esc(query)+'">'+esc(file.name)+'</a></li>';
    }).join("");
    const reply=comment.reply?'<div class="consultant-response"><small>咨询顾问回复</small><p>'+esc(comment.reply)+'</p>'+replacement+(attachments?'<ul class="reply-files" aria-label="随回复提供的资料">'+attachments+'</ul>':'')+forwardButton(comment,0)+'</div>':'';
    const subject=comment.request_materials?"资料请求":comment.target_label||"页面选区";
    const contextSales=comment.sales_context!=null?" · 会中试算 "+fmt(comment.sales_context)+" 辆":"";
    return '<article class="comment-card" id="'+esc(comment.id)+'"><header><span>'+esc(roles[comment.role]?.[0]||comment.role)+esc(contextSales)+'</span><time>'+esc(comment.created_at||"")+'</time></header>'+context+'<p class="comment-body">'+esc(comment.text)+'</p><footer><span>'+esc(subject)+'</span><span class="comment-state">'+esc(disposition)+'</span>'+forwardButton(comment)+'</footer>'+reply+(state.role==="consultant"&&!comment.resolved?replyForm(comment):"")+'</article>';
  }

  function requestRecipient(item) {
    return item.recipient || (["manager","committee"].includes(item.role)||item.selected_text?"consultant":null);
  }

  function requestStatus(item) {
    if(item.confirmed_at||item.resolved) return "closed";
    const recipient=requestRecipient(item);
    const messages=item.messages||[];
    if((messages.at(-1)?.role||(!messages.length&&item.reply?"consultant":null))===recipient) return "confirmation";
    return messages.some(message=>message.role===recipient)||item.reply?"follow-up":"unanswered";
  }

  function incomingRevision(item) {
    const messages=item.messages||(item.reply?[{role:requestRecipient(item)}]:[]);
    return messages.reduce((revision,message,i)=>message.role!==s.role?i+1:revision,requestRecipient(item)===s.role?0:-1);
  }

  function readRequestKey(item) {
    return "fieldnote-read:"+s.project.id+":"+s.role+":"+item.id;
  }

  function isUnread(item) {
    if(item.confirmed_at||item.resolved||requestStatus(item)==="confirmation"||!s.role||![item.role,requestRecipient(item)].includes(s.role)) return false;
    return incomingRevision(item)>Number(localStorage.getItem(readRequestKey(item))??-1);
  }

  function unreadBadge(count) {
    return count?'<span class="inbox-count" aria-label="'+count+' 条未读沟通">'+count+'</span>':"";
  }

  function actionableComments(){
    return s.comments.filter(item=>{
      if(item.resolved||item.confirmed_at)return false;
      const recipient=requestRecipient(item)||"consultant",status=requestStatus(item);
      if(status==="confirmation")return false;
      return s.role===recipient;
    });
  }
  function todoMessageCount(){
    const chatTasks=s.role==="consultant"?qaChats.filter(c=>!c.completed_at&&questionUnread(c)).length:0;
    const reviewTask=s.role==="manager"&&s.manager_review?.status==="pending"&&!s.final_report||s.role==="committee"&&s.progress?.stage==="approved"&&!s.final_report;
    return actionableComments().length+chatTasks+Number(needsFinalReceipt())+Number(!!reviewTask);
  }
  function todoBadge(){return unreadBadge(todoMessageCount());}
  function requestInboxBadge() {
    return unreadBadge(visibleRequests().filter(isUnread).length+Number(hasFinalNotice()));
  }

  function renderInboxBadge() {
    const all=root.querySelector("[data-action=read-all]");
    if(all)all.hidden=!unreadAll();
    root.querySelectorAll("[data-team-count]").forEach(badge=>badge.innerHTML=unreadAll());
    root.querySelectorAll("[data-todo-badge]").forEach(badge=>badge.innerHTML=todoBadge());
    root.querySelectorAll("[data-annotation-badge]").forEach(badge=>badge.innerHTML=unreadBadge(actionableComments().length));
    root.querySelectorAll("[data-request-inbox]").forEach(badge=>badge.innerHTML=requestInboxBadge());
    root.querySelectorAll("[data-qa-inbox]").forEach(badge=>badge.innerHTML=questionInboxBadge());
  }

  function clearThreadIndicators(el){
    el.querySelectorAll(".request-new-label,[data-read-thread]").forEach(n=>n.remove());
    el.querySelectorAll(".qa-unread-reply").forEach(n=>n.classList.remove("qa-unread-reply"));
  }
  function markThread(chat){
    if(chat)localStorage.setItem("fieldnote-qa-read:"+qaDraftKey(chat),String(chat.messages.length-1));
  }
  document.addEventListener("click",e=>{
    const read=e.target.closest("[data-read-thread]");
    if(!read)return;
    markThread(qaChats.find(c=>c.id===read.dataset.readThread));
    const box=read.closest(".qa-conversation");if(box)clearThreadIndicators(box);renderQuestionContent();
    renderInboxBadge();
  });
  function markRequestRead(card) {
    const item=s.comments.find(entry=>entry.id===card.dataset.requestId);
    if(!item||!isUnread(item)) return;
    localStorage.setItem(readRequestKey(item),String(incomingRevision(item)));
    card.classList.remove("request-unread");
    card.querySelector(".request-new-label")?.remove();
    card.querySelectorAll(".request-reply-unread").forEach(reply=>reply.classList.remove("request-reply-unread"));
    renderInboxBadge();
  }

  function requestGroups(items,opened=new Set()) {
    const ordered=[...items].reverse();
    return [["未回复","unanswered"],["已追问 · 待回复","follow-up"],["已回复 · 待确认","confirmation"],["已结束","closed"]].map(([label,key])=>{
      const group=ordered.filter(item=>requestStatus(item)===key);
      const attention=["unanswered","follow-up"].includes(key)&&group.some(item=>requestRecipient(item)===s.role);
      return '<details class="request-group request-'+key+(attention?" request-attention":"")+'" data-request-status="'+key+'" '+(attention||opened.has(key)||group.some(item=>item.id===openRequestId||isUnread(item))?"open":"")+'><summary>'+label+' <small>'+group.length+'</small>'+(attention?'<span class="request-action-badge">待你处理</span>':'')+'</summary>'+
        (group.map(commentCard).join("")||'<p class="empty-note">暂无消息。</p>')+'</details>';
    }).join("");
  }

  function visibleRequests() {
    return s.comments.filter(item=>requestRecipient(item)&&[item.role,requestRecipient(item)].includes(s.role));
  }

  function requestCard(comment) {
    const recipient=requestRecipient(comment);
    const messages=comment.messages||(comment.reply?[{role:recipient,text:comment.reply,files:comment.reply_files,replacement_text:comment.replacement_text}]:[]);
    const seen=Number(localStorage.getItem(readRequestKey(comment))??-1);
    const status=requestStatus(comment);
    const closed=status==="closed";
    const waiting=status==="confirmation";
    const id=esc(comment.id);
    const history=messages.map((message,index)=>
      '<section class="request-message'+(message.role!==s.role&&index+1>seen?' request-reply-unread':'')+'"><header><small>'+esc(roles[message.role]?.[0]||message.role)+'</small>'+forwardButton(comment,index)+'</header><p>'+esc(message.text)+'</p>'+
      (message.replacement_text?'<p>调整后的措辞　'+esc(message.replacement_text)+'</p>':'')+requestAttachments(comment,message.files)+'</section>').join("");
    const original=comment.forwarded;
    const forwarded=original?'<section class="request-message"><small>原消息 · '+esc(roles[original.role]?.[0]||"项目资料批注")+'</small>'+
      (original.selected_text?'<blockquote>'+esc(original.selected_text)+'</blockquote>':'')+
      '<p>'+esc(original.text)+'</p>'+(original.replacement_text?'<p>调整后的措辞　'+esc(original.replacement_text)+'</p>':'')+
      requestAttachments(comment,comment.forward_files)+'</section>':"";
    const unread=!closed&&isUnread(comment);
    const owner=s.role===comment.role;
    const ownerReply=owner&&!closed?'<form class="response-form" data-request-follow-up="'+id+'"><label>继续回复<textarea name="text" required maxlength="3000" rows="2" placeholder="可以追问或补充说明"></textarea></label><div class="review-links"><button class="button-secondary">发送回复</button>'+
      '<button type="button" class="button-primary" data-confirm-request="'+id+'">结束批注</button></div></form>':'';
    const recipientReply=s.role===recipient&&!owner&&!closed?replyForm(comment,messages.length?"继续回复":"回复发起人"):"";
    const subject={reminder:"进度提醒",idea:"新想法",materials:"索取资料",forward:"转发消息"}[comment.request_kind]||(comment.request_materials?"索取资料":comment.selected_text?"选区批注":"问题");
    return '<article class="comment-card'+(unread?' request-unread':'')+'" data-request-id="'+id+'" id="'+id+'"><header><span>'+esc(roles[comment.role][0])+' → '+esc(roles[recipient][0])+' · '+esc(subject)+'</span><span class="comment-state">'+(closed?"已解决":waiting?(owner?"待你确认":"待对方确认"):(s.role===recipient?"待你回复":"待对方回复"))+'</span>'+(unread?'<button class="request-new-label text-button" type="button" aria-label="将该消息标为已读">'+(incomingRevision(comment)>0?"有新回复":"未读")+'</button>':'')+'</header>'+
      (comment.selected_text?'<blockquote>'+esc(comment.selected_text)+'</blockquote>':'')+(comment.text?'<p class="comment-body">'+esc(comment.text)+'</p>':'')+forwarded+(!closed?forwardButton(comment):"")+(comment.selected_text?'<button type="button" class="origin-link" data-locate-comment="'+id+'">查看批注原文 ↗</button>':"")+history+(comment.selected_text?annotationComparison(comment):"")+ownerReply+recipientReply+'</article>';
  }

  function replyForm(comment,label="回复提交人") {
    const edit=s.final_report||s.role!=="consultant"||!comment.selected_text?'':'<details><summary>如需修改报告</summary><div class="response-grid"><label>处理方式<select name="disposition"><option value="reply">仅回复</option><option value="modified">在原版本修改</option></select></label><label>替换选中文字<textarea name="replacement_text" rows="2"></textarea></label></div></details>';
    return '<form class="response-form" data-reply="'+esc(comment.id)+'"><label>'+label+'<textarea name="reply" required maxlength="3000"></textarea></label><details class="reply-attachments"><summary>附加资料</summary><label>补充资料<input name="files" type="file" multiple accept=".pdf,.pptx,.docx,.xlsx,.csv,.png,.jpg,.jpeg,.webp,.txt,.md,.json"><small>附件随本条回复送达，合计最多 20 MB。</small></label></details>'+edit+'<button class="button-primary">发送回复</button></form>';
  }

  function commentInbox(filter) {
    const items=filter?s.comments.filter(item=>item.role===filter):s.comments;
    if(!items.length) return '<div class="empty-note">还没有收到批注。页面阅读者可用鼠标选中文字，直接添加批注。</div>';
    return items.slice().reverse().map(commentCard).join("");
  }

  function sendForReviewButton() {
    if(s.manager_review?.status==="pending"&&s.role==="consultant"&&!s.final_report)return route("chat","已送审 · 联系项目经理","button-secondary");
    if(!s.final_report&&!s.historyVersion&&s.role==="consultant"&&s.pipeline?.status!=="verified"){
      return s.pipeline?.job?.status==="running"?'<button class="button-secondary" disabled>报告生成与复核中</button>':'<button class="button-primary" data-workspace-view="data" title="先核对数据并通过独立复核">提交给项目经理 · 先核验</button>';
    }
    if(s.final_report||!(s.pipeline?.status==="verified"||s.submissions?.generated?.length||s.submissions?.results?.length)||s.historyVersion) return "";
    const label=s.manager_review?"重新提交给项目经理":"提交给项目经理";
    return '<button class="button-primary" data-action="submit-generated">'+label+'</button>';
  }

  function projectReturnNote() {
    return s.manager_review?.status==="returned"
      ? '<aside class="consultant-return"><strong>项目经理的退回意见</strong><p>'+esc(s.manager_review.note)+'</p></aside>'
      : "";
  }

  function consultantReviewStatus() {
    const review=s.manager_review;
    if(s.final_report?.completed_at) return ["项目已结束","项目经理和委员会均已确认最终交付。"];
    if(s.final_report?.sent_at) return ["最终交付已发送","到「最终导出」查看两方的确认状态。"];
    if(s.final_report) return ["委员会已确认","到「最终导出」生成并发送最终交付文件。"];
    const statuses={
      pending:["待项目经理审阅","等待项目经理批准或退回。"],
      returned:["待修改","按退回意见修订后，再提交审阅。"],
      approved:["项目经理已批准","批准稿已提供给委员会。"]
    };
    return statuses[review?.status]||["尚未送审",s.assessment?"核对当前汇报后，可提交项目经理审阅。":"生成汇报或上传已完成的材料。"];
  }

  function consultantTodo() {
    const visible=s.comments.filter(item=>[item.role,requestRecipient(item)||"consultant"].includes(s.role));
    const pending=actionableComments();
    const done=visible.filter(item=>item.resolved||item.confirmed_at);
    const waiting=visible.filter(item=>!item.resolved&&!item.confirmed_at&&!pending.includes(item));
    const [status,next]=consultantReviewStatus();
    const action=s.final_report?"":s.manager_review?.status==="pending"?'<button class="button-secondary" data-share-role="manager">复制经理审阅入口</button>':sendForReviewButton();
    const share=s.approved_report?'<button class="button-secondary" data-share-role="committee">复制委员会入口</button>':'';
    const cards=items=>items.slice().reverse().map(item=>item.selected_text?annotationRow(item):commentCard(item)).join("");
    const final=s.final_report;
    const notice=final?'<aside class="final-confirmation-notice"><div><strong>委员会已确认最终成果</strong>'+
      (hasFinalNotice()?'<span class="request-new-label">未读</span>':'')+
      '<p>'+esc(final.confirmed_at)+' · '+(final.assessment?fmt(final.assessment.sales_units)+' 辆 · '+cash(final.assessment.net_contribution_yuan)+' · '+esc(final.assessment.recommendation):esc(final.data.report_sections?.[0]?.body||"咨询成果"))+'</p></div>'+
      '<button type="button" class="button-secondary" data-action="view-final-notice">查看最终稿</button></aside>':'';
    const nextStep=s.final_report?.completed_at?"":nextPanel(true);
    const unread=qaInboxContext===s.project.id+":"+s.role?qaChats.filter(c=>!c.completed_at&&questionUnread(c)):[];
    const chatTasks=unread.map(c=>'<article class="todo-discussion"><div><small>项目沟通 · 新消息</small><strong>'+esc(c.title)+'</strong></div><button class="button-secondary" data-todo-chat="'+esc(c.id)+'">查看消息</button></article>').join("");
    const completion=activeCollaboration()&&collaborationStatus?.finished?'<p class="todo-completion">沟通和修改体验已完成 · 沟通、批注与审阅记录已保留。</p>':'';
    return completion+nextStep+notice+'<section class="workbench-header"><div><strong>'+esc(status)+'</strong><p>'+esc(next)+'</p></div><div class="review-links">'+action+share+'</div></section>'+projectReturnNote()+
      panel("我的待办",(pending.length+unread.length)+" 项 · 批注处理与未读消息",cards(pending)+chatTasks||'<p class="empty-note">暂无待办事项。</p>')+
      (waiting.length?'<details class="consultant-history"><summary>等待对方处理 · '+waiting.length+'</summary>'+cards(waiting)+'</details>':'')+
      (done.length?'<details class="consultant-history"><summary>已完成批注 · '+done.length+'</summary>'+cards(done)+'</details>':'');
  }

  function consultantProjectWork() {
    const tools=[["research","1 核验资料"],["decision","2 试算与建议"],["export","3 导出汇报"],["submissions","上传材料"],["results","版本记录"]];
    const buttons=tools.map(([id,label])=>'<button type="button" data-project-tool="'+id+'" aria-pressed="'+(workTool===id)+'">'+label+'</button>').join("");
    const views={research:researchGeneratorPanel,decision:workDecision,export:workExport,submissions:consultantDeliverables,results:consultantHistory};
    return '<nav class="result-subtabs" aria-label="项目工作工具">'+buttons+'</nav>'+views[workTool]();
  }

  function summaryConsultant() {
    const a=s.assessment;
    const pending=s.comments.filter(item=>!item.resolved);
    const [status,next]=consultantReviewStatus();
    const draft=a?'<h3>'+esc(a.recommendation)+'</h3><p>当前销量 '+fmt(a.sales_units)+' 辆 · 三年净贡献 '+cash(a.net_contribution_yuan)+'</p>':
      '<p>从研究资料生成汇报，或上传已有的汇报材料。</p>';
    const mainAction=a?'<button class="button-secondary" data-section="deliverables">打开当前汇报</button>':
      '<button class="button-primary" data-section="research">生成汇报</button>';
    const reviewAction=s.manager_review?.status==="pending"?'<button class="button-secondary" data-share-role="manager">复制经理审阅入口</button>':
      s.manager_review?.status==="approved"?'<button class="button-secondary" data-share-role="committee">复制委员会入口</button>':
      sendForReviewButton();
    const feedback=pending.length?'<ul class="consultant-feedback-list">'+pending.slice().reverse().slice(0,3).map(item=>'<li><small>'+esc(roles[item.role]?.[0]||"项目批注")+'</small><span>'+esc(item.text)+'</span></li>').join("")+'</ul>':'<p>没有待处理批注。</p>';
    return pageHeading("咨询顾问工作台","")+
      '<div class="consultant-overview"><section class="consultant-review-card"><div><span class="status-pill">'+esc(status)+'</span><p>'+esc(next)+'</p></div>'+reviewAction+'</section>'+
      projectReturnNote()+
      panel("当前汇报","",draft,mainAction)+
      panel("待处理意见",pending.length+" 条待处理",feedback,'<button class="button-secondary" data-section="comments">打开意见队列</button>')+'</div>';
  }

  function consultantFeedback() {
    const pending=s.comments.filter(item=>!item.resolved);
    const done=s.comments.filter(item=>item.resolved);
    const cards=items=>items.slice().reverse().map(item=>item.selected_text?annotationRow(item):commentCard(item)).join("");
    return pageHeading("审阅意见","处理项目经理的退回意见和各方批注。")+
      projectReturnNote()+panel("待处理",pending.length+" 条",cards(pending)||'<p class="empty-note">没有待处理批注。</p>')+
      (done.length?'<details class="consultant-history"><summary>已处理的页面批注（'+done.length+'）</summary>'+cards(done)+'</details>':'');
  }

  function consultantHistory() {
    const versions=s.versions.slice().reverse();
    const rows=versions.map(v=>'<button class="version-card" data-version="'+esc(v.id)+'"><strong>'+esc(v.label)+'</strong><small>'+esc(v.description||"")+'</small></button>').join("");
    return pageHeading("版本记录","查看已保存的分析版本。")+
      panel("分析版本","",rows||'<p class="empty-note">尚无保存版本。</p>',
        s.assessment&&!s.historyVersion&&!s.final_report?'<button class="button-secondary" data-action="generate">保存当前版本</button>':'')+
      (s.historyVersion&&s.assessment?recommendation()+metrics():"");
  }

  function reviewLinks(report, stage) {
    if(!report.assessment&&!generalProject(report)) return "";
    return '<div class="review-links">'+["决策汇报.pptx","汇报提纲.md"].map(name=>{
      const query=new URLSearchParams({role:s.role,project:s.project.id,review:report.id,stage,name});
      return '<a href="/api/review-report?'+esc(query)+'">'+name+'</a>';
    }).join("")+'</div>';
  }

  function reviewFiles(files, kind) {
    return '<ul class="review-files">'+(files||[]).map(file=>{
      const query=new URLSearchParams({role:s.role,project:s.project.id,path:"submissions/"+kind+"/"+file.path});
      return '<li><a href="/api/source?'+esc(query)+'" target="_blank" rel="noopener">'+esc(file.name)+'</a></li>';
    }).join("")+'</ul>';
  }

  function summaryManager() {
    const review=s.manager_review;
    const title=pageHeading("项目经理审阅","核对顾问提交的成果及其推导，再批准或退回修改。");
    if(!review) return title+'<p class="empty-note">等待咨询顾问提交审阅。</p><button class="button-secondary" data-section="comments">发消息</button>';
    const report=s.final_report||review;
    const a=report.assessment;
    const nodes=report.nodes||[];
    const label={pending:"待审阅",returned:"已退回顾问",approved:"已批准"}[review.status];
    const actions=review.status==="pending"?'<form id="manager-review" data-review="'+esc(review.id)+'">'+(a?'<div class="edit-grid"><label>批准稿的立项建议<input name="recommendation" maxlength="22" value="'+esc(a.recommendation)+'"></label><label>批准稿的成立条件<textarea name="condition" maxlength="120" rows="3">'+esc(a.condition)+'</textarea></label></div>':'')+'<label>审阅说明<textarea name="note" maxlength="1200" placeholder="退回时请写明要修改的结论、证据或推导"></textarea></label><div class="review-links"><button class="button-primary" name="action" value="approve">批准并提供给委员会</button><button class="button-secondary" name="action" value="return">退回顾问修改</button></div></form>':'';
    const views=(a||generalProject(report))?displayNavigation(managerTab==="images"?"report":"reasoning")+'<div id="manager-content">'+(managerTab==="images"?reportImageViewer()+(s.final_report?"":reviewLinks(review,"submitted")):baseReasoning(nodes))+'</div>':"";
    const extras=!s.final_report&&(review.results?.length||review.process?.length)?'<details class="consultant-history"><summary>顾问随附文件</summary>'+reviewFiles(review.results,"result")+reviewFiles(review.process,"process")+'</details>':"";
    return title+panel(s.final_report?"委员会确认成果":"顾问提交的成果",s.final_report?"最终稿已锁定":label+" · "+esc(review.submitted_at),views+extras)+
      (s.final_report?"":panel("审阅决定","",actions+(review.note?'<p>'+esc(review.note)+'</p>':'')));
  }

  function summaryCommittee() {
    const approved=s.approved_report;
    const title=pageHeading(s.final_report?"委员会确认成果":"已批准成果与销量试算","");
    if(!approved) return title+'<p class="empty-note">等待项目经理批准成果。</p><button class="button-secondary" data-section="comments">发消息</button>';
    const a=approved.assessment;
    if(!a) return generalCommittee();
    const shown=(s.final_report||s.committee_report)?.assessment||a;
    const input=s.final_report?'<p class="final-locked">已确认销量 '+fmt(shown.sales_units)+' 辆 · 结果已锁定</p>':
      '<form id="committee-sales" class="live-sales"><label for="committee-sales-units">三年累计增量销量</label><input id="committee-sales-units" name="units" type="number" min="0" max="999999999" step="1" value="'+shown.sales_units+'" required><span>辆</span><button type="submit" class="button-secondary">试算</button></form>';
    const result='<div id="committee-result" aria-live="polite">'+committeeResult(shown)+'</div>';
    const confirm=!s.final_report&&s.progress?.stage==="approved"&&approved.data?'<button type="button" class="button-primary" data-action="committee-confirm">确认并锁定成果</button>':'';
    return title+panel("改款预算 "+fmt(shown.one_time_cost_yuan/10000)+" 万元","累计增量销量以维持现款为对照。",input+result+confirm)+
      '<details class="committee-details '+(committeeFullscreen?'is-fullscreen':'')+'" '+(committeeDetailsOpen?"open":"")+'><summary>项目展示</summary><div id="committee-details-body">'+committeeDetails()+'</div></details>'+
      (s.final_report&&!(committeeDetailsOpen&&committeeTab==='files')?finalPanel():"");
  }

  function committeeDetails() {
    const report=s.final_report||s.committee_report||s.approved_report;
    if(!report?.data)return '';
    const tabs=[['images','报告图片'],['reasoning','推导过程'],['graph','资料关系图'],['sources','原始资料'],['history','版本记录'],['files','文件与交付']];
    const nav='<div class="committee-display-toolbar"><nav class="committee-display-tabs" aria-label="委员会项目展示">'+tabs.map(([key,label])=>'<button type="button" data-committee-view="'+key+'" '+(key===committeeTab?'aria-current="page"':'')+'>'+label+'</button>').join('')+'</nav><button type="button" class="button-secondary" data-committee-fullscreen>'+(committeeFullscreen?'退出全屏':'全屏展示')+'</button></div>';
    const body=committeeTab==='images'?reportImageViewer():committeeTab==='reasoning'?baseReasoning(report.nodes||[],false):committeeTab==='graph'?sourceGraph():committeeTab==='sources'?baseSources():reviewMaterial(committeeTab);
    return nav+'<div id="committee-detail-content">'+body+'</div>';
  }

  function refreshCommitteeDetails() {
    const body=root.querySelector("#committee-details-body");
    if(!body) return;
    body.innerHTML=committeeDetails();
    if(body.querySelector("#report-picture")) showReportImages(s.final_report||s.committee_report||s.approved_report);
    highlightResult();
  }

  function finalPanel(title="最终交付") {
    const final=s.final_report;
    if(!final) return "";
    const a=final.assessment;
    const editable=s.role==="consultant"&&!!final.exported_at&&!final.sent_at;
    const links=final.files.map((name,index)=>{
      const query=new URLSearchParams({project:s.project.id,name});
      const replacement=final.replacements?.[name];
      const picker=editable?'<button type="button" class="button-secondary" data-replace-final="'+index+'">更换文件</button>'+
        '<input type="file" hidden data-final-file-index="'+index+'" accept="'+(index===0?".pptx":".md,.txt,.pdf,.docx")+'">':"";
      const regenerate=editable&&index===0&&(!final.preview_pptx||replacement)?
        '<button type="button" class="button-secondary" data-action="final-preview-pptx">按报告图片重新生成 PPT</button>':"";
      return '<li><div><a href="/api/final-file?'+esc(query)+'">'+esc(name)+'</a>'+
        (replacement?'<small>本地文件 · '+esc(replacement.name)+'</small>':'')+'</div><div class="review-links">'+picker+regenerate+'</div></li>';
    }).join("");
    let action="";
    if(s.role==="consultant"&&!final.exported_at) action='<button class="button-primary" data-action="final-export">生成最终交付文件</button>';
    else if(s.role==="consultant"&&!final.sent_at) action='<button class="button-primary" data-action="final-send">发送给项目经理和委员会</button>';
    else if(needsFinalReceipt()) action='<button class="button-primary" data-action="final-ack">确认最终交付</button>';
    const receipts=final.sent_at?'<p>顾问发送于 '+esc(final.sent_at)+'</p><ul class="final-receipts">'+["manager","committee"].map(role=>
      '<li><strong>'+roles[role][0]+'</strong><span>'+esc(final.receipts?.[role]?"已确认 · "+final.receipts[role]:"待确认")+'</span></li>').join("")+'</ul>':
      '<p class="empty-note">'+(final.exported_at?"最终文件已生成，等待顾问发送。":"等待咨询顾问生成最终交付文件。")+'</p>';
    const closeTime=final.completed_at?'<p>项目结束于 '+esc(final.completed_at)+'</p>':'';
    return '<div id="final-delivery">'+panel(title,"委员会确认于 "+esc(final.confirmed_at)+" · 已锁定",
      '<p class="final-locked">'+(a?fmt(a.sales_units)+' 辆 · '+cash(a.net_contribution_yuan)+' · '+esc(a.recommendation):esc(final.data.report_sections?.[0]?.body||'已确认咨询成果'))+'</p>'+
      (links?'<ul class="final-file-list">'+links+'</ul>':'')+receipts+closeTime+(action?'<div class="review-links">'+action+'</div>':''))+'</div>';
  }

  async function uploadFinalFile(input) {
    const file=input.files[0];
    const name=s.final_report?.files[Number(input.dataset.finalFileIndex)];
    if(!file||!name) return;
    const projectId=s.project.id, finalId=s.final_report.id;
    const [encoded]=await encodeFiles([file]);
    const result=await api("/api/final-replace","POST",{project_id:projectId,final_id:finalId,role:s.role,name,file:encoded});
    if(s.project?.id!==projectId||s.final_report?.id!==finalId) return;
    applyProgress(result);
    render();
    toast("已更换「"+name+"」。");
  }

  async function exportReportLayout(final) {
    await document.fonts.ready;
    return slideTitles.map((_,index)=>drawReportImage(index,final,true));
  }

  function completedProjectPage() {
    const outcomes=s.page==="archive-results";
    const controls="";
    const title=outcomes?"项目成果":s.project.title;
    const cards='<div class="archive-choices"><button type="button" data-action="archive-results"><strong>项目成果</strong><span>查看确认结论并下载最终交付文件</span></button>'+
      '<button type="button" data-action="archive-process"><strong>项目过程</strong><span>进入原项目工作区，查看报告、推导和沟通</span></button></div>';
    root.innerHTML=workspaceRail("project")+'<main class="create-workspace result-workspace">'+projectHeader(controls)+
      '<div class="result-wrap"><div class="archive-heading"><p>'+"项目已完成"+'</p><h1>'+esc(title)+'</h1></div>'+
      (outcomes?finalPanel("最终交付文件"):cards)+'</div></main>';
  }

  function committeeResult(a) {
    return '<section class="decision-block annotatable" data-node="recommendation"><span>立项建议</span><h2>'+esc(a.recommendation)+'</h2><p>'+esc(a.condition)+'</p></section>'+
      '<div class="metric-strip"><div class="annotatable" data-node="net"><span>三年净贡献</span><strong class="'+(a.net_contribution_yuan<0?'negative':'positive')+'">'+cash(a.net_contribution_yuan)+'</strong></div><div class="annotatable" data-node="breakeven"><span>最低回收投入销量</span><strong>'+fmt(a.break_even_units)+' 辆</strong></div><div class="annotatable" data-node="contribution"><span>单辆增量贡献</span><strong>'+fmt(a.contribution_per_unit_yuan)+' 元</strong></div></div>';
  }

  function verificationItems() {
    return '<ul class="question-list annotatable" data-node="verification"><li>市场团队核对燃油 SUV 细分零售和竞品改款案例，验证目标市场需求。</li><li>产品与渠道团队核对现款销量基线、经销商预测和可归因的改款增量，更新销量输入。</li><li>财务复核单辆贡献和一次性投入。按新口径重算，再提交委员会复议。</li></ul>';
  }

  function quickCommentForm() {
    const recipients=Object.entries(roles).filter(([role])=>role!==s.role).map(([role,info])=>'<option value="'+role+'">'+info[0]+'</option>').join("");
    return '<form id="quick-comment"><label>收件人<select name="recipient" required><option value="">选择收件人</option>'+recipients+'</select></label><label>消息类型<select name="kind"><option value="question">提出问题</option><option value="materials">索取资料</option><option value="reminder">进度提醒</option><option value="idea">提出新想法</option></select></label><label>消息<textarea name="text" required maxlength="3000" placeholder="写下要问的问题、想补充的要求或进度提醒"></textarea></label><button class="button-secondary">发送消息</button></form>';
  }

  function requestWorkspace() {
    const inbox=panel("审阅事项与批注","",requestGroups(visibleRequests()),'<button class="text-button" data-action="refresh-requests">刷新消息</button>');
    if(s.project?.demo_archive) return inbox;
    return '<div class="manager-requests">'+panel("新增审阅事项","",quickCommentForm())+inbox+'</div>';
  }

  async function refreshRequests() {
    const {role,project}=s;
    const query=new URLSearchParams({project:project.id,role});
    const result=await api("/api/requests?"+query);
    if(s.role!==role||s.project?.id!==project.id) return;
    const commentsChanged=JSON.stringify(s.comments.filter(item=>requestRecipient(item)))!==JSON.stringify(result.comments);
    s.comments=[...s.comments.filter(item=>!requestRecipient(item)),...result.comments];
    s.progress=result.progress;
    if(commentsChanged&&s.page==='base'&&['todo','annotations'].includes(resultTab)&&!qaOpen&&!root.querySelector('textarea:focus,input:focus')&&!window.getSelection()?.toString())renderBaseContent();
    renderProgress();
    renderInboxBadge();
    const notes=root.querySelector(".notes-toggle");
    if(notes){
      const count=pendingNotes().length;
      notes.querySelector("b").textContent=count;notes.disabled=!count;
    }
    const list=root.querySelector(".request-list,.manager-requests > .panel:last-child .panel-body");
    const revision=JSON.stringify(result.comments);
    if(root.querySelector("#slide-text")&&root.querySelector("#slide-text").dataset.inbox!==revision){
      root.querySelector("#slide-text").dataset.inbox=revision;
      drawPins();
    }
    if(list&&list.dataset.messages!==revision&&!list.contains(document.activeElement)&&!document.querySelector(".scrim")&&!window.getSelection()?.toString()){
      const opened=new Set([...list.querySelectorAll(".request-group[open]")].map(group=>group.dataset.requestStatus));
      list.innerHTML=requestGroups(result.comments,opened);
      list.dataset.messages=revision;
    }
  }

  function projectSourcePanel() {
    return panel("导入的项目原始资料","资料来自创建项目时选择的文件夹，按原相对路径保存在项目中。",'<div class="project-file-list">'+projectFileRows()+'</div>');
  }

  function analysisPanel() {
    const a=s.assessment;
    if(!a) return pageHeading("销量试算","先在资料研究流程中导入客户测算资料。")+panel("暂不可计算","当前项目没有结构化财务输入。",'<p class="empty-note">在“资料研究与汇报生成”中导入包含投入、单辆贡献和累计增量销量的 JSON。</p>');
    const formulas=(s.data.model?'<div class="formula-row annotatable" data-content-id="formula-code"><span>已核验计算代码</span><pre>'+esc(s.data.model.code)+'</pre><p>盈亏平衡 '+fmt(a.break_even_units)+' 辆；三年净贡献 '+cash(a.net_contribution_yuan)+'</p></div>':'<div class="formula-row annotatable" data-content-id="formula-be" data-node="breakeven"><span>盈亏平衡销量</span><p>向上取整（'+fmt(a.one_time_cost_yuan)+' 元 ÷ '+fmt(a.contribution_per_unit_yuan)+' 元/辆）＝ '+fmt(a.break_even_units)+' 辆</p></div><div class="formula-row annotatable" data-content-id="formula-net" data-node="net"><span>三年净贡献</span><p>'+fmt(a.sales_units)+' × '+fmt(a.contribution_per_unit_yuan)+' − '+fmt(a.one_time_cost_yuan)+' ＝ '+cash(a.net_contribution_yuan)+'</p></div>');
    if(s.role!=="consultant"||s.historyVersion) return pageHeading("分析与测算","此身份可以查看和批注，正式模型输入由咨询顾问维护。")+metrics()+panel("测算方法","按客户提供的公式复核输入、盈亏平衡和净贡献。",formulas+scenarioTable());
    return pageHeading("销量试算","输入一个销量数，单独生成该销量对应的净贡献、建议、图表和汇报结果。")+metrics()+panel("生成新的销量结果","原始文件中的输入保留不变。每次填写新销量都会另存一个可切换的试算结果。",'<div class="edit-grid"><label>上市后三年累计增量销量<input id="sales-input" type="number" min="0" step="1" value="'+a.sales_units+'"><small>相对维持现款的累计增量辆数。</small></label><label>单辆增量贡献<input id="contribution-input" type="number" min="1" step="1" value="'+a.contribution_per_unit_yuan+'"><small>可按顾问核实后的客户输入调整，单位：元／辆。</small></label></div><button class="button-primary" data-action="recalculate">按此销量生成新的结果</button>'+formulas+scenarioTable());
  }

  function dependencyGraph() {
    const children=new Map(s.nodes.map(item=>[item.id,item.children||[]]));
    return '<div class="dependency-list">'+s.nodes.map((item,index)=>'<button class="dependency-entry annotatable '+(s.activeNode===item.id?'selected':'')+'" data-content-id="dependency-'+item.id+'" data-node="'+item.id+'"><span>'+String(index+1).padStart(2,"0")+'</span><div><strong>'+esc(item.label)+'</strong><p>'+esc(item.description)+'</p><small>来源：'+esc(item.source)+'</small></div><b>'+((children.get(item.id)||[]).length?((children.get(item.id)||[]).map(id=>s.nodes.find(node=>node.id===id)?.label||id).join(" · ")):"末端输出")+'</b></button>').join("")+'</div>';
  }

  function strategyPanel() {
    return panel("已保存的整理方式","在其他项目中可以继续使用。",s.strategies.map(item=>'<article class="strategy-row"><div><strong>'+esc(item.name)+'</strong><p>'+esc(item.description)+'</p></div><button class="button-secondary" data-use-strategy="'+esc(item.id)+'">'+(s.strategy?.id===item.id?"使用中":"应用")+'</button></article>').join("")+'<form id="strategy-form"><label>创建自己的整理方式<input name="name" required placeholder="例如：行业研究资料归档"></label><label>分类说明<textarea name="description" required rows="2" placeholder="例如：按来源、时期和统计对象分类，并标记疑似重复"></textarea></label><button class="button-secondary">保存整理方式</button></form>');
  }

  function workBody() {
    if(s.role==="consultant") {
      if(s.section==="deliverables") return reportWorkspace();
      if(s.section==="research") return researchGeneratorPanel();
      if(s.section==="comments") return consultantFeedback();
      if(s.section==="submissions") return consultantDeliverables();
      if(s.section==="materials") return pageHeading("资料与证据","从整理后的证据回到原始资料和报告原文。")+projectSourcePanel()+panel("市场证据","每项数据注明统计对象、时期、单位和来源。",evidenceRows()+evidenceLimit());
      if(s.section==="analysis") return analysisPanel();
      if(s.section==="dependencies") return pageHeading("项目推导关系","从原始材料追到公式、判断与项目输出。")+panel("依赖链路","选中任一节点，再选中页面文字添加批注。",dependencyGraph());
      if(s.section==="strategy") return pageHeading("资料整理方式","自定义整理方式与项目分析版本分开保存。")+strategyPanel();
      if(s.section==="results") return consultantHistory();
      return summaryConsultant();
    }
    if(s.role==="manager") {
      if(s.section==="materials") return pageHeading("来源与口径审阅","核对原始报告与平台证据卡之间的对象和时期。")+panel("证据来源","逐条打开协会报告复核。",evidenceRows()+evidenceLimit())+projectSourcePanel();
      if(s.section==="method"||s.section==="dependencies") return pageHeading("组织方法与推导","来源、证据、计算、判断和结果按依赖层次排列。")+panel("项目方法链","点击链路节点查看上游资料和下游结果。",methodChain()+dependencyGraph());
      return summaryManager();
    }
    if(s.role==="committee") return generalProject(s.approved_report||s)?generalCommittee():summaryCommittee();
    return "";
  }

  function renderWork() {
    const committee=s.role==="committee";
    const reviewRole=committee||s.role==="manager";
    const actions="";
    const content=reviewRole&&s.section==="comments"?pageHeading("批注处理","")+requestWorkspace():
      (s.role==="consultant"&&["strategy","dependencies"].includes(s.section)?displayNavigation():"")+workBody();
    const banner=s.historyVersion?'<div class="version-banner">正在查看 '+esc(s.historyVersion.label)+' · 历史内容只读<button class="text-button" data-action="latest">回到当前版本</button></div>':'';
    root.innerHTML=workspaceRail("project")+'<main class="create-workspace result-workspace">'+projectHeader(actions)+
      '<div class="result-wrap role-workspace'+(committee?' committee-view':'')+'">'+""+
      '<div id="content-body">'+banner+content+(s.role==="manager"&&s.final_report&&s.section==="summary"?finalPanel():"")+'</div></div></main>';
    prefill();
    if(committee){if(generalProject(s.approved_report||s)){if(root.querySelector("#report-picture"))showReportImages(shownReport());}else refreshCommitteeDetails();}
    if(root.querySelector("#manager-content #report-picture")) showReportImages(s.final_report||s.manager_review);
    highlightResult();
    prepareContentAnchors();
  }

  function anchorCandidates(container) {
    return container.querySelectorAll(".annotatable,h1,h2,h3,p,li,td,th,blockquote,.metric-strip strong,.metric-strip span,.panel-head,.source-row,.source-note,.formula-row");
  }
  function prepareContentAnchors() {
    const container=document.querySelector("#content-body");
    if(!container) return;
    const counts=new Map();
    anchorCandidates(container).forEach((element,index)=>{
      if(element.closest("button,input,textarea,select,form")) return;
      const text=element.textContent.trim();
      if(!text) return;
      const signature=s.section+"|"+element.tagName+"|"+index;
      const occurrence=counts.get(signature)||0;
      counts.set(signature,occurrence+1);
      element.dataset.annotationAnchor=s.section+"-"+hash(signature)+"-"+occurrence;
    });
    applyTextOverrides(container);
  }
  function hash(text) {
    let value=0;
    for(let i=0;i<text.length;i++) value=((value<<5)-value+text.charCodeAt(i))|0;
    return Math.abs(value).toString(36);
  }
  function replaceRangeText(element, phrase, replacement) {
    const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
    const nodes=[];
    let text="",current;
    while((current=walker.nextNode())) { nodes.push({node:current,start:text.length,end:text.length+current.nodeValue.length}); text+=current.nodeValue; }
    const index=text.indexOf(phrase);
    if(index<0) return false;
    const start=nodes.find(item=>index>=item.start&&index<item.end);
    const endIndex=index+phrase.length-1;
    const end=nodes.find(item=>endIndex>=item.start&&endIndex<item.end);
    if(!start||!end) return false;
    const range=document.createRange();
    range.setStart(start.node,index-start.start);
    range.setEnd(end.node,endIndex-end.start+1);
    range.deleteContents();
    range.insertNode(document.createTextNode(replacement));
    return true;
  }
  function applyTextOverrides(container) {
    for(const override of s.text_overrides||[]) {
      if(override.section!==s.section) continue;
      const element=container.querySelector('[data-annotation-anchor="'+CSS.escape(override.anchor)+'"]');
      if(element) replaceRangeText(element,override.selected_text,override.replacement_text);
    }
  }

  function selectionMouseup() {
    if(!s.project||reportEditing||document.querySelector('.report-inline-editor,.annotation-dialog')) return;
    setTimeout(()=>{
      const selected=window.getSelection();
      const text=selected?.toString().trim();
      const content=selected?.anchorNode?.parentElement?.closest(".source-reader-body, #committee-detail-content, #committee-result, #manager-content, #content-body, #result-content, .desk-body, .discussion-log, .agent-log");
      if(!text||!content||!selected.rangeCount||!content.contains(selected.focusNode)) return removeSelectionButton();
      const range=selected.getRangeAt(0);
      const base=content.id==="result-content";
      const manager=content.id==="manager-content";
      const start=range.startContainer.nodeType===Node.ELEMENT_NODE?range.startContainer:range.startContainer.parentElement;
      if(start?.closest('input,textarea,select,button,nav'))return removeSelectionButton();
      const block=start?.closest("[data-node],[data-annotation-anchor]");
      const rect=range.getBoundingClientRect();
      const target=block?.closest("[data-node]")?.dataset.node||"input";
      s.selected={selected_text:text,anchor:block?.dataset.annotationAnchor||target,target_id:target,section:base?resultTab:s.section,workspace_view:activeWorkspaceView(),desk_board:s.page==='desk'&&desk.board,desk_step:s.page==='desk'?desk.inspect:null,chat_id:qaOpen?qaChatId:null,source_path:start.closest('.browser-source-reader')?.dataset.sourcePath||'',report_page:base&&resultTab==="images"?imageIndex:null,version_id:s.historyVersion?.id||currentVersionId()};
      const layer=start.closest("#slide-text");
      if(layer){
        const a=[...layer.children].indexOf(range.startContainer.parentElement),b=[...layer.children].indexOf(range.endContainer.parentElement);
        Object.assign(s.selected,{section:"images",report_page:imageIndex,span:a>=0&&b>=a?[a,range.startOffset,b,range.endOffset]:null});
      }
      if(base||manager){s.activeNode=target;highlightResult();}
      removeSelectionButton();

      const button=document.createElement("button");
      button.className="selection-action";
      button.textContent="＋ 批注选中文字";
      button.style.left=Math.max(12,Math.min(innerWidth-158,rect.left+rect.width/2-70))+"px";
      button.style.top=Math.max(10,rect.top-42)+"px";
      button.addEventListener("mousedown",event=>event.preventDefault());
      button.addEventListener("click",openAnnotationDialog);
      (start.closest('dialog[open]')||document.body).append(button);
      if((base||manager)&&s.role!=="committee"){
        const jump=document.createElement("button");
        jump.className="selection-action trace-jump";
        jump.textContent=manager?(managerTab==="reasoning"?"查看报告":"查看推导"):resultTab==="reasoning"?"关系图":"查看推导";
        jump.style.left=button.style.left;
        jump.style.top=button.style.top;
        jump.addEventListener("mousedown",event=>event.preventDefault());
        jump.addEventListener("click",()=>manager?switchManagerTab(managerTab==="reasoning"?"images":"reasoning"):switchResult(resultTab==="reasoning"?"graph":"reasoning"));
        document.body.append(jump);
      }
    },0);
  }
  function removeSelectionButton(){document.querySelectorAll(".selection-action").forEach(button=>button.remove());}
  function openAnnotationDialog() {
    if(!s.selected) return;
    removeSelectionButton();
    document.querySelector('dialog.browser-source-reader[open]')?.close();
    document.querySelector('dialog#agent-panel[open]')?.close();
    const text=s.selected.selected_text;
    document.body.insertAdjacentHTML("beforeend",'<div class="scrim" data-annotation-scrim><section class="dialog annotation-dialog"><header><div><span class="eyebrow">页面选区批注</span><h2>提交批注</h2><p>'+esc(visibleProjectTitle())+' · '+esc(roles[s.role]?.[0]||"项目草稿")+'</p></div><button class="close-button" data-action="close-dialog">×</button></header><blockquote class="selected-quote">“'+esc(text)+'”</blockquote><form id="annotation-form"><label>批注或问题<textarea name="text" required rows="4" placeholder="例如：按 24,000 辆重新测算，说明预算建议是否改变"></textarea></label><p class="annotation-submit-status" role="status" aria-live="polite"></p><button type="submit" class="button-primary">提交选区批注</button></form></section></div>');
    document.querySelector("#annotation-form textarea").focus();
  }
  function removeDialog(){document.querySelector(".scrim")?.remove();}

  function currentVersionId() {
    return (s.versions||[]).filter(item=>item.case_id===s.data?.case_id).slice(-1)[0]?.id||"";
  }
  function render() {
    trackWorkspaceNavigation();
    dismissProjectMenu();
    pendingFinalRender=false;
    if(s.page==="projects") return projectsPage();
    if(s.page==="home") return projectOverview();
    if(qaOpen&&s.role&&s.project) return renderQuestionPage();
    if(s.page==="archive"||s.page==="archive-results") return completedProjectPage();
    if(s.page==="desk")return deskPage();
    if(s.page==="base"||!s.role) return projectBase();
    return renderWork();
  }

  function switchResult(tab) {
    saveNavigationPosition();
    removeSelectionButton();
    openCommentId=null;
    if(tab==="display") tab=displayTab;
    if(tab==="final"&&hasFinalNotice()){
      localStorage.setItem(finalNoticeKey(),"1");
      renderInboxBadge();
    }
    resultTab=tab;
    if(displayTabs.some(([id])=>id===tab)) displayTab=tab;
    if(tab==="images"){
      locateReportPage();
    }
    root.querySelectorAll("[data-result-tab]").forEach(button=>button.setAttribute("aria-pressed",String(button.dataset.resultTab===resultTab||button.dataset.resultTab==="display"&&displayTabs.some(([id])=>id===resultTab))));
    renderBaseContent();
    if(tab==="comments") root.querySelector("#result-content").scrollIntoView({block:"start"});
    else locateResult();
  }

  function locateReportPage() {
      const page=/^slide([1-4])$/.exec(s.activeNode);
      if(page) imageIndex=Number(page[1])-1;
      else if(!slideNodes[imageIndex].includes(s.activeNode)){
        const found=slideNodes.findIndex(nodes=>nodes.includes(s.activeNode));
        if(found>=0) imageIndex=found;
      }
  }

  function switchManagerTab(tab) {
    saveNavigationPosition();
    removeSelectionButton();
    managerTab=tab;
    if(tab==="images") locateReportPage();
    render();
    locateResult();
  }

  async function shareInvite(role) {
    const link=new URL(location.href);
    link.search="";
    link.searchParams.set("project",s.project.id);
    link.searchParams.set("identity",role);
    try { await navigator.clipboard.writeText(link.toString()); toast("已复制"+roles[role][0]+"身份入口链接。"); }
    catch { window.prompt("复制身份入口链接",link.toString()); }
  }
  async function openProject(id,role=s.role||"consultant") {
    await saved;
    clearTimeout(pipelineTimer);
    closeQuestions();
    workChecks=[];
    openRequestId=null;
    const response=await api("/api/project?id="+encodeURIComponent(id)+"&role="+role);
    Object.assign(s,response,{role,historyVersion:null,section:"summary",committee_report:response.committee_report||null});
    annotationOrigin=null;resetDesk();restoreTour(id);restoreCollaboration(id);
    s.page=s.final_report?.completed_at?"archive":role==="consultant"?(s.manager_review?"base":"desk"):"work";
    resultTab="todo";managerTab="images";committeeTab="images";committeeUnits=null;committeeDetailsOpen=false;
    if(s.final_report?.completed_at){s.page=role==="consultant"?"base":"work";s.section="summary";resultTab="images";}
    committeeFullscreen=false;
    void refreshQuestions().catch(()=>{});
    openCommentId=null; salesNeedsRefresh=false;
    imageIndex=0;
    s.activeNode="";
    history.replaceState(null,"","?project="+encodeURIComponent(id)+"&identity="+role);
    if(activeCollaboration()&&!collaborationGuide.paused)return visitCollaboration();
    if(guide&&!guide.paused)return visitStep();
    render();
    if(s.pipeline?.job?.status==="running")pipelineTimer=setTimeout(()=>refreshPipeline(false).catch(error=>toast(error.message,true)),1000);
    window.scrollTo(0,0);
  }
  function addProjectFiles(files) {
    const accepted=/\.(json|md|txt|csv|tsv|html?|xml|pptx|docx|xlsx|pdf)$/i;
    const byPath=new Map(pendingFiles.map(file=>[file.webkitRelativePath||file.name,file]));
    for(const file of files) {
      if(!file.name.startsWith("~$")&&accepted.test(file.name)) byPath.set(file.webkitRelativePath||file.name,file);
    }
    pendingFiles=[...byPath.values()];
    renderProjectFiles();
    if([...files].some(file=>!accepted.test(file.name))) {
      document.querySelector("#create-status").textContent="已跳过不支持的文件格式。";
    }
  }

  function renderProjectFiles() {
    document.querySelector("#folder-preview").innerHTML=pendingFiles.map((file,index)=>
      '<div><span title="'+esc(file.webkitRelativePath||file.name)+'">'+esc(file.webkitRelativePath||file.name)+'</span><small>'+fmt(Math.max(1,Math.ceil(file.size/1024)))+' KB</small><button type="button" data-remove-file="'+index+'" aria-label="移除 '+esc(file.name)+'">×</button></div>'
    ).join("");
  }

  function renderProjectLinks() {
    document.querySelector("#project-link-list").innerHTML=pendingSourceLinks.map((link,index)=>
      '<div><a href="'+esc(link)+'" title="'+esc(link)+'" target="_blank" rel="noopener noreferrer">'+esc(link)+'</a><button type="button" data-remove-source-link="'+index+'" aria-label="移除链接 '+(index+1)+'">×</button></div>'
    ).join("");
  }

  function projectLinkStatus(text="最多添加 20 个，创建后可在「原始资料」查看。",invalid=false) {
    const status=root.querySelector("#project-link-hint");
    status.textContent=text;
    status.classList.toggle("error",invalid);
    root.querySelector("#project-source-links").setAttribute("aria-invalid",String(invalid));
  }

  function addProjectLink() {
    const input=root.querySelector("#project-source-links");
    const link=input.value.trim();
    const url=URL.canParse(link)?new URL(link):null;
    if(!url||!/^https?:\/\//i.test(link)||/\s/.test(link)||url.username||url.password||url.port==="0"){
      projectLinkStatus("请输入有效的 HTTP 或 HTTPS 网页链接。",true);
    } else if(pendingSourceLinks.includes(link)){
      projectLinkStatus("这个网页链接已添加。",true);
    } else if(pendingSourceLinks.length>=20){
      projectLinkStatus("最多添加 20 个网页链接，请先移除一条。",true);
    } else {
      pendingSourceLinks.push(link);
      input.value="";
      renderProjectLinks();
      projectLinkStatus("已添加 "+pendingSourceLinks.length+" 个网页链接。");
    }
    input.focus();
  }

  async function createProject(event) {
    event.preventDefault();
    if(guide?.step===0)return createGuidedProject(event.target);
    const form=event.target;
    const status=form.querySelector("#create-status");
    const button=form.querySelector('[type="submit"]');
    if(button.disabled) return;
    const linkInput=form.querySelector("#project-source-links");
    if(linkInput.value.trim()){
      projectLinkStatus("还有一个链接未添加。请点击「添加」，或清空输入框后再创建。",true);
      linkInput.focus();
      return;
    }
    button.disabled=true;
    status.textContent="正在保存原件并识别项目资料…";
    status.classList.remove("error");
    try {
      const payload=Object.fromEntries(new FormData(form).entries());
      const config={};
      for(const k of ["base_url","model","api_key","reviewer"]){config[k]=payload[k]?.trim();delete payload[k];}
      if(Object.values(config).some(Boolean)){
        if(!config.base_url||!config.model||!config.api_key)throw Error("请补齐项目 API 的服务地址、主模型 ID 和密钥。");
        payload.project_ai=config;
      }
      payload.source_links=[...pendingSourceLinks];
      const folderFiles=[...pendingFiles];
      if(!folderFiles.length&&!payload.question?.trim()&&!payload.title?.trim())throw Error("请填写项目名称、写下问题或放入资料。");
      const templateFile=form.querySelector("#project-template").files[0];
      if(templateFile&&(templateFile.name.startsWith("~$")||!/\.pptx$/i.test(templateFile.name))) throw Error("请选择有效的 PPTX 模板。");
      const total=folderFiles.reduce((sum,file)=>sum+file.size,templateFile?.size||0);
      if(total>30_000_000) throw Error("资料和模板合计不能超过 30 MB。");
      if(folderFiles.length+(templateFile?1:0)>100) throw Error("资料与模板合计最多 100 个文件。");
      payload.files=await encodeFiles(folderFiles,30_000_000);
      payload.files=payload.files.map((item,index)=>({...item,path:folderFiles[index].webkitRelativePath||folderFiles[index].name}));
      await addTemplateToPayload(payload,templateFile);
      const response=await api("/api/projects","POST",{...payload,role:"consultant"});
      if(!form.isConnected) return;
      Object.assign(s,response);
      s.page="desk";
      s.role="consultant";
      resetDesk();
      s.section="summary";
      s.historyVersion=null;
      s.activeNode="";
      openCommentId=null; salesNeedsRefresh=false;
      resultTab="todo";
      imageIndex=0;
      history.replaceState(null,"","?project="+encodeURIComponent(s.project.id));
      render();
      window.scrollTo(0,0);
      toast("项目已建立，可核对资料或直接与团队沟通。");
      if(s.pipeline?.models?.length){const b={disabled:false};void pipelineAction("prepare",b);}
    } catch(error) {
      status.textContent=error.message;
      status.classList.add("error");
    } finally {
      button.disabled=false;
    }
  }
  async function encodeFiles(fileList,maxSize=20_000_000) {
    const files=[...fileList];
    const total=files.reduce((sum,file)=>sum+file.size,0);
    if(total>maxSize) throw Error("所选文件总大小超过允许上限。");
    const encoded=[];
    for(const file of files) {
      const bytes=new Uint8Array(await file.arrayBuffer());let binary="";
      for(let offset=0;offset<bytes.length;offset+=0x8000) binary+=String.fromCharCode(...bytes.subarray(offset,offset+0x8000));
      encoded.push({path:file.name,content_base64:btoa(binary)});
    }
    return encoded;
  }
  async function runWork(operation,values={}) {
    const {role,project,data}=s;
    const result=await api("/api/work-"+operation,"POST",{role,project_id:project.id,case_id:data.case_id,...values});
    if(s.role!==role||s.project?.id!==project.id) return;
    if(operation==="evidence") workChecks=result.checks;
    else Object.assign(s,result,{role});
    if(resultTab==="project-work") renderBaseContent();
    toast(operation==="evidence"?"已更新检索结果。":"已重新生成当前汇报。");
  }

  async function addTemplateToPayload(payload,file) {
    if(!file) return;
    const [record]=await encodeFiles([file],30_000_000);
    payload.template_path="__template__/"+file.name;
    payload.files.push({...record,path:payload.template_path});
  }

  async function runResearch() {
    const files=[...document.querySelector("#research-files").files];
    const templateFile=document.querySelector("#research-template").files[0];
    const total=files.reduce((sum,file)=>sum+file.size,templateFile?.size||0);
    if(total>30_000_000) throw Error("资料与模板合计不能超过 30 MB。");
    if(!files.length&&!s.project.source_files?.length) throw Error("请先选择包含客户测算 JSON 的资料文件夹。");
    const payload=Object.fromEntries(new FormData(document.querySelector("#research-form")).entries());
    payload.project_id=s.project.id;
    payload.files=await encodeFiles(files,30_000_000);
    payload.files=payload.files.map((item,index)=>({...item,path:files[index].webkitRelativePath||files[index].name}));
    if(payload.template_mode==="default") payload.template_path="";
    if(templateFile&&!files.length) payload.reuse_sources=true;
    await addTemplateToPayload(payload,templateFile);
    delete payload.template_mode;
    Object.assign(s,await api("/api/research/generate","POST",payload));
    s.page="base";s.section="summary";s.role="consultant";s.historyVersion=null;resultTab="project-work";render();
    toast("已生成报告，可在「项目展示」预览。");
  }
  async function submitAdditionalFiles(event) {
    event.preventDefault();
    const result=await api("/api/projects/submissions","POST",{draft_only:true,process_files:await encodeFiles(document.querySelector("#update-process-files")?.files||[]),result_files:await encodeFiles(document.querySelector("#update-result-files")?.files||[])});
    Object.assign(s,result,{role:"consultant"});render();toast("材料已保存，可在项目待办送审。");
  }
  async function submitGeneratedResults() {
    Object.assign(s,await api("/api/research/submit-generated","POST",{}));if(await tourDid("submit"))return;s.page="base";s.role="consultant";s.section="summary";resultTab="todo";render();window.scrollTo(0,0);toast("已提交给项目经理审阅。");
  }
  async function finalizeProject() {
    Object.assign(s,await api("/api/projects/finalize","POST",{}));render();toast("顾问已确认最终版本。");
  }
  async function enterRole(role) {
    await salesUpdate;
    await saved;clearTimeout(pipelineTimer);
    annotationOrigin=null;
    const reopen=qaOpen;closeQuestions();qaChats=[];qaChatId=null;qaInboxContext='';
    const archivePage=["archive","archive-results"].includes(s.page)?s.page:null;
    openRequestId=null;
    const initialExample=window.FIELDNOTE_BROWSER&&!FIELDNOTE_BROWSER.booted&&s.project.id==='demo-completed';
    const response=initialExample?await api('/api/project?'+new URLSearchParams({id:s.project.id,role})):
      await api("/api/role","POST",{role,project_id:s.project.id});
    Object.assign(s,response);
    s.role=role;
    committeeFullscreen=false;
    resetDesk();
    s.page=archivePage||(role==="consultant"?s.manager_review||s.final_report?"base":"desk":"work");
    history.replaceState(null,"","?project="+encodeURIComponent(s.project.id)+"&identity="+role);
    void refreshQuestions().catch(()=>{});
    s.section="summary";
    s.historyVersion=null;
    if(role!=="committee") s.committee_report=null;
    committeeUnits=null;
    committeeRequest++;
    committeeTab="images";committeeDetailsOpen=false;
    if(role==="consultant"){resultTab="todo";displayTab="images";workTool="research";}
    else if(role==="manager"){managerTab="images";imageIndex=0;s.activeNode="";}
    if(reopen) return openQuestions();
    render();
    window.scrollTo(0,0);
  }
  async function recalculate() {
    const result=await api("/api/recalculate","POST",{sales_units:Number(document.querySelector("#sales-input").value),contribution_per_unit_yuan:Number(document.querySelector("#contribution-input").value)});
    Object.assign(s,result);
    s.historyVersion=null;
    render();
    toast("已按该销量生成一份新结果和 PPT，各方可在此版本上批注。");
  }
  async function generateVersion() {
    Object.assign(s,await api("/api/generate","POST",{}));
    s.historyVersion=null;
    render();
    toast("分析已保存为新的项目版本。");
  }
  async function downloadFile(kind) {
    const response=await fetch("/api/export/"+kind);
    if(!response.ok) return toast("请先生成项目版本。",true);
    const blob=await response.blob();
    const anchor=document.createElement("a");
    anchor.href=URL.createObjectURL(blob);
    anchor.download=kind==="pptx"?"项目汇报.pptx":"项目提纲.md";
    anchor.click();
    URL.revokeObjectURL(anchor.href);
  }
  async function submitSelectedComment(event) {
    event.preventDefault();
    const form=event.target;if(form.dataset.submitting==='true')return;
    if(!s.selected)return toast('请先从页面选择文字。',true);
    const pid=s.project.id,role=s.role,selection=structuredClone(s.selected),sourcePath=selection.source_path;
    const values=Object.fromEntries(new FormData(form));
    const text=String(values.text||'').trim();if(!text)return;
    const clientId=form.dataset.clientId||(form.dataset.clientId='comment-'+crypto.randomUUID().replaceAll('-',''));
    const button=event.submitter||form.querySelector('[type=submit]'),notice=form.querySelector('[role=status]');
    form.dataset.submitting='true';button.disabled=true;button.textContent='正在保存…';
    if(notice)notice.textContent='正在保存批注，请稍候。';
    try{
      await salesUpdate;
      const result=await api('/api/comments','POST',{...values,...selection,client_id:clientId,
        role:role||'consultant',project_id:pid,case_id:s.data.case_id,
        sales_context:role==='committee'?shownReport()?.assessment?.sales_units:null});
      if(s.project?.id===pid&&s.role===role){
        if(result.comment)s.comments=[...s.comments.filter(item=>item.id!==result.comment.id),result.comment];
        else Object.assign(s,result,{role});
        s.selected=null;s.activeNode='';openCommentId=null;
        window.getSelection()?.removeAllRanges();
        if(form.isConnected)form.closest('.scrim')?.remove();render();
        toast(result.saved_locally?'批注已保存在浏览器。':'批注已保存。');
        if(sourcePath&&window.FIELDNOTE_BROWSER)await FIELDNOTE_BROWSER.showSource(sourcePath,null,true);
      }
    }catch(error){if(notice){notice.textContent=error.message;notice.classList.add('is-error');}else toast(error.message,true);}
    finally{
      form.dataset.submitting='false';if(button.isConnected){button.disabled=false;button.textContent='提交选区批注';}
    }
  }
  function showForwardDialog(button) {
    const {forward:id,messageIndex}=button.dataset;
    const recipients=Object.entries(roles).filter(([role])=>role!==s.role).map(([role,info])=>'<option value="'+role+'">'+info[0]+'</option>').join("");
    document.body.insertAdjacentHTML("beforeend",'<div class="scrim"><section class="dialog" role="dialog" aria-modal="true" aria-labelledby="forward-title"><header><h2 id="forward-title">转发消息</h2><button class="close-button" data-action="close-dialog" aria-label="关闭">×</button></header><form id="forward-message" data-id="'+esc(id)+'" data-index="'+esc(messageIndex)+'"><label>转发给<select name="recipient" required><option value="">选择收件人</option>'+recipients+'</select></label><label>补充说明（选填）<textarea name="note" rows="3" maxlength="3000"></textarea></label><button class="button-primary">确认转发</button></form></section></div>');
    document.querySelector("#forward-message select").focus();
  }

  async function submitForward(event) {
    event.preventDefault();
    const form=event.target;
    const payload=Object.fromEntries(new FormData(form));
    Object.assign(payload,{project_id:s.project.id,role:s.role,message_index:Number(form.dataset.index)});
    const submit=event.submitter;
    if(submit?.disabled) return;
    if(submit) submit.disabled=true;
    try {
      const {comment}=await api("/api/comments/"+encodeURIComponent(form.dataset.id)+"/forward","POST",payload);
      s.comments.push(comment);
      openRequestId=comment.id;
      if(s.role==="consultant") resultTab="todo";
      else s.section="comments";
      removeDialog();
      render();
      document.getElementById(comment.id)?.scrollIntoView({block:"nearest"});
      toast("消息已转发给"+roles[payload.recipient][0]+"。");
    } finally {
      if(submit) submit.disabled=false;
    }
  }

  async function submitQuickComment(event) {
    event.preventDefault();
    const form=new FormData(event.target);
    const role=s.role;
    const result=await api("/api/comments","POST",{text:form.get("text"),recipient:form.get("recipient"),request_kind:form.get("kind"),request_materials:form.get("kind")==="materials",target_id:role==="manager"?"input":"recommendation",version_id:role==="manager"?currentVersionId():"",role,project_id:s.project.id,case_id:role==="manager"?s.data.case_id:"",sales_context:role==="committee"?shownReport()?.assessment?.sales_units:null});
    s.comments=[...s.comments.filter(item=>!requestRecipient(item)),...result.comments];
    openRequestId=result.comment?.id;
    if(qaOpen){msgOpen=true;composeOpen=false;qaCreating=false;}else if(role!=="consultant") s.section="comments";
    render();
    toast("消息已发送。");
  }
  async function updateRequest(id,action,text) {
    const result=await api("/api/comments/"+encodeURIComponent(id)+"/"+action,"POST",{project_id:s.project.id,role:s.role,text});
    s.comments=s.comments.map(item=>item.id===id?result.comment:item);
    openRequestId=action==="confirm"?null:id;
    if(action==="confirm")openCommentId=null;
    if(document.querySelector('.compact-reply-dialog'))removeDialog();
    render();
    if(action==="confirm")toast("批注已完成，原文标记已移除。");
    document.getElementById(id)?.scrollIntoView({block:"nearest"});
  }
  async function submitReply(event) {
    event.preventDefault();
    const form=event.target;
    const payload=Object.fromEntries(new FormData(form).entries());
    payload.project_id=s.project.id;
    payload.role=s.role;
    payload.files=await encodeFiles(form.elements.files.files);
    payload.disposition ||= "reply";
    const result=await api("/api/comments/"+encodeURIComponent(form.dataset.reply)+"/reply","POST",payload);
    if(result.comment){s.comments=s.comments.map(item=>item.id===result.comment.id?result.comment:item);openRequestId=result.comment.id;}
    else Object.assign(s,result,{role:payload.role});
    if(result.active_version) s.historyVersion=null;
    if(document.querySelector('.compact-reply-dialog'))removeDialog();
    render();
    toast("已保存处理结果。");
  }

  async function applyBaseReview(id,edit) {
    const result=await api("/api/draft-review","POST",{project_id:s.project.id,case_id:s.data.case_id,comment_id:id,...edit});
    if(result.active_version) s.activeNode="sales";
    Object.assign(s,result,{role:"consultant"});
    render();
    toast(edit.wording?"已在原版本更新措辞和导出。":edit.disposition==="manual"?"已保存待处理说明。":edit.disposition==="reply"?"已保存回复。":edit.value!=null?"已在原版本更新输入并重算。":"已标记维持现状。");
  }

  document.addEventListener("toggle",event=>{
    if(event.target.matches(".committee-details")) committeeDetailsOpen=event.target.open;
  },true);
  function refreshVisibleProject() {
    if(activeCollaboration())void refreshCollaboration().catch(()=>{});
    if(s.page==="home") void refreshProjectOverview().catch(()=>{});
    if(s.role&&s.project) void refreshQuestions().catch(()=>{});
    if(s.project) refreshProgress().catch(()=>{});
    if(s.role&&s.project) refreshRequests().catch(()=>{});
  }
  window.addEventListener("focus",()=>{refreshVisibleProject();if(qaOpen)renderQuestionContent();});
  let projectRefreshTimer;
  window.addEventListener('fieldnote-workspace-changed',()=>{
    clearTimeout(projectRefreshTimer);
    projectRefreshTimer=setTimeout(refreshVisibleProject,180);
  });
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden){refreshVisibleProject();if(qaOpen)renderQuestionContent();}
  });
  setInterval(()=>{
    if(!document.hidden&&(s.page==="home"||document.querySelector("[data-project-progress]"))) refreshVisibleProject();
  },5000);
  document.addEventListener("mouseup",selectionMouseup);
  document.addEventListener("keyup",selectionMouseup);
  document.addEventListener("keyup",event=>{
    if(event.key!=="Escape") return;
    if(document.querySelector(".scrim")){removeDialog();refreshSalesContent();}
    else root.querySelector('[data-action="clear-selection"]:enabled')?.click();
    removeSelectionButton();
  });
  document.addEventListener("change",event=>{
    if(event.target.matches("[data-final-file-index]")){
      const input=event.target;
      void uploadFinalFile(input).catch(error=>toast(error.message,true)).finally(()=>{input.value="";});
      return;
    }
    if(event.target.id==="live-sales-units") saveSales(event.target);

  });
  async function runCommitteeSales(input) {
    if(!input.reportValidity()) return;
    const request=++committeeRequest;
    const units=input.valueAsNumber;
    const result=await api("/api/committee-sales","POST",{project_id:s.project.id,review_id:s.approved_report.id,sales_units:units});
    if(request!==committeeRequest||s.role!=="committee"||s.final_report) return;
    committeeUnits=units;
    s.committee_report=result.committee_report;
    if(await tourDid("trial"))return;
    const area=root.querySelector("#committee-result");
    if(area){area.innerHTML=committeeResult(result.assessment);refreshCommitteeDetails();prepareContentAnchors();}
  }

  let annotationOrigin=null,annotationOriginLabel="";
  let pipelineEditing=false;
  let pipelineTimer=null;
  function generalProject(report=s){return report?.data?.domain==="general";}
  function shownReport(){
    return annotationOrigin||s.final_report||(s.role==="manager"&&s.manager_review?s.manager_review:s.role==="committee"&&s.approved_report?(s.committee_report||s.approved_report):s);
  }
  function railIcon(name){
    const shapes={home:"M3 10l9-7 9 7v11H3z M9 21v-7h6v7",new:"M12 4v16 M4 12h16",report:"M5 3h10l4 4v14H5z M14 3v6h5 M8 13h8 M8 17h5",data:"M4 6h16 M4 12h16 M4 18h16 M8 3v18",logic:"M8 5L2 12l6 7 M16 5l6 7-6 7 M14 3l-4 18",graph:"M4 4h5v5H4z M15 15h5v5h-5z M15 4h5v5h-5z M6 9v9h9 M9 6h6",chat:"M3 4h18v13H9l-6 4z M7 9h10 M7 13h6",files:"M3 6h7l2 3h9v12H3z M3 9V4h7l2 2",clock:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l4 2",agent:"M12 2Q12 12 2 12Q12 12 12 22Q12 12 22 12Q12 12 12 2"};
    return '<svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="'+shapes[name]+'"/></svg>';
  }
  function projectNavButton(label,icon,view,active=false){
    return '<button class="rail-destination '+(active?"current":"")+'" data-workspace-view="'+view+'" '+(active?'aria-current="page"':'')+'>'+railIcon(icon)+'<span>'+label+'</span></button>';
  }
  function activeWorkspaceView(){
    if(qaOpen)return "chat";
    if(s.page==="desk")return "desk";
    if(s.page==="work")return ({results:"history",submissions:"files",strategy:"strategy",analysis:"code",research:"data",method:"graph",dependencies:"dependencies",materials:"sources",comments:"messages"})[s.section]||"overview";
    return ({"project-work":"tools",annotations:"annotations",journey:"journey",todo:"overview",images:"report",reasoning:"reasoning",graph:"graph",sources:"sources",ledger:"data",code:"code",edit:"edit",files:"files",history:"history",final:"files"})[resultTab]||"overview";
  }
  async function goWorkspace(view){

    await saved;
    if(s.historyVersion){Object.assign(s,await api("/api/project?id="+encodeURIComponent(s.project.id)+"&role="+s.role));}
    closeQuestions();
    if(s.role!=="consultant"&&(!reviewReady()&&!["chat","annotations"].includes(view)||!["annotations","chat","overview","report","graph","sources","files","history","reasoning"].includes(view)))view="overview";
    annotationOrigin=null;
    if(s.role==="committee"&&reviewReady()&&["report","reasoning","graph","sources","files","history"].includes(view)){
      s.page="work";s.section="summary";committeeDetailsOpen=true;committeeTab=view==="report"?"images":view;
      render();root.querySelector('.committee-details')?.scrollIntoView({block:'nearest'});return;
    }
    if(view==="annotations"){s.page="base";resultTab="annotations";render();window.scrollTo(0,0);return;}
    openCommentId=null;
    if(view==="desk"&&s.role==="consultant"){s.page="desk";s.historyVersion=null;render();window.scrollTo(0,0);return;}
    if(view==="tools"){s.page="base";resultTab="project-work";render();window.scrollTo(0,0);return;}
    pipelineEditing=false;
    s.historyVersion=null;
    if(view==="chat"){openQuestions();return;}
    if(view==="messages"){s.page=s.role==="consultant"?"base":"work";s.section="comments";resultTab="todo";render();return;}
    const role=s.role||"consultant";
    s.role=role;
    if(view==="journey"){
      s.page="base";resultTab="journey";
      const id=s.project.id;
      const fresh=await api("/api/project?id="+encodeURIComponent(id)+"&role=consultant");
      if(s.project?.id!==id||s.role!=="consultant"||resultTab!=="journey")return;
      Object.assign(s,fresh);
    }
    else if(view==="overview"){
      s.page=role==="consultant"?"base":"work";s.section="summary";resultTab="todo";
    }else if(["report","reasoning","graph","sources","data","code","edit","files","history"].includes(view)){
      s.page="base";
      resultTab=({report:"images",data:"ledger",edit:"edit"})[view]||view;
    }else {s.page="work";s.section=view;}
    render();
    window.scrollTo(0,0);
    if(["data","code","edit"].includes(view))await refreshPipeline(true);
  }
  function pipelineHeading(){
    const run=s.pipeline||{}, job=run.job||{}, running=job.status==="running";
    const labels={needs_confirmation:"待顾问确认",confirmed:"数据已确认",verified:run.check?.demo?"示例规则校验通过":"独立复核通过",review_failed:"复核退回"};
    const model=run.models?.length?run.models.join("  /  "):"待连接模型";
    return '<div class="pipeline-status"><div><span class="pipeline-state '+(run.check?.ok?"is-ok":"")+'">'+esc(running?job.phase:labels[run.status]||"待核验")+'</span><small>'+esc(model)+'</small></div>'+
      (running?'<span class="working-indicator" role="status">正在处理，可继续沟通</span>':job.status==="failed"?'<p class="pipeline-error">'+esc(job.error)+'</p>':"")+'</div>';
  }
  function pipelineSourceLink(f){
    const file=s.project.source_files.find(d=>d.path===f.source);
    const url=file?"/api/source?"+new URLSearchParams({project:s.project.id,path:"sources/"+file.path}):"";
    return (url?'<a href="'+esc(url)+'" target="_blank" rel="noopener">'+esc(f.source)+'</a>':'<span>'+esc(f.source)+'</span>')+'<small>'+esc(f.locator||"L"+(f.line||""))+'</small>';
  }
  function ledgerMarkup(){
    const run=s.pipeline,readonly=s.role!=="consultant"||!!s.final_report||run.job?.status==="running";
    const disabled=readonly?" disabled":"";
    const row=(f,index)=>'<div class="ledger-row '+(!f.use?'is-excluded':'')+'" data-fact-id="'+esc(f.id)+'">'+
      '<label class="ledger-include"><input type="checkbox" data-ledger-field="use" '+(f.use?"checked":"")+disabled+' aria-label="采用 '+esc(f.name)+'"></label>'+
      '<div class="ledger-name"><strong>'+esc(f.name)+'</strong><code>'+esc(f.id)+'</code></div>'+
      '<label><span class="mobile-only">数值</span><input data-ledger-field="value" value="'+esc(f.value)+'"'+disabled+' aria-label="'+esc(f.name)+' 数值"></label>'+
      '<label><span class="mobile-only">单位</span><input data-ledger-field="unit" value="'+esc(f.unit)+'"'+disabled+' aria-label="'+esc(f.name)+' 单位"></label>'+
      '<div class="ledger-origin">'+pipelineSourceLink(f)+'</div>'+
      '<label class="ledger-verified"><input type="checkbox" data-ledger-field="confirmed" '+(f.confirmed?"checked":"")+disabled+' aria-label="已核对 '+esc(f.name)+'"><span>已核对</span></label>'+
      '<details class="ledger-details" '+(f.note||f.conflict?'open':'')+'><summary>期间、口径与更改说明'+(f.conflict?' · 存在不同取值':'')+'</summary><div><label>适用范围<input data-ledger-field="scope" value="'+esc(f.scope)+'" placeholder="统计期间、情景或业务范围"'+disabled+'></label><label>取舍或修订原因<input data-ledger-field="note" value="'+esc(f.note)+'" placeholder="更改或排除数据时填写"'+disabled+'></label></div>'+(f.quote?'<blockquote>'+esc(f.quote)+'</blockquote>':'')+'</details></div>';
    const blank='<p class="empty-note">原件中未提取到阿拉伯数字。请同时检查文字描述中的数量、日期与业务约束。</p>';
    return pageHeading("资料与核验","把原件、关键数据和采用理由放在一起，确认后再生成报告。")+pipelineHeading()+
      '<section class="source-strip"><h2>原始资料 <small>'+s.project.source_files.length+' 份</small></h2><div>'+s.project.source_files.map(f=>'<a class="source-chip" href="/api/source?'+esc(new URLSearchParams({project:s.project.id,path:"sources/"+f.path}))+'" target="_blank" rel="noopener">'+railIcon("report")+esc(f.name)+'</a>').join("")+'</div>'+projectSourceLinks()+'</section>'+
      (run.plan?'<div class="analysis-plan"><strong>AI 的分析计划</strong><p>'+esc(run.plan)+'</p></div>':'')+
      '<div class="section-action"><div><h2>关键数据</h2><p>逐项对照出处，核对金额单位、时间范围和情景。</p></div>'+
      (!readonly?'<div class="review-links"><button class="button-secondary" data-pipeline-action="prepare">让 AI 梳理资料</button><button class="text-button" data-pipeline-add>补录数据</button></div>':'')+'</div>'+
      '<div class="ledger-table"><div class="ledger-head"><span>采用</span><span>数据</span><span>数值</span><span>单位</span><span>原始出处</span><span>确认</span></div>'+
      (run.facts.filter(f=>!f.supplementary).map(row).join("")||blank)+(run.facts.some(f=>f.supplementary)?'<details class="supplementary-facts"><summary>其他原文数字（'+run.facts.filter(f=>f.supplementary).length+' 项）</summary>'+run.facts.filter(f=>f.supplementary).map(row).join("")+'</details>':'')+'</div>'+
      (!readonly&&run.facts.length?'<label class="ledger-select-all"><input type="checkbox" id="ledger-all">将所有采用项标为已核对</label>':'')+
      '<label class="pipeline-scope">关键业务条件与适用范围<textarea id="pipeline-scope" rows="3" '+(readonly?'readonly':'')+' placeholder="例如本题的三年累计增量口径、哪些数据仅用于背景、哪些事实还需要客户确认">'+esc(run.scope_note)+'</textarea></label>'+
      (!readonly?'<div class="pipeline-actions"><label><input type="checkbox" id="pipeline-confirm">已对照原件核对以上数据和业务条件</label><div><button class="button-secondary" data-pipeline-action="confirm">保存核对</button><button class="button-primary" data-pipeline-action="generate">确认并生成报告</button></div></div>':'')+
      pipelineCheckMarkup()+
      '<details class="retained-tools"><summary>原有的证据核验、研究设置与模板</summary>'+researchGeneratorPanel()+'</details>';
  }
  function pipelineCheckMarkup(){
    const run=s.pipeline||{};
    const c=run.check;
    return c?.note?'<section class="review-record '+(c.ok?"passed":"returned")+'"><strong>'+esc(c.model)+'　'+(c.ok?"复核通过":"请修订后重新复核")+'</strong><p>'+esc(c.note)+'</p><small>'+esc(c.at||"")+'</small></section>':"";
  }
  function pipelineCodeMarkup(){
    const run=s.pipeline,readonly=s.role!=="consultant"||!!s.final_report||run.job?.status==="running";
    const referenced=new Set(run.code.match(/[A-Za-z_][A-Za-z0-9_]*/g)||[]);
    const sourceList=run.facts.filter(f=>f.use&&(!run.code||referenced.has(f.id))).map(f=>'<tr><td><code>'+esc(f.id)+'</code></td><td>'+esc(f.name)+'</td><td>'+esc(Number.isFinite(Number(f.value))?fmt(Number(f.value)):f.value)+' '+esc(f.unit)+'</td></tr>').join("");
    const resultList=run.outputs.map(o=>'<div><span>'+esc(o.label||o.name)+'</span><strong>'+esc(o.display)+'</strong><code>'+esc(o.expr)+'</code></div>').join("");
    return pageHeading("分析与计算","查看输入如何影响结论，也可以直接修改执行代码。")+pipelineHeading()+
      '<div class="calculation-layout"><div><h2>计算代码</h2><p class="muted">每行一个结果，支持变量、四则运算、括号和 ceil 向上取整。</p><textarea id="pipeline-code" class="code-editor" rows="9" spellcheck="false" '+(readonly?'readonly':'')+'>'+esc(run.code)+'</textarea>'+
      '<label class="qualitative-choice"><input type="checkbox" id="pipeline-qualitative" '+(run.qualitative?'checked':'')+(readonly?' disabled':'')+'>本项目只做定性分析，暂无计算项</label></div>'+
      '<div><h2>已采用的输入</h2><table class="input-reference"><thead><tr><th>变量</th><th>含义</th><th>值</th></tr></thead><tbody>'+sourceList+'</tbody></table><button class="text-button" data-workspace-view="data">修改输入或核对原件</button></div></div>'+
      (resultList?'<section class="calculation-results"><h2>最近一次复算</h2>'+resultList+'</section>':'')+
      '<label class="pipeline-scope">计算的业务范围<textarea id="pipeline-scope" rows="2" '+(readonly?'readonly':'')+'>'+esc(run.scope_note)+'</textarea></label>'+
      (!readonly?'<div class="pipeline-actions"><label><input type="checkbox" id="pipeline-confirm">已核对输入、代码与结果单位</label><button class="button-primary" data-pipeline-action="generate">执行代码并重新复核</button></div>':'')+
      pipelineCheckMarkup()+
      (s.assessment?'<details class="retained-tools"><summary>原有销量试算、调整建议与情景对照</summary>'+workDecision()+analysisPanel()+'</details>':'')+
      '<details class="retained-tools"><summary>查看完整推导过程</summary>'+baseReasoning(shownReport().nodes||s.nodes)+'</details>';
  }
  function pipelineEditMarkup(){
    const run=s.pipeline;
    const defaults=s.assessment?[{title:"预算建议",body:s.assessment.recommendation},{title:"成立条件",body:s.assessment.condition},{title:"证据范围",body:"全国乘用车数据用于市场背景。部分月与整月分别解读。车型增量还需细分和渠道证据。"},{title:"立项前核实",body:"核对车型增量、单辆贡献与投入，再决定是否放行预算。"}]:s.data.report_sections||[];
    const sections=run.sections?.length?run.sections:defaults;
    const readonly=s.role!=="consultant"||!!s.final_report;
    return pageHeading("修订报告","保留计算依据和已确认数据，保存后交由独立 AI 再次复核。")+pipelineHeading()+
      '<div class="report-editor">'+sections.map((section,i)=>'<label>'+esc(section.title)+'<textarea data-report-body="'+i+'" data-report-title="'+esc(section.title)+'" rows="'+(i===0?2:4)+'" '+(readonly?'readonly':'')+'>'+esc(section.body)+'</textarea></label>').join("")+'</div>'+
      (!readonly?'<div class="pipeline-actions"><button class="button-secondary" data-workspace-view="report">返回报告</button><button class="button-primary" data-pipeline-action="revise">保存修订并复核</button></div>':'')+pipelineCheckMarkup();
  }
  function pipelineFilesMarkup(){
    return pageHeading("文件与交付","报告、提纲、分析底稿和最终签收集中在这里。")+
      (s.final_report?finalPanel():"")+
      panel(s.final_report?"顾问原稿与提纲":"当前报告与提纲",s.final_report?"最终文件见上方已锁定的交付区。":"",generatedDeliverables(false))+
      (s.final_report?reviewFiles(s.submissions.results.filter(f=>!f.generated),"result")+reviewFiles(s.submissions.process,"process"):
      '<details class="retained-tools" open><summary>上传或查看分析底稿、顾问汇报</summary>'+consultantDeliverables()+'</details>'+
      '<details class="retained-tools"><summary>模板与原有导出工具</summary>'+workExport()+'</details>');
  }
  function readLedger(){
    const run=s.pipeline;
    const visible=[...root.querySelectorAll('.ledger-row[data-fact-id]')];
    return visible.length?visible.map(el=>{
      const f=run.facts.find(f=>f.id===el.dataset.factId)||{id:el.dataset.factId,name:el.querySelector('[data-ledger-field="name"]')?.value||el.dataset.factId,source:'顾问补录'};
      const output={...f};
      el.querySelectorAll('[data-ledger-field]').forEach(input=>output[input.dataset.ledgerField]=input.type==="checkbox"?input.checked:input.value);
      return output;
    }):run.facts;
  }
  async function refreshPipeline(repaint=false){
    if(!s.project||s.project.demo_archive||s.role!=="consultant")return;
    const id=s.project.id,role=s.role;
    const result=await api("/api/pipeline","POST",{action:"get",project_id:id,role:role||"consultant"});
    if(s.project?.id!==id||s.role!==role)return;
    const wasRunning=s.pipeline?.job?.status==="running";
    s.pipeline=result;
    if(repaint&&(resultTab==="ledger"||resultTab==="code"||resultTab==="edit"))renderBaseContent();
    if(result.job?.status==="running"){
      clearTimeout(pipelineTimer);
      pipelineTimer=setTimeout(()=>refreshPipeline(false).catch(error=>toast(error.message,true)),1500);
      const slot=root.querySelector(".pipeline-status");
      if(slot)slot.outerHTML=pipelineHeading();
    }else if(wasRunning){
      const page=s.page,tab=resultTab;
      await saved;
      const fresh=await api("/api/project?id="+encodeURIComponent(id)+"&role="+role);
      if(s.project?.id!==id||s.role!==role)return;
      Object.assign(s,fresh,{workbench:s.workbench});
      s.role=role;s.page=page;resultTab=tab;s.pipeline=result;
      if(result.status==="verified"&&await tourDid("review"))return;
      render();
      toast(result.job?.status==="failed"?result.job.error:result.status==="review_failed"?"复核指出需要修改的内容。":"分析结果已保存。",result.job?.status==="failed");
    }
  }
  async function pipelineAction(action,button){
    if(button.disabled)return;
    button.disabled=true;
    try{
      if(!s.pipeline)await refreshPipeline();
      if(action==="tour-review"){
        const run=s.pipeline;
        if(!root.querySelector("#pipeline-confirm")?.checked)throw Error("请核对代码和输入后勾选确认。");
        if(root.querySelector("#pipeline-code").value!==run.code||root.querySelector("#pipeline-scope").value!==run.scope_note){
          return void pipelineAction("generate",{disabled:false});
        }
        Object.assign(s,await api("/api/demo-review","POST",{revision:run.revision}));
        await tourDid("review");return;
      }
      const payload={project_id:s.project.id,role:s.role||"consultant",revision:s.pipeline.revision,action};
      if(action==="confirm"||action==="generate"){
        if(!root.querySelector("#pipeline-confirm")?.checked)throw Error("请先核对原件、输入与业务范围，再勾选确认。");
        Object.assign(payload,{action:"confirm",facts:readLedger(),code:root.querySelector("#pipeline-code")?.value??s.pipeline.code,
          scope_note:root.querySelector("#pipeline-scope")?.value??s.pipeline.scope_note,
          qualitative:root.querySelector("#pipeline-qualitative")?.checked??s.pipeline.qualitative,confirmed:true});
        s.pipeline=await api("/api/pipeline","POST",payload);
        if(action==="confirm"){toast("核对记录已保存。");if(await tourDid("confirm"))return;renderBaseContent();return;}
        Object.assign(payload,{action:"generate",revision:s.pipeline.revision});
      }
      if(action==="revise"){
        payload.sections=[...root.querySelectorAll("[data-report-body]")].map(el=>({title:el.dataset.reportTitle,body:el.value.trim()}));
      }
      s.pipeline=await api("/api/pipeline","POST",payload);
      if(["generate","revise"].includes(action))resultTab="edit";
      render();
      pipelineTimer=setTimeout(()=>refreshPipeline(false).catch(error=>toast(error.message,true)),1000);
    }catch(error){toast(error.message,true);}
    finally{button.disabled=false;}
  }
  function generalCommittee(){
    const report=s.final_report||s.approved_report;
    if(!report)return pageHeading("决策摘要","等待项目经理批准当前成果。");
    const sections=report.data.report_sections||[];
    return pageHeading(s.final_report?"已确认的咨询成果":"决策摘要","先看建议与成立条件，需要时展开依据。")+
      '<article class="committee-summary">'+sections.slice(0,2).map((item,i)=>'<section class="annotatable" data-node="'+(i?'input':'recommendation')+'"><small>'+esc(item.title)+'</small><'+(i?'p':'h2')+'>'+esc(item.body)+'</'+(i?'p':'h2')+'></section>').join("")+'</article>'+
      (!s.final_report&&s.progress?.stage==="approved"?'<button class="button-primary" data-action="committee-confirm">确认并锁定成果</button>':'')+
      '<details class="committee-details '+(committeeFullscreen?'is-fullscreen':'')+'" '+(committeeDetailsOpen?'open':'')+'><summary>项目展示</summary><div id="committee-details-body">'+committeeDetails()+'</div></details>'+(s.final_report&&!(committeeDetailsOpen&&committeeTab==='files')?finalPanel():"");
  }
  function drawGeneralImage(index,report,exportLayout){
    const data=report.data,sections=data.report_sections||[],section=sections[index]||{title:"待生成",body:"请先核验资料并生成报告。"};
    const canvas=document.createElement("canvas");canvas.width=1440;canvas.height=810;
    const ctx=canvas.getContext("2d"),fragments=[],elements=[];let blockNumber=0;
    function text(s,x,y,size=28,width=1260,weight=450,color="#26282d"){
      const source=String(s),key='block-'+blockNumber++;s=displayText(report,index,key,source);
      ctx.font=weight+' '+size+'px "Segoe UI","Microsoft YaHei",sans-serif';ctx.fillStyle=color;
      let line="",rows=0;
      function put(){ctx.fillText(line,x,y);const w=ctx.measureText(line).width;fragments.push({text:line,x,y,size,width:w,weight,node:index?"input":"recommendation",key,source,value:s});if(exportLayout)elements.push({kind:"text",text:line,x,y:y-size,w:Math.min(w+9,1440-x),h:size*1.4,color,size,weight});y+=size*1.5;rows++;}
      for(const ch of String(s)){if(ch!=="\n"&&ctx.measureText(line+ch).width<=width){line+=ch;continue;}put();line=ch==="\n"?"":ch;if(rows===8)break;}if(line&&rows<9)put();
    }
    ctx.fillStyle="#ffffff";ctx.fillRect(0,0,1440,810);
    if(exportLayout)elements.push({kind:"box",x:0,y:0,w:1440,h:810,color:"#ffffff"});
    text(visibleProjectTitle(),74,70,22,1260,500,"#777980");
    text(section.title,74,159,48,1260,650);
    text(section.body,74,264,31,1260,450);
    if(index===2)(data.analysis_outputs||[]).slice(0,3).forEach((o,i)=>text((o.label||o.name)+"　"+o.display,74,610+i*40,25));
    text((index+1)+" / 4　完整资料与推导见项目记录",74,768,18,1260,400,"#777980");
    return exportLayout?elements:{url:canvas.toDataURL("image/png"),description:section.title+"。"+section.body,fragments};
  }
  function showQaForward(button){
    const chat=currentChat();
    if(!chat)return;
    removeDialog();
    document.body.insertAdjacentHTML("beforeend",'<div class="scrim"><section class="dialog"><header><h2>转发消息</h2><button class="close-button" data-action="close-dialog" aria-label="关闭">×</button></header><p>选择参与人。新讨论包含选中的消息及其 AI 答复。</p><form id="forward-project-message" data-chat="'+esc(chat.id)+'" data-index="'+button.dataset.qaForward+'"><label>讨论名称<input name="title" value="'+esc(chat.title)+'"></label><fieldset>'+Object.entries(roles).map(([key,info])=>'<label><input type="checkbox" name="participants" value="'+key+'" '+(key===s.role?'checked disabled':'')+'>'+info[0]+'</label>').join("")+'</fieldset><button class="button-primary">转发并发起讨论</button></form></section></div>');
  }
  document.addEventListener("change",event=>{
    if(event.target.matches('#project-qa-form select[name=mode]')){
      const chat=currentChat();if(!chat)return;
      localStorage.setItem(discussionModeKey(chat),event.target.value);
      const input=root.querySelector('#qa-question');
      if(input)input.placeholder=event.target.value==='message'?'给参与者留言…':'关于这个项目，想问助手什么？';
    }
  });
  document.addEventListener("toggle",event=>{
    const el=event.target;
    if(el.matches?.('[data-discussion-group]')&&el.isConnected&&s.project)
      localStorage.setItem('fieldnote-discussion-group:'+s.project.id+':'+s.role+':'+el.dataset.discussionGroup,el.open?'open':'closed');
  },true);
  document.addEventListener("click",event=>{
    const committeeView=event.target.closest('[data-committee-view]');
    if(committeeView){
      committeeTab=committeeView.dataset.committeeView;committeeDetailsOpen=true;openCommentId=null;
      trackWorkspaceNavigation();refreshCommitteeDetails();return;
    }
    const fullscreen=event.target.closest('[data-committee-fullscreen]');
    if(fullscreen){
      committeeFullscreen=!committeeFullscreen;
      root.querySelector('.committee-details')?.classList.toggle('is-fullscreen',committeeFullscreen);
      fullscreen.textContent=committeeFullscreen?'退出全屏':'全屏展示';return;
    }
    const lifecycle=event.target.closest('[data-chat-lifecycle]');
    if(lifecycle){
      const chat=currentChat();if(!chat)return;
      lifecycle.disabled=true;
      void api('/api/project-qa','POST',{action:lifecycle.dataset.chatLifecycle,chat_id:chat.id}).then(result=>{
        qaChats=qaChats.map(c=>c.id===result.chat.id?result.chat:c);renderQuestionContent();renderInboxBadge();
      }).catch(error=>toast(error.message,true)).finally(()=>{lifecycle.disabled=false;});return;
    }
    const todo=event.target.closest('[data-todo-chat]');
    if(todo){
      const id=todo.dataset.todoChat;
      openQuestions(id);return;
    }
    const original=event.target.closest('[data-comment-original]');
    if(original){event.preventDefault();event.stopImmediatePropagation();void openInlineComment(original.dataset.commentOriginal,true).catch(e=>toast(e.message,true));return;}
    const editing=event.target.closest('[data-action="toggle-report-edit"]');
    if(editing){event.preventDefault();event.stopImmediatePropagation();reportEditing=!reportEditing;editing.setAttribute('aria-pressed',String(reportEditing));editing.textContent=reportEditing?'结束修改':'直接修改';root.querySelector('#slide-text')?.classList.toggle('is-editing',reportEditing);return;}
    const nav=event.target.closest("[data-workspace-view]");
    if(nav){event.preventDefault();event.stopImmediatePropagation();void goWorkspace(nav.dataset.workspaceView).catch(error=>toast(error.message,true));return;}
    const pipeline=event.target.closest("[data-pipeline-action]");
    if(pipeline){event.preventDefault();event.stopImmediatePropagation();void pipelineAction(pipeline.dataset.pipelineAction,pipeline);return;}
    const add=event.target.closest("[data-pipeline-add]");
    if(add){
      const id="input_"+(s.pipeline.facts.length+1);
      s.pipeline.facts.push({id,name:"新增输入",value:"",unit:"",source:"顾问补录",scope:"",use:true,confirmed:false,note:""});
      const row=document.createElement("div");row.className="ledger-row";row.dataset.factId=id;
      row.innerHTML='<input type="checkbox" checked data-ledger-field="use" aria-label="采用新增输入"><label>名称<input data-ledger-field="name" value="" placeholder="数据名称"><code>'+id+'</code></label><input data-ledger-field="value" placeholder="数值"><input data-ledger-field="unit" placeholder="单位"><label>出处<input data-ledger-field="source" value="顾问补录"></label><label><input type="checkbox" data-ledger-field="confirmed">已核对</label><label class="ledger-details">依据与原因<input data-ledger-field="note" placeholder="说明数字依据"><input data-ledger-field="scope" placeholder="期间与业务范围"></label>';
      root.querySelector(".ledger-table").append(row);row.querySelector('[data-ledger-field="name"]').focus();return;
    }
    const forward=event.target.closest("[data-qa-forward]");
    if(forward){event.preventDefault();showQaForward(forward);return;}
  },true);
  document.addEventListener("change",event=>{
    if(event.target.id==="ledger-all")root.querySelectorAll('.ledger-row').forEach(row=>{
      if(row.querySelector('[data-ledger-field="use"]').checked)row.querySelector('[data-ledger-field="confirmed"]').checked=event.target.checked;
    });
    if(event.target.matches('[data-ledger-field="use"]'))event.target.closest('.ledger-row').classList.toggle("is-excluded",!event.target.checked);
  });
  document.addEventListener("submit",event=>{
    if(event.target.id!=="forward-project-message")return;
    event.preventDefault();event.stopImmediatePropagation();
    const form=event.target,fields=new FormData(form),button=event.submitter;
    const payload={action:"forward",project_id:s.project.id,role:s.role,chat_id:form.dataset.chat,message_index:Number(form.dataset.index),title:fields.get("title"),participants:fields.getAll("participants")};
    if(!payload.participants.length){toast("请选择至少一位其他参与人。",true);return;}
    button.disabled=true;
    api("/api/project-qa","POST",payload).then(({chat})=>{qaChatId=chat.id;removeDialog();return refreshQuestions();}).catch(error=>toast(error.message,true)).finally(()=>button.disabled=false);
  },true);


  document.addEventListener("submit",event=>{
    if(event.target.id==="qa-settings") return void submitModelSettings(event);
    if(["project-qa-form","qa-create"].includes(event.target.id)) return void sendQuestion(event);
    if(event.target.id==="forward-message") return void submitForward(event).catch(error=>toast(error.message,true));
    if(event.target.id==="work-assumptions"){
      event.preventDefault();
      const fields=Object.fromEntries([...new FormData(event.target)].map(([key,value])=>[key,Number(value)]));
      const button=event.submitter;
      if(button) button.disabled=true;
      return void runWork("assumptions",fields).catch(error=>toast(error.message,true)).finally(()=>{if(button) button.disabled=false;});
    }
    if(event.target.id==="manager-review"){
      event.preventDefault();
      const form=event.target;
      const button=event.submitter;
      if(!button) return;
      const payload={...Object.fromEntries(new FormData(form)),action:button.value,project_id:s.project.id,review_id:form.dataset.review};
      button.disabled=true;
      void api("/api/manager-review","POST",payload).then(async result=>{Object.assign(s,result);if(payload.action==="approve"&&await tourDid("approve"))return;render();})
        .catch(error=>toast(error.message,true)).finally(()=>{button.disabled=false;});
      return;
    }
    if(event.target.id==="committee-sales"){
      event.preventDefault();
      return void runCommitteeSales(event.target.elements.units).catch(error=>toast(error.message,true));
    }
    if(event.target.id==="live-sales"){
      event.preventDefault();
      return saveSales(event.target.elements.units);
    }
    if(event.target.matches("[data-apply-base]")){
      event.preventDefault();
      const data=new FormData(event.target);
      const edit=data.has("wording_field")?{wording:{field:data.get("wording_field"),text:data.get("wording_text").trim()}}:{value:Number(data.get("value"))};
      edit.note=String(data.get("note")||"").trim();
      const submit=event.submitter;
      if(submit) submit.disabled=true;
      return void applyBaseReview(event.target.dataset.applyBase,edit).catch(error=>toast(error.message,true)).finally(()=>{if(submit) submit.disabled=false;});
    }
    if(event.target.id==="create-project") return void createProject(event).catch(error=>toast(error.message,true));
    if(event.target.id==="submission-update-form") return void submitAdditionalFiles(event).catch(error=>toast(error.message,true));
    if(event.target.id==="annotation-form") return void submitSelectedComment(event).catch(error=>toast(error.message,true));
    if(event.target.id==="quick-comment") return void submitQuickComment(event).catch(error=>toast(error.message,true));
    if(event.target.matches("[data-request-follow-up]")){
      event.preventDefault();
      const form=event.target;
      return void updateRequest(form.dataset.requestFollowUp,"follow-up",form.elements.text.value).catch(error=>toast(error.message,true));
    }
    if(event.target.matches("[data-reply]")) return void submitReply(event).catch(error=>toast(error.message,true));
    if(event.target.id==="strategy-form") {
      event.preventDefault();
      void api("/api/strategies","POST",Object.fromEntries(new FormData(event.target).entries())).then(result=>{Object.assign(s,result);render();toast("整理方式已保存。")}).catch(error=>toast(error.message,true));
    }
    if(event.target.id==="search-form") {
      event.preventDefault();
      void api("/api/search","POST",{query:new FormData(event.target).get("query")}).then(result=>{s.hits=result.results;s.activeNode=result.results[0]?.id||"input";s.page="base";resultTab="graph";render();if(!result.results.length)toast("当前项目中未找到匹配依据。");}).catch(error=>toast(error.message,true));
    }
  });
  root.addEventListener("keydown",event=>{
    if(event.target.id==="project-source-links"&&event.key==="Enter"&&!event.isComposing){
      event.preventDefault();
      addProjectLink();
    }
  });
  root.addEventListener("contextmenu",event=>{
    const row=event.target.closest("[data-project-row]");
    if(!row?.querySelector("[data-project-menu]"))return;
    event.preventDefault();
    const bounds=row.getBoundingClientRect();
    const keyboard=event.clientX===0&&event.clientY===0;
    showProjectMenu(row,keyboard?bounds.left:event.clientX,keyboard?bounds.bottom:event.clientY);
  });
  document.addEventListener("keydown",event=>{
    if(event.target.closest("#recent-project-menu")&&["ArrowDown","ArrowUp"].includes(event.key)){
      event.preventDefault();
      const menu=event.target.closest("#recent-project-menu");
      (event.target===menu.firstElementChild?menu.lastElementChild:menu.firstElementChild).focus();
    }
    if(event.key==="Escape"&&document.querySelector("#recent-project-menu")){
      event.preventDefault();
      dismissProjectMenu(true);
    }
  });
  window.addEventListener("resize",()=>dismissProjectMenu());
  document.addEventListener("change",event=>{
    if(event.target.matches("[data-role]")) void enterRole(event.target.value).catch(error=>toast(error.message,true));
    if(event.target.id==="project-folder"||event.target.id==="project-files") {
      addProjectFiles(event.target.files);
      event.target.value="";
    }
    if(event.target.id==="project-template") document.querySelector("#selected-template").textContent=event.target.files[0]?.name||"选填 · 默认沿用站内报告图片的版式";
    if(event.target.id==="review-role"){
      const select=event.target,role=select.value;
      if(role){
        select.disabled=true;select.setAttribute('aria-busy','true');
        const operation=s.project?enterRole(role):switchOverviewIdentity(role);
        void operation.catch(error=>{if(select.isConnected)select.value=s.role||'consultant';toast(error.message,true);})
          .finally(()=>{if(select.isConnected){select.disabled=false;select.removeAttribute('aria-busy');}});
      }else {closeQuestions();s.role=null;resultTab="images";render();}
    }
    if(event.target.id==="research-files") {
      const files=[...event.target.files];
      const preview=document.querySelector("#research-folder-preview");
      preview.innerHTML=files.length?'<strong>已选定 '+files.length+' 个研究资料文件</strong><small>包含 '+files.filter(file=>/\.json$/i.test(file.name)).length+' 个 JSON　·　'+fmt(Math.ceil(files.reduce((sum,file)=>sum+file.size,0)/1024))+' KB</small><div>'+files.slice(0,10).map(file=>'<span>'+esc(file.webkitRelativePath||file.name)+'</span>').join("")+'</div>':'尚未选择研究资料';
    }
    if(event.target.matches("[data-case]")) void api("/api/project?id="+encodeURIComponent(s.project.id)+"&case="+encodeURIComponent(event.target.value)).then(result=>{Object.assign(s,result);s.project=result.project;render()}).catch(error=>toast(error.message,true));
  });
  document.addEventListener("dragover",event=>{
    const zone=event.target.closest("#project-drop");
    if(!zone) return;
    event.preventDefault();
    zone.classList.add("dragging");
  });
  document.addEventListener("dragleave",event=>{
    const zone=event.target.closest("#project-drop");
    if(zone&&!zone.contains(event.relatedTarget)) zone.classList.remove("dragging");
  });
  document.addEventListener("drop",event=>{
    const zone=event.target.closest("#project-drop");
    if(!zone) return;
    event.preventDefault();
    zone.classList.remove("dragging");
    addProjectFiles(event.dataTransfer.files);
  });
  root.addEventListener("input",event=>{
    if(event.target.id==="qa-question"&&currentChat()){
      const key=qaDraftKey(currentChat());
      if(event.target.value) qaDrafts.set(key,event.target.value);
      else qaDrafts.delete(key);
    }
  });

  document.addEventListener("click",event=>{
    const salesPreset=event.target.closest("[data-sales-preset]");
    if(salesPreset) return applySalesPreset(salesPreset);
    const management=event.target.closest("#recent-project-menu [data-manage]");
    if(management){
      dismissProjectMenu(true);
      return void manageProject(management.dataset.id,management.dataset.manage).catch(error=>toast(error.message,true));
    }
    const menuTrigger=event.target.closest("[data-project-menu]");
    if(menuTrigger){
      if(menuTrigger.getAttribute("aria-expanded")==="true") return dismissProjectMenu(true);
      const bounds=menuTrigger.getBoundingClientRect();
      return showProjectMenu(menuTrigger.closest("[data-project-row]"),bounds.left,bounds.bottom+4);
    }
    dismissProjectMenu();
    const removeLink=event.target.closest("[data-remove-source-link]");
    if(removeLink){
      pendingSourceLinks.splice(Number(removeLink.dataset.removeSourceLink),1);
      renderProjectLinks();
      projectLinkStatus(pendingSourceLinks.length?"已添加 "+pendingSourceLinks.length+" 个网页链接。":undefined);
      root.querySelector("#project-source-links").focus();
      return;
    }
    const request=event.target.closest("[data-request-id]");
    if(request&&event.target.closest(".request-new-label")) markRequestRead(request);
    const forward=event.target.closest("[data-forward]");
    if(forward) return showForwardDialog(forward);
    const ai=event.target.closest('[data-comment-ai]');
    if(ai)return void openCommentAI(ai.dataset.commentAi);
    const commentReply=event.target.closest('[data-comment-reply]');
    if(commentReply)return showCommentReply(commentReply.dataset.commentReply);
    const conversation=event.target.closest("[data-qa-chat]");
    if(conversation){
      const id=conversation.dataset.qaChat;
      qaHighlightedKey='';qaChatId=id;composeOpen=false;renderInboxBadge();
      qaError="";
      renderQuestionContent();
      root.querySelector('[data-qa-chat="'+CSS.escape(id)+'"]')?.focus({preventScroll:true});
      return;
    }
    const qaNode=event.target.closest("[data-qa-node]");
    if(qaNode){
      s.activeNode=qaNode.dataset.qaNode;
      return void goWorkspace("reasoning");
    }
    const qaComment=event.target.closest("[data-qa-comment]");
    if(qaComment){
      closeQuestions();
      render();
      openRequestId=qaComment.dataset.qaComment;
      switchResult("todo");
      const card=document.getElementById(openRequestId);
      if(card?.closest("details")) card.closest("details").open=true;
      card?.scrollIntoView({block:"center"});
      return;
    }
    const remove=event.target.closest("[data-remove-file]");
    if(remove){pendingFiles.splice(Number(remove.dataset.removeFile),1);return renderProjectFiles();}
    const tab=event.target.closest("[data-result-tab]");
    if(tab){if(s.page!=="base"){s.page="base";resultTab=tab.dataset.resultTab;return render();}return switchResult(tab.dataset.resultTab);}
    const tool=event.target.closest("[data-project-tool]");
    if(tool){closeQuestions();s.page="base";resultTab="project-work";workTool=tool.dataset.projectTool;return render();}
    const committee=event.target.closest("[data-committee-tab]");
    if(committee){committeeTab=committee.dataset.committeeTab;if(committeeTab==="images") locateReportPage();refreshCommitteeDetails();return locateResult();}
    const manager=event.target.closest("[data-manager-tab]");
    if(manager) return switchManagerTab(manager.dataset.managerTab);
    const focus=event.target.closest("[data-focus-node]");
    if(focus){s.activeNode=focus.dataset.focusNode;render();return locateResult();}
    const comment=event.target.closest("[data-locate-comment]");
    if(comment) return void openInlineComment(comment.dataset.locateComment).catch(error=>toast(error.message,true));
    const dismiss=event.target.closest("[data-dismiss-base]");
    if(dismiss) return void applyBaseReview(dismiss.dataset.dismissBase,{value:null,note:dismiss.form.elements.note.value}).catch(error=>toast(error.message,true));
    const followup=event.target.closest("[data-followup]");
    if(followup) return void applyBaseReview(followup.dataset.followup,{disposition:"manual",note:followup.form.elements.note.value}).catch(error=>toast(error.message,true));
    const reply=event.target.closest("[data-reply-inline]");
    if(reply) return void applyBaseReview(reply.dataset.replyInline,{disposition:"reply",note:reply.form.elements.note.value}).catch(error=>toast(error.message,true));
    const image=event.target.closest("[data-report-image]");
    if(image){imageIndex=Number(image.dataset.reportImage);openCommentId=null;root.querySelector(".inline-comment")?.remove();if(s.role==="manager") return showReportImages(s.final_report||s.manager_review);if(s.role==="committee") return showReportImages(s.final_report||s.committee_report||s.approved_report);return renderBaseContent();}
    const overviewToggle=event.target.closest("[data-overview-toggle]");
    if(overviewToggle){
      const id=overviewToggle.dataset.overviewToggle;
      const expanded=overviewToggle.getAttribute("aria-expanded")==="true";
      if(expanded) expandedOverviewProjects.delete(id);
      else expandedOverviewProjects.add(id);
      overviewToggle.setAttribute("aria-expanded",String(!expanded));
      document.getElementById("overview-details-"+id).hidden=expanded;
      return;
    }
    const open=event.target.closest("[data-open]");
    if(open?.dataset.sample)return void openProject(open.dataset.open,open.dataset.sample==="journey"?"consultant":s.role||"consultant").then(()=>goWorkspace(open.dataset.sample)).catch(error=>toast(error.message,true));
    if(open) return void openProject(open.dataset.open).catch(error=>toast(error.message,true));
    const share=event.target.closest("[data-share-role]");
    if(share)return void shareInvite(share.dataset.shareRole);
    const enter=event.target.closest("[data-enter]");
    if(enter) return void enterRole(enter.dataset.enter).catch(error=>toast(error.message,true));
    const section=event.target.closest("[data-section]");
    const confirm=event.target.closest("[data-confirm-request]");
    if(confirm) return void updateRequest(confirm.dataset.confirmRequest,"confirm").catch(error=>toast(error.message,true));
    if(section&&section.dataset.section==="comments")return openQuestions();
    if(section){closeQuestions();s.page="work";s.section=section.dataset.section;render();window.scrollTo(0,0);if(s.section==="comments"&&["manager","committee"].includes(s.role)) void refreshRequests().catch(error=>toast(error.message,true));return;}
    const node=event.target.closest("button[data-node]");
    if(node){s.activeNode=node.dataset.node;return render();}
    const version=event.target.closest("[data-version]");
    if(version) return void api("/api/version?id="+encodeURIComponent(version.dataset.version)).then(result=>{Object.assign(s,result,{nodes:result.dependencies||s.nodes,role:s.role});s.historyVersion=result.version;render()}).catch(error=>toast(error.message,true));
    const strategy=event.target.closest("[data-use-strategy]");
    if(strategy) return void api("/api/strategies/"+encodeURIComponent(strategy.dataset.useStrategy)+"/apply","POST",{}).then(result=>{Object.assign(s,result);render()}).catch(error=>toast(error.message,true));
    const action=event.target.closest("[data-action]");
    const replacement=event.target.closest("[data-replace-final]");
    if(replacement){
      replacement.parentElement.querySelector('input[type="file"]')?.click();
      return;
    }
    if(!action)return;
    const kind=action.dataset.action;
    if(kind==="workspace-back")return void workspaceBack().catch(error=>toast(error.message,true));
    if(kind==="add-source-link") return addProjectLink();
    if(kind==="open-draft-demo") return void openDraftDemo().catch(error=>toast(error.message,true));
    if(kind==="archive-results"){s.page="archive-results";return render();}
    if(kind==="archive-process"){
      if(s.role==="consultant")return goWorkspace("desk");
      s.page=["manager","committee"].includes(s.role)?"work":"base";
      s.section="summary";
      resultTab=s.role==="consultant"?"todo":"images";
      render();
      window.scrollTo(0,0);
      return;
    }
    if(kind==="open-final-delivery"){
      closeQuestions();
      s.page="work";
      s.section="summary";
      render();
      root.querySelector("#final-delivery")?.scrollIntoView({block:"start"});
      return;
    }
    if(kind==="view-final-notice") return switchResult("final");
    if(["committee-confirm","final-export","final-send","final-ack","final-preview-pptx"].includes(kind)){
      const input=root.querySelector("#committee-sales-units");
      if(input&&!input.reportValidity()) return;
      if(kind==="committee-confirm"&&!window.confirm("确认后，这份成果和销量将锁定。确认提交吗？")) return;
      const payload={project_id:s.project.id,role:s.role,review_id:s.approved_report?.id,sales_units:input?.valueAsNumber??committeeUnits??s.committee_report?.assessment?.sales_units,final_id:s.final_report?.id};
      action.disabled=true;
      const final=s.final_report;
      const exportLayout=kind==="final-export"||kind==="final-preview-pptx";
      void (exportLayout?exportReportLayout(final):Promise.resolve()).then(pages=>{
        if(pages) payload.pages=pages;
        return api("/api/"+kind,"POST",payload);
      }).then(async result=>{
        if(s.project?.id!==payload.project_id) return;
        applyProgress(result);
        const signal={"committee-confirm":"lock","final-export":"export","final-send":"send","final-ack":payload.role==="manager"?"ackManager":"ackCommittee"}[kind];
        if(await tourDid(signal))return;
        if(result.final_report.completed_at){closeQuestions();s.page="archive";}
        render();
        if(kind==="final-send") toast("已向项目经理和委员会发送最终交付。");
        if(kind==="final-ack"&&!result.final_report.completed_at) toast("已确认最终交付，等待另一方确认。");
      })
        .catch(error=>toast(error.message,true)).finally(()=>{action.disabled=false;});
      return;
    }
    if(kind==="refresh-requests") return void refreshRequests().catch(error=>toast(error.message,true));
    if(kind==="project-top"&&qaOpen){closeQuestions();render();}
    if(kind==="project-top"){
      if(s.role==="consultant"&&!s.manager_review&&!s.final_report)return void goWorkspace("desk");
      if(s.final_report?.completed_at){s.page="archive";render();window.scrollTo(0,0);return;}
      if(s.role==="consultant")return goWorkspace("desk");
      s.page=["manager","committee"].includes(s.role)?"work":"base";
      s.section="summary";
      resultTab=s.role==="consultant"?"todo":"images";
      imageIndex=0;
      openCommentId=null;
      s.activeNode="";
      removeSelectionButton();
      render();
      window.scrollTo(0,0);
      return;
    }
    if(kind==="close-inline-comment"){openCommentId=null;showInlineComment();drawPins();return;}
    if(kind==="clear-selection"){
      openCommentId=null;
      s.activeNode="";
      s.selected=null;
      window.getSelection()?.removeAllRanges();
      removeSelectionButton();
      highlightResult();
      return;
    }
    if(kind==="read-all"){
      qaChats.forEach(markThread);qaHighlightedKey='';qaHighlightIndices=new Set();
      root.querySelectorAll(".qa-conversation").forEach(clearThreadIndicators);
      root.querySelectorAll("[data-request-id]").forEach(markRequestRead);
      visibleRequests().forEach(item=>localStorage.setItem(readRequestKey(item),String(incomingRevision(item))));
      renderInboxBadge();if(qaOpen)renderQuestionContent();return;
    }
    if(kind==="read-qa"){
      const chat=currentChat();
      if(!chat) return;
      localStorage.setItem("fieldnote-qa-read:"+qaDraftKey(chat),String(chat.messages.length-1));
      renderQuestionContent();
      renderInboxBadge();
      return;
    }
    if(kind==="open-qa") return openQuestions();
    if(kind==="configure-qa") return void showModelSettings().catch(e=>toast(e.message,true));
    if(kind==="close-qa"){closeQuestions();return render();}
    if(kind==="new-qa-chat"){composeOpen=true;qaCreating=true;qaError="";renderQuestionContent();return root.querySelector('#qa-create [name="title"]')?.focus();}
    if(kind==="cancel-qa-create"){composeOpen=false;qaCreating=false;qaError="";renderQuestionContent();return void refreshQuestions().catch(()=>{});}
    if(kind==="toggle-display-nav"){
      displayCollapsed=!displayCollapsed;
      localStorage.setItem("fieldnote-display-nav",displayCollapsed?"closed":"open");
      root.querySelector(".display-navigation").outerHTML=legacyDisplayNavigation();
      root.querySelector('[data-action="toggle-display-nav"]')?.focus({preventScroll:true});
      return;
    }
    if(kind==="toggle-page-nav"){
      pagesCollapsed=!pagesCollapsed;
      localStorage.setItem("fieldnote-page-nav",pagesCollapsed?"closed":"open");
      root.querySelector("#report-page-navigation").hidden=pagesCollapsed;
      root.querySelector(".image-layout").classList.toggle("pages-collapsed",pagesCollapsed);
      action.setAttribute("aria-expanded",String(!pagesCollapsed));
      action.textContent=(pagesCollapsed?"展开":"收起")+"报告目录";
      return;
    }
    if(kind==="toggle-rail"){
      railCollapsed=!railCollapsed;
      localStorage.setItem("fieldnote-rail",railCollapsed?"collapsed":"expanded");
      root.querySelector(".workspace-rail").classList.toggle("is-collapsed",railCollapsed);
      action.setAttribute("aria-expanded",String(!railCollapsed));
      action.setAttribute("aria-label",railCollapsed?"展开侧栏":"收起侧栏");
      action.title=action.getAttribute("aria-label");
      return;
    }
    if(kind==="new-project"){event.preventDefault();return newProjectPage();}
    if(kind==="close-dialog"){removeDialog();refreshSalesContent();return;}
    if(kind==="projects"){
      event.preventDefault();
      leaveProject("home");
      return void refreshProjectOverview().catch(error=>toast(error.message,true));
    }
    if(kind==="project-base"){s.page="base";s.role="consultant";resultTab="images";s.historyVersion=null;openCommentId=null; salesNeedsRefresh=false;return render();}
    if(kind==="open-research"){s.role="consultant";s.page="work";s.section="research";return render();}
    if(kind==="open-submissions"){s.role="consultant";s.page="work";s.section="submissions";return render();}
    if(kind==="open-history"){s.role="consultant";s.page="work";s.section="results";return render();}
    if(["check-evidence","check-online","work-export","run-research"].includes(kind)){
      action.disabled=true;
      const promise=kind==="run-research"?runResearch():kind==="work-export"?runWork("export"):runWork("evidence",{online:kind==="check-online"});
      return void promise.catch(error=>toast(error.message,true)).finally(()=>{action.disabled=false;});
    }
    if(kind==="submit-generated"){action.disabled=true;return void submitGeneratedResults().catch(error=>toast(error.message,true)).finally(()=>{action.disabled=false;});}
    if(kind==="finalize-project") return void finalizeProject().catch(error=>toast(error.message,true));
    if(kind==="view-materials"){void enterRole("manager").then(()=>{s.section="materials";render()}).catch(error=>toast(error.message,true));return;}
    if(kind==="latest"){void api("/api/project?id="+encodeURIComponent(s.project.id)).then(result=>{Object.assign(s,result,{role:s.role});s.historyVersion=null;render()}).catch(error=>toast(error.message,true));return;}
    if(kind==="recalculate") return void recalculate().catch(error=>toast(error.message,true));
    if(kind==="generate") return void generateVersion().catch(error=>toast(error.message,true));
    if(kind==="download-ppt") return void downloadFile("pptx").catch(error=>toast(error.message,true));
    if(kind==="download-outline") return void downloadFile("outline").catch(error=>toast(error.message,true));
  });
  loadProjects().catch(error=>toast(error.message,true));
})();
