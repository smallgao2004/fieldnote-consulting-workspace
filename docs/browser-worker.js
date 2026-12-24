let runtime,isReady=false,failure=null;
let queue=Promise.resolve();
const ports=new Set();
function broadcast(message){for(const p of ports)p.postMessage(message)}
const status=text=>broadcast({type:"status",text});
const sync=()=>new Promise((resolve,reject)=>runtime.FS.syncfs(false,e=>e?reject(e):resolve()));
async function initialize(){
  status("正在载入运行环境");
  importScripts("runtime/pyodide.js");
  runtime=await loadPyodide({indexURL:new URL("runtime/",self.location.href).href,stdout:()=>{},stderr:s=>console.warn(s)});
  const fs=runtime.FS;
  fs.mkdirTree("/workspace");
  fs.mount(fs.filesystems.IDBFS,{},"/workspace");
  await new Promise((resolve,reject)=>fs.syncfs(true,e=>e?reject(e):resolve()));
  status("正在准备项目工作区");
  const code=await fetch("workspace.zip").then(r=>{if(!r.ok)throw Error("项目程序下载失败");return r.arrayBuffer()});
  runtime.unpackArchive(code,"zip",{extractDir:"/"});
  const adapter=await fetch("browser_adapter.py").then(r=>r.text());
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
