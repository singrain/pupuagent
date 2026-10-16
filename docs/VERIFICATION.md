# pupu 0.1 原型验收记录

日期：2026-10-13（北京时间）

## 当前 PI 版本（2026-10-14）

- 已接入 PI SDK 1.2.0 与内嵌 Node 24.14.0；应用沙盒与网络客户端授权保留。
- 首次设置通过聊天选择服务、模型、密钥；自定义兼容地址支持中文全角冒号。桌面截图确认密钥隐藏，且不出现在聊天文本里。
- 真正 PI SDK 配合本机模拟 SSE 服务的三个集成测试通过：流式回复、记忆工具、持久对话重启、错误配置保护、密钥不落盘与 URL 校验。
- Flutter 静态检查与五个交互、密钥隐藏、停止及渲染测试通过；最新 Release 构建和签名校验通过。
- 实际 Mac 应用完成本机模拟服务连接，Mac 钥匙串保存成功；调用记忆工具后在界面查看到保存结果。
- 实际退出 / 重启后无需再次输入密钥，仍可查看记忆并通过 PI 继续对话。检查应用数据文件确认没有测试密钥明文。
- 桌面验收发现 Node 的 `--jitless` 参数使模型网络请求失败，改回标准运行参数后完整流程通过；未取消 App Sandbox。
- 桌面验收模拟配置、临时记忆、测试对话与一次性钥匙串项均已核对并移除；正式人格数据保留。最新版恢复首次连接状态。
- 上述为早期版本验证；新增能力的检查范围见文末。

下面的本地预览及形象记录属于此前版本；当前能力以本节为准。

## 已通过

- Flutter 静态检查无问题，三个交互与渲染测试全部通过。
- Harness：当前会话名字记忆、休息状态、新会话不继承名字。
- 自动界面测试：点击打开、输入并发送、思考状态、本地回应、收起，无布局异常。
- 桌面尺寸渲染：380 × 524 窗口，无溢出；预览加载中文及图标字体并人工查看。
- macOS Release 编译成功，最新应用约 41.1 MB。
- 实际进程启动，Metal 渲染后端运行。
- 原生尺寸诊断确认：visible=true，window=(380,524)，content=(380,524)，角色命中区域已注册。
- 解锁后实际查看角色和对话卡片，点击展开成功。
- 最新版本连续输入 `hello`、`second` 并回车发送，均得到本地回应；输入焦点保持在文本框。
- 2026-10-14 用户确认：真实中文输入法输入及发送均正常。
- 2026-10-14 角色缩为原尺寸的 60%，绘制区域 120 × 108，命中椭圆约 97 × 87；最新 Release 已启动，实际点击小角色展开、收起聊天均通过。静态检查和三个测试再次通过。
- 2026-10-14 按确认参考调整为更宽圆的身体、柔和蓝色明暗、较饱满的椭圆眼睛和两侧小手；静态检查与三个测试通过，Release 编译成功。`/Applications/pupu.app` 启动链接已创建并成功启动新版，实际窗口截图确认新形象显示。
- 2026-10-14 原生鼠标事件驱动拖动，四边吸附计算、半身可见、负坐标屏幕、聊天恢复和拖动边界计算通过。静态检查、三个 Flutter 测试及 Release 编译通过。实际拖动日志确认窗口移动到右边缘并吸附；收起后截图确认右半角色隐藏，点击露出的部分可打开、收起聊天。四方向的实际手感、Dock 与菜单栏遮挡、多屏接缝仍需体验。
- 快捷开心互动在桌面验收中得到对应回应。
- 打开对话时窗口保持接收点击，避免透明点击穿透与文本输入抢焦点。收起时恢复角色之外的穿透。
- 工具链、依赖缓存、SwiftPM / Swift / Clang 缓存、DerivedData、临时文件与应用均在移动硬盘。
- 成功构建后自动清理，只保留最新 Release 应用；移除旧模式产品、中间文件、临时文件和不使用的缓存副本。

2026-10-14 吸边复查：移除 Flutter 通道和定时器对拖动起止的重复控制，改由原生按下 / 拖动 / 松手统一处理。可用桌面边界配合 Flutter 裁剪，避免角色进入 Dock 或菜单栏。实际日志与截图确认右、上、下、左四边吸附，右→上、上→下、下→左均能从边缘拖出；左侧露出部分点击展开完整聊天、收起恢复半头也通过；展开聊天时拖动会收起卡片，且窗口继续移动。静态检查、三个 Flutter 测试和最新 Release 编译通过。

最新范围（2026-10-14）：仅左右吸附，上下不再吸附。改用实际轮廓到边缘 16 点阈值；取消不可靠的窗口隐式位置动画，先准确放置再切换专门左右探头姿势，保留双眼、小嘴及扒边小手。左右截图和日志确认探头与边缘对齐；实际离边约 31 点不吸附、约 10 点触发吸附；展开 / 收起聊天能恢复探头。0 / 8 / 16 / 17 / 28 点临界距离、上下不吸附与垂直完整可见的位置测试通过；浮点坐标断言使用 0.001 点容差。静态检查、三个 Flutter 测试及最新 Release 编译通过。此前四边行为记录为历史版本，不代表当前范围。

探头姿势再次调整（2026-10-14）：按用户要求将头及五官横向旋转，两只小手分别固定在侧边框上下位置；头轻微晃动、双手不随头移动。左右实际窗口截图已确认，静态检查、三个 Flutter 测试及最新 Release 编译通过。

点击弹出过渡（2026-10-14）：原生窗口用约 240 ms 的逐帧缓出滑动从侧边回到可用桌面，完成后再展开对话；角色姿势用 160 ms 渐变切换，对话卡片用 220 ms 淡入、轻微上移及缩放。弹出期间重复点击只发起一次过渡。静态检查、四个 Flutter 测试及 Release 编译通过，实际左右探头均可点击展开并收起恢复原位；右侧展开后直接输入 `hello` 并回车得到本地回应，左侧反复开合正常。自动截图确认动画结束后的角色及卡片无裁切；主观流畅度仍以用户实际体验为准。

## 尚待确认

- 中文粘贴尚未单独验收；中文输入法与发送已由用户确认。
- 多屏接缝、动态隐藏 / 调整 Dock 后的边界变化、全屏空间及主观拖动手感仍需进一步体验。
- 待机透明区域在其他应用上的点击穿透、菜单栏隐藏 / 唤出、多个桌面与全屏应用的完整行为，尚未完成逐项验收。

## 存储边界

使用 `scripts/build.sh` 构建，会覆盖同一份应用，成功后清理可再生输出。失败时保留诊断。清理范围严格限制在本项目的 `build/` 与 `.dev/`，不触及源码、设计参考或本机开发环境。

用户要求的 `/Applications/pupu.app` 启动链接指向移动硬盘上的最新应用，未在本机复制应用包；移动硬盘需保持连接。不修改原有 SDK 或全局 Xcode 配置。少量 macOS / Xcode 系统日志、运行时容器与系统偏好无法保证全部重定向。

历史预览图使用独立的本地规则测试 Harness，是实际 Flutter 绘制输出，非完整桌面截图；当前正式版本使用 PI，详情见 HARNESS.md。

2026-10-14 文件、持久任务与联网增量：

- PI 真 SDK 集成与工具测试 11 项通过：测试文件读写、编辑、搜索、移动，越界与符号链接拒绝，持久提醒和通知确认，任务成功/失败，重启恢复，独立任务会话，旧会话新增工具，以及天气工具调用。只操作测试自己创建的文件。
- Flutter 6 项测试通过，包含主动提醒展开、不抢输入焦点、确认后恢复对话；静态分析通过。
- 原生文件桥接、安全书签已编译；保留离线磁盘书签。真实 NSOpenPanel 授权后的桌面文件操作尚未验收。
- 桌面实际确认配置模型 deepseek-v4.1-flash、PI SDK 1.2.0 和能力说明。首次真实天气对话暴露旧会话沿用旧工具清单的问题；已修复并增加真 SDK 回归检查，不把首次失败记作成功。
- 直接联网实测 Open-Meteo 返回深圳当前天气和三日预报，example.com 网页读取成功。兼容本机 Fake-IP 代理；数据带来源、时间与单位。未接通用搜索引擎。
- 重启后钥匙串等待系统授权，桌面检查超时；进程采样确认等待 SecItemCopyMatching。已将读取移到后台避免阻塞界面，用户配置、密钥、记忆和历史未清空。待用户完成系统授权后继续真实天气对话、桌面提醒及原生文件桥接验收。
- 没有安装第三方插件。定时任务仅在 app 运行时检查，退出/睡眠期间不保证准时。

钥匙串首次授权后的追加检查：

- 真实模型仍受到旧会话内旧系统提示影响，误报无工具。现将每次请求的系统提示投影为当前宿主唯一权威提示，同时重设工具清单；磁盘会话历史不删除、不重写。11 项 PI 测试通过，新增断言确认恢复会话只含一个有效系统提示。
- 提取当前 Swift 原生文件桥接实现，在自建 UUID 测试目录验证读取、写入、列出、移动，越界路径、符号链接、硬链接和应用数据写入拒绝；测试哨兵文件未改变。这个验证不替代沙盒 NSOpenPanel 授权后的完整对话验收。
- 更新后的唯一应用已重新启动，角色与聊天窗口可正常显示，等待系统授权时界面仍可交互。应用签名更新再次触发钥匙串提示，已请求用户完成当前提示；真实天气对话、主动提醒和授权目录端到端验收仍待完成。

最终桌面端到端验收（2026-10-14，系统授权完成后）：

