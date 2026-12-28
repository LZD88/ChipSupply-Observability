# 芯链可观测性中心

原生服务通过 `ASSISTANT_URL`（HTTP(S) origin）或 `FRONTEND_PORT` 配置助手链接，默认仍为 3000；`/telemetry/links` 不接收浏览器目标地址，不返回凭据。提示词、诊断与回归报告跨应用链接保留对应证据编号。

新版“每类问题，分别看响应”按处理路径显示包含安全检查的应用 P50/P95、首答案及样本数，并提供本人请求诊断。跨用户查询需要 `diagnostics:view`。阶段可能重叠，旧流式指标不与新口径混算。费用按调用去重并显示用量覆盖率；缺少单价/usage 保持未知。评测中心显示 worker 心跳和队列状态，创建任务网络重试保留同一幂等标识。

新增 `/#releases` 提示词发布观测：读取 MySQL 中的版本、门禁、试用对比和审计，
缺样本或用量明确显示不足。管理操作进入采购助手 `http://localhost:3000/#prompt-releases`。
需要 `prompt:view` 或 `prompt:maintain` 权限，evaluation 权限不自动授予发布查看权限。
代理仅允许明确列出的提示词 GET/HEAD 路径，不接受发布写请求。
Windows 本地使用 Agent 的 `start_web.py` 管理 VirtualBox 沙箱，以及本仓库
`ops/start-observability.ps1` 启动原生看板。下文 Compose 只作独立 Linux 部署参考，勿在本工作区使用 Docker Desktop。

面向芯片采购平台的独立运行态与决策质量中心。Agent观测中心通过同源代理调用 Prometheus；
“评测中心”通过 `/api/evaluations/` 代理读取独立评测 MySQL 中的持久化评测报告，并提供受权限控制的评测操作。两者的
数据源、状态和故障提示互相独立。

界面采用深蓝侧栏与浅色工作区，可直接访问 `/#overview` 和 `/#evaluations`，支持浏览器返回及手机布局。
Agent观测中心趋势图分别以百分比、秒显示成功率与 P95；评测中心按运行摘要、质量指标、场景证据、基线变化分区展示。

## 看板内容

- Agent 成功率、P95 请求耗时、首 Token 延迟与活跃请求
- 输入/输出 Token 速率、累计模型成本与历史趋势
- ERP 吞吐、MySQL Outbox 发布结果
- RabbitMQ Ready、Unacked、消费者、队列积压与死信
- ERP、Agent API、RabbitMQ、Prometheus 服务状态
- `MySQL Outbox → RabbitMQ → 幂等消费者 → DLQ` 事件链路
- Trace ID 到 Grafana Tempo 的查询入口
- 离线评测套件/运行/环境/状态、指标分母、基线回归和场景证据钻取

基线比较保留每个场景的全部重复执行，回归条目标明第几次执行；同时显示基线与当前运行的通过数/样本数、通过率，以及重复结果是否有差异。少于两个样本时提示不足以判断波动，缺失执行仍可触发门禁。

## 仓库布局与依赖

将 Agent、ERP 与本仓库克隆到同一级目录。ERP 使用下面指定的本地目录名，Compose 按该路径构建：

```shell
git clone https://github.com/LZD88/ChipChain-Procurement-Agent.git
git clone https://github.com/LZD88/ChipSupply-Procurement-Platform.git ChipSupply-Teaching-Platform
git clone https://github.com/LZD88/ChipSupply-Observability.git
cd ChipSupply-Observability
```

运行完整栈前，将 `.env.example` 复制为 `.env` 并填写凭据，尤其是专用
`DECISION_DB_PASSWORD`、`EVALUATION_DB_PASSWORD` 和至少 32 字节的
`MCP_INVOCATION_SIGNING_SECRET`，详见 [本地栈说明](LOCAL-STACK.md)。
模型密钥和本机 `.env` 不应提交到 Git。OpenSandbox 按环境单独提供服务地址。

## 技术栈

前端使用 HTML、CSS 和 JavaScript，原生服务使用 Python 提供同源代理。观测指标由 Prometheus 提供，评测报告通过独立评测 API 读取，数据存储在 MySQL。

## 使用与操作手册

