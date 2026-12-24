"""Apply one user-requested operation to an initially empty sample."""
from copy import deepcopy
import json
from pathlib import Path
import base64
import project_pipeline as pipeline
import workbench
import local_models

PROMPTS={
 2:"按客户委托、测算输入、市场证据、汇报模板分类，每个文件只归入一类。",
 3:"将核对财务输入、比较销量情景、验证车型需求证据这三个想法放到工作白板。",
 4:"按白板想法规划三个步骤，写清每一步使用的原件。",
 5:"执行第 1 步，核对一次性投入、单辆贡献和三年增量销量的来源与单位。",
 6:"执行第 2 步，比较基准与下行情景，计算回本销量及净贡献。",
 7:"执行第 3 步，列出车型需求证据缺口，单列部分月资料。"
}

def handle(app,b):
    p=app.PROJECTS.get(b.get("project_id"))
    pipeline.require(p and p.get("guided_from_zero") and not p.get("manager_review") and b.get("role")=="consultant","请打开尚未送审的从零体验副本。")
    stage=b.get("stage")
    pipeline.require(type(stage) is int and stage==p.get("tour_stage"),"本步骤已处理或项目进度已变化，请刷新。")
    w=deepcopy(workbench.workspace(p))
    pipeline.require(b.get("revision")==w["revision"],"工作区已更新，请刷新后重试。")
    raw=app.demo_project_payload(app.DEMO_DRAFT_TITLE)
    if stage==1:
        pipeline.require(not p["source_files"],"此副本已经导入资料。")
        report,_,_,_,scenarios=app.build_project_analysis(p["id"],p["title"],p["description"],p["question"],raw["files"])
        for key in ("case_id","data","assessment","nodes","source_files","scenarios"):p[key]=report[key]
        p.update(template_path=raw["template_path"],source_links=raw["source_links"],scenario_data={x["id"]:x for x in scenarios})
        p["data"]["report_sections"]=[]
        p["origin"]["files"]=[f["path"] for f in p["source_files"]]
        p["origin"]["links"]=raw["source_links"]
        p["analysis_runs"]={}
        pipeline.ensure(p)
        w.setdefault("events",[]).append(dict(at=app.now_text(),text="手动添加示例原件 · 5 份"))
    else:
        pipeline.require(stage in PROMPTS and b.get("text","").strip(),"请填写本次要发送的要求。")
        # Recorded outputs can only be replayed against the byte-identical example.
        for f in raw["files"]:
            actual=app.OUTPUTS/"projects"/p["id"]/"sources"/f["path"]
            pipeline.require(actual.is_file() and actual.read_bytes()==base64.b64decode(f["content_base64"]),"原件已变化，请使用工作台重新分析。")
        replay=json.loads((Path(__file__).parent/"examples"/"desk-replay.json").read_text(encoding="utf8"))
        text=b["text"].strip()[:2000]
        recorded=text==PROMPTS[stage]
        if stage==2:
            if recorded:
                w["groups"]=replay["groups"]
                answer=replay["turns"][3]["answer"]
            else:
                with local_models.for_project(p["id"]):answer=workbench.ask(p,w,"classify",text,0,None)
        elif stage==3:
            w["board"]=dict(nodes=deepcopy(replay["board"]["nodes"]) if recorded else [dict(id="idea1",x=32,y=40,text=text)],edges=[],ink=[])
            answer="已将你的想法放入白板，可以点击并修改。"
        elif stage==4:
            if recorded:
                w["steps"]=[dict(task=s["task"]) for s in replay["steps"]]
                w["board"]["edges"]=deepcopy(replay["board"]["edges"])
                answer=replay["turns"][4]["answer"]
            else:
                with local_models.for_project(p["id"]):answer=workbench.ask(p,w,"plan",text,0,None)
        else:
            index=stage-5
            pipeline.require(index<len(w["steps"]) and all(s.get("result") for s in w["steps"][:index]),"请先完成前面的研究步骤。")
            recorded=recorded and w["steps"][index]["task"]==replay["steps"][index]["task"]
            if recorded:
                step=deepcopy(replay["steps"][index])
                if index==2:step["result"]+=" 全国乘用车数据仅作背景，部分月单列，仍需细分车型、渠道预测及对照车型证据。"
                step["replay"]=True
                w["steps"][index]=step
                answer="白板第 "+str(index+1)+" 步已记录。"+step["result"]
            else:
                with local_models.for_project(p["id"]):answer=workbench.ask(p,w,"step",text,index,None)
        w["turns"].append(dict(question=text,answer=answer,at=app.now_text(),replay=recorded and stage!=3))
    w["revision"]+=1
    p["workbench"]=w
    p["tour_stage"]=stage+1
    p["tour_events"].append(dict(stage=stage,at=app.now_text(),text=b.get("text","添加示例资料")))
    app.DATA=deepcopy(p["data"])
    app.RESULT=deepcopy(p["assessment"])
    app.NODES=deepcopy(p["nodes"])
    app.activate_project(p["id"])
    app.persist_active()
    return app.make_response("consultant")
