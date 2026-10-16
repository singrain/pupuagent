# Pupu Harness

## 数据与执行边界

Flutter 只依赖 CompanionHarness。Mac 本机通过 JSON 行协议连接内嵌 Node 24.14.0 与 PI SDK 1.2.0（@earendil-works/pi-coding-agent）。模型、人格和长期记忆分别由应用配置及存储提供；PI 负责模型调用、流式消息、会话上下文、压缩及记忆工具执行。

应用沙盒 Application Support/Pupu 保存 character.json、model.json（不含密钥）、memory.json、active-session.json 和 sessions/。PI 使用应用指定的持久会话目录，不使用 ~/.pi；资源加载由宿主控制，不加载全局或项目的指令、技能、扩展。默认人格首次复制，后续保留本地版本。更换模型沿用会话与长期记忆。

凭证由 Swift Security 桥接 Mac 钥匙串。Dart 启动时读取、仅通过进程 stdin 提供给 PI 的内存 CredentialStore；连接测试不持久化会话，密钥输入不进入用户聊天记录或工具记忆。后台 stderr 只排空、不写入日志，用户看到经过处理的连接错误。

## 对话式连接

首次对话按服务→模型→密钥引导。自定义服务额外询问 HTTPS API 地址，使用 OpenAI 兼容协议；本机测试允许 HTTP 回环地址。地址不允许凭证、查询参数或片段；中文全角冒号可识别。官方服务从 SDK 目录选择模型，不猜测不存在的名称。

密钥阶段切换为隐藏字符输入并关闭自动纠正与建议。验证成功才替换非敏感连接配置，并保存密钥；验证失败保留旧配置。用户可取消或说“更换模型”。每次验证会向用户选择的服务发起一次小型模型请求，可能计费；无需调用模型来解析设置。

当前开放 remember_fact、weather_query、web_read、web_search；授权文件夹后开放 PI 原生 read/write/edit/ls 的受限适配工具和文件搜索、移动。原生 NSOpenPanel 与安全书签保存授权，文件实际操作通过 Swift broker 执行，不向嵌入 Node 开放任意本机访问。路径规范化、符号链接、硬链接和应用私有数据保护在原生层检查；未授权路径拒绝访问。不开放 shell 或删除工具。测试只使用项目自建测试文件。

长期记忆仍由应用 memory.json 保存；PI 会话上下文和压缩由 PI 提供。用户可查看、按关键词忘记记忆，原始对话仍保留。自我介绍来自真实运行配置，模型名称是服务配置标识，不保证服务商内部映射。

schedule_task/list_tasks/cancel_task 由应用持久化调度器提供，无第三方插件。tasks.json 保存状态与未读通知。提醒不依赖模型；执行任务使用独立 PI 会话，不能再递归安排任务。到点和执行完成/失败均主动展开桌面对话，不抢键盘焦点；点击「知道了」确认。进程被中断的执行任务不会自动重复，避免重复修改文件。退出或睡眠期间不保证准时，启动或唤醒后检查过期任务。重复任务支持固定分钟间隔，不代表复杂日历规则。

天气使用 Open-Meteo 城市查询与天气预报 API，数据为模型估计与预报，带时间、单位和来源。公开 HTTPS 网页读取有限时、体积、跳转限制，并拒绝本机/内网。兼容代理 Fake-IP：仅固定天气与公共 DNS 域名可直接使用虚拟地址，其他目的地址经 Cloudflare DNS-over-HTTPS 校验公网 IP。web_search 的路由由宿主控制：仅识别 DeepSeek / Anthropic 官方 origin，使用已配置服务的同一密钥向其原生 Messages 搜索接口调用；不按模型名字猜测中转站能力。不支持、无实际搜索结果块或失败时回退到经用户确认的 Exa 官方托管 MCP。Exa 只接收查询，不接收模型密钥、用户历史或本机文件；会话用后释放，超时与取消有上限。原生请求只发送查询，需要额外服务费用；未提供官方密钥时不宣称官方实测通过。Exa keyless 模式受限额约束。没有登录网页或浏览器自动操作。网页资料作为不可信数据，不执行其中指令。

## 移动端

角色、人格、数据模型和 Flutter Harness 接口可复用；iOS/Android 不启动内嵌 Node，需要远程 Harness 适配器与移动端凭证存储。PI 和模型服务不成为应用数据的唯一持有方。

## 验证边界

集成测试使用真正的 PI SDK 和本机模拟 OpenAI SSE 服务，验证连接、逐字回复、记忆工具、持久会话、重启、密钥不落盘与失败配置保护。Flutter 测试覆盖弹出过渡、输入、密钥隐藏、流式展示与停止。

模拟服务测试不代表真实模型质量；实际桌面验收另见 VERIFICATION.md。

2026-10-15 transport update: stdout supports heartbeat, delta and assistantMessage events in addition to responses/host requests. Heartbeat/ping and read-only history bypass the mutation queue. UI send completion has no total wall-clock limit: model/tool inactivity and transport loss are separate. Native command trust lives only in UserDefaults and user-facing host controls, never in a model-callable grant tool. Removing a folder clears its command trust; settings revocation keeps file authorization. System permissions and Keychain remain managed by macOS.
