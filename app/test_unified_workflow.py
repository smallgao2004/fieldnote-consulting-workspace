"""Verify the original car workflow and new general-project additions in one API."""
import base64
from copy import deepcopy
import hashlib
from http.server import ThreadingHTTPServer
from io import BytesIO
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from urllib.request import Request,urlopen
from urllib.parse import quote
from urllib.error import HTTPError
from zipfile import ZipFile

import app
import project_pipeline as pipeline

class UnifiedWorkflow(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp=tempfile.TemporaryDirectory()
        cls.previous=(app.DATA_DIR,app.OUTPUTS,app.STATE_FILE)
        app.DATA_DIR=Path(cls.tmp.name)
        app.OUTPUTS=app.DATA_DIR/'outputs'
        app.STATE_FILE=app.DATA_DIR/'workspace_state.json'
        app.initialise(include_demo=False)
        cls.server=ThreadingHTTPServer(('127.0.0.1',0),app.Handler)
        cls.thread=threading.Thread(target=cls.server.serve_forever,daemon=True)
        cls.thread.start()
        cls.base='http://127.0.0.1:'+str(cls.server.server_port)
    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown();cls.server.server_close();cls.thread.join()
        app.DATA_DIR,app.OUTPUTS,app.STATE_FILE=cls.previous
        cls.tmp.cleanup()

    def call(self,path,data=None,binary=False):
        raw=json.dumps(data,ensure_ascii=False).encode() if data is not None else None
        req=Request(self.base+quote(path,safe='/?:=&%'),raw,headers={'Content-Type':'application/json'})
        try:
            with urlopen(req,timeout=12) as response:
                return response.read() if binary else json.load(response)
        except HTTPError as error:
            print(error.code,error.read().decode(),flush=True)
            raise

    def model(self,index,system,payload,schema=None,limit=650):
        fields=set(schema['required'])
        if 'ok' in fields:return {'note':'逐项核对输入、公式与报告，未发现矛盾。','ok':True}
        if 'plan' in fields:return {'plan':'先核对原件，再比较销量情景。','risks':'部分月与整月分开使用。','formula':''}
        if 'recommendation' in fields:return dict(recommendation='分条件推进',condition='先核实车型增量和财务口径，低于盈亏线时暂缓。',evidence='全国乘用车仅作背景。部分月单列。',next='核实细分需求与经销商预测，再决定是否放行。')
        return dict(finding='先核对资料再作决策',evidence='依据客户上传的原件。',method='按确认输入执行代码。',next='请客户核实遗漏的费用和业务限制。')

    def pipe(self,p,action='get',**kw):
        return self.call('/api/pipeline',dict(project_id=p['project']['id'],role='consultant',action=action,
                       revision=kw.pop('revision',p.get('pipeline',{}).get('revision','')),**kw))

    def verified(self,p,code=None):
        r=self.pipe(p)
        facts=deepcopy(r['facts'])
        for f in facts:f['confirmed']=True
        r=self.pipe(p,'confirm',revision=r['revision'],facts=facts,code=code or r['code'],confirmed=True,scope_note='客户模拟口径。核对期间和来源。',qualitative=not(code or r['code']))
        with patch.object(pipeline,'configs',return_value=[('local','writer','key'),('local','reviewer','key')]),patch.object(pipeline,'infer',side_effect=self.model):
            r=self.pipe(p,'generate',revision=r['revision'])
            for _ in range(100):
                time.sleep(.02);r=self.pipe(p)
                if r['job']['status']!='running':break
        self.assertEqual(r['job']['status'],'done',r['job'])
        self.assertEqual(r['status'],'verified',r)
        p=self.call('/api/project?id='+p['project']['id'])
        self.assertTrue(p['data']['review_record']['ok'])
        return p

    def test_archive_restore_and_delete(self):
        p=self.call('/api/projects',dict(title='归档测试'))
        pid=p['project']['id']
        url='/api/projects/'+pid+'/'
        def manage(op):
            return {q['id']:q for q in self.call(url+op,dict(role='consultant'))['projects']}
        with self.assertRaises(HTTPError):
            self.call(url+'archive',dict(role='manager'))
        archived=manage('archive')[pid]
        self.assertTrue(archived['archived_at'])
        self.assertEqual(archived['progress'],p['progress'])
        saved=json.loads(app.STATE_FILE.read_text('utf8'))
        self.assertTrue(next(q for q in saved['projects'] if q['id']==pid)['archived_at'])
        self.assertEqual(self.call('/api/project?id='+pid)['versions'],p['versions'])
        self.assertFalse(manage('restore')[pid]['archived_at'])
        manage('archive')
        self.assertNotIn(pid,manage('delete'))

    def test_review_scope_and_snapshots(self):
        p=self.call('/api/demo-project',{'mode':'prepared'})
        pid=p['project']['id']
        def role(name):return self.call('/api/role',dict(project_id=pid,role=name))
        for name in ('manager','committee'):
            view=role(name)
            self.assertFalse(view['nodes'] or view['project']['source_files'] or view['assessment'] or view['versions'] or view['workbench'])
            self.assertIsNone(self.call('/api/project?id='+pid+'&role='+name)['assessment'])
            with self.assertRaises(HTTPError):self.call('/api/source?project='+pid+'&role='+name+'&path=sources/brief.md')
            with self.assertRaises(HTTPError):self.call('/api/pipeline',dict(project_id=pid,role=name,action='get'))
        p=self.verified(p)
        self.call('/api/research/submit-generated',dict(project_id=pid,role='consultant'))
        original=self.call('/api/source?project='+pid+'&role=manager&path=sources/brief.md',binary=True)
        file=app.OUTPUTS/'projects'/pid/'sources'/'brief.md'
        file.write_text("unsubmitted replacement",encoding='utf8')
        self.assertEqual(self.call('/api/source?project='+pid+'&role=manager&path=sources/brief.md',binary=True),original)
        self.assertIsNone(role('committee')['assessment'])
        r=role('manager')['manager_review']
        self.assertEqual(r['assessment']['sales_units'],36000)
        self.call('/api/manager-review',dict(project_id=pid,role='manager',action='approve',review_id=r['id']))
        self.assertEqual(role('committee')['assessment']['sales_units'],36000)
        self.assertEqual(self.call('/api/source?project='+pid+'&role=committee&path=sources/brief.md',binary=True),original)

    def test_workbench_filing_and_workflow(self):
        p=self.call('/api/projects',dict(title='原件核对'))
        pid=p['project']['id']
        source='第一层/子目录/委托.txt'
        self.call('/api/desk-upload',dict(project_id=pid,role='consultant',files=[dict(path=source,content_base64=base64.b64encode('委托资料'.encode()).decode())]))
        def desk(op,rev,**kw):return self.call('/api/workbench',dict(project_id=pid,role='consultant',action=op,revision=rev,**kw))
        board=dict(nodes=[dict(id='a',x=0,y=0,text='核对要求'),dict(id='b',x=210,y=20,text='检查来源')],edges=[['a','b']],ink=[[[40,50],[100,200]]])
        w=desk('save',0,groups={source:'客户/原件'},board=board,tasks=['阅读要求'])
        self.assertEqual(desk('preview',1,path=source)['text'],'委托资料')
        self.assertEqual(w['board'],board)
        with self.assertRaises(HTTPError):desk('save',0,groups={},board=board)
        with patch('local_models.configs',return_value=[('local','writer','')]),patch('local_models.infer',side_effect=[dict(f0="原始需求"),dict(step1="检查单位",step2="确认范围",step3="核对缺口"),dict(action="核对单位",method="查看原件",result="暂无数字")]):
            w=desk('classify',1,text="按用途分类")
            self.assertEqual(w['groups'][source],'原始需求')
            w=desk('plan',2,text="规划三个步骤")
            self.assertEqual(len(w['steps']),3)
            w=desk('step',3,index=0,text="核对")
            self.assertEqual(w['steps'][0]['result'],'暂无数字')
        loaded=self.call('/api/project?id='+pid)
        self.assertEqual(loaded['workbench'],w)
        self.assertEqual(loaded['project']['source_files'][0]['path'],source)

    def test_original_car_functions_and_custom_code(self):
        p=self.call('/api/demo-project',{'mode':'prepared'})
        pid=p['project']['id']
        self.assertEqual(len(p['project']['scenarios']),2)
        self.assertTrue(p['project']['template_path'])
        self.assertEqual(p['assessment']['net_contribution_yuan'],24000000)
        before=self.call('/api/version?id='+p['versions'][0]['id'])
        with self.assertRaises(HTTPError):
            self.call('/api/research/submit-generated',{'project_id':pid,'role':'consultant'})
        custom=pipeline.FINANCIAL_CODE.replace('sales * contribution - investment','sales * contribution - investment - allowance').replace('investment / contribution','(investment + allowance) / contribution').replace('expected * contribution - investment','expected * contribution - investment - allowance').replace('downside * contribution - investment','downside * contribution - investment - allowance')
        r=self.pipe(p)
        r['facts'].append(dict(id='allowance',name='额外固定费用',value='4000000',unit='元',source='顾问新增的费用假设',scope='三年',use=True,confirmed=True,note='核算额外固定投入'))
        for f in r['facts']:f['confirmed']=True
        # Confirm a new explicit variable using the service-assigned id.
        r['facts'][-1]['id']='x'+str(len(r['facts']))
        extra=r['facts'][-1]['id']
        custom=custom.replace('allowance',extra)
        r=self.pipe(p,'confirm',revision=r['revision'],facts=r['facts'],code=custom,confirmed=True,scope_note='客户原始模拟假设，外加顾问有依据的费用项。')
        with patch.object(pipeline,'configs',return_value=[('a','writer','x'),('b','reviewer','y')]),patch.object(pipeline,'infer',side_effect=self.model):
            self.pipe(p,'generate',revision=r['revision'])
            for _ in range(100):
                time.sleep(.02);r=self.pipe(p)
                if r['job']['status']!='running':break
        self.assertEqual(r['job']['status'],'done',r)
        p=self.call('/api/project?id='+pid)
        self.assertEqual(p['assessment']['net_contribution_yuan'],20000000)
        self.assertEqual(p['assessment']['break_even_units'],31000)
        self.assertEqual(len(p['project']['scenarios']),2)
        self.assertEqual(len(p['versions']),2)
        old=self.call('/api/version?id='+p['versions'][0]['id'])
        self.assertEqual(old['assessment'],before['assessment'])
        self.assertEqual(old['data'],before['data'])
        with ZipFile(BytesIO(self.call('/api/generated?project='+pid+'&name=决策汇报.pptx&version='+p['versions'][-1]['id'],binary=True))) as z:
            text=z.read('ppt/slides/slide3.xml').decode()
            self.assertIn('31,000',text)
            self.assertIn(extra,text)
        self.call('/api/research/submit-generated',{'project_id':pid,'role':'consultant'})
        p=self.call('/api/project?id='+pid)
        review=p['manager_review']
        self.call('/api/manager-review',{'project_id':pid,'role':'manager','review_id':review['id'],'action':'approve','note':'核对资料与新增费用。'})
        p=self.call('/api/project?id='+pid)
        trial=self.call('/api/committee-sales',dict(project_id=pid,role='committee',review_id=review['id'],sales_units=24000))
        self.assertEqual(trial['assessment']['net_contribution_yuan'],-28000000)

    def test_private_agent_and_group_context(self):
        p=self.call('/api/projects',dict(title='沟通范围',question='梳理访谈反馈。'))
        pid=p['project']['id']
        def send(action,role='consultant',**args):
            return self.call('/api/project-qa',dict(project_id=pid,action=action,role=role,**args))
        def messages(role):
            return self.call('/api/assistant?project='+pid+'&role='+role)['messages']
        answer=dict(basis='访谈反馈',blocks=['已核对。'],references=[])
        with patch.object(app,'answer_with_model',return_value=answer) as model:
            for role in ['manager','committee','consultant']:
                self.assertEqual(messages(role),[])
                send('assistant',role,question=role+'个人记录')
                self.assertEqual(messages(role)[0]['text'],role+'个人记录')
                self.assertEqual(self.call('/api/project-qa/chats?project='+pid+'&role='+role)['chats'],[])
            private=send('create',participants=[],title='个人对话')['chat']
            send('message',chat_id=private['id'],question='不公开访谈笔记')
            shared=send('create',participants=['manager'],title='双方讨论')['chat']
            send('message',chat_id=shared['id'],question='已确认访谈日期')
            send('ask','manager',chat_id=shared['id'],question='日期是什么？')
            context=model.call_args.args[1]
            self.assertEqual(context['audience'],'manager')
            self.assertIn('已确认访谈日期',str(context['shared_messages']))
            self.assertNotIn('不公开访谈笔记',str(context))
            self.assertNotIn('个人记录',str(context))
            send('assistant','committee',question='阶段如何？')
            self.assertNotIn('已确认访谈日期',str(model.call_args.args[1]))
            send('assistant',question='访谈进度？')
            context=model.call_args.args[1]
            self.assertIn('workbench',context)
            self.assertIn('不公开访谈笔记',str(context['shared_messages']))
            self.assertIn('consultant个人记录',str(context['private_notes']))
            self.assertNotIn('manager个人记录',str(context))

    def test_discussion_alongside_readonly_archive(self):
        app.load_demo_archive()
        pid=app.DEMO_ARCHIVE_ID
        try:
            before=deepcopy(app.PROJECTS[pid]['final_report'])
            args=dict(project_id=pid,role='manager')
            chat=self.call('/api/project-qa',dict(**args,action='create',title='确认归档依据',participants=['committee']))['chat']
            self.call('/api/project-qa',dict(**args,action='message',chat_id=chat['id'],question='请核对结论。'))
            app.load_demo_archive()
            for role in ['consultant','manager','committee']:
                chats=self.call('/api/project-qa/chats?project='+pid+'&role='+role)['chats']
                self.assertEqual(chat['id'] in {c['id'] for c in chats},role!='consultant')
            self.assertEqual(before,app.PROJECTS[pid]['final_report'])
        finally:
            app.PROJECTS.pop(pid,None)

    def test_guided_replay_and_completed_listing(self):
        app.load_demo_archive()
        try:
            t=self.call('/api/demo-template')
            d=self.call('/api/demo-project',{'mode':'prepared'})
            pid=d['project']['id']
            self.assertTrue(d['project']['example_copy'])
            for role in ('consultant','manager','committee'):
                listing=self.call('/api/projects?role='+role)
                self.assertEqual(listing['examples']['archived']['id'],app.DEMO_ARCHIVE_ID)
                self.assertIn(pid,[p['id'] for p in listing['projects']])
            run=d['pipeline']
            for scope in ('不同的分析范围',t['scope_note']):
                run=self.pipe(d,'confirm',revision=run['revision'],confirmed=True,
                    facts=[dict(f,confirmed=True) for f in run['facts']],code=run['code'],scope_note=scope)
                args=dict(project_id=pid,role='consultant',revision=run['revision'])
                if scope!=t['scope_note']:
                    with self.assertRaises(HTTPError) as err:self.call('/api/demo-review',args)
                    self.assertLess(err.exception.code,500)
                else:
                    result=self.call('/api/demo-review',args)['pipeline']
                    self.assertEqual(result['status'],'verified')
                    self.assertTrue(result['check']['replay'])
        finally:
            app.PROJECTS.pop(app.DEMO_ARCHIVE_ID,None)

    def test_blank_copy_builds_only_on_manual_requests(self):
        d=self.call('/api/demo-project',{})
        pid=d['project']['id']
        self.assertEqual(d['project']['source_files'],[])
        self.assertEqual(d['workbench']['turns'],[])
        self.assertEqual(d['workbench']['steps'],[])
        self.assertEqual(d['workbench']['board']['nodes'],[])
        self.assertEqual(d['pipeline']['sections'],[])
        from guided_build import PROMPTS
        for stage in range(1,8):
            before=deepcopy(d['workbench'])
            d=self.call('/api/demo-build',dict(project_id=pid,role='consultant',stage=stage,
                        revision=d['workbench']['revision'],text=PROMPTS.get(stage,'')))
            if stage==1:
                self.assertEqual(len(d['project']['source_files']),5)
                self.assertTrue(d['pipeline']['financial'])
                self.assertEqual(d['workbench']['turns'],[])
                self.assertEqual(d['workbench']['board']['nodes'],[])
            elif stage==2:
                self.assertTrue(d['workbench']['groups'])
                self.assertEqual(d['workbench']['steps'],[])
            elif stage==3:
                self.assertEqual(len(d['workbench']['board']['nodes']),3)
                self.assertEqual(d['workbench']['steps'],[])
            elif stage==4:
                self.assertEqual(len(d['workbench']['steps']),3)
                self.assertTrue(all(not x.get('result') for x in d['workbench']['steps']))
            else:
                self.assertEqual(sum(bool(s.get('result')) for s in d['workbench']['steps']),stage-4)
            self.assertEqual(d['project']['tour_stage'],stage+1)
        self.assertEqual(len(d['workbench']['turns']),6)
        run=d['pipeline']
        run=self.pipe(d,'confirm',facts=[dict(f,confirmed=True) for f in run['facts']],revision=run['revision'],
                      confirmed=True,code=run['code'],scope_note=self.call('/api/demo-template')['scope_note'])
        reviewed=self.call('/api/demo-review',dict(project_id=pid,role='consultant',revision=run['revision']))
        self.assertEqual(reviewed['pipeline']['status'],'verified')

    def test_comment_origin_reply_followup_close(self):
        d=self.call('/api/demo-project',{'mode':'prepared'})
        d=self.verified(d)
        pid=d['project']['id']
        self.call('/api/research/submit-generated',dict(project_id=pid,role='consultant'))
        review=self.call('/api/project?id='+pid+'&role=manager')['manager_review']
        self.call('/api/manager-review',dict(project_id=pid,role='manager',review_id=review['id'],action='approve'))
        mark=self.call('/api/comments',dict(project_id=pid,role='committee',text='请补充下行依据。',
            selected_text='暂缓立项',section='images',report_page=0,target_id='recommendation',sales_context=24000))['comment']
        origin=self.call('/api/comment-origin?project='+pid+'&role=consultant&comment='+mark['id'])
        self.assertEqual(origin['report']['assessment']['sales_units'],24000)
        with self.assertRaises(HTTPError):
            self.call('/api/comment-origin?project='+pid+'&role=manager&comment='+mark['id'])
        self.assertEqual(self.call('/api/project?id='+pid)['assessment']['sales_units'],36000)
        endpoint='/api/comments/'+mark['id']
        reply=self.call(endpoint+'/reply',dict(project_id=pid,role='consultant',reply='已核对并补充。'))['comment']
        self.assertFalse(reply['resolved'])
        follow=self.call(endpoint+'/follow-up',dict(project_id=pid,role='committee',text='请给出资料名称。'))['comment']
        self.assertFalse(follow['resolved'])
        done=self.call(endpoint+'/confirm',dict(project_id=pid,role='committee'))['comment']
        self.assertTrue(done['resolved'])
        self.assertTrue(done['confirmed_at'])
        app.initialise(include_demo=False)
        self.assertTrue(next(c for c in app.PROJECTS[pid]['comments'] if c['id']==mark['id'])['resolved'])

    def test_general_project_same_review_and_receipts(self):
        files=[dict(path='服务报价.csv',content_base64=base64.b64encode('指标,数值,单位\n预算,3000000,元\n已支付,1450000,元\n'.encode()).decode())]
        p=self.call('/api/projects',dict(title='通用流程功能回归',question='核对预算余额。',files=files))
        self.assertEqual(p['data']['domain'],'general')
        self.assertTrue(p['project']['source_files'])
        p=self.verified(p,'预算余额[元] = x1 - x2')
        pid=p['project']['id']
        self.assertEqual(p['data']['analysis_outputs'][0]['value'],'1550000')
        self.call('/api/research/submit-generated',dict(project_id=pid,role='consultant'))
        p=self.call('/api/project?id='+pid);review=p['manager_review']
        self.call('/api/manager-review',dict(project_id=pid,role='manager',review_id=review['id'],action='return',note='请说明适用范围。'))
        self.assertEqual(self.call('/api/project?id='+pid)['progress']['stage'],'returned')
        self.call('/api/research/submit-generated',dict(project_id=pid,role='consultant'))
        p=self.call('/api/project?id='+pid);review=p['manager_review']
        self.call('/api/manager-review',dict(project_id=pid,role='manager',review_id=review['id'],action='approve',note='已核实。'))
        final=self.call('/api/committee-confirm',dict(project_id=pid,role='committee',review_id=review['id']))['final_report']
        export=self.call('/api/final-export',dict(project_id=pid,role='consultant',final_id=final['id']))
        self.assertEqual(len(export['final_report']['files']),3)
        self.call('/api/final-send',dict(project_id=pid,role='consultant',final_id=final['id']))
        self.call('/api/final-ack',dict(project_id=pid,role='manager',final_id=final['id']))
        done=self.call('/api/final-ack',dict(project_id=pid,role='committee',final_id=final['id']))
        self.assertEqual(done['progress']['stage'],'completed')

    def test_create_without_documents_and_forward_participants(self):
        p=self.call('/api/projects',dict(title='无资料建项功能回归',question='请规划一次客户访谈。'))
        self.assertEqual(p['data']['domain'],'general')
        self.assertEqual(p['pipeline']['facts'],[])
        pid=p['project']['id']
        chat=self.call('/api/project-qa',dict(action='create',project_id=pid,role='consultant',title='确认研究范围',participants=['manager']))['chat']
        self.call('/api/project-qa',dict(action='message',project_id=pid,role='consultant',chat_id=chat['id'],question='仅转发此条'))
        self.call('/api/project-qa',dict(action='message',project_id=pid,role='manager',chat_id=chat['id'],question='其余内容不转发'))
        forwarded=self.call('/api/project-qa',dict(action='forward',project_id=pid,role='consultant',chat_id=chat['id'],message_index=0,title='请委员会确认',participants=['committee']))['chat']
        self.assertEqual(len(forwarded['messages']),1)
        self.assertNotIn('manager',forwarded['participants'])
        r=self.call('/api/project-qa/chats?project='+pid+'&role=committee')
        self.assertNotIn('其余内容不转发',json.dumps(r,ensure_ascii=False))
        # A project started from a question must survive a server restart.
        app.initialise(include_demo=False)
        restored=self.call('/api/project?id='+pid)
        self.assertEqual(restored['project']['id'],pid)
        self.assertEqual(restored['project']['question'],'请规划一次客户访谈。')
        chats=self.call('/api/project-qa/chats?project='+pid+'&role=committee')
        self.assertIn('请委员会确认',json.dumps(chats,ensure_ascii=False))

    def test_report_validation_blocks_known_model_mistakes(self):
        p=self.call('/api/demo-project',{'mode':'prepared'})
        project=app.PROJECTS[p['project']['id']]
        run=deepcopy(pipeline.ensure(project))
        run['outputs']=pipeline.execute(run)
        run['sections']=[dict(title='预算建议',body='分条件推进'),dict(title='成立条件',body='净贡献必须为正，核实车型增量。'),dict(title='证据范围',body='全国乘用车仅作背景，部分月单列。'),dict(title='立项前核实',body='核实细分需求。')]
        self.assertEqual(pipeline.numeric_review(project,run),[])
        run['sections'][0]['body']='建议在尚未完成全部车型证据核对之前就全面批准预算并推进项目'
        self.assertTrue(any('22 字' in issue for issue in pipeline.numeric_review(project,run)))
        run['sections'][0]['body']='分条件推进'
        run['sections'][2]['body']='整体市场持续增长。'
        self.assertTrue(any('下降' in issue for issue in pipeline.numeric_review(project,run)))
        run['sections'][2]['body']='新增市场规模 999999 亿元。'
        self.assertTrue(any('未匹配' in issue for issue in pipeline.numeric_review(project,run)))

    def test_completed_example_can_configure_project_api(self):
        import local_models,model_qa
        app.load_demo_archive()
        pid=app.DEMO_ARCHIVE_ID
        before=deepcopy(app.PROJECTS[pid]['final_report'])
        try:
            config=dict(project_id=pid,role='consultant',base_url='https://example.invalid/v1',
                        model='example-primary',reviewer='example-review',api_key='example-test-key')
            with patch.object(model_qa,'request_completion',return_value='OK'):
                result=self.call('/api/project-qa/settings',config)
            self.assertTrue(result['custom'])
            for role in ['consultant','manager','committee']:
                result=self.call('/api/project-qa/status?project='+pid+'&role='+role)
                self.assertEqual(result['model'],'example-primary')
            self.assertEqual(app.PROJECTS[pid]['final_report'],before)
            self.call('/api/project-qa/settings',dict(project_id=pid,role='consultant',reset=True))
        finally:
            local_models.save_override(pid)
            app.PROJECTS.pop(pid,None)

    def test_discussion_modes_and_creator_lifecycle(self):
        p=self.call('/api/projects',dict(title='讨论分类核对'))
        pid=p['project']['id']
        def action(kind,role='consultant',**kw):
            return self.call('/api/project-qa',dict(project_id=pid,role=role,action=kind,**kw))
        chat=action('create',title='核对客户范围',mode='message',participants=['manager'])['chat']
        self.assertEqual(chat['mode'],'message')
        cid=chat['id']
        action('message',chat_id=cid,question='先核对范围。')
        with self.assertRaises(HTTPError):action('complete',role='manager',chat_id=cid)
        closed=action('complete',chat_id=cid)['chat']
        self.assertTrue(closed['completed_at'])
        with self.assertRaises(HTTPError):action('message',role='manager',chat_id=cid,question='不应写入已结束对话。')
        persisted=json.loads(app.STATE_FILE.read_text(encoding='utf8'))
        saved=next(q for q in persisted['projects'] if q['id']==pid)['qa_chats'][0]
        self.assertEqual(saved['mode'],'message')
        self.assertEqual(saved['completed_at'],closed['completed_at'])
        self.assertNotIn('completed_at',action('reopen',chat_id=cid)['chat'])
        replied=action('message',role='manager',chat_id=cid,question='范围已核对。')['chat']
        self.assertEqual(len(replied['messages']),2)
        with self.assertRaises(HTTPError):action('create',title='无效类型',mode='invalid',participants=[])

    def test_all_roles_can_annotate_completed_case_without_changing_signed_report(self):
        app.load_demo_archive()
        pid=app.DEMO_ARCHIVE_ID
        before=deepcopy(app.PROJECTS[pid]['final_report'])
        created=[]
        try:
            for role in ['consultant','manager','committee']:
                c=self.call('/api/comments',dict(project_id=pid,role=role,text='核对这句话：'+role,
                    selected_text='三年',section='images',workspace_view='report',report_page=0))['comment']
                created.append(c['id'])
                self.assertEqual(c['workspace_view'],'report')
                self.assertIn('report',self.call('/api/comment-origin?project='+pid+'&role=consultant&comment='+c['id']))
                self.call('/api/comments/'+c['id']+'/confirm',dict(project_id=pid,role=role))
            self.assertEqual(app.PROJECTS[pid]['final_report'],before)
            activity=json.loads((app.DATA_DIR/'demo_activity.json').read_text(encoding='utf8'))
            self.assertTrue(set(created)<={c['id'] for c in activity['comments']})
            app.load_demo_archive()
            self.assertTrue(all(c['resolved'] for c in app.PROJECTS[pid]['comments'] if c['id'] in created))
            self.assertEqual(app.PROJECTS[pid]['final_report'],before)
        finally:
            app.PROJECTS.pop(pid,None)

    def test_annotation_ai_conversation_apply_and_private_history(self):
        import local_models
        p=self.verified(self.call('/api/projects',dict(title='批注修订项目',question='整理访谈范围。')))
        pid=p['project']['id']
        quote=p['data']['report_sections'][0]['body']
        comment=self.call('/api/comments',dict(project_id=pid,role='manager',text='把这句话改得更直接。',
            selected_text=quote,section='images',workspace_view='report',target_id='recommendation',report_page=0))['comment']
        cid=comment['id']
        cfg=[('https://example.invalid/v1','writer','test-key'),('https://example.invalid/v1','reviewer','test-key')]
        seen=[]
        def infer(index,system,payload,schema=None,limit=650):
            if 'answer' in schema['required']:
                seen.append(payload)
                return dict(answer='已对照批注，建议先写具体核对行动。',replacement='先核对访谈范围，再形成建议。',section_index=0)
            return self.model(index,system,payload,schema,limit)
        def call(action='ask',role='consultant',**kw):
            return self.call('/api/comment-ai',dict(project_id=pid,comment_id=cid,role=role,action=action,**kw))
        with self.assertRaises(HTTPError):call(role='manager',text='不能代顾问处理')
        with patch.object(local_models,'configs',return_value=cfg),patch.object(pipeline,'configs',return_value=cfg),patch.object(pipeline,'infer',side_effect=infer),patch.object(local_models,'infer',side_effect=infer):
            first=call(text='先突出需要核对的范围。')
            self.assertTrue(first['can_apply'])
            followup=call(text='用更简洁的措辞。')
            self.assertEqual(len(followup['messages']),4)
            self.assertEqual(seen[-1]['已有处理对话'][0]['text'],'先突出需要核对的范围。')
            manager=self.call('/api/requests?project='+pid+'&role=manager')['comments'][0]
            self.assertNotIn('ai_thread',manager)
            self.assertNotIn('ai_proposal',manager)
            call('apply')
            for _ in range(100):
                time.sleep(.03)
                info=self.call('/api/comment-ai?project='+pid+'&comment='+cid+'&role=consultant')
                if info['proposal']['status']!='running':break
            self.assertEqual(info['proposal']['status'],'applied',info)
        updated=self.call('/api/project?id='+pid)
        self.assertEqual(updated['data']['report_sections'][0]['body'],'先核对访谈范围，再形成建议。')
        self.assertTrue(updated['data']['review_record']['ok'])
        self.assertFalse(next(c for c in updated['comments'] if c['id']==cid)['resolved'])
        self.assertTrue(next(c for c in updated['comments'] if c['id']==cid)['reply'])
        closed=self.call('/api/comments/'+cid+'/confirm',dict(project_id=pid,role='manager'))['comment']
        self.assertNotIn('ai_thread',closed)
        self.assertNotIn('ai_proposal',closed)

    def test_annotation_ai_signed_case_only_proposes_and_reply_keeps_report_unchanged(self):
        import local_models
        app.load_demo_archive()
        pid=app.DEMO_ARCHIVE_ID
        before=deepcopy(app.PROJECTS[pid]['final_report'])
        try:
            c=self.call('/api/comments',dict(project_id=pid,role='committee',text='补充解释这个结论。',selected_text='暂缓立项',section='images',workspace_view='report'))['comment']
            cfg=[('https://example.invalid/v1','writer','key')]
            with patch.object(local_models,'configs',return_value=cfg),patch.object(local_models,'infer',return_value=dict(answer='建议补充对应的销量和盈亏条件。',replacement='暂缓立项',section_index=0)):
                info=self.call('/api/comment-ai',dict(project_id=pid,comment_id=c['id'],role='consultant',action='ask',text='先说明边界。'))
            self.assertTrue(info['signed'])
            self.assertFalse(info['can_apply'])
            with self.assertRaises(HTTPError):self.call('/api/comment-ai',dict(project_id=pid,comment_id=c['id'],role='consultant',action='apply'))
            self.call('/api/comment-ai',dict(project_id=pid,comment_id=c['id'],role='consultant',action='reply'))
            self.assertEqual(app.PROJECTS[pid]['final_report'],before)
            self.assertTrue(next(x for x in app.PROJECTS[pid]['comments'] if x['id']==c['id'])['reply'])
        finally:
            app.PROJECTS.pop(pid,None)

    def test_annotation_submission_idempotency_and_active_comment_references(self):
        import uuid
        app.load_demo_archive()
        pid=app.DEMO_ARCHIVE_ID
        before=deepcopy(app.PROJECTS[pid]['final_report'])
        try:
            ids=[]
            for role in ['consultant','manager','committee']:
                cid='comment-'+uuid.uuid4().hex
                payload=dict(project_id=pid,role=role,client_id=cid,text='提交核对 '+role,selected_text='暂缓立项',section='images',workspace_view='report',report_page=0)
                first=self.call('/api/comments',payload)['comment']
                self.assertEqual(first['id'],cid)
                self.assertEqual(self.call('/api/comments',payload)['comment']['id'],cid)
                with self.assertRaises(HTTPError):self.call('/api/comments',dict(payload,text='与已保存内容不同'))
                self.call('/api/project?id='+pid+'&role='+role)
                ids.append(cid)
            for cid in ids:
                self.assertEqual(sum(c['id']==cid for c in app.PROJECTS[pid]['comments']),1)
            self.call('/api/project?id='+pid+'&role=consultant')
            cid=ids[1]
            self.call('/api/comments/'+cid+'/reply',dict(project_id=pid,role='consultant',reply='已核对原文。',disposition='reply'))
            self.call('/api/project?id='+pid+'&role=committee')
            self.assertEqual(next(c for c in app.PROJECTS[pid]['comments'] if c['id']==cid)['reply'],'已核对原文。')
            self.call('/api/comments/'+cid+'/confirm',dict(project_id=pid,role='manager'))
            self.call('/api/project?id='+pid+'&role=consultant')
            self.assertTrue(next(c for c in app.PROJECTS[pid]['comments'] if c['id']==cid)['resolved'])
            saved=json.loads((app.DATA_DIR/'demo_activity.json').read_text(encoding='utf8'))
            self.assertTrue(set(ids)<={c['id'] for c in saved['comments']})
            self.assertEqual(app.PROJECTS[pid]['final_report'],before)
        finally:
            app.PROJECTS.pop(pid,None)

    def test_collaboration_demo_independent_copy_and_manual_revision_flow(self):
        import collaboration_demo as demo
        p=self.call('/api/demo-project',dict(mode='collaboration',role='consultant'))
        pid=p['project']['id']
        self.assertTrue(p['project']['collaboration_demo'])
        self.assertEqual(p['role'],'manager')
        self.assertEqual(p['manager_review']['status'],'pending')
        self.assertIsNone(p['final_report'])
        self.assertFalse(app.PROJECTS[pid]['comments'])
        before=deepcopy(app.PROJECTS[pid]['data']['report_sections'])
        original_result=deepcopy(app.PROJECTS[pid]['assessment'])
        def status():return self.call('/api/collaboration-demo?project='+pid+'&role=consultant')
        def post(path,role='consultant',**kw):return self.call(path,dict(project_id=pid,role=role,**kw))
        self.assertEqual(status()['frontier'],0)
        chat=post('/api/project-qa',role='manager',action='create',title=demo.CHAT_TITLE,mode='message',participants=['consultant'])['chat']['id']
        self.assertEqual(status()['frontier'],1)
        post('/api/project-qa',role='manager',action='message',chat_id=chat,question=demo.MESSAGE)
        post('/api/project-qa',action='message',chat_id=chat,question=demo.REPLY)
        c=post('/api/comments',role='manager',text=demo.ANNOTATION,selected_text=demo.QUOTE,section='images',workspace_view='report',report_page=0)['comment']['id']
        self.assertEqual(status()['frontier'],4)
        post('/api/collaboration-demo',action='viewed')
        self.assertEqual(status()['frontier'],5)
        initial=self.call('/api/comment-ai?project='+pid+'&comment='+c+'&role=consultant')
        self.assertFalse(initial['messages'])
        proposed=post('/api/comment-ai',comment_id=c,action='ask',text=demo.ASK)
        self.assertTrue(proposed['proposal']['demo'])
        self.assertTrue(proposed['can_apply'])
        self.assertEqual(app.PROJECTS[pid]['data']['report_sections'],before)
        post('/api/comment-ai',comment_id=c,action='ask',text=demo.FOLLOWUP)
        applied=post('/api/comment-ai',comment_id=c,action='apply')
        self.assertEqual(applied['proposal']['status'],'applied')
        self.assertEqual(status()['frontier'],7)
        self.assertEqual(app.PROJECTS[pid]['assessment']['sales_units'],original_result['sales_units'])
        self.assertEqual(app.PROJECTS[pid]['assessment']['net_contribution_yuan'],original_result['net_contribution_yuan'])
        self.assertEqual(app.PROJECTS[pid]['data']['report_sections'][1]['body'],before[1]['body'].replace(demo.QUOTE,demo.REPLACEMENTS[demo.FOLLOWUP]))
        self.assertTrue(app.PROJECTS[pid]['data']['review_record']['demo'])
        post('/api/research/submit-generated')
        self.assertEqual(status()['frontier'],8)
        post('/api/comments/'+c+'/confirm',role='manager')
        post('/api/project-qa',role='manager',action='complete',chat_id=chat)
        self.assertEqual(status()['frontier'],10)
        review=app.PROJECTS[pid]['manager_review']
        post('/api/manager-review',role='manager',action='approve',review_id=review['id'],note='修改已核对。')
        self.assertEqual(status()['frontier'],11)
        self.assertTrue(status()['finished'])
        other=self.call('/api/demo-project',dict(mode='collaboration',role='consultant'))
        self.assertNotEqual(other['project']['id'],pid)
        self.assertFalse(app.PROJECTS[other['project']['id']]['comments'])

    def test_project_model_scope(self):
        import local_models,model_qa
        from concurrent.futures import ThreadPoolExecutor
        with patch.dict(local_models.overrides,{},clear=True),patch.object(model_qa,"request_completion",return_value="OK"):
            def create(tag):
                cfg=dict(base_url="https://example.invalid/v1",model="primary"+tag,reviewer="review"+tag,api_key="test-key-"+tag)
                return self.call("/api/projects",dict(role="consultant",title="工作区"+tag,question="核对单位",project_ai=cfg))
            a,b=create("A"),create("B")
            self.assertNotIn("test-key-",app.STATE_FILE.read_text(encoding="utf8"))
            self.assertNotIn(b"test-key-",(app.DATA_DIR/"private"/"project_api.bin").read_bytes())
            self.assertNotIn("test-key-",json.dumps(a))
            self.assertEqual(self.pipe(a)["models"],["primaryA","reviewA"])
            aid=a["project"]["id"]
            for role in ["consultant","manager","committee"]:
                status=self.call("/api/project-qa/status?project="+aid+"&role="+role)
                self.assertEqual(status["model"],"primaryA")
                self.assertNotIn("test-key-",json.dumps(status))
            with self.assertRaises(HTTPError):
                self.call("/api/project-qa/settings",dict(project_id=aid,role="manager",reset=True))
            def run(p):
                return self.call("/api/workbench",dict(project_id=p["project"]["id"],role="consultant",action="ask",
                                 revision=0,text="核对目标"))["turns"][0]["answer"]
            with patch.object(local_models,"infer",side_effect=lambda *a,**kw:local_models.configs()[0][1]):
                with ThreadPoolExecutor(2) as pool:
                    self.assertEqual(list(pool.map(run,[a,b])),["primaryA","primaryB"])
            r=self.pipe(a)
            r=self.pipe(a,"confirm",revision=r["revision"],facts=[],code="",confirmed=True,scope_note="范围",qualitative=True)
            seen=[]
            def infer(i,*args,**kwargs):
                seen.append(local_models.configs()[i][1])
                return self.model(i,*args,**kwargs)
            with patch.object(pipeline,"infer",side_effect=infer):
                self.pipe(a,"generate",revision=r["revision"])
                for _ in range(100):
                    time.sleep(.02)
                    if self.pipe(a)["job"]["status"]!="running":break
                self.assertEqual(seen,["primaryA","reviewA"])
            self.call("/api/project-qa/settings",dict(project_id=aid,role="consultant",reset=True))
            self.assertFalse(self.call("/api/project-qa/status?project="+aid)["custom"])
            self.assertEqual(self.pipe(b)["models"],["primaryB","reviewB"])
            local_models.overrides.clear()
            local_models.load_credentials(app.DATA_DIR/"private"/"project_api.bin")
            self.assertEqual(model_qa.settings(b["project"]["id"])[1],"primaryB")

    def test_example_replay_and_annotation(self):
        p=self.call('/api/demo-project',{'mode':'prepared'})
        w=p['workbench']
        self.assertEqual(len(w['turns']),8)
        self.assertTrue(all(x['replay'] for x in w['turns']))
        self.assertEqual(len(w['steps']),3)
        pid=p['project']['id']
        mark=dict(project_id=pid,role='consultant',text='待核对',selected_text='销量',section='images',span=[1,0,1,2],report_page=0)
        self.call('/api/comments',mark)
        self.assertEqual(self.call('/api/project?id='+pid)['comments'][-1]['span'],mark['span'])
        m=self.call('/api/project?id='+pid+'&role=manager')
        self.assertIsNone(m['workbench'])
        self.assertFalse(m['comments'])

    def test_source_changes_invalidate_review_and_conflicts_block(self):
        p=self.call('/api/demo-project',{'mode':'prepared'})
        p=self.verified(p)
        pid=p['project']['id']
        self.call('/api/current-sales',dict(project_id=pid,role='consultant',case_id=p['data']['case_id'],sales_units=24000))
        with self.assertRaises(HTTPError):
            self.call('/api/research/submit-generated',dict(project_id=pid,role='consultant'))

if __name__=='__main__':
    unittest.main()

