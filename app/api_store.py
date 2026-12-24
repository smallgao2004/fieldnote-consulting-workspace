"""Persist project model credentials separately from reports and project snapshots."""
import base64
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path

def protect(data, decrypt=False):
    class Blob(ctypes.Structure):
        _fields_=[("size",wintypes.DWORD),("data",ctypes.POINTER(ctypes.c_ubyte))]
    buf=ctypes.create_string_buffer(data)
    source=Blob(len(data),ctypes.cast(buf,ctypes.POINTER(ctypes.c_ubyte)))
    target=Blob()
    crypt=ctypes.windll.crypt32
    ok=(crypt.CryptUnprotectData(ctypes.byref(source),None,None,None,None,1,ctypes.byref(target)) if decrypt else
        crypt.CryptProtectData(ctypes.byref(source),"FIELDNOTE project API",None,None,None,1,ctypes.byref(target)))
    if not ok:raise OSError("项目 API 凭据无法保存或读取。")
    try:return ctypes.string_at(target.data,target.size)
    finally:ctypes.windll.kernel32.LocalFree(target.data)

class Store:
    def __init__(self,path):self.path=Path(path)
    def load(self):
        if not self.path.exists():return {}
        data=self.path.read_bytes()
        if data.startswith(b"DPAPI\n"):data=protect(base64.b64decode(data[6:]),True)
        elif data.startswith(b"LOCAL\n"):data=data[6:]
        else:raise ValueError("项目 API 配置文件格式无效。")
        return json.loads(data.decode("utf8"))
    def save(self,items):
        data=json.dumps(items,ensure_ascii=False).encode("utf8")
        data=b"DPAPI\n"+base64.b64encode(protect(data)) if os.name=="nt" else b"LOCAL\n"+data
        self.path.parent.mkdir(parents=True,exist_ok=True)
        tmp=self.path.with_suffix(".tmp")
        tmp.write_bytes(data)
        if os.name!="nt":tmp.chmod(0o600)
        os.replace(tmp,self.path)
