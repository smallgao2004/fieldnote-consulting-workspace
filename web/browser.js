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
  const rpc=async(type,values={})=>{
    await ready;
    const id=++number;
    return new Promise((resolve,reject)=>{waiting.set(id,{resolve,reject});port.postMessage({id,type,...values})});
  };
  const decode=text=>Uint8Array.from(atob(text),c=>c.charCodeAt(0));
  const apiPath=value=>{
    const u=new URL(value instanceof Request?value.url:String(value),location.href);
    if(u.origin!==location.origin)return null;
    const path=u.pathname.startsWith(home.pathname)?"/"+u.pathname.slice(home.pathname.length):u.pathname;
    return path.startsWith("/api/")||path==="/healthz"?path+u.search:null;
  };
  window.fetch=async(input,init={})=>{
    const path=apiPath(input);if(!path)return nativeFetch(input,init);
    const headers=Object.fromEntries(new Headers(init.headers||(input instanceof Request?input.headers:{})));
    const method=(init.method||(input instanceof Request?input.method:"GET")).toUpperCase();
    let body=init.body;
    if(body===undefined&&input instanceof Request&&method!=="GET")body=await input.clone().text();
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
        }
      }
      if(result)return new Response(JSON.stringify(result),{headers:{"Content-Type":"application/json; charset=utf-8"}});
    }
    const r=await rpc("request",{path,method,body:body||"",headers,host:location.host});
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