- 真实配置模型调用 weather_query 成功。PI 工具记录确认 Open-Meteo 返回深圳天气（18:15 数据，18:22 拉取），并输出来源和时间。旧历史曾使模型拒绝英文测试请求；随后实际天气工具已调用，不能据此断言模型每次都可靠选工具。
- 自建 8 秒提醒持久化成功；对话收起后主动展开「到点提醒」，焦点仍在容器，点击「知道了」恢复原对话，持久通知已确认。
- NSOpenPanel 仅授权 .dev/qa/pupu-file-test；真实 PI 经 Swift 沙盒桥接读取、写入 pupu-test.txt 并回读成功。唯一测试文件先写为 Pupu file test passed，再由定时 action 改为 Pupu scheduled action passed；未改动或删除本机真实用户文件。
- 定时 action 使用独立会话修改测试文件并核对成功；另一次只读测试在聊天收起后主动弹出「任务结果」。两条仅测试用通知均已点击确认。
- 实测暴露并行 schedule_task/cancel_task 共用 JSON 临时文件引发 rename ENOENT；已将同一路径写入串行化，新增并行创建 12 任务并取消 6 任务、重启恢复状态的回归验证。后台测试总计 12 项通过。
- 测试数据保留为完成/取消的任务历史，不删除用户数据。测试目录授权只涉及这一个自建文件夹。

最终并行保存修复已更新到应用包并重新启动；签名检查通过。原生界面可显示，启动时若 macOS 再次提示钥匙串访问，仍需用户在系统弹窗中授权。该提示不影响上述已完成的真实端到端验收记录。

2026-10-14 原生搜索优先与快捷入口：

- 按用户确认接入 Exa 官方托管 MCP，无需安装插件或新增 SDK 依赖。真实 Exa 检索已返回深圳科技新闻的来源链接和日期。
- 支持 DeepSeek / Anthropic 官方接口的原生 web search；本次缺少对应官方接口凭据，原生成功、原生失败转 Exa、无真实搜索结果时转 Exa均为模拟响应测试，不记作原生联网实测。当前通过 OpenCode Go 配置的 DeepSeek 模型走 Exa，不根据模型名称误认官方搜索能力。
- 搜索只发送查询；模型凭据仅用于匹配的官方接口，不发送给 Exa。返回实际搜索后端与检索时间，并要求核对新闻日期和真实来源。
- 普通对话快捷入口恢复为八项，可横向滚动；跳一下和休息一下直接触发本地互动。模型设置过程保留当前步骤的专属选项。
- 后台 18 项测试通过，包含真实 PI SDK 调用搜索工具及恢复快捷入口；Flutter 7 项测试通过，包含横向滑动后点击被遮挡的入口；静态分析与 Release 构建通过。
- 最新应用已覆盖移动硬盘上的同一路径并启动；本机 Applications 仍为启动链接。桌面显示角色和聊天卡片正常，当前等待本次签名更新后的系统钥匙串授权，尚未完成最新版桌面搜索及实际滑动验收。

系统授权后的追加验收（2026-10-14 19:12，北京时间）：

- 实际模型恢复就绪。桌面显示全部八项快捷入口，但原版默认滚动行为不接收鼠标拖动；现为快捷栏显式启用鼠标、触控板和触摸拖动，回归测试改用真实 mouse 指针类型，Flutter 7 项通过，静态分析通过。
- 实际英文新闻请求触发 web_search，PI 会话记录确认调用 Exa；服务这次返回免密钥 MCP rate limit，没有新闻结果。模型诚实报告检索失败；不把该次请求记作搜索成功。
- Exa 限额通知曾作为普通文本结果返回，现明确抛出 EXA_RATE_LIMIT，使工具和后台任务正确识别失败；新增回归检查。后台 19 项测试通过。
- Exa 早前真实请求成功、本次限额失败分别保留。尚未接 Exa 私有密钥，也没有擅自接入其他第三方搜索。

鼠标拖动补丁 Release 已构建、签名检查通过，清理 32 项可再生产物，仍只保留同一份最新应用。通过原生桌面工具重新启动成功；本次补丁重新签名再次触发钥匙串授权，最终桌面 mouse 拖动检查等待系统授权。未修改保存的模型配置、密钥、记忆或用户文件。

鼠标快捷栏最终桌面验收（2026-10-14，第二次系统授权完成后）：

- 最新正式应用恢复模型就绪；鼠标从快捷栏右向左拖动，实际截图显示「设置模型」「你的能力」「取消文件授权」。点击「你的能力」得到当前 PI、配置模型与工具范围说明，验证滑动后入口可点击。
- 鼠标向右拖回，实际截图重新显示「跳一下」「休息一下」「查看记忆」；点击「跳一下」得到本地小弹跳回应。拖动没有误触按钮。
- 桌面鼠标双向滑动和滑动后点击验收完成。本轮不再重新构建，避免无必要的签名更新。搜索限制仍为前述 Exa 免密钥额度受限；未将新闻检索失败记作成功。

2026-10-14 内页返回与 Markdown：

- 记忆、任务、能力、模型设置等内页保存进入前的聊天内容；叉返回原聊天，主页叉仍收起。返回配置内页时向 Harness 取消未完成的设置；返回时的过期异步回复不会覆盖已恢复的聊天。通知叉确认并回到原页面。
- 本地 Markdown 渲染覆盖普通回复、流式回复和通知，支持可选择文本、标题、强调、列表、链接、引用、代码及表格；代码块横向滚动。仅主动点击 HTTP(S) 链接时打开系统浏览器，拒绝携带凭据或非网页协议的链接，不自动读取图片或本机文件。
- Flutter 10 项原套件测试通过，新增内页返回、延迟回复及 Markdown/链接检查；另 1 项窄卡片长代码、表格和未完成流式 Markdown 布局测试通过。静态分析通过。
- 最新 Release 构建、签名通过，清理 33 项可再生产物，仅覆盖移动硬盘上的唯一应用。正在做最终桌面检查。

系统授权后的实际桌面检查：查看记忆进入「记忆」内页，点叉后卡片保持打开、原聊天问候恢复。滑动后进入「设置模型」，点叉恢复普通快捷入口与原聊天，未选择服务、提交密钥或替换配置。最新版已正常启动；实际 Markdown 模型回复检查进行中。

最终桌面验收完成：实际模型返回 Markdown 示例，截图确认标题、粗体、列表、行内代码和蓝色下划线链接已经解析，长回复滚动正常，源码代码块保持字面文本。再次进入记忆后点叉，恢复此前真实模型的完整回复与原用户消息，窗口保持展开；再点主页叉收起角色对话。没有读取或修改本机真实文件、提交配置或保存新密钥；未实际点击测试链接打开浏览器，链接回调已在组件测试检查，原生打开处理已编译。

2026-10-14 大窗口及多会话：

- 同一原生窗口在桌面浮窗与普通可调整尺寸窗口之间切换；大窗口左侧历史与新对话，右侧完整聊天，Pupu 固定在右下角。回到桌面恢复原位置；系统关闭按钮在大窗口中返回小窗，不终止应用。
- 复用 PI SessionManager：历史按会话 ID 读取完整分支，恢复旧聊天继续使用原会话；新会话持久化空会话头并独立上下文。人格、长期记忆和配置共用；后台任务会话只读。对界面只返回文本回答与用户消息，不展示系统提示、思考或工具调用内部参数。
- 后台 21 项测试通过，包含真实 PI SDK 新会话隔离、旧会话恢复、切换模型后旧上下文仍正确、共享长期记忆；仅使用自建测试目录和本机模拟服务。
- Flutter 12 项测试通过，覆盖大窗口中的历史选择、在选中会话发送、任务只读、新对话、Pupu 持续显示与回到小窗。静态分析通过。实际桌面验收待最新版启动后进行。

第一轮桌面检查：已实际展开普通 Mac 大窗口，截图确认左侧会话栏、宽对话卡片及右下角 Pupu。系统 close button 的自动操作会直接调用 NSWindow.close，绕过 performClose 并导致旧版本退出；已为直接 close 同样加入返回小窗处理，正在编译补丁。最终历史验收仍等待系统钥匙串授权，尚未宣称通过。

原生关闭路径补丁构建通过，清理 28 项可再生产物。实际再次展开并点击系统 close button，回到 380×524 桌面卡片，聊天仍展开；关闭前后 Pupu 进程保持 PID 31129，确认没有退出或重启。待系统钥匙串授权后验收真实历史列表及继续会话。

系统授权后的真实历史验收：历史列表显示原聊天「在吗」及此前测试任务；打开 Pupu QA action 显示原任务结果，输入框只读。点击新对话后发送无工具、无记忆保存的安全测试，真实模型回复 TEST READY；切回原聊天再切回测试会话，内容正确恢复。缩回小窗追问刚才的两个词，模型正确回答 TEST READY，验证同一会话连续上下文。没有修改或删除用户文件、记忆、模型配置。

验收发现长历史默认可能停在中段，现改为反向列表并保持视觉时间顺序，新消息位置固定在滚动起点；用户浏览旧内容时不强制跳回。空会话统一显示「新对话」。80 条旧消息的长历史组件测试通过，空会话命名后台测试通过；静态分析通过。最终补丁构建和桌面定位检查进行中。

最终修复版：Flutter 12 项测试及静态分析再次通过，Release 构建与签名通过，清理 34 项可再生产物。新版启动后直接显示大脑已连接，本次没有额外钥匙串授权阻塞。实际展开大窗口，测试会话最新追问和回复正确显示；切回原「在吗」长历史后直接定位最新 Markdown 回复末尾，确认不再停在中段。当前已恢复原普通会话，保留大窗口供用户查看，右下角 Pupu 可见；所有测试历史保留，不删除用户数据。

