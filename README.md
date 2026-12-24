# FIELDNOTE 咨询项目工作区

面向各类咨询项目，把客户资料、数据确认、计算代码、报告、批注、沟通和三方审阅保存在同一个项目中。完整演示继续使用原车企改款案例，输入为比赛模拟数据。

[直接打开平台](https://smallgao2004.github.io/fieldnote-consulting-workspace/) · [平台介绍 PDF](docs/files/FIELDNOTE_平台介绍.pdf) · [功能对照](docs/功能对照.md)

[九页标注逐项验收](docs/标注逐项验收.md) · [介绍 PPT](docs/files/FIELDNOTE_平台介绍.pptx)

## 顾问工作区和展示区

项目创建后，在工作区查看文件树、分屏阅读原件，手动或通过 AI 分类。工作白板支持卡片、连线、手写、粘贴图片和分步执行。图片和手写内容请补充文字供模型读取。展示区支持批注和送审。项目经理只接收送审稿，委员会查看经理批准的结果。角色可切换，公开演示未启用账户认证，请使用模拟资料。

## 完整功能

保留原有四页车企报告、PPTX 模板、来源检索、基准 / 回本 / 下行情景、自定义销量、财务参数、关系图、选区批注、附件与追问、历史版本、交付替换、发送和双方签收。

新增通用文件建项、关键数据与口径确认、可编辑代码、独立 AI 复核、单条消息转发。项目创建后即可选择参与人沟通，专属助手从原件及处理记录中选取依据回答问题。

咨询顾问查看全过程，经理重点审阅报告与依据，委员会先看结果与成立条件。角色目前为演示模式。

## 本机运行

需要 Python 3.11 或更新版本。

```shell
python -m pip install -r requirements.txt
python -B server.py
```

打开 http://127.0.0.1:8766/ 。首次运行自动从 demo_seed 复制两份原车企项目至 var，不修改仓库中的示例。

- 可编辑示例：原始 36,000 辆，净贡献 +2,400 万元。
- 完整评审示例：真实双模型生成、经理退回 / 批准、委员会确认 24,000 辆、−2,400 万元、暂缓立项，最终交付及双方签收。

## 点击访问与云端部署

GitHub Pages 提供固定入口，入口指向完整 Python 平台。目前入口运行状态见 [访问状态](docs/status.json)。如使用本机临时通道，电脑和服务必须保持运行，代码上传本身不会令 Python 后端永久在线。

[部署到 Render](https://render.com/deploy?repo=https://github.com/smallgao2004/fieldnote-consulting-workspace)

仓库包含 Dockerfile 和 render.yaml。部署需要登录 Render 并授权读取本仓库。免费实例可能休眠，且文件系统在重启或重新部署后会恢复示例；保存真实项目应另配持久存储。新建 AI 报告须配置分析与复核两组模型接口，或在本机安装原有双模型。查看示例、试算与原协作工具可独立使用。

云端模型环境变量见 .env.example。密钥应填到部署平台环境变量中，不提交 GitHub。本机已装模型可用 FIELDNOTE_MODELS 指向原 local_ai 目录；安装脚本为 app/local_models.py。

## 检查

在 app 目录设置 FIELDNOTE_OFFLINE=1，再执行：

```shell
python -B -m unittest test_unified_workflow test_precision test_demo
node static/test_stress.js
```

本轮 21 项后端测试和 23 项前端试算检查通过。模型调用在工作流单元测试中使用固定输出，原车企完整评审另经过本机双模型和浏览器操作验收。

自动识别与独立模型复核仍需人工核对业务事实。项目均按原件与历史版本保留，不把全国市场背景当作车型增量预测。视频按要求暂缓。

