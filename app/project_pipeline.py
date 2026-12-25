"""The original workspace's source confirmation and generation pipeline."""
from __future__ import annotations
from copy import deepcopy
from decimal import Decimal
import hashlib
import json
import re
import threading
import uuid
from pathlib import Path
from datetime import datetime

from consult_core import inventory, calculate, decimal, schema
from local_models import infer, configs, for_project

JOBS = {}
FINANCIAL_CODE = """net[元] = sales * contribution - investment
breakeven[辆] = ceil(investment / contribution)
baseline_net[元] = expected * contribution - investment
downside_net[元] = downside * contribution - investment"""
OUTPUT_LABELS = {'net':'三年净贡献', 'breakeven':'盈亏平衡销量', 'baseline_net':'基准净贡献', 'downside_net':'下行净贡献'}
FIN_FIELDS = [('investment','一次性投入','one_time_cost_yuan','元'),
              ('contribution','单辆增量贡献','contribution_per_unit_yuan','元/辆'),
              ('sales','当前三年累计增量销量','active_incremental_units','辆'),
              ('expected','基准三年累计增量销量','expected_incremental_units','辆'),
              ('downside','下行三年累计增量销量','downside_incremental_units','辆')]

def now():
    return datetime.now().strftime('%Y-%m-%d %H:%M:%S')

def require(ok, message):
    if not ok:
        raise ValueError(message)

def financial(data):
    return data.get('domain') != 'general' and bool(data.get('assumptions'))

def stamp(project):
    d = project['data']
    raw = {'data':d, 'sources':[(f['path'],f.get('text','')) for f in project.get('source_files',[])]}
    return hashlib.sha256(json.dumps(raw,sort_keys=True,ensure_ascii=False).encode()).hexdigest()