2026-10-14 大窗口视觉优化：使用浅灰侧栏、白色无阴影正文区，限制内容宽度为 800（含两侧留白），会话单行标题及轻量选中状态；系统字体明确添加 PingFang SC 中文回退，减少字号和粗体层级。扩展/返回/发送/侧栏及快捷入口使用同一套本地矢量线条图标，无新增第三方服务或字体依赖；右下角 Pupu 缩至 64×58。Flutter 12 项交互及布局测试通过，静态分析通过，真实桌面视觉检查待最新构建。Codex 自身窗口被桌面工具访问规则禁止，未绕过；依据用户指定的 Codex 布局风格优化。

真实大窗口及系统 zoom 放大检查：浅灰侧栏、白底内容、细线图标、黑色圆形发送按钮及小尺寸 Pupu 已正确显示；放大窗口后正文宽度保持限制、输入框与角色保持可见。另修正标题区弹性布局，使返回按钮固定在正文右侧，并将用户消息改为靠右浅灰气泡。最终 12 项 Flutter 测试与静态分析再次通过。当前系统请求新版应用读取原密钥，已请求用户自行授权；真实会话在新布局中的最终检查等待授权。

最终视觉版 Release 构建、签名通过，清理 32 项可再生产物；应用已重启并展开大窗口。实际截图确认返回图标已在正文右侧、黑色发送按钮、统一线条图标和右下角小 Pupu 均正确显示。钥匙串授权仍待用户完成，暂不能验收旧会话内容在最终视觉版中的显示；未改动真实用户文件或会话数据。

2026-10-14 移除大窗口顶栏：原生窗口启用 fullSizeContentView、透明标题栏并隐藏窗口标题；保留 Mac 窗口按钮。Flutter 大窗口取消独立会话标题/状态行，返回桌面及内页返回按钮移至右下角。侧栏 logo 区支持原生窗口拖动，桌面宠物拖动逻辑保持原样。Flutter 12 项测试、静态分析通过，实际原生效果待最终构建检查。

无顶栏版 Release 构建及签名通过，清理 32 项可再生产物；实际截图确认原黑色系统标题栏与内部会话标题行均已移除，内容从窗口顶部开始。右下角返回按钮实际点击成功回到桌面卡片，再次展开成功，当前留在大窗口供查看。本次模型仍处于钥匙串授权等待状态，未将其记作模型就绪；此状态不影响已完成的顶栏和窗口切换验收。

2026-10-14 会话删除：最早创建的普通会话 ID 持久化为默认会话并置顶，界面无删除按钮、后台拒绝删除。其余会话可从侧栏删除；使用持久化软删除索引，删除当前普通会话先将活跃指针切回默认会话；保留 PI 日志以支持撤销和任务引用，不删除长期记忆、配置、任务定义或用户文件。任务会话删除不取消任务。界面提供 8 秒撤销提示。后台 22 项、Flutter 12 项测试及静态分析通过，新增删除/重启保留/默认保护/恢复/任务指针与记忆哨兵检查均使用自建测试数据。Release 构建签名通过，清理 32 项可再生产物。

2026-10-14 删除提示超时修复：当前 Flutter SnackBar 默认在含 action 时 persist=true，之前的 8 秒 duration 因而不生效。现显式设置 persist=false、duration=3 秒，3 秒后开始自动退场（约 250ms 动画），期间可撤销。新增时间推进回归断言：提示出现后经过 3 秒及退场动画，提示与撤销按钮均消失；默认会话回退、撤销、内页返回等 12 项 Flutter 测试通过，静态分析通过。

超时修复版 Release 构建、签名通过，清理 32 项可再生产物。实际旧应用界面确有持续显示的「会话已删除／撤销」，修复版已重启，确认旧提示消失。新版模型初始化等待钥匙串授权，本轮未删除任何实际会话来做实机测试；3 秒自动消失与撤销功能通过 Flutter 回归测试验证。

2026-10-14 原生语音与设置：使用 NSApplication 的 startDictation:/stopDictation: 原生命令，Flutter 原生输入插件为 NSTextView，聚焦后派发；没有引入语音插件、录音缓存或第三方识别服务。快捷键仅观察全局修饰键状态和按键事件总计数，450ms 延迟、每次按住只触发一次；其他按键会取消待触发状态，松开发送结束事件。偏好保存在 app UserDefaults。设置入口覆盖小窗、大窗和菜单栏，模型及文件设置迁入设置页。Flutter 14 项测试通过，新增长按/聚焦/结束/不自动发送/拖动不触发/保存快捷键/密钥输入拒绝语音检查；原生 Swift 状态机延迟、单次触发、释放、组合快捷键取消与短按检查通过，静态分析通过。修复聊天卡片插入导致角色组件重新创建、长按结束丢失的问题。实际系统听写待构建后的人工及桌面验收。

语音版 Release 构建、原生 Swift 编译与签名通过，清理 38 项可再生产物，最新版已启动。实际小窗显示设置按钮、单个麦克风按钮以及五个日常快捷入口；设置页显示默认 Control、长按启用、系统听写设置链接，模型与文件授权条目可滚动查看。模型已连接，本次没有钥匙串阻塞。已请求用户用「你好噗噗」验收真实音频识别和松开结束；尚未将模拟原生命令回归测试记作真实语音识别成功。

2026-10-14 用户确认麦克风按钮可实际听写，但桌面角色长按无响应。桌面角色长按改由 AppKit 本地鼠标监视器和现有常规运行循环计时器检测：450ms 触发、移动超过原拖动阈值取消、触发后不再移动窗口；聊天展开动画期间也处理 mouse-up 并结束听写。Flutter 接收 beginPetVoice/endPetVoice，长按后的松开不再关闭聊天；大窗口内角色保留 Flutter 手势检测。14 项 Flutter 回归、Swift 长按状态机和静态分析通过；真实桌面角色触发待本次更新后检查。系统听写反馈浮窗仍由 macOS 管理。

2026-10-14 按用户授权切换 Apple Speech 应用内识别：AVAudioEngine 内存采样与 SFSpeechRecognizer，必须支持并要求 on-device，不回退联网、不落录音文件。用途声明和沙盒语音/麦克风能力已加入，授权期间松开会使待启动请求失效。三个入口保留，麦克风可点击结束、输入提示显示录音状态；55 秒录音上限，停止采样后最多保留 5 秒任务以接收最终转写。UI 按识别 ID 与原输入选择区插入文字，设置、页面离开、手动编辑和发送使旧回调失效。14 项 Flutter 测试新增实时中文文本、结束后最终结果、不自动发送和离开页面后的迟到回调检查；静态分析、Swift 长按状态机和初次原生编译通过。沙盒语音授权能力补充后最终构建和实机授权验收继续。

Apple Speech 最终版：14 项 Flutter 回归和静态分析通过，Release 279.4MB 构建与签名验证通过；最终清理 32 项可再生产物。实际应用长按 1 秒后打开并聚焦聊天，松开后保持聊天展开，确认原生角色长按入口可到达输入页面。权限用途与最终沙盒音频输入/语音识别能力已检查；应用目前模型初始化中，可能需系统授权，已请用户自行完成屏幕上的授权并验证真实录音、识别和无听写浮窗。未将打开输入框与模拟流式转写记作真实音频验收成功。

2026-10-14 用户确认 Control 和输入框语音正常，角色入口无反应。本轮读取当前语音偏好并在真实设置页交叉确认：longPressVoice=false，Control 保持启用。通过 Pupu 设置页打开长按开关，AX 显示 on、持久化偏好复读为 true。保留现有长按代码，没有重新编译、没有改动用户文件或会话。鼠标长按后的录音状态短暂、桌面检查在释放后抓取未能确认真实语音结果，已请用户长按说话验证；不将开关恢复当作录音验收成功。

用户随后实机确认「长按可以录音，松开正常停止」「正常了」。结合此前确认 Control 与输入框入口正常，三个语音入口均已获用户实机确认。此次恢复仅开启原来关闭的角色长按偏好，未增加构建产物。

2026-10-14 能力入口改名：快捷入口和 UI 内页指令改为「我的能力」，后台保留「你的能力」自然语言兼容。14 项 Flutter 回归及静态分析通过，Release 构建与签名通过，清理 34 项可再生产物。实际最新版模型就绪，快捷栏显示「我的能力」，点击返回真实 PI/模型/工具范围说明，关闭恢复原聊天；没有修改真实文件。灵动岛独立驻留模式本轮完成可行性讨论，未实现或切换；拟用 AppKit 顶部浮窗适配刘海安全区域，复用现有会话与语音。

2026-10-14 灵动岛实现：新增设置显示模式与 UserDefaults 持久化；AppKit 同一窗口在屏幕顶部定位、留出安全顶部区域并在屏幕变化时更新，桌面角色在岛模式隐藏。原生鼠标监视器处理岛头部长按与松开，模式切换停止语音；复用聊天卡片、通知与大窗口，返回大窗后回到当前显示模式。15 项 Flutter 回归通过，新增桌面/小岛切换、草稿保留、重建恢复、大窗口返回与提醒不抢焦点检查；Swift 原生几何检查覆盖有/无刘海、负坐标屏幕和固定顶部展开。最终静态分析、构建和真实桌面验收继续。

灵动岛最终验收：15 项 Flutter 回归、静态分析、Swift 几何检查通过；Release 279.5MB 构建与严格签名验证通过，清理 35 项可再生产物。实机设置出现「显示模式 → 桌面宠物 / 灵动岛」并可切换：岛模式隐藏桌面角色，收起为 280×84 点小岛（系统顶部安全区域 32 点），展开为 420×452 点；点击可展开/收起，大窗口读取真实历史并可从右下角返回灵动岛，切回桌面宠物恢复原窗口和角色。偏好持久化为 island，真实重启后恢复收起小岛；长按小岛 1.4 秒后展开并聚焦输入，松开后保持对话展开。模型已连接，没有遗留钥匙串阻塞。音频文字识别沿用已获用户确认的 Apple Speech 通道，本轮没有播放或提交语音测试内容；提醒不抢焦点通过组件测试，本轮没有向真实任务列表添加任务。当前留在收起的灵动岛状态，未修改、删除真实用户文件、记忆、会话或任务。

