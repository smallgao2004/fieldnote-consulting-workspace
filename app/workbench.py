"""Project-local working notes and role-specific review snapshots."""
import json
from pathlib import Path
from copy import deepcopy
import re
import local_models
import project_pipeline as pipeline


def released(p, role):
    return p.get('final_report') or (p.get('manager_review') if role == 'manager' else p.get('approved_report'))


def snapshot(p):
    return {k: deepcopy(p.get(k, [])) for k in ('source_files','source_links')} | {
        'shared_steps': [s['task']+' '+s['result'] for s in workspace(p)['steps'] if s.get('result') and not s.get('replay')],
        'pipeline': deepcopy(pipeline.ensure(p)), 'version_id': (p.get('versions') or [{}])[-1].get('id','')}


def visible(p, role):
    if role == 'consultant':
        return p
    approved=p.get('approved_report')
    review=p.get('manager_review') if role=='manager' else None
    shared=released(p,role) or {}
    basis=(review or approved or {}).get('basis') or {}
    data=shared.get('data') or dict(question='',domain='general',case_id='')
    # Older archived projects predate evidence snapshots.
    old=p if shared and not basis and (p.get('final_report') or p.get('id')=='demo-completed') else {}
    files=basis.get('source_files',old.get('source_files',[]))
    links=basis.get('source_links',old.get('source_links',[]))
    return dict(id=p['id'],example_copy=bool(p.get('example_copy')),guided_from_zero=bool(p.get('guided_from_zero')),tour_stage=p.get('tour_stage',0),archived_at=p.get('archived_at'),title=p['title'],description='',question=data.get('question',''),
        case_id=data.get('case_id',''),updated_at=p['updated_at'],status=p.get('status',''),
        shared_steps=basis.get('shared_steps',[]),data=data,assessment=shared.get('assessment'),nodes=shared.get('nodes',[]),
        scenarios=shared.get('scenarios',[]),versions=[],comments=[],source_files=files,source_links=links,
        consultant_results=(review or approved or {}).get('results',[]),
        consultant_process=(review or {}).get('process',[]),generated_files=[],
        approved_report=approved,manager_review=review,final_report=p.get('final_report'))


def clean_review(r):
    return {k:v for k,v in r.items() if k!='basis'} if r else None


def projection(app,p,role):
    v=visible(p,role)
    review=v['manager_review']
    approved=v['approved_report']
    basis=(review or approved or {}).get('basis',{})
    data=v['data']
    run=deepcopy(basis.get('pipeline',{}))
    for key,source in [('facts','analysis_facts'),('outputs','analysis_outputs'),('code','analysis_code'),('sections','report_sections')]:
        run[key]=data.get(source,run.get(key,'' if key=='code' else []))
    run.update(models=[],job={},originals=[],scope_note=run.get('scope_note',''))
    trial=None
    inp=p.get('committee_input',{})
    if role=='committee' and approved and approved.get('data') and inp.get('review_id')==approved['id']:
        trial=app.committee_report(approved,inp['sales_units'])
    return dict(role=role,project=app.project_summary(v),projects=[app.project_summary(visible(q,role))
        for q in app.PROJECTS.values() if q['id']!=app.DEMO_ARCHIVE_ID],
        data=data,assessment=v['assessment'],nodes=v['nodes'],pipeline=run,workbench=None,
        versions=[],text_overrides=[],strategies=[],strategy=None,committee_report=trial,
        submissions=dict(results=v['consultant_results'],process=v['consultant_process'],generated=[]),
        manager_review=clean_review(review),approved_report=clean_review(approved),
        comments=app.requests_for(p['comments'],role),progress=app.project_progress(p),final_report=v['final_report'])


def category(path):
    for key,pattern in [('汇报模板','template|模板'),('委托与需求','brief|委托|需求'),('市场证据','协会|市场|调研'),('测算输入',r'\.xlsx?$|\.csv$|\.json$|测算'),('汇报材料',r'\.pptx?$|汇报')]:
        if re.search(pattern,path,re.I):return key
    return path.split('/')[0] if '/' in path else '参考资料'


