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

    def test_original_car_functions_and_custom_code(self):
        p=self.call('/api/demo-project',{})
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
        p=self.call('/api/demo-project',{})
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

    def test_source_changes_invalidate_review_and_conflicts_block(self):
        p=self.call('/api/demo-project',{})
        p=self.verified(p)
        pid=p['project']['id']
        self.call('/api/current-sales',dict(project_id=pid,role='consultant',case_id=p['data']['case_id'],sales_units=24000))
        with self.assertRaises(HTTPError):
            self.call('/api/research/submit-generated',dict(project_id=pid,role='consultant'))

if __name__=='__main__':
    unittest.main()