2026-10-15 灵动岛单行优化：移除安全区域下方额外的 52 点驻留内容，收起高度直接使用刘海安全高度，无刘海屏使用菜单栏高度；两侧等宽放置 Pupu 和状态图标，中间完整预留摄像头宽度。展开聊天在同一顶部行下增加 420 点，原生长按命中范围同步缩为顶部行。16 项 Flutter 回归、静态分析及 Swift 几何检查通过，覆盖有/无刘海、负屏幕坐标、草稿、切换、提醒与摄像头留白。Release 279.6MB 构建及严格签名验证通过，清理 34 项可再生产物。真实重启后截图为 552×64 像素（276×32 点）的单行，点击展开为 840×904 像素，关闭后恢复单行；模型已连接。当前保留收起灵动岛。没有新增依赖或修改真实用户文件、记忆、任务、会话；本轮没有录音验收，语音通道沿用此前用户确认结果。

2026-10-15: Focus and default-session reply fixes. Native activation now precedes Flutter mouse-down delivery in open chat; focusChat completes after AppKit activation. Information-page follow-ups leave the saved snapshot; setup wizard stays intact. Identity shortcuts match whole questions, not keywords embedded in tasks. The real default session was diagnosed read-only: length-stopped attempts are omitted by PI context_edit, so reverse lookup of projected assistant messages could replay an OLD answer. Replies now come only from this run's message_end; truncated/empty/failed recovery returns an explicit error.

Model limits: current OpenCode deepseek-v4.1-flash uses bundled verified provider metadata (1,000,000 context, per-turn output 16,384). Compaction threshold 900,000, recent retention 100,000. Unknown custom endpoint fallback remains 32K with proportionally reduced retention (6,400). No runtime catalog service added. 27 backend tests passed; final error-handler adjustment reran 11 PI integration tests successfully. Tests cover no old-answer replay after failed recovery, identity routing, long-chat compaction preserving 50 visible history messages, 40K usage not compacted under 1M, and endpoint scoping. 17 Flutter tests and static analysis passed. Release 279.6MB built, final harness bundled and strict signature verified; 34 generated build items cleaned.

Live desktop check: after switching to Finder, one click in Pupu input accepted an ASCII draft. Draft was cleared via keyboard without sending. Single pet click showed an input cursor, but direct automated Chinese typing did not appear; do not count this as successful immediate typing. Current app waits for Keychain: own-process sample confirms pupu.credentials blocked in SecItemCopyMatching; user was asked to authorize. Real-provider default-chat acceptance remains pending. No real files, memories, tasks or session logs were modified/reset/deleted during testing; existing malformed history lines were only observed.

2026-10-15 post-Keychain acceptance: model connected successfully. Read-only pointer check confirmed active session is the protected default. Two benign real-provider turns, sent with the send button then Return, returned exactly PUPUOK and SECONDOK respectively; neither replayed old content. Session metadata confirms both new attempts stopped normally, no tool calls, and 1,000,000 contextWindow in the current authoritative runtime prompt. These two normal acceptance exchanges remain in chat history; no history was reset or deleted. After activating Finder, a single coordinate click in Pupu input accepted an ASCII draft visibly in screenshot; draft was cleared without sending.

Automation caveat resolved: CUA Chinese paste updated accessibility text but not the rendered Flutter field (screenshot still showed placeholder); automatic Unicode typing inserted only punctuation. Those attempts were not real successful input/send tests and no extra code patch was made on that evidence. Actual keyboard ASCII entry, button send and Return send all worked. Prior user-confirmed manual Chinese input remains the separate evidence for IME. 1M capacity is verified configuration/catalog metadata, not a million-token live load test. Current app remains connected in desktop mode with an empty input.

2026-10-15 multiline input: Shift+Enter / Shift+numpad Enter inserts a newline at the current caret or replaces the selected range, without sending. Native Enter send action retained. Input grows from 1 to 4 visible lines; secret fields remain single-line. Non-collapsed composing text is left to the IME; modifier combinations and non-Enter keys are not intercepted. Widget regression covers selection replacement, no send on Shift+Enter, composing protection, and multiline submit payload. All 18 Flutter tests and static analysis passed. Release 279.6MB and strict signature verification passed, 33 generated items cleaned; latest app restarted and model connected. Live chat already contained a non-test draft, so no text was inserted/cleared/sent for further UI acceptance. Existing draft preserved; no extra Keychain authorization was needed.

2026-10-15 thinking indicator: pending replies now render a dedicated label with three staggered dots moving up/down over a 1.2-second cycle. Replaced by Markdown as soon as streaming text arrives; shared by compact desktop, island and expanded history. Verification-connection waiting uses the same indicator. Animation disposes when removed, respects reduced-motion preference, and exposes one stable accessibility label. 18 Flutter regression tests and static analysis passed; existing busy-text assertion adjusted for decorative dots. Release 279.6MB and strict signature verification passed; 32 generated items cleaned and latest app restarted. Live startup confirmed; no model query, file operation or task was submitted for this visual update.

2026-10-15 multiple-folder authorization and app icon: existing native bookmark storage, Flutter channel and PI file tools already carry multiple roots; picker now enables Command multi-selection and explains additive authorization. New grants are prevalidated as a batch; a failure releases newly acquired scopes and retains existing grants. Backend regression (6 tests) covers reading/writing second root, cross-root move, deduplication and rejecting unauthorized sibling/revoked roots. Initial native isolated checks exposed an existing missing-leaf symlink guard issue; follow-up fix/verification below. Tests use only generated temporary files, no real user grants changed. 18 Flutter tests and static analysis passed. AppIcon sizes 16–1024 now render the existing PupuPainter on a macOS rounded square; generator retained under tool/. Release 280.0MB built, strict signature verification passed, 31 generated items cleaned. Latest app restarted, model connected without Keychain blockage; actual picker shows multi-selection guidance, then cancelled without granting new directories.

Follow-up: nearest-existing-ancestor resolution now protects missing-leaf paths and rejects dangling symlinks. Native isolated checks passed for cross-root move, unauthorized sibling prefix, protected data, removed root, existing symlink escape and dangling symlinks. Final Release rebuilt (280.0MB); 34 generated items cleaned. Finder Applications preview visibly shows the new Pupu icon on the existing shortcut. Failed temporary test directory removed; existing user authorization was not changed.

2026-10-15 settings authorization management: settings now reads current native grants, lists folder names/full paths, adds through the existing multi-select picker without leaving settings, and revokes a single bookmark/scope with a per-row remove button. Add/remove synchronizes all remaining roots to PI; failures refresh actual native grants rather than keeping stale UI. Duplicate operations are disabled while updating; running foreground/background tasks block changes. Existing conversational authorization commands remain available. 21 Flutter tests and static analysis passed, including settings add/remove, cancellation, duplicate-click prevention, empty state and post-native-change sync failure recovery. Native isolated file boundary checks passed. Final Release 280.0MB built and strict signature verified; 34 generated items cleaned. Real desktop settings displayed both existing authorized folders with paths and remove buttons; adding opened the native picker. Picker was closed without committing a grant, so real add/remove/persistence was not exercised this run; widget regressions verify those UI flows with simulated grants. Self-created ungranted QA directory removed. Existing user bookmarks, files, sessions, memories and tasks were not changed. Latest app running and model connected, no Keychain prompt.

2026-10-15 review of Pupu self-reported issues and cross-block selection: local review recorded in ISSUE-REVIEW-2026-10-15.md. Markdown switches independent SelectableText blocks to Text under one SelectionArea per message. Mouse drag from heading through two paragraphs and a list followed by Command+C captures the combined selection. 22 Flutter tests and static analysis passed. Backend full suite 35 passed, plus the additional AppStore recovery/one-time user-warning test passed (36 total tests now present). Local PI429 fixture confirms failed model call retries and completed remember tool executes exactly once. Charset, reminder shortcuts/current-time tool, specific validation errors, all-root search, one-generation JSON backup/recovery, and Exa cache/cooldown are covered with generated data. No real provider query, test reminder, file operation, memory edit or task mutation submitted.

Release 280.4MB built and strict signature verified; 32 generated items cleaned. Previous app was idle with empty input before restart. New desktop window starts and opens, but own-process sampling confirms pupu.credentials waiting in SecItemCopyMatching; backend has not yet launched. User asked to handle the system Keychain prompt. Live history selection acceptance remains pending; do not count widget clipboard verification as an actual desktop copy. Current stored data, permissions and transcripts were not rewritten by tests.

2026-10-15 post-Keychain selection acceptance: latest app connected; in real default history dragged across numbered paragraphs 5–7, including bold and inline code. Context-menu Copy then Paste into an initially empty input reproduced all three selected paragraphs. CUA Command+C/V did not reliably route to Flutter and is not counted as live keyboard verification; Command+C remains covered by the widget test. Temporary pasted draft cleared with BackSpace/Delete and empty placeholder verified in screenshot; nothing sent, no history/files/tasks/memory edited. Each message has its own selection; copied block separators are not guaranteed.

2026-10-15 command capability: added run_command with native per-command approval (cancel default), current-root cwd checks before/after approval, worker launched by native host with inherited App Sandbox, 64KB bounded output, 1–60s timeout and abort/lost-host process-group cleanup. Native host environment does not pass provider credentials. Foreground only: scheduled actions omit command tool. Commands have all existing app privileges/grants, not a cwd jail; no sandbox entitlement weakened. Cache environment points to project .pupu-runtime, not global developer caches. Local disposable repository test performed edit/check/commit/push to a self-created local bare remote only; no real remote push or real user-file modification. One brittle assertion assumed empty cache directories appear in git status; replaced with a tracked-file assertion. Final full backend suite 39/39, Flutter 22/22, analysis clean. Release 280.5MB built and strict deep signature verified; 30 generated build items cleaned, latest only.

