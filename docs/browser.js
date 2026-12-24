(() => {
  "use strict";
  const nativeFetch=window.fetch.bind(window);
  const home=new URL("./",location.href);
  const version=new URL(document.currentScript.src).searchParams.get("v")||"pages-20261224-4";
  let booted=false,progress="正在准备分析环境";
  const bootstrap=nativeFetch(new URL("bootstrap.json?v="+version,home),{priority:"high"}).then(r=>r.json());
  let cachedListing=null;
  try{cachedListing=JSON.parse(localStorage.getItem("fieldnote-browser-project-list")||"null")}catch{}

  const waiting=new Map();
  let number=0,readyResolve,readyReject;
  const ready=new Promise((resolve,reject)=>{readyResolve=resolve;readyReject=reject});
  const loading=document.querySelector("#startup-status");
  function fatal(message){
    if(loading)loading.textContent="暂时无法打开工作区，请重新加载。";
    document.querySelector("#startup-retry")?.removeAttribute("hidden");
    console.error(message);
    readyReject(Error(message));
    for(const job of waiting.values())job.reject(Error(message));
    waiting.clear();
  }
  const url=new URL("browser-worker.js?v="+version,home);
  let worker,port;
  try{
    if(typeof SharedWorker==="function"){worker=new SharedWorker(url,{name:"fieldnote-"+version});port=worker.port;port.start();}
    else{worker=new Worker(url);port=worker;}
  }catch(e){fatal(String(e));return}
  worker.onerror=e=>fatal(e.message||"工作区运行环境未能启动");
  port.onmessage=e=>{
    const m=e.data;
    if(m.type==="status"){
      progress=m.text;
      window.dispatchEvent(new Event("fieldnote-runtime-status"));
      if(loading?.isConnected)loading.textContent=m.text;
      document.querySelectorAll(".browser-save-button").forEach(b=>b.textContent=m.text);
      return;
    }
    if(m.type==="fatal"){fatal(m.error);return;}
    if(m.type==="ready"){
      booted=true;readyResolve();
      void flushAnnotations().catch(error=>showAnnotationStatus(error.message));
      window.dispatchEvent(new Event("fieldnote-runtime-status"));
      document.querySelectorAll(".browser-save-button").forEach(b=>b.textContent="浏览器保存 · 备份");
      window.dispatchEvent(new Event("focus"));
      return;
    }
    if(m.type==="workspace-changed"||m.type==="updated"){
      window.dispatchEvent(new CustomEvent('fieldnote-workspace-changed',{detail:{path:m.path||''}}));return;
    }
    if(m.type==="result"){
      const pending=waiting.get(m.id);if(!pending)return;
      waiting.delete(m.id);
      m.error?pending.reject(Error(m.error)):pending.resolve(m.result);
    }
  };
  const sendRPC=(type,values={})=>{
    const id=++number;
    return new Promise((resolve,reject)=>{waiting.set(id,{resolve,reject});port.postMessage({id,type,...values})});
  };
  const rpc=async(type,values={})=>{
    await ready;
    if(type==='backup'){
      await flushAnnotations();
      if((await pendingAnnotations()).length)throw Error('批注已保存在浏览器，但尚未写入项目，请重试批注保存后再导出备份。');
    }
    return sendRPC(type,values);
  };
  // Small annotation writes are durable immediately, including before Python is ready.
  const annotationDB=new Promise((resolve,reject)=>{
    const request=indexedDB.open('fieldnote-annotation-outbox',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('annotations',{keyPath:'id'});
    request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
  });
  async function annotationStore(mode,operation){
    const db=await annotationDB;
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('annotations',mode),request=operation(tx.objectStore('annotations'));
      let result;request.onsuccess=()=>{result=request.result;};
      tx.oncomplete=()=>resolve(result);tx.onerror=tx.onabort=()=>reject(tx.error||Error('批注未能保存，请检查浏览器存储空间。'));
    });
  }
  const allStoredAnnotations=()=>annotationStore('readonly',store=>store.getAll());
  const exampleCleanup=(async()=>{
    const key='fieldnote-completed-showcase-clean-v1';
    const clean=async()=>{
      if(localStorage.getItem(key))return;
      const records=await allStoredAnnotations();
      for(const entry of records){
        if(entry.body?.project_id==='demo-completed')await removeAnnotation(entry.id);
      }
      for(const name of Object.keys(localStorage)){
        if(name.startsWith('fieldnote-qa-read:demo-completed:')||
           name.startsWith('fieldnote-read:demo-completed:')||
           name.startsWith('fieldnote-final-read:demo-completed:'))localStorage.removeItem(name);
      }
      localStorage.setItem(key,'done');
    };
    if(navigator.locks)await navigator.locks.request(key,clean);else await clean();
  })();
  const pendingAnnotations=async()=>(await allStoredAnnotations()).filter(entry=>!entry.saved);
  const putAnnotation=entry=>annotationStore('readwrite',store=>store.put(entry));
  const removeAnnotation=id=>annotationStore('readwrite',store=>store.delete(id));
  const annotationChannel=typeof BroadcastChannel==='function'?new BroadcastChannel('fieldnote-annotation-changes'):null;
  function annotationChanged(){
    window.dispatchEvent(new CustomEvent('fieldnote-workspace-changed',{detail:{path:'/api/comments'}}));
    annotationChannel?.postMessage({type:'changed'});
  }
  if(annotationChannel)annotationChannel.onmessage=()=>window.dispatchEvent(new Event('fieldnote-workspace-changed'));
  const snapshotCache=new Map();
  async function startupProject(role){
    if(!snapshotCache.has(role))snapshotCache.set(role,(async()=>{
      const data=await bootstrap,packed=Uint8Array.from(atob(data.report[role]),c=>c.charCodeAt(0));
      return new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
    })());
    return structuredClone(await snapshotCache.get(role));
  }
  const commentRecipient=c=>c.recipient||(['manager','committee'].includes(c.role)||c.selected_text?'consultant':null);
  const commentVisible=(c,role)=>[c.role,commentRecipient(c)].includes(role);
  async function overlayAnnotations(data,pid,role,preferStored=false){
    const entries=(await allStoredAnnotations()).filter(entry=>entry.body.project_id===pid&&commentVisible(entry.comment,role));
    if(!entries.length)return data;
    const comments=new Map((data.comments||[]).map(comment=>[comment.id,comment]));
    entries.forEach(entry=>{
      if(preferStored||!comments.has(entry.id)){
        const comment={...entry.comment};if(role!=='consultant'){delete comment.ai_thread;delete comment.ai_proposal;}
        comments.set(entry.id,comment);
      }
    });
    return {...data,comments:[...comments.values()]};
  }
  async function cacheComments(pid,data){
    if(pid!=='demo-completed')return;
    const comments=data.comments|| (data.comment?[data.comment]:[]);
    const existing=await allStoredAnnotations();
    for(const comment of comments){
      const previous=existing.find(entry=>entry.id===comment.id);
      if(previous&&!previous.saved)continue;
      await putAnnotation({...previous,id:comment.id,body:{project_id:pid},comment,saved:true});
    }
  }
  async function storeStartupAnnotation(body){
    if(!['consultant','manager','committee'].includes(body.role))throw Error('请选择项目身份后提交批注。');
    const text=String(body.text||'').trim();
    if(!text||text.length>3000)throw Error('请填写 1 至 3,000 字的批注。');
    const snapshot=await startupProject(body.role);
    const id=body.client_id||'comment-'+crypto.randomUUID().replaceAll('-','');
    if(!/^comment-[a-f0-9]{32}$/.test(id))throw Error('批注编号无效，请重新选择原文。');
    const existing=(await allStoredAnnotations()).find(entry=>entry.id===id);
    if(existing){
      if(existing.body.role!==body.role||existing.body.text!==body.text)throw Error('批注内容已变化，请重新打开后提交。');
      return {comment:existing.comment,comments:(await overlayAnnotations(snapshot,body.project_id,body.role)).comments,saved_locally:true};
    }
    const target=snapshot.nodes?.find(node=>node.id===body.target_id);
    const comment={...body,id,text,created_at:new Date().toISOString().slice(0,19).replace('T',' '),
      target_label:target?.label||'页面文字',version_label:'当前报告',resolved:false,confirmed_at:null,
      reply:'',disposition:'pending',replacement_text:''};
    const record={id,body:{...body,client_id:id},comment,
      origin:{data:snapshot.data,assessment:snapshot.assessment,nodes:snapshot.nodes||[]}};
    await putAnnotation(record);annotationChanged();
    return {comment,comments:(await overlayAnnotations(snapshot,body.project_id,body.role)).comments,saved_locally:true};
  }
  let annotationFlush;
  async function flushAnnotations(){
    if(annotationFlush)return annotationFlush;
    annotationFlush=(async()=>{
      await exampleCleanup;
      let failure='';
      for(const entry of await pendingAnnotations()){
        try{
          const result=await sendRPC('request',{path:'/api/comments',method:'POST',
            body:JSON.stringify(entry.body),headers:{'Content-Type':'application/json'},host:location.host});
          if(result.status>=400){
            const data=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(result.body),c=>c.charCodeAt(0))));
            throw Error(data.error||'批注尚未写入项目');
          }
          const response=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(result.body),c=>c.charCodeAt(0))));
          await putAnnotation({...entry,comment:response.comment||entry.comment,saved:true});
        }catch(error){failure=error.message;}
      }
      await showAnnotationStatus(failure);annotationChanged();
    })().finally(()=>{annotationFlush=null;});
    return annotationFlush;
  }
  async function showAnnotationStatus(error=''){
    const entries=await pendingAnnotations();
    let notice=document.querySelector('[data-annotation-save-status]');
    if(!entries.length){notice?.remove();return;}
    if(!notice){
      notice=document.createElement('div');notice.dataset.annotationSaveStatus='';notice.setAttribute('role','status');
      notice.innerHTML='<span></span><button type="button" hidden>重试保存</button>';document.body.append(notice);
      notice.querySelector('button').onclick=()=>flushAnnotations().catch(e=>showAnnotationStatus(e.message));
    }
    notice.querySelector('span').textContent=error?entries.length+' 条批注已保存在浏览器，写入项目未完成：'+error:
      entries.length+' 条批注已保存在浏览器，工作区准备完成后会自动写入项目。';
    notice.querySelector('button').hidden=!booted;
  }

  const decode=text=>Uint8Array.from(atob(text),c=>c.charCodeAt(0));
  const apiPath=value=>{
    const u=new URL(value instanceof Request?value.url:String(value),location.href);
    if(u.origin!==location.origin)return null;
    const path=u.pathname.startsWith(home.pathname)?"/"+u.pathname.slice(home.pathname.length):u.pathname;
    return path.startsWith("/api/")||path==="/healthz"?path+u.search:null;
  };
  window.fetch=async(input,init={})=>{
    const path=apiPath(input);if(!path)return nativeFetch(input,init);
    await exampleCleanup;
    const headers=Object.fromEntries(new Headers(init.headers||(input instanceof Request?input.headers:{})));
    const method=(init.method||(input instanceof Request?input.method:"GET")).toUpperCase();
    let body=init.body;
    if(body===undefined&&input instanceof Request&&method!=="GET")body=await input.clone().text();
    const requestedURL=new URL(path,location.origin);
    if(requestedURL.pathname==='/api/comments'&&method==='POST'){
      const payload=JSON.parse(body||'{}');
      if(!booted&&payload.project_id==='demo-completed'){
        const result=await storeStartupAnnotation(payload);await showAnnotationStatus();
        return new Response(JSON.stringify(result),{status:201,headers:{'Content-Type':'application/json'}});
      }
    }
    if(!booted&&method==="GET"){
      const data=await bootstrap;
      const requested=new URL(path,location.origin);
      let result=null;
      if(requested.pathname==="/api/projects")result=cachedListing||data.projects;
      else if(requested.pathname==="/api/demo-template")result=data.template;
      else if(requested.pathname==="/api/project"&&requested.searchParams.get("id")==="demo-completed"){
        const role=requested.searchParams.get("role")||"consultant";
        if(["consultant","manager","committee"].includes(role)){
          const packed=decode(data.report[role]);
          const stream=new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"));
          result=await new Response(stream).json();
          result=await overlayAnnotations(result,'demo-completed',role,true);
        }
      }
      if(!result&&requestedURL.searchParams.get('project')==='demo-completed'){
        const role=requestedURL.searchParams.get('role')||'consultant';
        if(['consultant','manager','committee'].includes(role)){
          if(requestedURL.pathname==='/api/requests'){
            const snapshot=await overlayAnnotations(await startupProject(role),'demo-completed',role,true);
            result={comments:snapshot.comments,progress:snapshot.progress};
          }else if(requestedURL.pathname==='/api/progress'){
            const snapshot=await startupProject(role);
            result={progress:snapshot.progress,final_report:snapshot.final_report,review_id:snapshot.manager_review?.id,approval_id:snapshot.approved_report?.id};
          }else if(requestedURL.pathname==='/api/comment-origin'){
            const entry=(await allStoredAnnotations()).find(e=>e.id===requestedURL.searchParams.get('comment'));
            if(entry&&commentVisible(entry.comment,role))result={report:entry.origin,label:'批注原稿'};
          }
        }
      }
      if(result)return new Response(JSON.stringify(result),{headers:{"Content-Type":"application/json; charset=utf-8"}});
    }
    if(booted&&method==='POST'&&(requestedURL.pathname.startsWith('/api/comments/')||requestedURL.pathname==='/api/comment-ai')){
      await flushAnnotations();
      const payload=JSON.parse(body||'{}'),cid=payload.comment_id||requestedURL.pathname.split('/')[3];
      if((await pendingAnnotations()).some(entry=>entry.id===cid))return new Response(JSON.stringify({error:'这条批注已保存在浏览器，尚未写入项目。请点击保存状态中的重试。'}),{status:409,headers:{'Content-Type':'application/json'}});
    }
    const r=await rpc("request",{path,method,body:body||"",headers,host:location.host});
    if(method==='GET'&&r.status===200&&['/api/project','/api/requests'].includes(requestedURL.pathname)){
      const pid=requestedURL.searchParams.get('id')||requestedURL.searchParams.get('project'),role=requestedURL.searchParams.get('role')||'consultant';
      const response=JSON.parse(new TextDecoder().decode(decode(r.body)));
      await cacheComments(pid,response);
      const data=await overlayAnnotations(response,pid,role);
      return new Response(JSON.stringify(data),{status:r.status,headers:r.headers});
    }
    if(method==='POST'&&requestedURL.pathname.startsWith('/api/comments')&&r.status<400){
      const payload=JSON.parse(body||'{}'),data=JSON.parse(new TextDecoder().decode(decode(r.body)));
      await cacheComments(payload.project_id,data);
    }
    if(method==="GET"&&path.startsWith("/api/projects")&&r.status===200){
      try{localStorage.setItem("fieldnote-browser-project-list",new TextDecoder().decode(decode(r.body)))}catch{}
    }
    return new Response(decode(r.body),{status:r.status,headers:r.headers});
  };
  async function downloadResponse(response,filename,preview){
    if(!response.ok){const error=await response.json().catch(()=>({}));throw Error(error.error||"文件暂时无法打开");}
    const blob=await response.blob(),href=URL.createObjectURL(blob);
    if(preview){preview.location.replace(href);return;}
    const a=document.createElement("a");a.href=href;
    const d=response.headers.get("Content-Disposition")||"";
    const match=d.match(/filename\*=UTF-8''([^;]+)/i);
    a.download=filename|| (match?decodeURIComponent(match[1]):"项目文件");a.click();
    setTimeout(()=>URL.revokeObjectURL(href),60000);
  }
  window.addEventListener("click",e=>{
    const anchor=e.target.closest?.("a[href]");if(!anchor)return;
    const path=apiPath(anchor.href);if(!path)return;
    e.preventDefault();e.stopImmediatePropagation();
    if(path.startsWith("/api/source?")&&!anchor.hasAttribute("download")&&!/[?&]download=1/.test(path)){
      showSource(path,anchor);return;
    }
    const inline=anchor.target==="_blank"&&!anchor.hasAttribute("download")&&!/[?&]download=1/.test(path);
    const target=inline?window.open("about:blank","_blank"):null;
    window.fetch(path).then(r=>downloadResponse(r,anchor.getAttribute("download"),target)).catch(err=>{target?.close();alert(err.message)});
  },true);
  async function showSource(path,anchor=null,asText=false){
    const previousFocus=document.activeElement;
    const dialog=document.createElement("dialog");
    dialog.className="browser-source-reader";dialog.dataset.sourcePath=path;
    const name=new URL(path,location.origin).searchParams.get("path").split("/").at(-1);
    dialog.innerHTML='<header><button type="button" data-source-back>← 返回上一步</button><strong></strong><button type="button" data-source-download>下载原件</button><button type="button" data-source-close aria-label="关闭原件">×</button></header><div class="source-reader-body"><p>正在读取原件…</p></div>';
    dialog.querySelector("header strong").textContent=name;
    document.body.append(dialog);dialog.showModal();
    let objectURL;
    const close=()=>dialog.close();
    dialog.querySelector("[data-source-back]").onclick=close;
    dialog.querySelector("[data-source-close]").onclick=close;
    dialog.onclose=()=>{if(objectURL)URL.revokeObjectURL(objectURL);dialog.remove();if(previousFocus?.isConnected)previousFocus.focus({preventScroll:true});};
    dialog.querySelector("[data-source-download]").onclick=()=>window.fetch(path).then(r=>downloadResponse(r,name,null)).catch(e=>alert(e.message));
    const body=dialog.querySelector(".source-reader-body");
    const loadText=async()=>{
      const url=new URL(path,location.origin);url.searchParams.set("text","1");
      const response=await window.fetch(url.pathname+url.search),data=await response.json();
      if(!response.ok)throw Error(data.error||"原件无法打开。");
      if(!dialog.isConnected)return;
      const pre=document.createElement("pre");pre.textContent=data.text||"当前文件没有可提取的正文，可下载原件查看。";body.replaceChildren(pre);
    };
    let textButton;
    if(/\.pdf$/i.test(name)){
      textButton=document.createElement("button");textButton.type="button";textButton.textContent="文字批注";
      dialog.querySelector("[data-source-download]").before(textButton);
      textButton.onclick=()=>loadText().then(()=>{textButton.textContent="已切换文字批注";textButton.disabled=true;}).catch(e=>{body.textContent=e.message;});
    }
    try{
      if(/\.pdf$/i.test(name)&&!asText){
        const response=await window.fetch(path);
        if(!response.ok)throw Error((await response.json()).error||"原件无法打开。");
        objectURL=URL.createObjectURL(await response.blob());
        if(!dialog.isConnected){URL.revokeObjectURL(objectURL);return;}
        const frame=document.createElement("iframe");frame.title=name;frame.src=objectURL;body.replaceChildren(frame);
      }else{
        await loadText();
        if(textButton){textButton.textContent="已切换文字批注";textButton.disabled=true;}
      }
    }catch(error){if(dialog.isConnected)body.textContent=error.message;}
  }
  const frameRequests=new WeakSet();
  function updateBrowserUI(){
    document.querySelectorAll(".workspace-rail>footer").forEach(el=>{
      if(el.dataset.browserReady)return;
      el.dataset.browserReady="true";el.innerHTML='<button type="button" data-browser-storage title="数据保存在当前浏览器，可导出备份"><i class="local-status"></i>浏览器工作区 <span>备份 ↗</span></button>';
    });
    document.querySelectorAll(".workspace-header").forEach(header=>{
      if(header.querySelector("[data-browser-storage]"))return;
      const button=document.createElement("button");button.type="button";button.dataset.browserStorage="";
      button.className="browser-save-button";button.textContent=booted?"浏览器保存 · 备份":progress;header.append(button);
    });
    document.querySelectorAll("iframe[src]").forEach(async frame=>{
      const path=apiPath(frame.getAttribute("src"));if(!path||frameRequests.has(frame))return;
      frameRequests.add(frame);
      try{const r=await window.fetch(path);if(r.ok)frame.src=URL.createObjectURL(await r.blob());}
      catch(e){console.warn(e)}
    });
  }
  new MutationObserver(updateBrowserUI).observe(document.querySelector("#app"),{childList:true,subtree:true});
  document.addEventListener("click",e=>{
    if(e.target.closest("[data-browser-storage]"))showStorage();
  });
  function showStorage(){
    if(document.querySelector("#browser-storage"))return;
    const panel=document.createElement("dialog");panel.id="browser-storage";
    panel.innerHTML='<header><h2>浏览器工作区</h2><button aria-label="关闭">×</button></header><p>项目资料、批注、对话和交付文件保存在当前浏览器。刷新或关闭后，下次打开会继续保留。</p><p>不同电脑和浏览器各自保存项目。如需转移，可以导出备份后在另一台设备导入。身份切换用于体验三方流程。</p><div class="storage-actions"><button class="button-primary" data-backup>导出项目备份</button><label class="button-secondary">导入项目备份<input hidden type="file" accept=".zip" data-restore></label></div><small>备份不包含 API 密钥。AI 请求发送到你在项目中设置的服务，服务需要支持浏览器跨域访问。</small><p class="storage-status" role="status"></p>';
    document.body.append(panel);panel.showModal();
    panel.querySelector("header button").onclick=()=>panel.close();
    panel.onclose=()=>panel.remove();
    const note=panel.querySelector(".storage-status");
    panel.querySelector("[data-backup]").onclick=async()=>{
      note.textContent="正在打包项目…";
      try{
        const result=await rpc("backup");
        await downloadResponse(new Response(decode(result.data),{headers:{"Content-Type":"application/zip"}}),"FIELDNOTE_项目备份_"+new Date().toISOString().slice(0,10)+".zip");
        note.textContent="项目备份已生成。";
      }catch(e){note.textContent=e.message}
    };
    panel.querySelector("[data-restore]").onchange=async e=>{
      const file=e.target.files[0];if(!file)return;
      note.textContent="正在导入项目…";
      try{
        if(file.size>100000000)throw Error("请选择小于 100 MB 的项目备份。");
        const bytes=new Uint8Array(await file.arrayBuffer());let text="";
        for(let i=0;i<bytes.length;i+=32768)text+=String.fromCharCode(...bytes.subarray(i,i+32768));
        const result=await rpc("restore",{data:btoa(text)});
        note.textContent="已导入 "+result.count+" 个项目。正在更新工作区…";
        location.assign(home.href);
      }catch(err){note.textContent=err.message}
    };
  }
  // Export only the stable browser API for functional checks.
  async function connectAPI(base){
    let address;
    try{address=new URL(base);}catch{throw Error("请填写完整的 API 服务地址。");}
    if(address.hostname!=="aiapi.usst.edu.cn")return {local:false};
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
    try{
      const response=await nativeFetch("http://127.0.0.1:8792/healthz",{signal:controller.signal,cache:"no-store"});
      const info=await response.json();
      if(!response.ok||info.service!=="fieldnote-school-api")throw Error();
      return {local:true};
    }catch{
      throw Error("学校 API 未开放网页跨域访问。请先启动这台电脑的「学校 API 本地连接」，并允许浏览器访问本地网络，然后重新测试。");
    }finally{clearTimeout(timer);}
  }
  window.FIELDNOTE_BROWSER=Object.freeze({ready,connectAPI,showSource,get booted(){return booted},get progress(){return progress},backup:()=>rpc("backup"),restore:data=>rpc("restore",{data}),version});
  bootstrap.then(async()=>{
    const response=await nativeFetch(new URL("app.bundle.bin?v="+version,home),{priority:"high"});
    if(!response.ok)throw Error("页面程序下载失败");
    const stream=response.body.pipeThrough(new DecompressionStream("gzip"));
    const source=await new Response(stream).text();
    const script=document.createElement("script");
    script.src=URL.createObjectURL(new Blob([source],{type:"application/javascript"}));
    script.onerror=()=>fatal("页面程序下载失败");
    document.body.append(script);
  }).catch(e=>fatal(String(e)));
})();