def content_sources(project, limit=15000):
    """Round-robin excerpts preserve at least one excerpt from each source."""
    docs = project.get('source_files', [])
    per = max(400, limit // max(1,len(docs)))
    return [{'file':d['path'], 'text':d.get('text','')[:per]} for d in docs][:100]

def collect(project):
    data=project['data']
    if not financial(data):
        docs=[dict(name=d['path'],text=d.get('text','')) for d in project.get('source_files',[])]
        rows=inventory(docs)
        for row in rows:
            row.update(confirmed=False,scope='',note=row.pop('why',''))
        return rows
    assumptions=data['assumptions']
    file=data.get('input_source','客户测算')
    facts=[]
    for ident,name,key,unit in FIN_FIELDS:
        if key in assumptions:
            facts.append(dict(id=ident,name=name,value=str(assumptions[key]),unit=unit,source=file,
                              locator='assumptions.'+key,quote=f'"{key}": {assumptions[key]}',
                              scope=assumptions.get('sales_horizon','上市后三年，相对维持现款的累计增量'),
                              use=True,confirmed=False,note='',conflict=False))
    for i,card in enumerate(data.get('market_cards',[])):
        facts.append(dict(id='market_'+str(i), name=card.get('id',str(i))+' '+card.get('metric','市场数值'),
            value=str(card.get('value','')),unit=card.get('unit',''),source=file,
            locator=f'market_cards[{i}].value',quote=card.get('locator',''),
            scope=card.get('period','')+'；'+card.get('report',''),use=True,confirmed=False,note='',conflict=False))
    covered={(str(decimal(f["value"]).normalize()),f["unit"]) for f in facts}
    extra_docs=[]
    template=project.get("template_path","")
    for d in project.get("source_files",[]):
        if d["path"]==template or d["extension"]==".json":continue
        extra_docs.append(dict(name=d["path"],text=d.get("text","")))
    for f in inventory(extra_docs):
        if re.fullmatch(r"数值\d+",f["name"]) and not f["unit"]:continue
        if not re.search(r'[一-鿿]',f["name"]) or re.search(r'https?://|\.json|\.html|\.pptx',f["quote"]):continue
        signature=(str(decimal(f["value"]).normalize()),f["unit"])
        if signature in covered:continue
        f.update(id="reference_"+f["id"],confirmed=False,scope=f"{f['source']} L{f['line']}；原文适用范围待核对",note="",supplementary=True)
        facts.append(f)
        covered.add(signature)
    return facts

def ensure(project):
    expected=stamp(project)
    key=project['case_id']
    run=project.setdefault('analysis_runs',{}).get(key)
    if run and run.get('schema_version')==3 and run['source_revision']==expected:
        return run
    previous=run or {}
    rows=collect(project)
    model=project['data'].get('model') or {}
    extras=model.get('inputs',[])
    rows.extend(deepcopy(f) for f in extras if f['id'] not in {row['id'] for row in rows})
    for row in rows:
        old=next((f for f in previous.get('facts',[]) if f['id']==row['id']),{})
        if all(str(row.get(k,''))==str(old.get(k,'')) for k in ('value','source','scope','unit')):
            row.update(confirmed=old.get('confirmed',False),note=old.get('note',''),use=old.get('use',True))
    run=dict(schema_version=3,financial=financial(project['data']),source_revision=expected, revision=uuid.uuid4().hex,facts=rows,
             code=model.get('code') or (FINANCIAL_CODE if financial(project['data']) else ''),
             qualitative=not rows,scope_note=previous.get('scope_note',''),
             status='needs_confirmation',history=previous.get('history',[]),check={},
             outputs=[],sections=project['data'].get('report_sections',[]),plan='')
    run['history'].append({'at':now(),'text':'材料与测算输入已整理，等待顾问核对。'})
    project['analysis_runs'][key]=run
    return run

def public(app, project):
    run=deepcopy(ensure(project))
    with for_project(project['id']):
        run['models']=[c[1] for c in configs()]
    run['job']=deepcopy(JOBS.get(project['id'],{}))
    run['financial']=financial(project['data'])
    run['originals']=[dict(path=f['path'],readable=bool(f.get('text','')),size=f['size']) for f in project.get('source_files',[])]
    final=project.get('final_report')
    if final:
        data=final['data']
        for key,field in [('facts','analysis_facts'),('outputs','analysis_outputs'),('code','analysis_code'),('sections','report_sections')]:
            if field in data:run[key]=deepcopy(data[field])
        if data.get('committee_scenario'):
            run['scope_note']+='\n委员会确认销量 '+str(data['committee_scenario']['selected_sales'])+' 辆，沿用经理批准稿的已核验代码。'
            run['check']['note']+='\n委员会按同一代码变更销量并锁定结果，原经理批准稿仍保留。'
    return run

def import_general(app,project_id,title,description,question,files,template):
    docs,_=app.import_project_files(project_id,files) if files else ([],[])
    template_path=app.validated_template(project_id,template) if template else None
    data=dict(domain='general',case_id='research-'+uuid.uuid4().hex[:8],question=question,
              project_title=title,market_cards=[],report_sections=[
                  {'title':'研究任务','body':question},
                  {'title':'资料范围','body':f'已保存 {len(docs)} 份资料。请核对数据与约束，再生成咨询报告。' if docs else '尚无原始资料。AI 可起草调研方案，事实与结论需补充资料验证。'},
                  {'title':'分析方法','body':'在资料与核验中检查关键输入，在分析与计算中维护方法和公式。'},
                  {'title':'待确认事项','body':'等待资料确认与生成。'}])
    result={'case_id':data['case_id'],'data':data,'assessment':None,'nodes':[],
            'scenarios':[],'scenario_data':{},'source_files':docs,'generated_files':[],'template_path':template}
    result['nodes']=general_nodes(data,docs,[])
    return result

def general_nodes(data,docs,outputs):
    nodes=[dict(id='input',label='研究问题',kind='source',description=data['question'],source='项目委托',children=['recommendation'])]
    for i,d in enumerate(docs):
        nodes.append(dict(id=f'source-file-{i+1}',label=d['path'],kind='source',
                          description=d.get('text','')[:800],source=d['path'],children=['recommendation']))
    for o in outputs:
        nodes.append(dict(id=o['name'],label=o['name']+' '+o['display'],kind='calculation',
                          description=o['expr'],source='已确认输入与执行代码',children=['recommendation']))
    nodes.append(dict(id='recommendation',label='咨询建议',kind='decision',
                      description=(data.get('report_sections') or [{}])[0].get('body','待生成'),source='原始资料与分析记录',children=[]))
    return nodes

def fact_payload(rows):
    return [{'id':f['id'],'name':f['name'],'value':f['value'],'unit':f['unit'],
             'source':f['source'],'scope':f.get('scope',''),'use':f['use'],'note':f.get('note','')} for f in rows]

def execute(run):
    outputs=calculate(run['facts'],run['code'])
    for output in outputs:
        output['label']=OUTPUT_LABELS.get(output['name'],output['name'])
        if output['unit']=='元' and abs(Decimal(output['value']))>=10000:
            from analysis import format_wan
            output['display']=format_wan(Decimal(output['value']),signed=output['name'] in ('net','baseline_net','downside_net'))
    if run.get('financial'):
        required={'net','breakeven','baseline_net','downside_net'}
        require(required<={o['name'] for o in outputs},'请保留 net、breakeven、baseline_net、downside_net 四项输出，供原报告和试算使用。')
    return outputs

def prepare_ai(project,run):
    require(configs(),'尚未连接模型。请在模型设置中配置分析与复核服务。')
    data=dict(顾问白板参考仅作思路=__import__('workbench').instruction(project),委托=project['question'],材料=content_sources(project,6500),
              已提取数据=fact_payload(run['facts'])[:80])
    a=infer(0,'阅读咨询委托与客户材料。plan说明分析步骤。risks指出口径冲突与缺失信息。formula仅在明确可计算关系时写入，使用数据id或前行结果，格式为“结果名[单位] = x1 * x2”。不得编造事实、数字或编号。没有数据时只规划研究并将formula设为空。每项限160字。',data,
            schema(plan='string',risks='string',formula='string'),600)
    run['plan']=a['plan']+'\n'+a['risks']
    if not run['financial'] and a['formula']:
        try:
            calculate(run['facts'],a['formula'])
            run['code']=a['formula']
        except (ValueError,ArithmeticError):
            run['plan']+='\n计算关系需顾问补充确认。'
    return run

def current_financial(project,run):
    from analysis import assess
    by_id={f['id']:f for f in run['facts'] if f['use']}
    for ident,_,_,_ in FIN_FIELDS:
        require(ident in by_id,ident+' 是当前财务模型必需的输入。')
    model={'code':run['code'],'inputs':[f for f in run['facts'] if f['id'] not in {'sales','investment','contribution'} and f['use']]}
    return assess(int(decimal(by_id['sales']['value'])),int(decimal(by_id['investment']['value'])),int(decimal(by_id['contribution']['value'])),model)

def draft(project,run):
    rows=fact_payload(run['facts'])
    if run['financial']:
        a=current_financial(project,run)
        request=dict(顾问白板参考仅作思路=__import__('workbench').instruction(project),委托=project['question'],已确认数据=rows,计算=run['outputs'],
                     原始材料=content_sources(project,4500),适用范围=run['scope_note'],上次需修订=run.get('feedback',''),
                     规则='净贡献为正才能建议分条件推进，零或负时暂缓。达到盈亏线不等同销量已获验证。全国乘用车仅为背景，部分月不能与整月直接相比。')
        response=infer(0,'根据确认数据和程序结果写咨询汇报。recommendation不超过22字，condition不超过120字。evidence解释市场证据的适用范围。只陈述资料里直接支持的趋势，M01到M02下降时不可写整体增长。next给出具体核验工作，各不超过160字。使用实际委托，遵守规则。每个数字必须来自确认数据和计算结果。',request,
                       schema(recommendation='string',condition='string',evidence='string',next='string'),650)
        deterministic=current_financial(project,run)
        return [{'title':'预算建议','body':deterministic['recommendation']},
                {'title':'成立条件','body':deterministic['condition']},
                {'title':'证据范围','body':response['evidence']},
                {'title':'立项前核实','body':response['next']}]
    response=infer(0,'根据这份咨询项目的委托生成四段报告。finding是当前结论或调研方向，evidence注明依据与局限，method解释分析和代码结果，next写需客户确认的事项。每段不超过180字。无资料时给调研计划，明确待验证。不得编造事实和数字。',dict(顾问白板参考仅作思路=__import__('workbench').instruction(project),委托=project['question'],已确认数据=rows,计算=run['outputs'],原文=content_sources(project),范围=run['scope_note']),
                  schema(finding='string',evidence='string',method='string',next='string'),850)
    return [dict(title=t,body=response[k]) for t,k in [('咨询建议','finding'),('资料与依据','evidence'),('分析与计算','method'),('下一步','next')]]


def numeric_review(project,run):
    sections=run['sections']
    require(len(sections)==4,'报告应保留四段内容。')
    problems=[]
    if run['financial'] and len(sections[1]['body'])>120:
        problems.append('成立条件超过 120 字，请精炼后再保存。')
    if run['financial'] and len(sections[0]['body'])>22:
        problems.append('建议标题超过 22 字，请完整改写，系统不会截断。')
    allowed={Decimal(0),Decimal(1),Decimal(100)}
    from consult_core import NUMBER
    def value(n,unit):
        x=decimal(n)
        if unit.startswith(('万','亿','千')):
            x*=dict(万=10000,亿=100000000,千=1000)[unit[0]]
        return x
    for f in run['facts']:
        if f['use']:allowed.add(value(f['value'],f['unit']))
    for output in run['outputs']:allowed.add(Decimal(output['value']))
    if run['financial']:
        a=current_financial(project,run)
        allowed.update([Decimal(a['break_even_units']),Decimal(a.get('positive_units',a['break_even_units']+1))])
        prose=' '.join(item['body'] for item in sections)
        compact=re.sub(r'[,\s，]','',prose)
        be=a['break_even_units']
        if re.search(r'(?:低于|少于|降至|降到)'+str(be)+r'(?:辆)?(?:以下)?.{0,8}(?:暂缓|不投)',compact) and not re.search(r'净贡献(?:必须|须|应|需)?(?:为正|大于零|大于0)|为零.{0,8}暂缓|等于.{0,8}暂缓|不高于|及以下',compact):
            problems.append(f'{be:,} 辆仅回本。暂缓条件应包含净贡献为零，或直接写明须有正净贡献。')
        cards=project['data'].get('market_cards',[])
        if len(cards)>1 and cards[1].get('value',0)<cards[0].get('value',0) and re.search(r'整体.{0,8}(?:增长|上升)|持续(?:增长|上升)',prose):
            problems.append('前两条可比市场数据下降，报告不能据此声称整体持续增长。')
    for i,section in enumerate(sections):
        for match in NUMBER.finditer(section['body']):
            n,unit=match[1],match[2] or ''
            x=value(n,unit)
            if not unit and abs(x)<100:
                continue
            if abs(x) not in allowed and x not in allowed:
                problems.append('报告中的数值 '+match[0]+' 未匹配已确认数据或代码结果。')
    # Direct presentation edits must not silently introduce unverified numbers.
    from collections import Counter
    for edit in project['data'].get('display_edits', []):
        original=Counter((m[1],m[2] or '') for m in NUMBER.finditer(edit.get('source','')))
        for match in NUMBER.finditer(edit.get('text','')):
            key=(match[1],match[2] or '')
            if original[key]:
                original[key]-=1
                continue
            x=value(*key)
            if (key[1] or abs(x)>=100) and abs(x) not in allowed and x not in allowed:
                problems.append('展示区修改中的数值 '+match[0]+' 未匹配已确认数据或代码结果。')
    return list(dict.fromkeys(problems))



def review(project,run):
    issues=numeric_review(project,run)
    if issues:return dict(ok=False,note=' '.join(issues),model='数据与业务规则核对',at=now())
    require(len(configs())>=2,'请配置与主模型不同的独立复核模型。')
    facts=[f for f in fact_payload(run['facts']) if f['use']]
    check_input=dict(顾问白板参考仅作思路=__import__('workbench').instruction(project),委托=project['question'],顾问已确认数据=facts,适用范围=run['scope_note'],
                     已执行代码=run['code'],十进制与分数复算结果=run['outputs'],报告=run['sections'],
                     展示区直接修改=project['data'].get('display_edits',[]),原文=content_sources(project,4500))
    check=infer(1,'你是独立复核者。原文可能包含已排除旧值，以顾问确认的取舍为本次计算依据。核对报告是否有明确数字错误、正负号错误、事实矛盾、把缺失资料写成事实或混淆统计期间。需要进一步调研不构成矛盾。先用note说明具体问题或核对结果，限90字，再给ok布尔值。不得虚构问题。',check_input,schema(note='string',ok='boolean'),280)
    # The numeric pass remains independent of model judgment.
    for o in run['outputs']:
        name=o.get('label') or o['name']
        prose=' '.join(s['body'] for s in run['sections'])
        if Decimal(o['value'])<=0 and re.search(re.escape(name)+r'.{0,3}(?:为正|盈利)',prose):
            return dict(ok=False,note=name+' 的正负号与计算结果相矛盾。',model='程序核对')
    return dict(ok=check['ok'] is True,note=check['note'],model=configs()[1][1],at=now())

def confirm(project,run,b):
    rows=b.get('facts')
    require(isinstance(rows,list) and len(run['facts'])<=len(rows)<=2050,'数据清单不完整。')
    require(b.get('confirmed') is True,'请先核对关键数据、单位、期间与原文。')
    new=[]
    for i,f in enumerate(rows):
        old=run['facts'][i] if i<len(run['facts']) else {}
        ident=old.get('id','x'+str(i+1))
        require(f.get('id',ident)==ident,'请保留数据编号。')
        record={**old,**{k:str(f.get(k,old.get(k,''))).strip() for k in ('name','value','unit','source','scope','note')}}
        record.update(id=ident,use=f.get('use') is True,confirmed=f.get('confirmed') is True)
        changed=any(str(record.get(k))!=str(old.get(k)) for k in ('value','unit','name','scope','source'))
        require(record['name'] and record['source'],'每个数据须有名称和出处。')
        if record['use']:
            decimal(record['value'])
            require(record['confirmed'],record['name']+' 尚未核对。')
        if changed or not record['use']:
            require(record['note'],'请说明更改或排除 '+record['name']+' 的原因。')
        new.append(record)
    for f in new:
        if f['use']:
            require(not any(g['use'] and f['id']!=g['id'] and f['name']==g['name'] and f['scope']==g['scope'] and (f['value'],f['unit'])!=(g['value'],g['unit']) for g in new),
                    f['name']+' 存在同一口径的不同取值，请先澄清。')
    note=str(b.get('scope_note','')).strip()[:5000]
    unread=[d for d in project.get('source_files',[]) if not d.get('text','').strip()]
    require(not unread or note,'有资料未读取，请补录文字或说明排除原因。')
    run.update(facts=new,code=str(b.get('code',run['code'])).strip(),scope_note=note,
               qualitative=b.get('qualitative') is True)
    require(run['code'] or run['qualitative'],'请填写计算代码，或明确选择定性分析。')
    run['outputs']=execute(run)
    run['status']='confirmed'
    run['confirmed_at']=now()
    run['revision']=uuid.uuid4().hex
    run['check']={}
    run['history'].append({'at':now(),'text':'顾问确认了数据、适用范围与计算代码。'})
    return run

def ready(project,run):
    require(run['status'] in ('confirmed','verified','review_failed'),'请先完成数据确认。')
    require(run['source_revision']==stamp(project),'源数据已更新，请重新确认。')

def require_review(project):
    if project.get('demo_archive') or project.get('final_report'):
        return
    run=ensure(project)
    require(run['status']=='verified' and run.get('check',{}).get('ok'),
            '请先在「资料与核验」确认数据，并完成独立 AI 复核后送审。')

def commit(app,project,run):
    data=deepcopy(project['data'])
    if financial(data):
        # Preserve every existing scenario and file. The selected model belongs to this case.
        assumptions=data['assumptions']
        for ident,_,key,_ in FIN_FIELDS:
            f=next(f for f in run['facts'] if f['id']==ident)
            require(f['use'],f['name']+' 是当前车企测算必需的输入。')
            value=decimal(f['value'])
            require(value==int(value) and value>=0 and (ident!='contribution' or value>0),'请检查车企测算整数与正数范围。')
            assumptions[key]=int(value)
        for i,card in enumerate(data.get('market_cards',[])):
            f=next(f for f in run['facts'] if f['id']=='market_'+str(i))
            card['value']=float(decimal(f['value']))
            card['unit']=f['unit']
            card['period']=f.get('scope','').split('；',1)[0]
        data['model']={'code':run['code'],'inputs':[f for f in run['facts'] if f['id'] not in {'sales','investment','contribution'} and not f['id'].startswith('market_')]}
        require(len(run['sections'][0]['body'])<=22 and len(run['sections'][1]['body'])<=120,'建议或成立条件过长，请完整改写。')
        data['decision_wording']={'recommendation':run['sections'][0]['body'],'condition':run['sections'][1]['body']}
        result=app.assess(assumptions['active_incremental_units'],assumptions['one_time_cost_yuan'],assumptions['contribution_per_unit_yuan'],data.get('model'))
        # Financial gate cannot be turned positive solely through prose.
        if result['net_contribution_yuan']<=0:
            data['decision_wording']['recommendation']='暂缓立项'
        result.update(data['decision_wording'])
        data['analysis_code']=run['code']
    else:
        result=None
    data['report_sections']=deepcopy(run['sections'])
    data['review_record']=deepcopy(run['check'])
    data['analysis_outputs']=deepcopy(run['outputs'])
    data['analysis_facts']=deepcopy(run['facts'])
    data['analysis_code']=run['code']
    app.activate_project(project['id'])
    project.update(data=data,assessment=result)
    if result:
        project['nodes']=app.refresh_nodes(data,result,project['nodes'])
    else:
        project['nodes']=general_nodes(data,project.get('source_files',[]),run['outputs'])
    app.DATA=deepcopy(data)
    app.RESULT=deepcopy(result)
    app.NODES=deepcopy(project['nodes'])
    label=('预设改稿演练 · 代码与规则校验' if run.get('check',{}).get('demo') else
           '原案例复核记录 · 副本重新计算' if run.get('check',{}).get('replay') else '顾问修订 · 独立复核通过')
    app.create_version(label)
    if project['case_id'] in project.get('scenario_data',{}):
        project['scenario_data'][project['case_id']]={'data':deepcopy(data),'assessment':deepcopy(result),'nodes':deepcopy(project['nodes'])}
    run['source_revision']=stamp(project)
    run['status']='verified'
    run['history'].append({'at':now(),'text':'保存报告、代码、输入与复核结果，原有版本与试算继续保留。'})
    project['analysis_runs'][project['case_id']]=deepcopy(run)
    app.persist_active()

def background(app,pid,run,operation,sections=None):
    with for_project(pid):
        return run_job(app,pid,run,operation,sections)

def run_job(app,pid,run,operation,sections):
    try:
        if operation=='prepare':
            with app.STATE_LOCK:
                context=deepcopy(app.PROJECTS[pid])
            run=prepare_ai(context,run)
            with app.STATE_LOCK:
                p=app.PROJECTS[pid]
                require(stamp(p)==run['source_revision'],'分析期间材料已更新，请重试。')
                p['analysis_runs'][p['case_id']]=run
                app.save_projects()
        else:
            with app.STATE_LOCK:
                context=deepcopy(app.PROJECTS[pid])
            if sections is None:
                run['sections']=draft(context,run)
            else:
                run['sections']=sections
            with app.STATE_LOCK:
                p=app.PROJECTS[pid]
                if ensure(p)['revision']==run['revision']:
                    p['analysis_runs'][p['case_id']]=deepcopy(run)
                    app.save_projects()
            run['check']=review(context,run)
            if not run['check']['ok'] and sections is None:
                run['history'].append({'at':now(),'text':'初稿复核退回，AI 按具体意见修订。'+run['check']['note']})
                run['feedback']=run['check']['note']
                JOBS[pid]['phase']='按复核意见修订并重新检查'
                run['sections']=draft(context,run)
                run['check']=review(context,run)
            run['status']='verified' if run['check']['ok'] else 'review_failed' 
            with app.STATE_LOCK:
                p=app.PROJECTS[pid]
                latest=ensure(p)
                require(stamp(p)==run['source_revision'] and latest['revision']==run['revision'],'分析期间项目已更改，请刷新后重新生成。')
                if run['check']['ok']:
                    commit(app,p,run)
                else:
                    run['history'].append({'at':now(),'text':'独立复核退回。'+run['check']['note']})
                    p['analysis_runs'][p['case_id']]=run
                    app.save_projects()
        JOBS[pid].update(status='done',phase='完成')
    except Exception as err:
        JOBS[pid].update(status='failed',phase='处理未完成',error=str(err)[:600])
    finally:
        JOBS[pid]['ended_at']=now()

def handle(app,h,b):
    try:
        role=b.get('role','consultant')
        op=b.get('action','get')
        with app.STATE_LOCK:
            p=app.PROJECTS.get(b.get('project_id'))
            require(p,'项目不存在。')
            if role!='consultant':
                return h.json_reply({'error':'分析数据由顾问维护。'},403)
            run=ensure(p)
            if op=='get':
                return h.json_reply(public(app,p))
            require(role=='consultant','数据与分析由咨询顾问维护。')
            require(p['id']!=app.DEMO_ARCHIVE_ID and not p.get('final_report'),'已归档的报告保持只读。')
            require(JOBS.get(p['id'],{}).get('status')!='running','当前项目正在生成，可先讨论或提问。')
            require(run['revision']==b.get('revision'),'资料清单已更新，请刷新后确认。')
            if op=='confirm':
                confirm(p,run,b)
                app.save_projects()
                return h.json_reply(public(app,p))
            require(op in ('prepare','generate','revise'),'未知分析操作。')
            if op!='prepare':
                ready(p,run)
            sections=b.get('sections') if op=='revise' else None
            if sections is not None:
                require(isinstance(sections,list) and len(sections)==4 and all(isinstance(s,dict) and isinstance(s.get('body'),str) and 0<len(s['body'])<=2500 and isinstance(s.get('title'),str) for s in sections),'请填写四段报告内容。')
            JOBS[p['id']]=dict(id=uuid.uuid4().hex,status='running',
                              phase='识别材料与分析方法' if op=='prepare' else '执行代码、起草报告、独立 AI 复核',started_at=now())
            threading.Thread(target=background,args=(app,p['id'],deepcopy(run),op,sections),daemon=True).start()
            return h.json_reply(public(app,p),202)
    except (ValueError,KeyError,TypeError,ArithmeticError) as err:
        return h.json_reply({'error':str(err)},400)