def workspace(p):
    w=deepcopy(p.get('workbench')) or dict(revision=0,groups={},board=dict(nodes=[],edges=[],ink=[]),turns=[],steps=[])
    if p['id'] in ('project-b30f43fc','demo-completed') or p.get("example_copy") and not p.get("guided_from_zero"):
        replay=json.loads((Path(__file__).parent/'examples'/'desk-replay.json').read_text(encoding='utf8'))
        if not w.get('replay_loaded'):
            # The old add-step control saved its untouched prompt as a real task.
            blank=all(s=={'task':'待补充的工作要求'} for s in w['steps'])
            if not w['board']['nodes'] and not w['board']['ink'] and blank:
                w.update(board=replay['board'],steps=replay['steps'])
            w['turns']=replay['turns']+w['turns']
            w['replay_loaded']=True
        w['groups']={**replay['groups'],**w['groups']}
    if p.get('final_report'):
        if not p.get('workbench') and not w['steps']:
            sections=p['final_report'].get('data',{}).get('report_sections',[])
            for section in sections[:12]:
                if section.get('title') and section.get('body'):
                    w['steps'].append(dict(task=section['title'][:200],result=section['body'],action='从确认稿整理',method='按报告章节回看，未记录原始执行过程。',derived=True))
        for f in p.get('source_files',[]):
            if w['groups'].get(f['path']) in (None,'','未分类'):w['groups'][f['path']]=category(f['path'])
    return w


def conversations(p,participants):
    return [chat['title']+' · '+m['role']+' '+m['text'][:400]+' '+' '.join((m.get('answer') or {}).get('blocks',[]))[:400] for chat in p.get('qa_chats',[])
            if participants<=set(chat['participants']) for m in chat['messages']]


def brief(w):
    board=w['board']
    names={x['id']:x['text'] for x in board['nodes']}
    ideas=list(names.values())
    names.update({'task_'+str(i):s['task'] for i,s in enumerate(w['steps'])})
    return dict(想法=ideas,关系=[[names[a],names[b]] for a,b in board['edges'] if a in names and b in names],
                步骤=w['steps'])


def instruction(p):
    w=workspace(p)
    return json.dumps(dict(工作白板=brief(w),最近要求=[x['question'][:160] for x in w['turns'] if not x.get('replay')][-3:]),ensure_ascii=False)[:1600] if p.get('workbench') else ''


def validate(board,count=0):
    nodes,edges,ink=board['nodes'],board['edges'],board['ink']
    if not all(isinstance(x,list) for x in (nodes,edges,ink)) or len(nodes)>100 or len(edges)>300 or len(ink)>500 or len(json.dumps(board))>5000000:
        raise ValueError('白板内容过多，请减少图片或笔迹。')
    ids=set()
    for n in nodes:
        if n['id'].startswith('task_') or not isinstance(n['text'],str) or len(n['text'])>1000 or not re.fullmatch('[a-zA-Z0-9_-]{1,50}',n['id']) or n['id'] in ids:
            raise ValueError('请检查白板内容。')
        ids.add(n['id'])
        if n.get('image') and not re.fullmatch('data:image/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+',n['image']):
            raise ValueError('请粘贴图片。')
        if not all(0<=n[k]<=5000 for k in ('x','y')): raise ValueError('位置超出白板。')
    positions=board.get('positions',{})
    if not isinstance(positions,dict) or any(not isinstance(v,dict) or not all(type(v[k]) in (int,float) and 0<=v[k]<=5000 for k in ('x','y')) for v in positions.values()):
        raise ValueError('请检查流程位置。')
    ids.update('task_'+str(i) for i in range(count))
    if not positions.keys()<=ids or any(a not in ids or b not in ids for a,b in edges) or any(not 0<=v<=6000 for line in ink for point in line for v in point):
        raise ValueError('请检查白板连线。')


def sample(d):
    raw=d.get('text','')
    try:
        data=json.loads(raw)
        if isinstance(data,dict):
            return '字段 '+', '.join(data.keys())[:220]+' '+str(data.get('assumptions',''))[:260]+' '+raw[:80]
    except (ValueError,TypeError):pass
    return raw[:260]


