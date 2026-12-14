# Codex 协作

把一整件事交给本机的 Codex 去做：它有自己的上下文、自己的工具、自己的权限流程，跑完把结果交回来。

## 什么时候用

用户点名要 Codex 做，或者说「让 Codex 写这个」「交给 Codex 查」。这是**用户明确要求**才会出现的动作，不要主动替他决定把活外包出去。

自己直接能做完的不要派：派一次要起进程、过授权、等结果，比直接做慢。

## 两条路，先选对

`backend` 是必填的，没有默认值，选了哪条就走哪条：

| 场景 | backend | target |
|---|---|---|
| 续某个已经在 Codex 客户端里跑着的对话 | `desktop` | `existing` |
| 新开一个，用户想在客户端里看着它跑 | `desktop` | `new` |
| 后台干活，不需要盯着过程 | `cli` | `new` |
| 用户说「别开窗口」「别打扰我」 | `cli` | `new` |

**`desktop` 是把任务通过 IPC 交给 Codex 桌面 App**，由那个 App 执行。好处是用户能在界面里看到、能接着聊；代价是参数受它的协议限制。

**`cli` 是自己起一个 `codex app-server` 进程**，通过官方 JSON-RPC 协议驱动。后台跑，不占用户界面。

判据就一条：**用户要不要在 Codex 界面里看到这件事**。要，就用 desktop；不要，就用 cli。

## 指定模型

`model` 只在 **`backend: 'cli'` 且 `target: 'new'`** 时生效。

另外两种情况会**静默忽略**它：

- `desktop`：IPC 消息结构里没有 model 字段，桌面 App 自己决定
- `target: 'existing'`：往别人已有的会话塞模型，Codex 会在下一轮插一段「模型已切换」的说明，等于改了别人的会话

所以用户说「用某个模型跑」，就必须走 cli 新建。

模型名**原样传给 Codex**，不做归一化、不猜近似名、不设回退。写错了 Codex 直接报错——这比猜一个近似的强，猜错的话用户以为在跑 A，实际跑的是 B，从结果里还看不出来。

不填 `model` 就用 Codex 自己的配置（`~/.codex/config.toml`）。

## 派之前

- **cwd 必须是用户授权过的项目目录**，不给就别派
- 任务描述要能独立读懂，Codex 看不到我们这边的上下文
- `request_id` 固定，用它防重复；同一个 id 不会跑两次
- 用户核对过任务和目标才派——派出去就是真在别人机器上执行

## 派之后

拿到的是任务 ID，不是结果。用 `codex_task_status` 查。

**不要循环轮询**。入队成功后报一次 `report_task_state(state=continue, next_step_mode=wait_external)` 然后等外部结果；结果会自己回到当前会话。

`codex_task_cancel` 停止任务，但**已经执行的操作不会撤销**，也不会自动重派。

## 它从哪来

派任务前会自己找 Codex，顺序是：

1. **ChatGPT 桌面版里带的那个**（`ChatGPT.app/…/CodexCLI.app/Contents/MacOS/codex`）
2. Codex 独立 App
3. `PATH`、`~/.local/bin`、homebrew、`/usr/local/bin`

桌面版排最前，因为它跟着 App 更新，认识新模型。homebrew 那份可能落后很多版本，新模型名它不认识——但报出来的是 `model_not_found`，看起来像账号没权限，容易往错误方向查。（这个坑踩过：同一个 `gpt-6.3-astra`，旧版 CLI 报“账号不支持”，换成桌面版那份一次就通。）

用户用 `codex_configure` 指定过路径的，用他指定的。但那个路径失效时会自动退到后面的候选，而不是直接说“没装”——App 会被删、会换目录。

一份都找不到才报没装，提示装 ChatGPT 桌面版或 Codex CLI 都行。

## 会失败的地方

- Codex 没装或没登录 → 报明确错误，不内置下载
- 同一会话同时只能有一个写入方，忙的时候会等，不会切后端重跑
- CLI 恢复只用于**已经停掉的** CLI 会话；那个会话正在别的终端跑着时不要用
- 桌面端开会话会抢实例，所以 `desktop + new` 是先后台建好、完成后再在客户端打开

## 用户会怎么说

「交给 Codex」「让 Codex 弄」「用 Codex 查一下」「在 Codex 里接着做」「用 GPT 那个跑」——都是这件事。