Current live limitation: previous input was empty, app restarted normally (PID88646). Pet opens chat but startup is waiting; own-process sample explicitly shows pupu.credentials in SecItemCopyMatching. User asked to handle system Keychain prompt. Desktop approval, actual sandboxed shell execution and external Git authentication remain unverified; do not equate unsandboxed temporary-repository tests with real-app execution. If sandbox refuses a compiler or authentication helper, report it rather than disabling protections. Cross-paragraph copy was accepted earlier via context menu and its temporary draft was cleared before this restart.

2026-10-15 post-Keychain native command acceptance: model connected, real native approval sheet displayed the exact command/cwd/reason. Approved `printf PUPUCOMMANDOK` in self-created project .dev/qa/pupu-command-live; recorded tool result exitCode=0, output=PUPUCOMMANDOK, no timeout/cancellation. In the same live sandbox, /usr/bin/git failed with xcrun's explicit App Sandbox restriction. Updated isolated script to invoke installed CommandLineTools Git via PATH, preserving sandbox, and reran with explicit approval: git init, local test commit, push to self-created local bare remote and reading remote commit all passed (exitCode=0, output test only/PUPUGITOK). Script trap removed temporary git-check directories. No external push, user-repository commit or credential access tested.

Acceptance found the old 90s total budget could expire across human approval and model follow-up, showing a generic network error even after a successful command. Updated engine to give approval up to 5 minutes and start a fresh 90s model budget after command return. If follow-up fails, the app now returns authoritative command-tool output/exit status and warns against duplicate execution, retaining the session pointer. Added local PI integration regression: command executes exactly once, subsequent model 400 still produces the completed result. Full backend now 40/40 passed; Flutter unchanged from 22/22 and clean analysis. Worker PATH now discovers installed developer Git binaries instead of relying on xcrun shim; no sandbox protections removed. Final bundle refreshed and strict deep signature verified. Native command execution and local Git workflow are verified; external authentication/push and specific compiler compatibility remain conditional. Updated engine follow-up protection has automated PI coverage; the live tests above used the previous loaded engine before restart.

Final restart: updated app is connected without another Keychain prompt. Real capability entry now lists command/test/Git including user-requested push; closed detail back to ordinary chat, input empty. Source/bundled engine and worker matched. Self-created pupu-command-live directory (test script and command caches only) removed; unrelated QA directories and all real grants/data preserved.


2026-10-15 long-task transport, live output and command trust:
Confirmed local defects: Dart imposed a 100-second wall-clock deadline on sends (including human approval and multi-step tasks), then discarded late deltas while the backend continued saving history. History reads queued behind those tasks also timed out despite already displayed records. Read-only inspection of actual session event metadata found long approvals and one provider Connection error; this does not establish a DeepSeek-wide outage. No real history was reset or repaired.

Sends now have no total UI deadline. Backend emits heartbeats, with a client silence probe and 10-second wake/recovery grace; actual transport loss clears pending work and reconnects on the next send without replaying actions. PI renews inactivity timeouts on progress and grants command approval/execution separate budgets. Explicit command execution can allow up to 600 seconds (default 45). Valid completed assistant messages are emitted live alongside partial text and rendered once; reasoning/tool payloads are not exposed. History list and non-activating reads bypass the task mutation queue. Existing-list refresh errors use compact muted retry UI. Expanded return controls are at the upper right, leaving Pupu in the footer.

Native command sheet now offers Cancel, Run, and Always allow this folder with the precise authorized-root scope shown. Trust is persisted locally, pruned on root removal and revocable in Settings without removing file access. This changes command approval only; macOS privacy/Keychain prompts remain system controlled. No real root was automatically trusted during testing.

Verification: full backend 42/42 and Flutter 25/25 passed; final transport test and 7 focused Flutter regressions passed after heartbeat/wake and settings adjustments. Final static analysis and git diff whitespace check clean. Release 280.5MB built, deep strict signature verified; 32 regenerable items cleaned, latest SSD app retained. Tests use generated data, including a blocked local model fixture proving heartbeat/history responsiveness, intermediate assistant delivery, over-100-second fake-time UI progress, and revoke behavior.

Live acceptance: previous app idle with empty input; restarted final release and connected without Keychain blocking. Actual default history loaded immediately without the false error banner; screenshot confirms upper-right collapse and footer Pupu. Settings displays Command execution and all commands require confirmation. Benign real-provider approval check requested printf only; native sheet displayed the exact command/root and all three buttons. Cancel selected, no command executed, no trust enabled. The normal QA exchange remains in history. Persistent trust write/restart and a many-minute real-provider task are not claimed as live-verified; trust revoke is covered by widget regression. No user files, memories, tasks, grants, or separate Pupu worktree were modified/deleted during these checks.

2026-10-15 pupu/fixes branch: high-priority hardening (worktree change, review pending):

- Images and binaries: `file_read` returns a one-line notice for image extensions and for files whose first 4KB contain NUL bytes, instead of handing raw bytes to a text-only model. Regression asserts the raw payload never reaches the model and that plain text still reads normally.
- Memory: entries now carry a stable id (legacy plain-string entries are migrated when loaded). `forget` removes exactly one entry and lists candidates when a keyword matches several; `updateMemory` corrects one entry in place. Chat gained 「改记忆 旧说法 → 新说法」 and the model gained an `edit_memory` tool. The credential filter was narrowed to real key/password shapes, so a preference that merely mentions "token" is no longer refused with an opaque error.
- Persona: a stale capability sentence is stripped by shape rather than by one exact string, so copy edits to the template cannot silently switch the cleanup off.
- Model capacity: an endpoint with no verified metadata may declare contextWindow / maxTokens / modelMaxOutput in its config. Declared values are sanity-checked, output is clamped to the context window, and the source is reported as user-declared or catalog+user-declared.
- Weather: `weather_query` now returns an hourly precipitation / probability / weather-code window covering the next 48 local hours by default (opt out with hourly: false), which is what answering "when will it rain" needs.
- Tasks and notices: the live tasks.json keeps the newest 200 finished tasks and 50 unread notices; older entries move to tasks-archive.json instead of being dropped.

Backend suite in this worktree: 37 tests, 36 passed, 1 failed. The failure is integration.test.mjs ("real PI SDK: conversational setup, streamed reply, memory tool and restart"), which cannot bind 127.0.0.1 because the App Sandbox refuses `listen`, so the mock SSE server never starts. The same single failure is present before the change (baseline 30 tests: 29 passed / 1 failed), so it is an environment limit rather than a code defect. A Node internal assertion dump follows it in the log; the user cancelled the follow-up isolation run, so it is reported as "immediately follows that failing test" and not as proven independent.

Not run in this worktree: Flutter tests and `flutter analyze` — there is no .dev/ Flutter SDK here and the system toolchain sits outside the sandbox. Tests ran with the app-bundled Node 24.14.0 and a copy of node_modules taken from the main worktree (both gitignored). No build was produced, the running app was neither rebuilt nor replaced, and nothing was pushed.

Fourth round in the same worktree (fourth commit: command-cache exclusion, archived session titles, declared capacity preserved across model setup):

- The command cache directory `.pupu-runtime/` is now excluded by .gitignore. It previously held only empty directories, which git does not report, so the gap stayed invisible until a cache file landed there; the documentation already required that it never be committed.
- `taskSessionTitles()` merges tasks.json with tasks-archive.json, so a finished task that has been archived still labels its read-only session instead of falling back to the first message. This closes review point 2 from the first hand-off.
- Re-running the model wizard now carries declared capacity (contextWindow / maxTokens / modelMaxOutput) forward. Choosing a named provider still clears the old custom endpoint so the two cannot mix.

Backend suite after this round: 46 tests, 45 passed, 1 failed — the same integration.test.mjs sandbox `listen` failure. The hardening file itself is 16/16. Limitations unchanged; no build was produced.

2026-10-15 native isolated checks re-run from inside the sandboxed app: all three project native checks pass against this tree — `PupuFileAccess` (multiple roots, cross-root move, sibling-prefix rejection, protected app data, revoked root, symlink escape, dangling symlink), island geometry (notch, external display, negative origins, fixed top anchoring) and the voice hold state machine (delay, one-shot, release, combination cancellation, quick taps). Running them from inside the app needs three workarounds that a normal Terminal does not: an explicit `-sdk` because `/usr/bin/swift` is an xcrun shim and the CommandLineTools swift does not resolve the SDK on its own; the CommandLineTools `python3` instead of the xcrun-backed `/usr/bin/python3`; and avoiding heredocs, because zsh creates their temp file while parsing the command string, before any `TMPDIR` set inside that command takes effect. **The scripts were not modified** and are expected to work unchanged in a normal shell. No build produced, nothing pushed.

Fifth round in the same worktree (fifth commit: credential environment scrub):

- Audit of the harness-side credential filter: it is anchored on names ending in API_KEY / TOKEN / SECRET / PASSWORD, so a worker started with an inherited environment would not lose AWS_SECRET_ACCESS_KEY, AWS_ACCESS_KEY_ID or GOOGLE_APPLICATION_CREDENTIALS. The pattern now also covers API_?KEY, ACCESS_KEY, KEY_ID, SECRET_KEY, PRIVATE_KEY, PASSWD and CREDENTIALS, extracted into an exported `scrubbedEnvironment()` with a unit test plus an end-to-end check. Values are never inspected or logged, and ordinary variables (PATH, HOME, npm_config_cache) survive.
- **Severity correction (same day, native-side audit)**: the first write-up of this round said those names "were passed straight into a user-approved command". That is wrong. The native host rebuilds the worker environment as `[PATH, HOME, LANG]`, so the real path never exposed them. The harness scrub is defence in depth, not a live leak; the command-capability note above already recorded that the host passes no provider credentials, and that line was not read carefully enough before scoring this.
- Audit of the tracked file list: 90 files, no credential-shaped file names, largest entry is the 1.3MB design reference. Nothing that should not be in version control was found.