def ask(p,w,op,text,index,focus):
    docs=p.get('source_files',[])
    run=pipeline.ensure(p)
    cfg=local_models.configs()
    if not cfg: raise ValueError('请启用分析模型。仍可手动分类、编辑白板和核对原始资料。')
    if op=='classify':
        if not docs: raise ValueError('请先导入文件。')
        for start in range(0,len(docs),12):
            subset=docs[start:start+12]
            names={'f'+str(i):'string' for i in range(len(subset))}
            result=local_models.infer(0,'按顾问指定的类别为每份文件选择一个最合适的主类别。含 assumptions 或测算输入的文件优先归入测算类，brief为委托。仅当明确要求分层时才用 / 分隔。',
                dict(要求=text,文件={k:[d['path'],sample(d),w['groups'].get(d['path'],'')] for k,d in zip(names,subset)}),pipeline.schema(**names),500)
            for k,d in zip(names,subset):
                w['groups'][d['path']]=str(result[k]).strip()[:80] or '未分类'
        return '已按要求整理 '+str(len(docs))+' 份资料。左侧可切回原始目录，点文件可以调整分类。'
    doc=next((d for d in docs if d['path']==focus),{})
    context=dict(项目=p['title'],委托=p['question'],顾问要求=text,
        白板=brief(w)['想法'][:12],连线=brief(w)['关系'][:12],原文=[(d['path'],sample(d)) for d in docs[:8]],选中文件=[doc.get('path'),doc.get('text','')[:1200]],
        最近交流=str([x for x in w['turns'] if not x.get('replay')][-4:])[-1000:],核对状态=run['status'],计算=run['outputs'][:10],已有测算仅供顾问核对={k:p['assessment'][k] for k in ['sales_units','break_even_units','net_contribution_yuan'] if k in (p.get('assessment') or {})},
        数据=str(pipeline.fact_payload(run['facts'])[:12])[:1300],批注=[x['text'][:200] for x in p.get('comments',[]) if not x.get('resolved') and ('consultant' in (x.get('role'),x.get('recipient') or 'consultant'))][-4:])
    context['项目记录']=dict(项目说明=p.get("description","")[:250],审阅意见=(p.get("manager_review") or {}).get("note",""),
        委员会确认=(p.get("final_report") or {}).get('assessment',{}).get('sales_units') if (p.get("final_report") or {}).get('assessment') else None,
        复核=run.get('check',{}).get('note'),最近工作=str(w.get('events',[])[-2:])[:400],处理记录=run.get('history',[])[-3:])
    context['已有步骤']=[(s['task'][:80],s.get('result','')[:140]) for s in w['steps']][-6:]
    context['相关沟通']=conversations(p,{'consultant'})[-3:]
    if op=='plan':
        count=re.search(r'([二三四五六2-6])个?步',text)
        n='一二三四五六'.find(count[1])+1 if count and not count[1].isdigit() else int(count[1]) if count else min(6,max(3,len(w['board']['nodes'])))
        fields=['step'+str(i+1) for i in range(n)]
        plan_context=dict(已有步骤=context['已有步骤'],最近交流=context['最近交流'],委托=p['question'],资料=[d['path'] for d in docs[:30]],白板要求=brief(w)['想法'][:12],关系=brief(w)['关系'][:10],顾问要求=text)
        spec=pipeline.schema(**{k:'string' for k in fields})
        for prop in spec['properties'].values():prop['maxLength']=72
        result=local_models.infer(0,'将顾问的工作要求拆成'+str(n)+'个有先后次序的研究任务。每个字段只写一句具体任务，限三十字，写明使用的资料。顾问负责送审。',plan_context,spec,650)
        tasks=[result[k].strip() for k in fields if result[k].strip() and result[k].strip() not in ('无','暂无','空','不适用','-')]
        if not tasks: raise ValueError('未生成步骤，请再说明目标。')
        w['board']['positions']={}
        w['board']['edges']=[e for e in w['board']['edges'] if not any(x.startswith('task_') for x in e)]
        w['steps']=[dict(task=t[:200]) for t in tasks[:8] if t]
        return '已把建议步骤放到白板。可以直接修改，确认后逐步执行。'
    if op=='step':
        if index!=next((i for i,s in enumerate(w['steps']) if not s.get('result')),-1) or index<0:
            raise ValueError('请依次执行工作步骤。')
        context.pop('最近交流',None)
        context['前序结论']=[s['result'][:150] for s in w['steps'][:index]][-4:]
        context['当前任务']=w['steps'][index]['task']
        if run['financial']:
            context['证据边界']='全国乘用车数据不能直接证明燃油SUV或单一车型增量。部分月不能直接与整月比较，需另查细分、对照车型和渠道预测。'
        result=local_models.infer(0,'仅执行当前任务。action 写实际做了什么，method 写采用哪份资料和怎样推导，result 写得到的具体数值、单位和结论或缺口。每项限100字。无证据时说明待补，未确认数字仅作候选。不得宣称已核实、审批或交付。',context,
            pipeline.schema(action='string',method='string',result='string'),540)
        if not all(result.get(k) for k in ['action','method','result']):raise ValueError('结果不完整，请重试。')
        if run['financial'] and '车型' in context['当前任务'] and '证据' in context['当前任务']:
            result['result']+=' '+context['证据边界']
        w['steps'][index].update({k:str(result[k])[:500] for k in ('action','method','result')},revision=run['revision'],model=cfg[0][1],at=pipeline.now())
        return '白板第 '+str(index+1)+' 步已记录。'+result['result']
    return local_models.infer(0,'你是本项目的咨询助手。按顾问的当前要求结合项目资料、白板和对话回答，给出来源和待核对项。简洁具体，勿假称已执行操作。',context,limit=600)


