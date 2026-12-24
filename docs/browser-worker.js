let runtime,isReady=false,failure=null;
const release=new URL(self.location.href).searchParams.get("v")||"pages-20261224-4";
let queue=Promise.resolve();
const ports=new Set();
function broadcast(message){for(const p of ports)p.postMessage(message)}
const status=text=>broadcast({type:"status",text});
const sync=()=>new Promise((resolve,reject)=>runtime.FS.syncfs(false,e=>e?reject(e):resolve()));
async function initialize(){
  status("正在载入运行环境");
  const networkFetch=self.fetch.bind(self);
  const assets=await networkFetch("runtime-assets.json?v="+release).then(r=>r.json());
  const items=Object.entries(assets),work=[];
  const buffers=new Map(items.map(([name,asset])=>[name,new Array(asset.chunks.length)]));
  let received=0,total=items.reduce((n,[,a])=>n+a.size,0);
  for(const [name,asset] of items)asset.chunks.forEach((url,i)=>work.push({name,url,i}));
  let next=0;
  async function download(){
    while(next<work.length){
      const {name,url,i}=work[next++];
      let data;
      for(let attempt=0;attempt<3;attempt++){
        try{
          const response=await networkFetch(url+"?v="+release,{cache:"force-cache",priority:"low"});
          if(!response.ok)throw Error("运行文件下载失败");
          data=new Uint8Array(await response.arrayBuffer());break;
        }catch(error){if(attempt===2)throw error}
      }
      buffers.get(name)[i]=data;received+=data.byteLength;
      status("正在载入工作区 · "+Math.round(received/total*100)+"%");
    }
  }
  await Promise.all(Array.from({length:8},()=>download()));
  const binaries=new Map();
  for(const [name] of items){
    const stream=new Blob(buffers.get(name)).stream().pipeThrough(new DecompressionStream("gzip"));
    binaries.set(name,await new Response(stream).arrayBuffer());
  }
  self.fetch=(url,options)=>{
    const name=String(url instanceof Request?url.url:url).split("/").at(-1).split("?")[0];
    if(binaries.has(name))return Promise.resolve(new Response(binaries.get(name).slice(0),{headers:{"Content-Type":name.endsWith(".wasm")?"application/wasm":"application/octet-stream"}}));
    return networkFetch(url,options);
  };
  importScripts("runtime/pyodide.js");
  const engineURL=URL.createObjectURL(new Blob([binaries.get("pyodide.asm.js")],{type:"application/javascript"}));
  importScripts(engineURL);URL.revokeObjectURL(engineURL);
  runtime=await loadPyodide({indexURL:new URL("runtime/",self.location.href).href,stdout:()=>{},stderr:s=>console.warn(s)});
  const fs=runtime.FS;
  fs.mkdirTree("/workspace");
  fs.mount(fs.filesystems.IDBFS,{},"/workspace");
  await new Promise((resolve,reject)=>fs.syncfs(true,e=>e?reject(e):resolve()));
  status("正在准备项目工作区");
  const code=await fetch("workspace.zip?v="+release).then(r=>{if(!r.ok)throw Error("项目程序下载失败");return r.arrayBuffer()});
  runtime.unpackArchive(code,"zip",{extractDir:"/"});
  const adapter=await fetch("browser_adapter.py?v="+release).then(r=>r.text());
  runtime.runPython(adapter);
  await sync();
  isReady=true;broadcast({type:"ready"});
}
let ready;
function receive(message,port){
  queue=queue.catch(()=>{}).then(async()=>{
    await ready;
    const {id,type}=message;
    try{
      let result;
      if(type==="request"){
        const dispatch=runtime.globals.get("dispatch");
        try{result=JSON.parse(dispatch(message.path,message.method,message.body||"",JSON.stringify(message.headers||{}),message.host));}
        finally{dispatch.destroy()}
      }else if(type==="backup")result={data:runtime.runPython("export_workspace()")};
      else if(type==="restore"){
        const fn=runtime.globals.get("import_workspace");
        try{result={count:fn(message.data)}}finally{fn.destroy()}
      }
      await sync();
      port.postMessage({type:"result",id,result});
      if(type==="request"&&message.method==="POST"&&result.status<400)
        broadcast({type:"workspace-changed",path:message.path});
      if(type==="request"){
        while(runtime.runPython("bool(tasks)")){
          status("正在分析项目资料");
          runtime.runPython("run_task()");
          await sync();
          broadcast({type:"updated"});
        }
      }
    }catch(e){port.postMessage({type:"result",id,error:String(e)})}
  }).catch(e=>port.postMessage({type:"fatal",error:String(e)}));
}
function connect(port){
  ports.add(port);port.onmessage=e=>receive(e.data,port);port.start?.();
  if(isReady)port.postMessage({type:"ready"});
  if(failure)port.postMessage({type:"fatal",error:failure});
  if(!ready)ready=initialize().catch(e=>{failure=String(e);broadcast({type:"fatal",error:failure});throw e});
}
if("onconnect" in self)self.onconnect=e=>connect(e.ports[0]);
else connect(self);
