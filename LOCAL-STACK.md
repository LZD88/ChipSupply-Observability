# 芯链采购平台本地架构与观测

这套本地栈把供应链平台、采购 Agent、MCP、MySQL、Redis、RabbitMQ、OpenTelemetry、Prometheus、Tempo、Grafana 与独立可观测性中心组合成一个可演示的完整系统。

## 已落地能力

- Redis cache-aside 缓存物料、供应商和库存热点数据；热点库存写入使用带 TTL 的分布式锁，Redis 异常时退化到数据库原子更新。
- 库存同时使用 `version` 乐观锁与 `current_quantity >= quantity` 条件扣减，避免并发覆盖和超卖。
- 订单创建支持 `Idempotency-Key`：相同键和相同内容复用首次结果，相同键和不同内容直接拒绝。
- 领域事件和 `outbox_event` 在同一 MySQL 事务落库，再通过 Publisher Confirm 投递 RabbitMQ Topic Exchange；业务队列持久化，失败指数退避，消费端用数据库唯一键去重，重试耗尽进入 DLQ。
- Agent 到 ERP 传播 `X-Trace-Id` 与 W3C `traceparent`；Java 与 FastAPI 通过 OTLP 上报到 Collector，再写入 Tempo。
- Prometheus 采集 Java/Micrometer 与 Agent 指标；Grafana 自动装载“芯链采购平台 · Agent 与业务稳定性”看板。
- Agent 指标包含耗时、首 Token、成功率、活跃请求、工具调用、输入/输出 Token 与可配置价格下的估算成本。
- 创建订单接口带共享限流；MCP HTTP 客户端有分段超时、指数退避、5 次失败熔断 30 秒，只有幂等写请求允许重试。

## 一键启动

在 Linux 虚拟机内将观测中心、助手和 ERP 仓库放在同一级目录。进入观测仓根目录，将 `.env.example` 复制为 `.env`。使用独立随机密码，签名密钥 `MCP_INVOCATION_SIGNING_SECRET` 至少 32 字节。只在虚拟机使用 Docker Engine，启动器不调用 Windows Docker Desktop。

| 组合 | 常驻 | 新增能力 | 额外服务的内存上限 |
|---|---:|---|---:|
| daily | 7 | 在线 MySQL、Redis、RabbitMQ、ERP、MCP、助手前后端 | 沿用原配置 |
| evaluation | 13 | 加独立评测库、评测 API、Worker、提示词发布、Prometheus、观测中心 | 3424 MiB |
| full | 16 | 再加 Tempo、OpenTelemetry Collector、Grafana，开启链路上报 | 另加 1152 MiB |

常驻数不含初始化容器，三个组合分别有 2、4、4 个一次性初始化任务。上限是新增服务的配置值之和，不代表实测占用，也不包括沙箱、Nacos、Langfuse 或单独配置的网关。默认 `docker compose up` 仅选择日常组件。评测与完整组合需设置 `EVALUATION_MYSQL_ROOT_PASSWORD`、`EVALUATION_DB_PASSWORD`、`EVALUATION_API_DB_PASSWORD`、`EVALUATION_RELEASE_DB_PASSWORD`、`EVALUATION_SOURCE_PASSWORD` 和 `RELEASE_SOURCE_PASSWORD`。完整观测另需 `GRAFANA_ADMIN_PASSWORD`。

```sh
python3 ops/vm_stack.py daily plan
python3 ops/vm_stack.py evaluation dry-run
python3 ops/vm_stack.py evaluation up
python3 ops/vm_stack.py evaluation status
```

- 用 `daily`、`evaluation` 或 `full` 选定组合。`plan` 检查依赖并输出服务和限制，不打印配置中的密钥。`dry-run` 使用 Compose 的模拟创建，不下载镜像、不执行迁移。单独校验日常配置时可运行 `docker compose config --quiet`。一次性任务的真实完成状态由 `up` 等待。`status` 列出服务和实际内存用量。
- 启动不会自动关闭已有服务。从完整组合切回日常时，先确认队列没有执行中的任务，在同一项目下按需用 `docker compose --profile full stop` 停止本栈，再启动目标组合。保留数据卷，勿影响虚拟机内其他项目。
- 按需设置 `APP_CAPABILITY_BOOTSTRAP=reviewer=evaluation:view,maintainer=evaluation:view|evaluation:maintain`。审批和发布账号分配独立权限。观测中心 3002 的用时导入需要 `procurement:import`。