def handle(app,h,b):
    try:
        with app.STATE_LOCK:
            p=app.PROJECTS.get(b.get('project_id'))
            if not p or b.get('role')!='consultant':return h.json_reply({'error':'请进入顾问工作区。'},403)
            op=b['action']
            if op=='preview':
                f=next((f for f in p['source_files'] if f['path']==b['path']),None)
                if not f:raise ValueError('文件不存在。')
                return h.json_reply(dict(text=f.get('text','')))
            if p['id']==app.DEMO_ARCHIVE_ID:raise ValueError('归档示例只读。')
            w=deepcopy(workspace(p))
            rev=w['revision']
            if b.get('revision')!=rev:raise ValueError('另一窗口已更新工作区，请刷新后重试。')
            if op=='save':
                validate(b['board'],len(b.get('tasks',[])))
                w['board']=b['board']
                w['groups']={d['path']:str(b['groups'][d['path']])[:80] for d in p['source_files'] if b['groups'].get(d['path'])}
                tasks=b.get('tasks',[])
                if len(tasks)>12 or any(not isinstance(t,str) or not t.strip() or len(t)>200 for t in tasks):
                    raise ValueError('最多 12 步，每步请填写 1 至 200 字。')
                old=w['steps']
                w['steps']=[old[i] if [x['task'] for x in old[:i+1]]==tasks[:i+1] else dict(task=t) for i,t in enumerate(tasks)]
            elif op in ('plan','ask','step','classify'):
                context=deepcopy(p)
            else:raise ValueError('请选择工作区操作。')
        if op!='save':
            text=str(b.get('text','')).strip()[:2000]
            with local_models.for_project(p['id']):
                answer=ask(context,w,op,text,int(b.get('index',0)),b.get('focus'))
            w['turns'].append(dict(question=text,answer=answer,at=app.now_text()))
        with app.STATE_LOCK:
            if app.PROJECTS.get(p['id']) is not p or workspace(p)['revision']!=rev:
                raise ValueError('工作区已更新，请刷新后重试。')
            if op=='save':
                before=workspace(p)
                changes=[]
                if before['steps']!=w['steps']:changes.append('调整流程 · '+' → '.join(tasks))
                if before['board']!=w['board']:changes.append('白板 · %d 个想法 · %d 条连线'%(len(w['board']['nodes']),len(w['board']['edges'])))
                if before['groups']!=w['groups']:changes.append('整理资料 · '+str(len(w['groups']))+' 份')
                if changes:w.setdefault('events',[]).append(dict(at=app.now_text(),text=' / '.join(changes)))
            w['revision']+=1
            p['workbench']=w
            app.save_projects()
            return h.json_reply(w)
    except (ValueError,TypeError,KeyError,AttributeError,IndexError) as e:
        return h.json_reply({'error':str(e)},400)
