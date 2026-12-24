"""Rebuild the GitHub Pages site using the original Python platform and local browser adapter."""
from pathlib import Path
import shutil,zipfile,json,urllib.request,hashlib,tarfile,io,base64

HERE=Path(__file__).resolve().parent
ROOT=HERE.parent
import os
APP=Path(os.environ.get('FIELDNOTE_WEB_APP',str(ROOT/'app')))
OUT=ROOT/'docs'
CACHE=HERE/'.build-cache'
OUT.mkdir(exist_ok=True)
CACHE.mkdir(exist_ok=True)
for f in (APP/'static').iterdir():
    if f.is_file() and f.name not in ('index.html','test_stress.js'):shutil.copy2(f,OUT/f.name)
js=OUT/'app.js'
txt=js.read_text(encoding='utf8')
txt=txt.replace('使用系统 API · 展开可设置自有 API','设置项目 API · 全项目成员共用')
txt=txt.replace('选填，留空沿用系统复核模型','必填，使用不同的模型独立复核')
js.write_text(txt,encoding='utf8')
vendor=OUT/'runtime'
vendor.mkdir(exist_ok=True)
names=['pyodide.js','pyodide.asm.js','pyodide.asm.wasm','python_stdlib.zip','pyodide-lock.json']
if not all((vendor/n).exists() for n in names):
    meta=json.load(urllib.request.urlopen('https://registry.npmjs.org/pyodide/0.27.7',timeout=30))
    data=urllib.request.urlopen(meta['dist']['tarball'],timeout=120).read()
    expected=meta['dist']['integrity'].removeprefix('sha512-')
    assert base64.b64encode(hashlib.sha512(data).digest()).decode()==expected
    with tarfile.open(fileobj=io.BytesIO(data),mode='r:gz') as archive:
        for m in archive.getmembers():
            if m.isfile() and m.name.split('/')[-1] in names:
                (vendor/m.name.split('/')[-1]).write_bytes(archive.extractfile(m).read())
# Compressed chunks allow parallel, cached downloads on slower GitHub connections.
import gzip
chunk_dir=vendor/'chunks'
chunk_dir.mkdir(exist_ok=True)
assets={}
for name in ['pyodide.asm.js','pyodide.asm.wasm','python_stdlib.zip']:
    packed=gzip.compress((vendor/name).read_bytes(),compresslevel=9,mtime=0)
    chunks=[]
    for start in range(0,len(packed),96000):
        file=name+'.'+str(start//96000)+'.bin'
        (chunk_dir/file).write_bytes(packed[start:start+96000])
        chunks.append('runtime/chunks/'+file)
    assets[name]=dict(chunks=chunks,size=len(packed))
(OUT/'runtime-assets.json').write_text(json.dumps(assets),encoding='utf8')
with zipfile.ZipFile(OUT/'workspace.zip','w',zipfile.ZIP_DEFLATED) as z:
    for p in APP.rglob('*'):
        rel=p.relative_to(APP)
        if p.is_file() and (len(rel.parts)==1 and p.suffix=='.py' and not p.name.startswith('test_') or rel.parts[0] in ('examples','inputs','templates')):
            z.write(p,'fieldnote/'+rel.as_posix())
    meta=CACHE/'pypdf.json'
    if not meta.exists():meta.write_bytes(urllib.request.urlopen('https://pypi.org/pypi/pypdf/5.9.0/json',timeout=30).read())
    wheel=CACHE/'pypdf.whl'
    record=next(f for f in json.loads(meta.read_text())['urls'] if f['filename'].endswith('.whl'))
    if not wheel.exists():wheel.write_bytes(urllib.request.urlopen(record['url'],timeout=90).read())
    assert hashlib.sha256(wheel.read_bytes()).hexdigest()==record['digests']['sha256']
    with zipfile.ZipFile(wheel) as pdf:
        for n in pdf.namelist():
            if n.startswith('pypdf/') or '.dist-info/licenses/' in n:z.writestr('fieldnote/'+n,pdf.read(n))
for f in ['index.html','browser.js','browser-worker.js','browser_adapter.py','browser.css','status.json','HOSTING.md','bootstrap.json']:
    shutil.copy2(HERE/f,OUT/f)
# Small compressed startup files let the normal interface appear before Python loads.
(OUT/'app.bundle.bin').write_bytes(gzip.compress((OUT/'app.js').read_bytes(),compresslevel=9,mtime=0))
data=json.loads((HERE/'bootstrap.json').read_text(encoding='utf8'))
import base64
startup={k:v for k,v in data.items() if k!='report'}
startup['report']={role:base64.b64encode(gzip.compress(json.dumps(report,ensure_ascii=False,separators=(',',':')).encode('utf8'),compresslevel=9,mtime=0)).decode() for role,report in data['report'].items()}
(OUT/'bootstrap.json').write_text(json.dumps(startup,ensure_ascii=False,separators=(',',':')),encoding='utf8')
for role,report in data['report'].items():
    (OUT/('bootstrap-'+role+'.bin')).write_bytes(gzip.compress(json.dumps(report,ensure_ascii=False,separators=(',',':')).encode('utf8'),compresslevel=9,mtime=0))
version=hashlib.sha256((OUT/'app.bundle.bin').read_bytes()+(OUT/'browser.js').read_bytes()+(OUT/'browser-worker.js').read_bytes()+(OUT/'workspace.zip').read_bytes()).hexdigest()[:12]
index=OUT/'index.html'
html=index.read_text(encoding='utf8').replace('src="browser.js"','src="browser.js?v='+version+'"')
for css in ['styles.css','clarity.css','desk.css','brain.css','tour.css','browser.css']:
    html=html.replace('href="'+css+'"','href="'+css+'?v='+version+'"')
index.write_text(html,encoding='utf8')
connector=HERE/'local-api-bridge'
if connector.exists():
    with zipfile.ZipFile(OUT/'local-api-bridge.zip','w',zipfile.ZIP_DEFLATED) as z:
        for p in connector.iterdir():
            if p.is_file() and p.suffix in ('.py','.cmd','.md'):z.write(p,p.name)
(OUT/'.nojekyll').write_text('')
print('Built',OUT)