`agent-schema-init` 使用部署数据库管理员建表后退出。`decision-db-bootstrap` 只为 `chipchain_mcp` 授予决策、事件、认领记录和审计所需权限。
`evaluation-db-bootstrap` 创建独立评测表和角色，`evaluation-source-bootstrap` 在在线库单独配置受限来源账号。两者都不阻塞助手与 MCP。旧数据需先按助手仓库 `docs/evaluation-database.md` 停写、复制、校验，再启用新实例。
`chipchain_evaluation` 仅获得读取版本、处理队列、记录心跳、写入结果与审计所需的权限。worker 不配置 `JAVA_API_*`、`ERP_MCP_URL` 或 `ERP_API_TOKEN`，工作流订单调用只进入
模拟器。首次注册 bootstrap 名单中的用户后，重启 `agent-api` 一次以应用授权。

评测 API 的容器地址为 `http://evaluation-api:8091`。它通过受限源账号核对会话和权限，最多使用两个在线连接。任务与结果写入独立的 `evaluation-mysql`，评测池默认 3 个连接，`EVALUATION_API_POOL_SIZE` 可设 1–8。Worker 只连接评测库。离线规则和工作流运行无需模型密钥。只有需要直连模型的任务才为 Worker 单独设置 `EVALUATION_MODEL_API_KEY`，未配置时不会复用在线密钥。在线账号服务故障时无法登录评测，已入队任务仍能执行。评测库故障不阻塞聊天。

Windows 上已分别启动 Agent API（8090）和 ERP（8082）时，可单独接入观测：

```powershell
powershell -ExecutionPolicy Bypass -File .\ops\start-observability.ps1
```

该命令下载并校验 Prometheus，使用本机采集配置启动 `9090`，并在 `3002`
启动带指标代理的看板。数据和日志保存在 `%LOCALAPPDATA%\ChipSupply\observability`。
普通 `python -m http.server` 不支持看板需要的 `/prometheus/` 代理，请先停止旧静态服务器。

启动后访问：

- 供应链平台：<http://localhost:8082>
- 采购助手：<http://localhost:3000>
- Agent 指标：<http://localhost:8090/metrics>
- ERP 指标：<http://localhost:8082/actuator/prometheus>
- Prometheus：<http://localhost:9090>
- Grafana：<http://localhost:3001>，看板位于“芯链采购平台”目录
- 可观测性中心：<http://localhost:3002>，分别展示实时运行指标与持久化“决策质量”评测证据
- RabbitMQ 管理台：<http://localhost:15672>
- Trace：在 Grafana Explore 中选择 Tempo，根据 Trace ID 查询

Redis 仅承担缓存与热点库存锁。Redis、RabbitMQ 或监控组件短时不可用不会阻断订单、库存等核心业务；待投递事件保留在 MySQL Outbox，RabbitMQ 恢复后继续发布。

## 决策质量演示

登录采购助手后，在浏览器保持同一主机名（建议都使用 `localhost`），再打开可观测性中心并切换
“决策质量”。HttpOnly 登录 Cookie 的路径为 `/api`，浏览器会将它发给同源质量代理；Nginx
只允许 GET/HEAD，并返回 `Cache-Control: no-store`。

默认套件与本地/CI 运行命令见 Agent 仓库 `docs/evaluation-system.md`。创建运行后，
`evaluation-worker` 从 MySQL 原子领取任务并增量写入场景结果。页面应显示 suite/version、环境、
状态、每项指标分子/分母、当前基线和场景钻取。停止 Prometheus 或 Tempo 后刷新页面，相应实时
链接显示不可用，但已存评测报告继续显示。
