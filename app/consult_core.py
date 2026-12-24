"""Document extraction and restricted, independently recomputed arithmetic."""

import ast
import csv
import json
import re
import operator
import zipfile
from decimal import Decimal, InvalidOperation
from fractions import Fraction
from io import BytesIO, StringIO
from pathlib import Path
from xml.etree import ElementTree as ET

NUMBER = re.compile(r'(?<![A-Za-z0-9])([-+]?\d+(?:,\d{3})*(?:\.\d+)?)\s*(亿元|万元|万单|万辆|千元|元|单|件|辆|人|家|年|月|日|小时|天|%|％|万|亿)?')

ALIASES={'one_time_cost_yuan':'一次性投入','contribution_per_unit_yuan':'每辆贡献','expected_incremental_units':'预计增量销量','downside_incremental_units':'下行增量销量','active_incremental_units':'当前增量销量'}

def require(ok,msg):
    if not ok: raise ValueError(msg)

def decode(name,raw):
    ext=Path(name).suffix.lower()
    try:
        if ext=='.pdf':
            from pypdf import PdfReader
            return '\n'.join(page.extract_text() or '' for page in PdfReader(BytesIO(raw)).pages)
        if ext in ('.xlsx','.docx','.pptx'):
            with zipfile.ZipFile(BytesIO(raw)) as z:
                require(sum(i.file_size for i in z.infolist())<60_000_000,'文档解压后过大')
                lines=[]
                if ext=='.xlsx':
                    ss=[]
                    if 'xl/sharedStrings.xml' in z.namelist():
                        ss=[''.join(s.itertext()) for s in ET.fromstring(z.read('xl/sharedStrings.xml'))]
                    for n in sorted(z.namelist()):
                        if re.fullmatch(r'xl/worksheets/sheet\d+\.xml',n):
                            lines.append(Path(n).stem)
                            for row in ET.fromstring(z.read(n)).iterfind('.//{*}row'):
                                cells=[]
                                for c in row.findall('{*}c'):
                                    v=c.findtext('{*}v') or ''
                                    if c.get('t')=='s': v=ss[int(v)]
                                    if c.get('t')=='inlineStr': v=''.join(c.itertext())
                                    if c.find('{*}f') is not None and not v: v='[未计算的公式]'
                                    cells.append(v)
                                lines.append('，'.join(cells))
                else:
                    for n in sorted(z.namelist(),key=lambda s: int(re.search(r'(\d+)\.xml$',s)[1]) if re.search(r'(\d+)\.xml$',s) else 0):
                        if n=='word/document.xml' or re.fullmatch(r'ppt/slides/slide\d+\.xml',n):
                            for p in ET.fromstring(z.read(n)).iterfind('.//{*}p'):
                                lines.append(''.join(t.text or '' for t in p.iterfind('.//{*}t')))
                return '\n'.join(lines)
        try: text=raw.decode('utf-8-sig')
        except UnicodeError: text=raw.decode('gb18030')
        if '\x00' in text or ext in ('.png','.jpg','.jpeg','.webp','.xls','.doc','.ppt'):return ''
        if ext in ('.html','.htm'): text=re.sub('<[^>]+>',' ',text)
        if ext=='.json':text=json.dumps(json.loads(text),ensure_ascii=False,indent=2)
        if ext in ('.csv','.tsv'):
            rows=list(csv.reader(StringIO(text),delimiter='\t' if ext=='.tsv' else ','))
            if rows and len(rows[0])>=2 and all(not NUMBER.search(v) for v in rows[0]):
                if len(rows[0])==3 and '单位' in rows[0][-1]:
                    return '\n'.join(row[0]+' '+row[1]+row[2] if len(row)==3 else '，'.join(row) for row in rows[1:])
                return '\n'.join('，'.join((rows[0][j] if j<len(rows[0]) else '')+' '+v for j,v in enumerate(row)) for row in rows[1:])
            text='\n'.join('，'.join(row) for row in rows)
        return text
    except Exception: return ''

def decimal(v):
    try:
        x=Decimal(str(v).replace(',','').strip())
        require(x.is_finite() and abs(x)<=10**18 and x.as_tuple().exponent>=-12,'请检查数字范围和小数位数')
        return x
    except InvalidOperation: raise ValueError('请填写有效数字') from None