在同一浏览器先登录采购助手，再打开中心。助手与中心使用相同的主机名，例如都用 `localhost`。本机启动步骤见[Windows 本机运行](#windows-本机运行)。

### Agent 观测中心

1. 打开 [Agent 观测中心](http://localhost:3002/#overview)，在「先看体验，再定位问题」选择时间范围。点击「首答案 P95」或「全程 P95」，查看相应耗时排序的请求。
2. 在「最近处理记录」按处理方式、结果或查询编号筛选，点击请求查看处理时间轴。默认可查看本人记录，跨账号查询需要 `diagnostics:view`。
3. 在「需要关注的变化」或「触发与恢复记录」点击「查看当时请求」，按告警采样时的五分钟窗口查找对应的失败或慢请求。

[完整观测操作与告警排查](https://github.com/LZD88/ChipChain-Procurement-Agent/blob/main/docs/user-guide/README.md#agent-观测中心)

### 评测中心

1. 进入[评测中心](http://localhost:3002/#evaluations)。有 `evaluation:maintain` 权限时，点击「新建评测」，选择采购规则检查和要验证的场景，再点击「开始评测」。
2. 从「近期评测」打开已结束的运行，在「场景与证据钻取」核对失败原因、预期和实际结果。查看报告需要 `evaluation:view` 或 `evaluation:maintain`。
3. 展开「查看历次评测趋势」，选择套件、指标和查看次数，再点击图上的数据点打开原报告。

![评测趋势示例。箭头 1 指向指标选择器，箭头 2 指向可打开原报告的趋势点。](https://raw.githubusercontent.com/LZD88/ChipChain-Procurement-Agent/main/docs/user-guide/images/center-trend.png)

[完整评测操作、对比与回归案例](https://github.com/LZD88/ChipChain-Procurement-Agent/blob/main/docs/user-guide/README.md#评测中心)

## 运行

在 Linux 虚拟机执行 `python3 ops/vm_stack.py full plan` 检查服务和必填配置，再运行 `python3 ops/vm_stack.py full up`，访问
<http://localhost:3002>。侧栏可在“Agent观测中心”和“评测中心”间切换。也可以用 [日常或评测组合](LOCAL-STACK.md#一键启动) 减少常驻服务。RabbitMQ 管理台为
<http://localhost:15672>，Grafana 为 <http://localhost:3001>。

Compose 先运行一次 `agent-schema-init`，再分别由 `decision-db-bootstrap` 和 `evaluation-db-bootstrap` 初始化 MCP 与评测账号。
评测账号在独立初始化时检查，评测初始化失败不阻断 MCP 和聊天启动。`evaluation-worker` 只接收独立评测 MySQL 连接，不接收 ERP URL、账号、密码或 Token。`APP_CAPABILITY_BOOTSTRAP` 可赋予 `evaluation:view` / `evaluation:maintain`，留空则默认
拒绝。若目标用户是首次注册，注册后重启一次 `agent-api` 以应用 bootstrap grant。

```dotenv
APP_CAPABILITY_BOOTSTRAP=reviewer=evaluation:view,maintainer=evaluation:view|evaluation:maintain
```

评测响应统一 `no-store`；Nginx 默认只允许 GET/HEAD，创建任务、实验、保存案例、回放、取消和设置基线使用明确的写路径白名单，正文上限 64 KiB，仍由独立评测服务校验登录、来源标记和维护权限。决策证据不会写入静态文件或
Prometheus。fixture 结果必须称为“离线/测试证据”，不得表述为线上准确率、节省或 ROI。

无请求样本时，看板显示“等待样本”；不会生成或伪造演示数据。

## Windows 本机运行

助手监听 `8090`，ERP 监听 `8082`。评测请求单独转发到 `127.0.0.1:8091`，可通过 `EVALUATION_API_URL` 或 `serve.py --evaluation-api-url` 指定可信的评测服务地址。发布查询单独转发到 `127.0.0.1:8092`，使用 `RELEASE_API_URL` 或 `serve.py --release-api-url`。原有登录会话随请求转发，评测停服时仍能查看发布状态，中心不会把写请求重发给助手。

在本仓库根目录执行以下命令。

```powershell
powershell -ExecutionPolicy Bypass -File .\ops\start-observability.ps1
```

启动器首次下载并校验 Prometheus，使用 `ops/prometheus/prometheus.local.yml`
采集本机指标；同时启动带 `/prometheus/` 同源代理的看板服务，访问
<http://localhost:3002>。再次执行会复用已就绪的服务。

二进制、15 天历史数据和日志存放于 `%LOCALAPPDATA%\ChipSupply\observability`。
如需指定 Python，传入 `-PythonPath C:\path\to\python.exe`。
请先停止占用 `3002` 的旧静态服务器，再运行启动器。

看板不能使用 `python -m http.server 3002` 启动，该命令不支持指标代理。
Prometheus 每 10 秒采集一次；速率和 P95 需要采集启动后的新增对话。
RabbitMQ 未启动时会显示不可用，其余服务的指标仍能正常显示。

## 环境准备诊断

实时运行视图新增独立的准备等待 P95（秒）、最近 5 分钟成功等待约算样本数，以及失败、超时、取消结果。少于 20 个样本显示“样本较少，直方图估算”；Prometheus `increase` 为外推估计，不代表精确请求条数。

阶段卡片分别显示 sandbox/graph/sync 的 P95，阶段可能嵌套，不能相加或从总耗时相减来推算模型时间。缓存命中率只使用 hit/(hit+miss)，无访问时显示等待样本。池显示 ready/target/creating 和补充失败。旧 Agent 没有新指标时等待样本，Prometheus 不可达时显示不可用；诊断请求独立处理，不阻断其他可用视图和持久化质量数据。原总请求和首 Token 指标保留。

验证：`node --test tests/preparation.test.mjs`。

## 提示词发布观测

访问 `http://localhost:3002/#releases`，使用采购助手同一主机名登录态及 `prompt:view` 权限。
该页只读代理版本、发布状态、门禁、审计和同窗请求观测；所有写方法返回 405，其他 Agent API 不开放。
维护操作进入 `http://localhost:3000/#prompt-releases`，需额外的 `prompt:maintain` 权限。

稳定版、试用版、历史版本、直接回复、旧会话分别统计；完整样本少于 20 显示样本不足，
缺少 usage 显示未知费用。待审批会话列出原版本；401/403/503 会清空旧卡片并提示错误。
发布证据保存在 MySQL，Prometheus 或 Tempo 故障不影响读取；线上明细仅保留 30 天。

验证：`python -m unittest discover -s tests -p 'test_*.py'`、`node --test tests/*.test.mjs`。
登录后在浏览器执行 `tests/browser/releases.js` 检查 11 项状态与交互；脚本仅在当前页拦截测试请求，
结束后恢复真实 API，不创建发布或评测数据。

## 评测工作台

在评测中心选择场景创建任务，查看执行进度、取消运行、下载报告或设为基线；“对比实验”支持模型、提示词和技能的配对对比，历史代码通过已有报告对比，不执行上传的代码。
“回归案例”可保存失败证据，导入本人线上失败问题，并在隔离环境中重复回放三次；完整通过后才标记解决。实验结果不作为提示词发布门禁证据，缺少单价或用量时费用显示未知。
查看需要 `evaluation:view`，操作需要 `evaluation:maintain`。侧栏分为工作空间、应用入口、配置与调用追踪，短窗口中导航独立滚动。

请求诊断位于 Agent 观测页“每类问题，分别看响应 / 最近处理记录”。本人记录无需新增能力，跨账号查询需要显式 `diagnostics:view`。路径卡片统一最近 5 分钟，旧版执行耗时/费用明确标记旧口径；逐调用新费用显示完整、部分、未知或未调用模型，不把缺数据算成免费。

原生 `serve.py` 的 `/telemetry/langfuse/status` 仅检查服务端配置的 `LANGFUSE_BASE_URL`，不向它转发浏览器凭据；服务不可达时停用明细中的追踪跳转。本地沿用项目启动器加载的环境。Nginx 参考部署默认将该状态标为不可用，需部署者配置同源固定健康状态接口后再启用，不能接受浏览器传入任意目标 URL。诊断和持久化评测仍可在 Langfuse/Tempo 故障时查看。

## 采购成效

### 录入同任务用时对照

1. 通过助手已有的账号授权流程，为负责测量的人单独开通 `procurement:import`。例如在原有 `APP_CAPABILITY_BOOTSTRAP` 中给指定账号追加这项权限。`diagnostics:view` 只允许查看汇总。助手初始化会在在线库新增 `procurement_task_timings` 表。
2. 在 **Agent观测中心 → 采购成效 → 我的数据 → 导入实测记录** 下载 CSV。每一对会自动生成相同的随机编号。保留编号及完成方式，填入相同类型、各自完成时刻和实际用时。不要录入业务单号、公司、姓名、金额或原始问题。
3. 任务类型用“比价”“下单”或“复核”。两次必须使用同一任务输入和相同的验收标准。纯人工与助手辅助都从开始处理计到完成复核，用时为 1 至 86400 的整数秒。完成时间用北京时间 `YYYY-MM-DD HH:mm:ss`。未使用的模板行留空。
4. 把 UTF-8 CSV 拖入文件选择框或点选文件，核对脱敏及实测声明后提交。每批至多 200 条、64 KB。重复导入相同记录不增加数量，同账号同任务同方式的内容冲突时整批回滚。保留原模板编号以便补齐另一侧。

浏览器只提交校验后的匿名结构化记录到 `POST /api/diagnostics/business-value/import`。服务器按登录账号隔离，只有同一账号、任务、类型且两侧都在时间窗内的完整配对才计入用时。人工总用时减助手辅助总用时得到差值，除以人工总用时得到变化比例。更慢时照实显示多用的时间。未配对、演示记录、真实采购量与全公司收益不能混算。用户负责核实导入来源，平台无法独立验证计时过程。

### 比价与转单指标

登录采购助手后，在 **Agent观测中心 → 采购成效** 查看我的数据。默认最近 24 小时，支持 1、6、24 或 72 小时。当前页面每分钟更新，也可手动刷新。选择全部账号需要 `diagnostics:view`。只读接口为 `GET /api/diagnostics/business-value?hours=24&all_users=false`。统计使用同一个时间段，含起点、不含终点。页面时间为北京时间。

| 指标 | 如何理解 |
|---|---|
| 比价转化率 | 新增且未清除的比价决策中，助手已确认 ERP 建单的占比。尚待核对的订单不算成功。 |
| 平均下单用时 | 从决策生成到助手收到或核对到建单成功结果的平均用时，包含人工等待。未确认订单不计入。 |
| 推荐采纳率 | 在给出推荐的决策中，有多少已成功建单且派单号、物料都能与原记录核对。缺少派单证据会单列提醒。该值不能说明推荐准确率。 |
| 人工介入率 | 由人实际批准或驳回的决策数除以新增决策数。一条决策多次人工处理只计一次。 |
| 模型费用估算 | 同期所有已完成的成功和失败请求，按调用时单价分别累计各币种已知小计，包含部分计价记录。未调用模型、无记录、资料不完整分开显示。 |

配置 `MODEL_PRICES_JSON` 后，新请求使用当时的模型单价。例如 `{"示例模型":{"inputPerMillion":1,"outputPerMillion":2,"currency":"CNY"}}`，数值仅演示格式，实际填写每百万 Token 的供应商报价。本区费用不限于产生订单的请求，不能当作每笔订单成本。下方“Agent 成本分析”按完整计价的请求计算环比，两处在部分计价或多币种场景下会有差异。

## 结果与排查工作台

评测默认先看结论、近期运行与退步场景，点“新建评测 / 对比方案 / 处理失败案例”展开操作。真实实验支持最多 20 次重复，原 token/调用/总时长上限不变；成本按 invocation-v2 同源价格快照展示，辅助评分费用单列。场景展开后查看业务检查、模型参考评分和人工复核。人工评价不改原断言，失败案例可维护原因、已有账号负责人及待处理/处理中/待验证；“已验证修复”只能由回放产生。

观测默认展示新版体验、统一窗口和问题快捷入口。点路径卡片筛选请求；支持模型/结果/requestId/开始结束时间/耗时排序。工具错误和慢请求在列表定位，详情“时间用在哪里”保留并行/嵌套，不把重叠阶段相加。基础设施、旧指标与历史趋势在折叠区，历史趋势窗口与新应用窗口分别标注。

原生 server 扩大同时请求排队容量；报告 GET 传输失败最多补读一次，POST/PUT 不自动重试。编辑失败案例时暂停该列表自动覆盖，避免丢失正在输入的内容。新增代理写路径仅为 `/failures/{id}/triage` 和 `/runs/{id}/cases/{scenario}/{repetition}/review` 的 PUT，仍要求 CSRF、原维护权限及 64KiB 上限。辅助评分默认关闭，打开会产生真实模型调用。

运行 `node --test tests/*.test.mjs` 和 `python -m unittest discover -s tests -p 'test_*.py'`；布局测试同时检查三个工作区的 DOM 边界与唯一 ID。后端行为、价格、配对区间及回滚说明见 Agent `docs/evaluation-analysis.md` 和 `docs/request-diagnostics.md`。回滚保留增量表/复核审计，旧中心仍可读取原报告。

## 反馈、评测集与评分校准

评测页展开“用户反馈、评测集与评分校准”：查看本人可见反馈；维护者可审核反馈，选择现有检查模板导入隔离回归，再通过失败案例回放验证。问题与回答引用标记为用户提交，不能替代原始调用证据。已导入的来源保持不变，人工审核不改变原报告或发布门禁。

同一区域按套件版本管理分类、难度、来源、回归/验收/训练用途和审核状态，保存携带 revision，过期冲突须刷新核对。新建评测的“本次用途”必须与已审核套件相符；训练素材不用于验收/回归。校准只计算同时存在有效模型评分和明确人工意见的样本，按模型及 rubric 版本分组，分歧可打开原报告；不是准确率或自动发布依据。

请求详情“查看反馈、审批与回归关联”读取本人已有证据，继续保留决策、ERP 和模型追踪各自鉴权。中心仅放行精确反馈审核 PUT、导入 POST、套件管理 PUT 及本人证据 GET；不开放助手登录或任意 API 写入。

## 刷新与持续异常

诊断区把原约 32 次独立指标 GET 合并为一次固定时间的 PromQL 查询；按 route 聚合后在浏览器分发，不对 P95 求平均。概览复用同批结果。基础设施的即时指标、准备指标及服务状态合并为另一批；该折叠区关闭时仅读取服务状态，不读旧指标和图表。展开后的历史趋势仍有 4 次独立范围查询。一个可见性调度器负责观测刷新，切换统计窗口会取消旧请求，并以代次检查拒绝迟到响应。隐藏页停止页面轮询；评测管理区只在展开/手动刷新读取，编辑中不会被定时覆盖。

原生 `serve.py` 每 30 秒执行一次固定的聚合采样，无用户凭据。`/telemetry/alerts` 返回持续失败率、慢请求、评测 worker 离线及排队等待规则与最近变化。默认失败率大于 10%、P95 大于 10 秒且五分钟至少 20 个完成样本，持续 120 秒；worker 少于 1 个持续 60 秒；最老排队超过 300 秒持续 120 秒。恢复同样需要连续有效采样，缺数据或超过 65 秒的采样间隙不累计持续时间，缺数据不会被当作恢复。

配置 `ALERT_WEBHOOK_URL` 后，触发和恢复会异步发送到企业微信机器人或通用 Webhook。企业微信仅允许官方 `qyapi.weixin.qq.com`；通用 Webhook 必须把目标主机写入 `ALERT_WEBHOOK_ALLOWED_HOSTS`。消息只包含规则、状态、聚合值、时间和聚合查询窗口，不包含用户、请求编号、问题或回答。提示词试用触发自动止损时，`agent_prompt_canary_auto_rollback_total` 会按同一通道通知。发送超时默认 5 秒、HTTP 层最多重试 3 次；发送失败不会中断采样或改写作息。

通知先写入 SQLite 持久化 Outbox，再按 `PENDING → SENDING → SENT/DEAD` 投递。进程重启会把中断的 `SENDING` 恢复为 `PENDING`；运行中超过 60 秒未完成的认领也会自动回收。默认最多尝试 5 次、指数退避，待发送容量 1000，同规则同状态默认冷却 300 秒；已结束记录保留 30 天且最多 5000 条。`eventKey` 唯一约束避免重复入队，Webhook 接收端仍应按该键幂等处理。`/telemetry/alerts` 的 `deliveries` 只展示最近状态、次数和错误类型，不暴露 payload 或 Webhook URL。Webhook 地址通常含密钥，只能放本机 `.env`，不要提交。

原生服务的 `/healthz` 同时检查采样新鲜度：首次成功采样前返回 503 `not_sampled`；距最近一次成功采样超过 90 秒返回 503 `sample_overdue`；恢复成功采样后回到 200。静态 Nginx 页面没有原生采样线程时仍使用自身的存活检查。

告警状态及最多 500 条转换持久化到 `%LOCALAPPDATA%/ChipSupply/observability/alerts.json`（Linux 为用户数据目录）；仅包含规则、聚合值与时间，无问题、回答和身份。重启后先显示未知，再通过新采样判断；默认界面最多显示最近 30 条。通知 Outbox 使用同目录 SQLite 文件，无需新增数据库服务。更改规则需修改 `alerts.py` 的固定规则并重启，`ops/prometheus/quality-alerts.yml` 提供相同触发阈值的独立 Prometheus 参考；Prometheus 自身的缺样/恢复语义不等同本地历史记录。静态 Nginx 部署未接入采样服务时明确显示未知，不伪造告警记录。

`.github/workflows/check.yml` 在 push / pull_request 自动执行 Node 测试、模块语法、原生代理/布局/告警测试、Python 编译和 `pip-audit`；Python 测试依赖固定在 `requirements.txt`，不需要模型、沙箱或私有连接。可选 `QUALITY_REPORT_PATH` 报告测试缺文件时单独跳过。

回滚中心代码前停止新原生服务，保留用户数据目录中的告警记录与 Agent 的反馈/治理增量表；旧页面忽略新增字段即可。参考 Dockerfile 同步新增模块用于独立部署，本地仍用原生进程和既有虚拟机。

## 静态发布边界与原生升级

`public-assets.json` 是有限前端发布清单：只开放首页、样式和首页脚本的完整 import 图（包括准备、治理、导航等模块）。根路径显式映射 `index.html`；GET/HEAD 使用同一检查，未知文件、源码、测试、配置、点文件、目录列表、编码别名、父路径段、反斜线及符号链接/Windows reparse 点均返回 404。查询参数可以作为资源版本，但不能改变文件路径。健康检查与固定 API/Prometheus 代理仍使用各自显式路由。新增模块时同时维护清单、Dockerfile 和 Nginx 精确资源集合；`tests/test_static_boundary.py` 验证 import 图、打包范围与 HTTP 拒绝行为一致。

原生和 Nginx 都返回 CSP、`nosniff`、禁止 iframe、无 Referrer 和最小权限策略头；新增页面或外部资源时必须同步检查 CSP。
原生升级复制匹配版本的 `serve.py`、`alerts.py`、`alert_notifications.py`、`alert_outbox.py`、`public-assets.json` 及全部清单资源；停止旧中心后，使用既有 `ops/start-observability.ps1` 启动并检查 `/healthz`、首页及全部批准模块。不要用通用 `http.server` 替代。SQLite 文件会按需创建，升级前正常停止服务；回退页面时保留发布清单、Outbox 数据库和静态拒绝逻辑。Nginx 参考禁用目录列表与链接，未知路径直接 404；本机不启动 Docker Desktop。HTTP 测试仅使用临时假配置内容；平台不允许创建真实符号链接时该项明确跳过，Windows reparse 属性拒绝仍单独验证。

用量覆盖和费用缺失事件现在使用所选窗口的 `sum(increase(counter[range]))`，与分路径统计共用一次批量查询及固定结束时间，支持五分钟、一小时和历史结束时间。显示浮点估算次数，保留 Prometheus 对采样及计数器重置的外推语义；用量分母为 known+missing 调用，partial/unavailable 仍按费用事件计数，两者不能合并成一个成功率。零调用显示不适用；缺任一覆盖指标显示未知；缺单价/用量不显示免费。其他分路径统计保持各自原口径。

持续慢请求告警的 P95 与至少 20 个样本门槛均只使用五分钟已结束 `success|failure` 请求，排除等待审批、取消、拒绝；仍为 P95 大于 10 秒持续 120 秒。原生与 Prometheus 参考规则同集合，缺采集和低样本不能使原生告警恢复。`tests/prometheus/monitoring.test.yml` 用固定混合状态、重置与低样本序列验证规则，可用 `promtool check rules ops/prometheus/quality-alerts.yml`、`promtool test rules tests/prometheus/monitoring.test.yml` 离线运行，不制造真实流量。CI 在 Linux 执行规则测试，并在 Linux/Windows 执行全部 Node/Python 测试。

标准采购比价与轻量查询分别使用首答直方图计算五分钟 P95，初始目标分别为 5 秒和 10 秒。每条路径至少有 20 次首答，超过目标连续 120 秒后触发。聚合全程耗时正常时，单条路径仍可触发告警。

在“需要关注的变化”或“触发与恢复记录”点击“查看当时请求”，即可查看采样时的五分钟窗口。首答告警筛选相同路径中有首答的请求，按首答等待时间降序。失败告警筛选失败请求，慢告警筛选超过规则目标的已结束请求。默认范围仍由本人身份决定，跨账号查询需要诊断权限。聚合时间按 Prometheus 查询时刻固定，明细按请求完成时刻查询。旧告警记录没有固定采样窗口，旧请求记录仍使用其原入库时间。采集不同步、权限范围及历史留存都可能使明细少于聚合样本。点击首答案或全程指标分别按对应耗时排序。

评测中心的“查看历次评测趋势”支持按套件、近期运行数和指标筛选。每个点对应一份冻结报告。通过率按样本计算，测试数据、执行环境等口径发生变化后另起一段。P95 需要完整耗时覆盖，费用需要完整的同币种计价依据，变化或缺失处会断开。反复失败场景按有效的运行次数统计。

评测运行列表、报告和校准分别有可取消读取域；过期成功、失败、清理和轮询均无法更新当前选择。列表晚到保留用户选择及深链接；页面离开或隐藏时停止读取，返回后读取当前报告。校准忙碌时只保留最后选择，A→B→C 最终读取 C，最多一个传输在执行。反馈/套件读取与写入忙碌状态分开，手动刷新保留未保存草稿；写入只提交一次、携带原 revision，不因读取取消而重试，结果提示属于原表单，成功后刷新最新目标。传输失败的读取仍仅按原策略补读一次。

`node --test tests/quality-read-races.test.mjs tests/monitoring-window.test.mjs` 验证实际报告/校准 API 编排。`tests/browser/read-races.js` 可在独立 QA 页执行，全部写请求均由该页拦截并返回合成结果，覆盖晚到 A 错误、旧列表、A→B→C 校准、草稿保留、提交时离开与返回；脚本不会创建评测或调用模型。桌面及 390px 各执行一次，并记录返回检查数。


### 虚拟机上的跳转地址

从虚拟机地址打开观测中心时，跳转链接默认沿用当前页面的协议和主机名，按服务选择端口。
如果浏览器访问服务需要独立域名或端口，原生服务启动前可以设置
`GRAFANA_PUBLIC_URL`、`PROMETHEUS_PUBLIC_URL`、`RABBITMQ_PUBLIC_URL`、
`ASSISTANT_PUBLIC_URL`、`ERP_PUBLIC_URL`、`HIGRESS_PUBLIC_URL`、`NACOS_PUBLIC_URL` 和 `LANGFUSE_PUBLIC_URL`。
助手也支持已有的 `ASSISTANT_URL` 和 `FRONTEND_PORT`。

Nginx 部署可把只含公开地址的 JSON 文件只读挂载到 `/usr/share/nginx/html/dashboard-links.json`。
例如 `{"grafanaUrl":"https://grafana.example.org","prometheusUrl":"http://vm.example.org:9090"}`。
其他键为 `rabbitmqUrl`、`assistantUrl`、`erpUrl`、`higressUrl`、`nacosUrl` 和 `langfuseUrl`。
浏览器通过 `/telemetry/links` 读取配置。只填写 HTTP 或 HTTPS 源地址，不含账号、密码、路径或查询参数。
