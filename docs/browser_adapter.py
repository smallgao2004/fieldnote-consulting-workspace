"""Run the existing HTTP handlers inside a browser worker without opening a port."""
import os,sys,json,base64,traceback,types,io,zipfile
from pathlib import Path
from email.message import Message
from urllib.error import HTTPError,URLError
import urllib.request
from urllib.parse import urlsplit

sys.path.insert(0,"/fieldnote")
os.environ["FIELDNOTE_DATA_DIR"]="/workspace"
# The browser uses configured remote APIs. Local server processes are unavailable here.
os.environ.pop("FIELDNOTE_OFFLINE",None)
from js import XMLHttpRequest

class BrowserResponse(io.BytesIO):
    def __init__(self,data,headers,status,url):
        super().__init__(data)
        self.headers=headers;self.status=status;self.code=status;self.url=url
    def getcode(self):return self.status
    def info(self):return self.headers
    def geturl(self):return self.url

class BrowserOpener:
    def open(self,request,data=None,timeout=None,**kwargs):
        if isinstance(request,str):request=urllib.request.Request(request,data)
        xhr=XMLHttpRequest.new()
        try:
            url=request.full_url
            bridge_token=None
            if urlsplit(url).hostname=="aiapi.usst.edu.cn":
                if urlsplit(url).scheme!="https" or urlsplit(url).path!="/v1/chat/completions":
                    raise URLError("学校 API 服务地址请填写 https://aiapi.usst.edu.cn/v1。")
                health=XMLHttpRequest.new()
                try:
                    health.open("GET","http://127.0.0.1:8792/healthz",False)
                    health.timeout=5000
                    health.send()
                    info=json.loads(str(health.responseText))
                    if int(health.status)!=200 or info.get("service")!="fieldnote-school-api":raise ValueError()
                    bridge_token=info["token"]
                except Exception as exc:
                    raise URLError("本地连接服务未启动，或浏览器未允许本地网络访问。请启动学校 API 连接服务后重试。") from exc
                url="http://127.0.0.1:8792/v1/chat/completions"
            xhr.open(request.get_method(),url,False)
            xhr.timeout=int((timeout or 160)*1000)
            xhr.responseType="arraybuffer"
            if bridge_token:xhr.setRequestHeader("X-Fieldnote-Bridge",bridge_token)
            for k,v in request.header_items():
                if k.lower() not in {"content-length","host","origin","user-agent","connection"}:xhr.setRequestHeader(k,v)
            if request.data:
                from pyodide.ffi import to_js
                xhr.send(to_js(memoryview(request.data)))
            else:xhr.send()
            raw=xhr.response.to_py().tobytes() if xhr.response is not None else b""
            headers=Message()
            for line in str(xhr.getAllResponseHeaders()).splitlines():
                k,sep,v=line.partition(":")
                if sep:headers[k]=v.strip()
            status=int(xhr.status)
            if status>=400:raise HTTPError(request.full_url,status,str(xhr.statusText),headers,io.BytesIO(raw))
            if not status:raise ValueError("empty response")
            return BrowserResponse(raw,headers,status,request.full_url)
        except (HTTPError,URLError):raise
        except Exception as exc:
            if str(getattr(exc,"name",""))=="TimeoutError":
                raise URLError("模型响应超时，请稍后重试。") from exc
            raise URLError("浏览器无法连接此 API。请检查服务地址、网络，以及服务是否允许来自 https://smallgao2004.github.io 的跨域请求。") from exc

urllib.request.build_opener=lambda *a,**kw:BrowserOpener()
urllib.request.urlopen=lambda req,data=None,timeout=None,**kw:BrowserOpener().open(req,data,timeout,**kw)
import app,local_models,model_qa,project_pipeline
tasks=[]

class DeferredThread:
    def __init__(self,target,args=(),kwargs=None,**other):self.target=target;self.args=args;self.kwargs=kwargs or {}
    def start(self):tasks.append((self.target,self.args,self.kwargs))

project_pipeline.threading=types.SimpleNamespace(Thread=DeferredThread)
import completed_cleanup
completed_cleanup.apply(app.DATA_DIR,app.ROOT)
app.initialise()
original_model_status=model_qa.model_status
def browser_model_status(pid=None):
    status=original_model_status(pid)
    local=urlsplit(status.get("base_url","")).hostname=="aiapi.usst.edu.cn"
    return dict(status,browser=True,persistent=True,storage="browser",transport="local-bridge" if local else "direct")