def fmt(n):
    s=format(n,',.6f').rstrip('0').rstrip('.')
    return s if n==0 or s not in ('-0','0') else format(n,'.3E')

def inventory(docs):
    facts=[]
    for d in docs:
        for line_no,line in enumerate(d['text'].splitlines(),1):
            last=0
            for match in NUMBER.finditer(line):
                label=re.split(r'[。！？；，,、]',line[last:match.start()])[-1].strip(' "\t:：=~约为是￥<>#*')
                label=label[-24:] or '数值'+str(len(facts)+1)
                unit=match[2] or ''
                if label in ALIASES:
                    unit='元' if 'yuan' in label else '辆'
                    label=ALIASES[label]
                n=match[1].replace(',','')
                if unit.startswith(('万','亿','千')):
                    n=format(Decimal(n)*{'万':10000,'亿':10**8,'千':1000}[unit[0]],'f')
                    unit=unit[1:]
                last=match.end()
                facts.append(dict(name=label,unit=unit,value=n,source=d['name'],line=line_no,
                                  quote=line[max(0,match.start()-36):match.end()+36],use=True,why=''))
                require(len(facts)<=2000,'数字超过 2000 项，请拆分资料后导入。')
    for i,f in enumerate(facts):
        f['id']=f'x{i+1}'
        f['conflict']=any(g['name']==f['name'] and (g['value'],g['unit'])!=(f['value'],f['unit']) for g in facts)
    return facts

OPS={ast.Add:operator.add,ast.Sub:operator.sub,ast.Mult:operator.mul,ast.Div:operator.truediv}

def calculate(facts,code):
    vals={f['id']:decimal(f['value']) for f in facts if f['use']}
    outputs=[]
    for line in code.strip().splitlines():
        if not line.strip():continue
        m=re.fullmatch(r'([\w\u4e00-\u9fff]{1,24})\s*(?:\[([^\[\]]{0,10})\])?\s*=\s*(.{1,160})',line.strip())
        require(m,'每行请写成 净收益[元] = x1 * x2 - x3')
        name,unit,expr=m.groups()
        require(name.isidentifier() and name not in vals and name!='ceil','结果名称重复或无效')
        try: tree=ast.parse(expr,mode='eval').body
        except SyntaxError: raise ValueError('请检查表达式的括号和运算符') from None
        refs=[]
        def walk(t,T):
            if isinstance(t,ast.Name):
                require(t.id in vals,'找不到输入 '+t.id+'，请检查是否已排除')
                if t.id not in refs: refs.append(t.id)
                return T(vals[t.id])
            if isinstance(t,ast.Constant) and type(t.value) in (int,float):
                v=decimal(ast.get_source_segment(expr,t))
                require(v in (0,1,100,10000),'业务数字请先加入数据清单并确认')
                return T(v)
            if isinstance(t,ast.UnaryOp) and isinstance(t.op,ast.USub):return -walk(t.operand,T)
            if isinstance(t,ast.BinOp) and type(t.op) in OPS:
                x,y=walk(t.left,T),walk(t.right,T)
                require(not (isinstance(t.op,ast.Div) and not y),'除数不能为零')
                return OPS[type(t.op)](x,y)
            if isinstance(t,ast.Call) and isinstance(t.func,ast.Name) and t.func.id=='ceil' and len(t.args)==1 and not t.keywords:
                import math
                return T(math.ceil(walk(t.args[0],T)))
            raise ValueError('仅支持已确认变量、四则运算、括号与 ceil 向上取整')
        n=walk(tree,Decimal)
        check=walk(tree,Fraction)
        require(abs(n)<=10**18 and refs and abs(n-Decimal(check.numerator)/Decimal(check.denominator))<Decimal('1e-8'),'两种精度计算不一致、数值过大或未引用输入')
        vals[name]=n
        outputs.append(dict(name=name,unit=unit or '',expr=expr,refs=refs,value=str(n),display=fmt(n)+(unit or '')))
        require(len(outputs)<=20,'最多支持 20 条公式')
    return outputs

def schema(**fields):
    return dict(type='object',properties={k:{'type':v} for k,v in fields.items()},required=list(fields),additionalProperties=False)