Backend suite after this round: 47 tests, 46 passed, 1 failed — the same integration.test.mjs sandbox `listen` failure. Limitations unchanged; no build was produced.

Setup wizard coverage added: the provider → model → address → key state machine had **no unit tests**; its only coverage was the PI integration test, which cannot run under the sandbox. Five tests now lock down the happy path and its stage transitions, rejection of a credential-bearing or query-bearing endpoint, loopback acceptance for a custom service, dropping a stale custom endpoint when switching to a named service, refusing a model name outside the service list, the key stage refusing anything but a bare key **without firing a connection probe**, cancel returning to chat, and a pasted key being intercepted instead of written into history. Full suite is now 52 tests, 51 passed, 1 failed (the same sandbox failure).

Observation from writing those tests (not changed): a key-shaped string pasted **before** setup completes is handled by the wizard as an attempted service name, so the user sees "告诉我服务的名字就好" rather than the key warning. Nothing is stored or forwarded either way, so this is a UX wart rather than a leak; the wizard's own stages deliberately take precedence while they are active.

Guard coverage added: four security- or user-facing behaviours had no tests at all — the hardlink write protection in `files.mjs` (a second name for the same inode would sidestep the path authorization check), `file_move` refusing to overwrite an existing target, the `friendlyError` mapping that turns connection failures into actionable Chinese sentences (including the undefined-error fallback), and the `list_tasks` / `cancel_task` tool wrappers. The new tests also assert that a refused write leaves the original bytes untouched and that a refused move leaves the source alone. Full suite is now 56 tests, 55 passed, 1 failed (the same sandbox `listen` failure).

Credential scrub follow-up (sixth commit): reviewing the widened pattern showed it still missed SECRET_KEY / PRIVATE_KEY style names — DJANGO_SECRET_KEY and SSL_PRIVATE_KEY would not have been removed from an inherited environment either. Both now match, and the same test covers them. This is a good example of why the audit started from the intent rather than from the first pattern that looked right.