model_qa.model_status=browser_model_status
app.model_status=browser_model_status
original_test_models=model_qa.test_models
def browser_test_models(payload):
    # A primary model is enough for questions and workbench tasks. Report generation
    # still checks that a separate reviewer has been configured.
    return original_test_models(payload)
model_qa.test_models=browser_test_models

class BrowserHandler(app.Handler):
    def send_response(self,status,message=None):self.status=int(status)
    def send_header(self,k,v):self.result_headers[str(k)]=str(v)
    def end_headers(self):pass
    def send_error(self,code,message=None,explain=None):self.json_reply(dict(error=message or "无法打开此内容。"),code)

def dispatch(path,method,body,headers_json,host):
    h=BrowserHandler.__new__(BrowserHandler)
    h.path=path;h.command=method;h.request_version="HTTP/1.1"
    h.rfile=io.BytesIO(body.encode("utf8") if isinstance(body,str) else b"")
    h.wfile=io.BytesIO();h.status=200;h.result_headers={}
    h.headers=Message()
    for k,v in json.loads(headers_json).items():h.headers[k]=str(v)
    h.headers["Host"]=host
    if body and not h.headers.get("Content-Length"):h.headers["Content-Length"]=str(len(body.encode("utf8")))
    try:
        if method=="POST":h.do_POST()
        elif method=="GET":h.do_GET()
        else:h.json_reply(dict(error="不支持此操作。"),405)
    except Exception as e:
        traceback.print_exc()
        h.status=500;h.result_headers={"Content-Type":"application/json; charset=utf-8"}
        h.wfile=io.BytesIO(json.dumps({"error":"操作未完成。"+str(e)},ensure_ascii=False).encode("utf8"))
    return json.dumps(dict(status=h.status,headers=h.result_headers,body=base64.b64encode(h.wfile.getvalue()).decode("ascii")),ensure_ascii=False)

def run_task():
    if tasks:
        target,args,kwargs=tasks.pop(0)
        target(*args,**kwargs)
    return bool(tasks)

def export_workspace():
    stream=io.BytesIO()
    with zipfile.ZipFile(stream,'w',zipfile.ZIP_DEFLATED) as z:
        for p in Path('/workspace').rglob('*'):
            if p.is_file() and 'private' not in p.relative_to('/workspace').parts and 'comment_origins' not in p.relative_to('/workspace').parts:
                z.write(p,p.relative_to('/workspace').as_posix())
        # Include comment origins, excluding only API credentials.
        for p in Path('/workspace/outputs').rglob('comment_origins/*.json'):
            z.write(p,p.relative_to('/workspace').as_posix())
    return base64.b64encode(stream.getvalue()).decode("ascii")

def import_workspace(encoded):
    raw=base64.b64decode(encoded)
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        if sum(i.file_size for i in z.infolist())>150_000_000:raise ValueError("项目备份过大。")
        if 'workspace_state.json' not in z.namelist():raise ValueError("这不是有效的项目备份。")
        state=json.loads(z.read('workspace_state.json'))
        if not isinstance(state.get('projects'),list):raise ValueError("项目索引格式无效。")
        for n in z.namelist():
            dest=(Path('/workspace')/n).resolve()
            if not dest.is_relative_to(Path('/workspace')) or 'private' in Path(n).parts:raise ValueError("备份包含无效路径。")
        # Merge projects and their files. Preserve existing projects with the same ID.
        existing=json.loads(app.STATE_FILE.read_text(encoding='utf8')) if app.STATE_FILE.exists() else dict(projects=[])
        seen={p['id'] for p in existing['projects']}
        incoming=[p for p in state['projects'] if p['id'] not in seen]
        incoming_ids={p['id'] for p in incoming}
        for n in z.namelist():
            parts=Path(n).parts
            if len(parts)>=3 and parts[:2]==('outputs','projects') and parts[2] in incoming_ids:
                dest=Path('/workspace')/n
                if not n.endswith('/'):dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(z.read(n))
        existing['projects'].extend(incoming)
        app.write_json(app.STATE_FILE,existing)
    app.initialise()
    return len(incoming)