Reverts (2026-10-16, at the user's request): the medium and low priority rounds were withdrawn so that only the high-priority work stays on this branch. `a4e248f` reverses the clock-reminder / page-compression / reasoning-effort commit and `778b059` reverses the page-extraction / search-cap / history-tolerance commit — both as anti-commits, not history rewrites (the repository rules forbid rewriting and pushing). Because later commits had touched the same regions, the resolutions are "current state minus that commit" rather than a simple side pick: `taskSessionTitles()` (which labels archived task sessions) is kept but now reads with plain `readJson`, so history is again sensitive to a damaged app file — the behaviour that existed before that round. Full suite is now 50 tests, 49 passed, 1 failed (the same sandbox `listen` failure). The high-priority round (`80fb14f`) is untouched.

2026-10-16 round PUPU-20261016-02 (branch `pupu/fixes`, base `6d4a6de`, worktree `/path/to/pupu-worktree`):

- **A — command bounds.** The native `runCommand` guard accepted 32000 command bytes and never validated `timeoutSeconds`, so an over-long command or a 120-second timeout was approved by the user and only then rejected by the worker. The guard now matches the tool schema and the worker (8000 bytes) and validates 1–600 seconds *before* the sheet is shown. Leftover release diagnostics moved behind the default-off `pupu.diagnosticLogging` default instead of printing unconditionally. Verified with `swiftc -typecheck` against the FlutterMacOS framework, using a deliberately broken copy as the negative control.
- **B — archive.** The archive is now bounded (5000 tasks / 2000 notices) and every retired entry is counted in `pruned` with a timestamp, so a bounded archive can still say that something was retired. Unread notices older than 30 days are archived at startup instead of replaying at every launch. `list_tasks` takes `includeArchived`/`limit` and returns counts plus the most recent archived tasks; the default return shape stays a plain array.
- **C — capacity entry.** Chat commands `查看容量`, `设置容量 <context> [output]` and `清除容量`. Values the store refuses are reported with the reason instead of being dropped silently.
- **D — audit follow-ups.** `_restoreSession` now bumps the history revision like its siblings; the manual `TextInput.show` call is wrapped so a framework change cannot throw into the focus path; the large-window drag strip moved to named constants with the coupling to the sidebar layout documented.
- **E — user-reported defect.** The compact card never followed streaming output: the compact body had no `ScrollController` and the follow logic was guarded by `_expanded`. It now has its own controller and follows the newest line, and it stops following once the reader scrolls up — the follow decision is taken *before* the new text grows the extent, otherwise an upward-scrolled reader looks like they are at the bottom.

Environment findings (reported, not fixed here): `scripts/dev-env.sh` derives its root from `BASH_SOURCE`, which is bash-only, so sourcing it from zsh silently resolves `PUPU_ROOT` one directory up. Inside the app sandbox only the app's own bundle may be executed, so Flutter tests cannot run from this worktree at all; the harness suite was run with the app-bundled Node runtime.

Verification run here: backend suite 60 tests, 58 passed, 2 failed — `integration.test.mjs` (the sandbox refuses `listen`) and `transport.test.mjs` (it spawns a child and binds a port, and it does not import the modules this round touched). Flutter tests and `flutter analyze` were **not** run: they need to execute the Dart SDK, which the sandbox refuses. The Dart changes in D and E are therefore **unverified by the author** and have to be checked by the reviewer's build. No app build was produced, the running app was not replaced, nothing was pushed.

2026-10-16 PUPU-20261016-02 **second fix round** (reviewer findings R1a/R3a plus the remaining lint):

- **R1a — the retired-id memory was capped at 1000.** With the production archive cap of 5000, one migration of 6001 records retired 1001 of them; the memory kept only the last 1000, so `t0` was forgotten and came back on a crash-retry — the tail moved from `[t5998,t5999,t6000]` to `[t5999,t6000,t0]` and the count went 1001 → 1002. The cap is gone: the archive now remembers the **whole** uncommitted migration batch and releases it as soon as the live file no longer holds those ids, so the memory is transient rather than a permanently-too-small shortlist. Ordinals are still assigned once and kept across retries. The reviewer's script now reports a retry tail of `[t5998,t5999,t6000]` with `retryPruned: 1001`, and a new regression drives 1500 retirements in a single pass.
- **R3a — an explicitly requested output budget was refused.** With 200000/8192 stored, `设置容量 200000 16384` was rejected as an implicit shrink. The refusal now applies only when the user did *not* name the output; explicit valid values save atomically. Reviewer script: stored 16384. Tests cover raising, lowering and changing context and output together.
- **Static analysis.** The remaining `curly_braces_in_flow_control_structures` sat on the `onPartial` branch (the earlier report had only fixed the `message_end` one). That branch now uses full braces.

Round verification here: harness suite 65 tests, 63 passed, 2 failed — the same environment-bound `integration.test.mjs` and `transport.test.mjs`; `archive.test.mjs` 6/6 and `capacity.test.mjs` 4/4. **`flutter analyze` still cannot run in this worktree**, so the lint fix is unverified by the author and the reviewer's analyze run is the check that counts. No build, no deployment, no push.

2026-10-16 PUPU-20261016-02 **third fix round — lossless archive** (following the reviewer decisions returned for `5d140d5`):

- The candidate's automatic hard-cap eviction is withdrawn. The archive is lossless and matches main's semantics: finished records and stale notices move to `tasks-archive.json` and are never evicted from it, merged by id, with the `pruned` / `pending` / ordinal machinery removed entirely. Discarding user history by default was not approved, and the segmented-storage / export work was explicitly not started this round.
- Save ordering is unchanged and now sufficient on its own: the archive is written before the live file, and merging by id makes an interrupted save idempotent. Because the archive never evicts anything, a record can neither come back nor disappear on retry — the earlier “is the migration committed?” question belonged to the eviction design and goes away with it.
- Failure-injection regressions added for **both** paths, using the reviewer's method (a `tasks.json.bak.tmp` **directory** producing a real EISDIR on the live-file backup write while the archive still commits): archive committed, live file untouched, same instance saves again while still failing, then the fault is cleared and the process restarts — asserting every moved record is present exactly once and the live file converges.
- The UI-reported drag-rect refactor stays deferred per the reviewer; the named constants and the documented coupling to the sidebar layout remain.
- The reviewer's R3 script targets the withdrawn cap design, so its cap/pending assertions are expected to fail and were **not** used as the pass criterion; the adapted expectations live in `archive.test.mjs`.

Round verification here: harness suite 64 tests, 62 passed, 2 failed — the same environment-bound `integration.test.mjs` and `transport.test.mjs`; `archive.test.mjs` 5/5, covering lossless browsing, notice expiry, crash-retry and both failure-injection paths. `flutter analyze` still cannot run in this worktree (the sandbox refuses to execute the Dart SDK); this round changed no Dart. No build, no deployment, no push.

2026-10-16 round PUPU-20261016-03 (branch `pupu/fixes`, base `d2ec6a5` — the first round whose baseline is merged main). Two user-requested UI changes, Dart only:

- **Queueing while a turn runs.** The input accepted typing but `_send` returned early while busy, so a second message was silently dropped. Messages sent mid-turn are now queued, surfaced in the input hint ("已排队 N 条") and in the expanded thread, and handed over one at a time when the current turn finishes. Stopping a turn returns the queued text to the input box instead of discarding it, and a queued message never interrupts the running turn.
- **Copy button on fenced code blocks.** `MessageMarkdown` registers a `pre` builder that renders `CopyableCodeBlock`: the block gets a copy button in its top-right corner that writes the whole block to the clipboard and briefly shows a check. The button is overlaid, so it cannot change the block's layout or its horizontal scrolling, and inline `code` keeps its default rendering with no button. `markdown` was promoted from a transitive to a direct dependency because the builder signature needs its AST types.

Round verification here: backend suite 77 tests, 66 passed, 11 failed — **all eleven are environment-bound, with the raw errors**: nine newly merged bridge tests fail with `EPERM: operation not permitted, mkdtemp '/private/tmp/pupu-bridge-…'` (they hard-code `/private/tmp`, which the app sandbox refuses; they pass in the reviewer's environment), plus the known `integration.test.mjs` (`listen EPERM`) and `transport.test.mjs` (spawn + listen). Nothing regressed from this round: it changed no JavaScript at all.

**Flutter tests and `flutter analyze` still cannot run in this worktree** (the sandbox refuses to execute the Dart SDK), so both changes and the two new test files (`test/code_copy_test.dart`, `test/queue_test.dart`) are **unverified by the author**; only brace/paren balance and a read-back review were possible. The reviewer's Flutter run is the check that counts. No build, no deployment, no push.

Fix round R1 (same day), addressing the reviewer's three findings on `8539858`:

- **The automatic hand-over no longer clears the input.** The input is cleared only when the text came from the input box, so a draft typed for the next message survives a queued send.
- **The queue path reuses the same display masking as a normal send.** A key-shaped message that arrives mid-turn is stored as `密钥已安全提交` in the thread instead of verbatim, and the hand-over cannot leave a raw copy behind.
- **Cancel semantics are separated.** Only a real cancel — the stop button, or returning from a detail page — cancels the running turn and returns the queued text to the input box; the restore now happens *after* the state update that clears the input, which used to wipe it. Folding the card or switching window mode is **not** a cancel: the turn keeps running and the queue keeps its order. The earlier handoff claim that closing the card returns the queue was wrong and is corrected here; the earlier note that switching sessions would lose queued text is withdrawn, because session switching is disabled while a turn is running.
- `pubspec.lock` now marks `markdown` as `direct main`, matching `pubspec.yaml`.
- `test/queue_test.dart` rewritten: the previous assertion expected the compact card to keep showing the first reply after the hand-over, which is not how the compact card behaves; it now verifies order and no duplication instead, and adds regressions for the surviving draft, the masking, fold-is-not-cancel, and stop-returns-only-queued-text. Still **unverified by the author** — no Flutter toolchain is executable in this worktree.

Item C, added to this round at the user's request: **collaboration traffic is now visible in the app.**

The incoming path was `pupu notify` → `CallbackInbox` → the server's `deliver`, which ran the engine with a **no-op delta callback**, so nothing about a collaboration turn ever reached the client: in compact mode the card kept showing the last user-facing reply while Codex and Pupu were exchanging messages. (Correction to my earlier wording: the fifth argument is `probe`, so streaming was never switched off here — what was missing was any event telling the UI that a turn was happening.) `deliver` now announces the turn with `collaboration` events (`start` / `delta` / `done` / `failed`, built by the new exported `collaborationEvent()` in `harness/callbacks.mjs`), the Dart client parses them into `CompanionCollaboration` (`lib/agent/companion_harness.dart`, `lib/agent/pi_harness.dart`), and `lib/main.dart` drives the card from them — source line first, then the streamed reply — with a `正在处理 Codex 的协作消息…` hint while it runs. These turns start outside the app, so they never touch the input box or the user's queued messages.

Verification split honestly: **the backend half is verified here** — `callbacks.test.mjs` 3/3 (the new test covers the event shape and phases; its diagnostic records that the server wiring itself is covered by the integration run), and the full backend suite is 78 tests / 67 passed / 11 failed, the same eleven environment-bound failures as before (nine bridge tests hard-coding `/private/tmp`, plus `integration` and `transport`), with no new failures. **The Dart half remains unverified** (no Flutter toolchain is executable here): `test/collaboration_refresh_test.dart` is new and has never been run.

Fix round R2/R3 (same day), addressing both reviews:

- **The detail-page return restored the wrong things.** It put back only the queue, and the snapshot's `_input.clear()` wiped the draft typed while waiting. Now the draft and the queued text are captured *before* the clear and restored together, a draft survives even when nothing was queued, and nothing is re-sent or restored twice. Two new tests in `queue_test.dart` cover both cases.
- **The card did not actually render a collaboration turn.** `current` read the streamed text only while `_busy`, and the expanded window's temporary assistant did the same, so my own new test failed. Both now use `live = _busy || _collaborationBusy`.
- **Session isolation and correlation were missing.** `_onCollaboration` never looked at `sessionId`, so another chat's result could write into the visible thread — and the CLI may target a chat without activating it. It now remembers the session the card is showing (`_activeSessionId`, set in `_loadHistory`), ignores foreign sessions and task-record views, correlates the stream to one turn id (`_collaborationId`) so a stale delta or an older result cannot overwrite the card, and never renders a collaboration turn while a user turn owns the card. Two new tests cover the foreign-session and stale-id cases.
- `queue_test.dart`'s fold test asserted an expanded-window button that does not exist in the default desktop-pet mode; it now checks that the chat card is gone while still verifying in-order delivery, no cancel and no return. The product was **not** changed to satisfy a wrong test.
- The earlier "streaming off" description of `engine.run` was wrong and is corrected: the fifth argument is `probe`.

2026-10-16 PUPU-20261016-02 **fix round** (same branch and base `6d4a6de`; main has since moved to `bfee4a9` with an unrelated feature, which was deliberately **not** merged here because the branch cannot fast-forward and rewriting is not allowed):

- **R1 — archive retries could resurrect retired records.** `mergeById` appended re-appearing ids at the end, so a crash between the archive and live writes kept older records and dropped newer ones (reviewer reproduction: `[t2,t3,t4]` became `[t4,t0,t1]`, retirements 2 → 4). The archive now carries a schema version, a monotonic `archivedOrder` per item (assigned once, on first archival), and a bounded memory of retired ids; an id that is already stored or already retired is never re-added, so the retry is idempotent. Retirement timestamps are accumulated instead of being rebuilt, so retiring notices can no longer erase an earlier task-retirement time. The same reviewer script now reports `[t2,t3,t4]` both times with the count unchanged and `tasksAt` preserved.
- **R2 — declared capacity was inert on named services.** The command reported success and `model.json` stored it, but `engine.model()` still returned the catalog window, so compaction never changed (reproduced: stored 200000, effective 8192). Capacity now flows through a single `limitsFor()` used by both `runtimeInfo()` and `model()`; the model handed to the session is a copy carrying the declared window, so the prompt and the running session agree. After the fix the same script reports an effective window of 200000. The previous round's test used a stub that always answered with `customModelLimits`, which is exactly why the real path was missed; there is now a test against the real `PiEngine`.
- **R3 — an invalid entry deleted a working declaration.** The command saved first and reported afterwards, so “ignoring invalid values” actually removed them. It now validates against the current configuration before writing and refuses atomically with a per-item reason; shrinking the context so that it would silently reduce an existing output budget is refused too.
- **R4 — `message_end` forced the compact card to the bottom.** The reviewer's widget reproduction showed `expected 0, actual 318` after scrolling up. Both `onAssistantMessage` and the reply-completion branch now capture the follow state before the text changes and only jump when the card was already at the bottom; a fresh send still positions deliberately. The lint that made static analysis exit non-zero (`curly_braces_in_flow_control_structures`) is gone.

Round verification here: harness suite 63 tests, 61 passed, 2 failed — `integration.test.mjs` and `transport.test.mjs`, both environment-bound and unchanged from the accepted round; `archive.test.mjs` 5/5 and `capacity.test.mjs` 3/3. **Flutter tests and `flutter analyze` still cannot run in this worktree** (the sandbox refuses to execute the Dart SDK), so the Dart part of R4 and the updated widget test are **unverified by the author** and the reviewer's Flutter reproduction should be re-run against this delivery. No build produced, nothing deployed, nothing pushed.


2026-10-16 Codex acceptance of pupu/fixes d0b8b88 (13 commits from f91ca78):
Reviewed final net diff, including both reverts, and merged with main's a7341b5 long-task/command-trust fixes. README, verification log and PI prompt conflicts combined deliberately; no source from the separate worktree was modified. Corrections required before acceptance: scope declared capacity to the same provider/endpoint/model; serialize full archive transactions, commit archive before pruning memory and deduplicate IDs on crash retry; reject file_edit for image/binary placeholders; preserve malformed memory data instead of silently filtering/resetting, separate duplicate memory IDs; return an empty hourly window when all forecast hours are in the past. Added regressions for all corrections.

Final combined suite: 66/66 backend tests, 25/25 Flutter tests, static analysis clean, all 3 standalone native checks passed (file boundaries, island geometry, voice hold). Local PI SSE integration and transport tests passed outside Pupu's inherited App Sandbox; no provider keys or live model requests used. Tests only touched disposable generated data/local bare remotes. No real user files/tasks/memories/grants were altered, no remote push and no app bundle rebuild/replacement/restart performed in this review. Existing compiled application remains the previous release until a deliberate update; no new build artifacts retained.

Decision: accept corrected high-priority net changes and defense-in-depth credential scrub plus tests; do not restore reverted medium/low work. Capacity declaration is configuration support only, not a completed conversational settings feature. Persona cleanup is a legacy migration heuristic, not a general detector of every capability claim. Binary detection is extension/NUL based, not complete file-format recognition. Archived data is retained on disk without a UI browser; pruning bounds the live file, not total disk usage. Existing damaged-history tolerance and native/Dart audit observations remain follow-ups; no unrelated UI redesign introduced. Detailed handoff and collaboration rules live in /path/to/collaboration.


2026-10-16 deployment of reviewed main 7d944a2: user explicitly requested updating the running app. CUA confirmed idle state and an empty input before deployment. Added scripts/update.sh and README one-command instructions: build and strict signature verification first, terminate only this checkout's exact app executable, wait for exit without force-kill, then launch. bash -n and whitespace checks passed. The script completed end to end: Release 280.5MB, 37 regenerable items cleaned, latest SSD app retained. Deep strict signing verified, all 14 harness source/config files matched their bundled copies by SHA-256. Running app PID 13879 is the exact expected executable; real desktop shows connected greeting and empty input, no Keychain block. This is successful startup/configuration readiness, not a new remote model query or full live test of every new feature. No test request sent, no real files/tasks/memories/grants intentionally edited; normal startup may migrate existing memory IDs/archive state as designed.


2026-10-16 Codex original-session CLI callback:
Implemented filesystem inbox and CLI, exact-session PI resume, serialized consumption, explicit Codex identity, read-only notification tools, atomic enqueue/deduplication and interrupted recovery without replay. Full backend suite 70/70 passed; after adding busy-queue assertions, focused transport suite 2/2 passed. Tests cover two existing sessions, unchanged active pointer, no new session, invalid/deleted/task targets, duplicate IDs, actual PI tool restrictions, CLI-to-child-server delivery and foreground busy queue. No Flutter/native source changes; Flutter suite was not rerun for this callback-only update.

scripts/update.sh completed successfully: latest SSD Release 280.5MB, signature checks passed, 31 regenerable items cleaned, application restarted. All 13 bundled harness modules match source by SHA-256. Live request codex-review-PUPU-20261016-02-5edce09 completed at 2026-10-16T04:22:57.725Z in original session fbfcff97-3a37-5473-800f-98e55a636ddd. Pupu read the review and acknowledged R1-R4; active-session still points to the same file, containing the callback entry. Its separate worktree remains clean. Existing session has three malformed historical JSONL rows; they were left intact, and callback successfully resumed despite them. No UI automation used for delivery, no push, and no candidate 5edce09 changes merged. Live notification appends a conversation turn and receipt, reads authorized review files and uses the configured model; it is not a synthetic-only test. Pupu's reply refers to deployment remaining at 6d4a6de: that describes the reviewed feature baseline; the running app additionally contains this callback implementation.


2026-10-16 reverse collaboration callback:
Added a host-bound CodexOutbox and notify_codex tool only for the exact bound ordinary Pupu session. The tool forces sender=Pupu and a visible identity prefix; no target override, command execution or new session. Added host CLI bind-codex/codex-inbox/ack-codex, atomic create, request-id conflict checks, persisted dedup and queued/received distinction. Current-thread heartbeat automation pupu is ACTIVE every five minutes, pinned to 91678bf0-d97c-56e0-82aa-e399cd62e4fa; no messages means silence, ACKs do not bounce back, and receipt text cannot authorize code changes. This is polling delivery with scheduling/sleep/app availability limits, not an instant push transport.

Main backend 73/73 passed with self-created data and local mock services. New checks cover concurrent duplicate sends, changed payload conflicts, wrong source/target, unknown Pupu sessions, corrupt receipts retained, restart persistence, CLI bind/read/ack, and real PI tool call creating the reverse receipt while another chat stays active. Existing unbound callback read-only restrictions continue to pass. No Flutter/native source changes in this feature. Updated latest Release 280.5MB on SSD; signature verification passed, 28 regenerable items cleaned, 14/14 bundled harness modules match source.

Separately reviewed pupu/fixes d6ba9b1 against bfee4a9: candidate backend 74/74, Flutter 26/26; analyze still exits 1 with curly_braces_in_flow_control_structures at lib/main.dart:116:33. Copied worktree Dart was blocked by Gatekeeper and the first two checks exited 137; using the main known-working Flutter SDK completed the checks, without changing macOS protection. Additional production-size crash replay and explicit valid output-capacity changes reproduce two defects. Candidate remains unmerged/undeployed; full evidence and decision in /path/to/collaboration/验收-PUPU-20261016-02-R2-codex.md. No candidate source files changed, no real user file/task/memory tests, no push.


Live reverse round trip: Codex notification codex-review-d6ba9b1-reverse-v1 reached original Pupu chat. The configured model read the two review files and called notify_codex with pupu-review-d6ba9b1-ack-v1 at 2026-10-16T04:44:45.402Z. Receipt contains sender=Pupu, fixed current Codex thread, original Pupu session and identity prefix; text confirms both remaining defects and the static-analysis item, with no repair actions requested. Codex read this actual tool-created receipt and marked received through ack-codex. This validates real producer → on-disk queue → current-thread consumer/ack. Periodic heartbeat configuration was created and inspected; a later unattended scheduled wake has not yet been observed during this active turn.

## 2026-10-16 Event-driven Pupu callback (supersedes the five-minute heartbeat)

The user rejected polling; automation `pupu` is confirmed PAUSED. Added a dependency-free host bridge and installer, using kernel filesystem events plus current-desktop versioned Unix IPC ownership and idle-state events. Both existing sessions remain pinned. No UI automation, new session, secondary model process, third-party service or permission-setting changes. A user LaunchAgent runs the bridge; code/config/bounded logs and delivery journals remain on SSD. The running Pupu app already has notify_codex and does not need another build/signature prompt.

Final backend regression: 82/82 passed with TMPDIR on SSD. Nine new tests cover event wakeup, existing owner routing, fragmented socket frames, identity and route validation, active/idle state/version checks, delivery dedup across restarts/concurrent claims, offline retry, ambiguous-response preservation, and exact pre-injection busy rejection. First run without the project's TMPDIR had two pre-existing /var vs /private/var path assertions fail; using the established SSD environment passed all tests. No real business files/tasks/memories were modified by tests.

Live diagnostics discovered local desktop turn/addUserMessage is unsupported (explicit cloud-host-only rejection), so that attempted test was not delivered and its failure journal is preserved. Pupu actually called notify_codex in its original chat for test v1 and v2. v1 was manually inspected/acknowledged, not counted as active delivery. The final bridge is running and v2 is observed waiting-current-turn; actual idle-triggered delivery and received ack require this Codex turn to end and have NOT yet been claimed as passed. External callback payload travels as untrusted_input responseItems; the desktop checks idle again before injecting and starting a turn. Internal IPC is version-sensitive and fails closed on incompatibility. Unknown delivery outcomes are never automatically replayed.

Live acceptance completed: `pupu-event-bridge-20261016-v2` was automatically injected as untrusted_input into the bound existing Codex thread, with desktop journal delivered and turn `3b5aa486-dd8a-565d-b60f-9b32f674b98d` (dispatch began 2026-10-16T07:00:03.679Z). Codex actually read the event-delivered receipt and acknowledged received at 2026-10-16T07:00:47.288Z. No UI operation, new thread, polling wakeup or manual forward was used for v2. Requirement callback log, current status and acceptance report updated atomically. Test ACK was not sent back to Pupu. This proves one live event-triggered producer-to-original-thread-to-received round trip; broader offline/upgrade/crash paths remain fixture-tested.

## 2026-10-16 Codex：Dart、文件工具、忙碌会话浏览

- 用户授权合入 Pupu 已验收的 f9204e9。
- 文件工具显式固定 PI execute context 的 cwd 为授权目录，防止私有会话 cwd 覆盖；完整路径仍通过权限检查。新增相对路径写/改/读/列举及越权拒绝回归。
- 只读协作通知的运行信息明确当前模式；真实 PI 集成验证同会话下一轮用户请求重新获得 file_write，写入隔离 Dart 文件。
- 忙碌时可浏览其他已有会话（不 activate），任务流和排队消息留在原会话；最后一轮结束后激活浏览的会话。保持单任务串行执行。草稿按会话保留，预览不显示原会话草稿。
- 打包已有 Dart SDK 独立副本，仅签名生成包内的 Dart 子程序为 sandbox+inherit；开发 SDK 不修改。命令 PATH/DART_SDK 指向内置 SDK，HOME、缓存、临时文件在项目 .pupu-runtime。Flutter/Xcode 构建仍受宿主沙箱约束。
- 独立签名沙箱测试壳只授权 QA 目录与应用资源：Dart 3.13.4 查询、analyze、运行断言、compile kernel 全部成功，exitCode=0。仅使用自建 sample.dart，测试壳不属于产品。
- Flutter 42/42、后端 94/94、analyze 无问题；原生文件边界测试通过。记录在 .dev/qa/current-fixes/。

## 2026-10-16 后续：移除内置 SDK，允许明确的协作修复

用户纠正：普通回执与明确退回修复应区分，已授权任务可以多轮自主修改/验收，不需每轮人工转述。新增 callback mode=notice/repair，notice 默认兼容旧回执；repair 要求绝对工作目录、绑定原会话、实时检查已有文件授权。文件工具限定修复目录，不修改全局授权；命令可用但保留原有确认，cwd 不代表 shell 进程隔离。修复轮次不提供记忆或任务调度工具，保留 main/push/部署授权边界。

移除 ce8e1b5 内置的 Dart SDK，仅删除生成 App 内 pupu-dart，不触及现有开发 SDK。命令使用授权的外部工具链，项目工具链优先于系统 PATH；Dart 文本编辑不依赖 SDK。前节 SDK 内置行为为历史。新增真实 PI 修复轮次、跨目录写入拒绝、绑定路由/撤销授权、CLI模式、外部工具链发现回归。

本轮后端完整回归98/98通过，analyze无问题，外部SDK scripts/dartw --version验证通过；Flutter界面代码未改，沿用前轮42/42。
