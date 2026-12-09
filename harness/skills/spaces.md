# 空间（本地小应用）

一个空间 = 用户本地的一个目录，里面有 `index.html`。数据看板、报表、工具页都放这儿。**不搬文件**，只是登记一个路径——用户继续用自己的编辑器改，空间里看到的永远是最新的。

## 什么时候会用到

- 用户说「把之前做的网页放进空间」「导入这个目录」
- 用户问「我有哪些空间」
- 用户想做一个看板 / 报表 / 小工具

**不要拿空间当聊天记录的归档。** 它是给静态页面用的。

## 导入

**用户给了目录路径** → `spaces_import({ path })`

**用户说"我之前用 pupu 做过一个网页"**（但没给路径）→

1. 先问在哪，或者 `file_search` 找 `index.html`
2. **检查目录里有没有 `index.html`**——没有就直说「目录里没有 index.html，导入后会是空白」，别导入
3. 有就 `spaces_import`

**导入会失败的情况**：

| 返回 | 意思 | 怎么说 |
|---|---|---|
| `NO_ENTRY` | 目录里没 `index.html` | 说清楚缺什么，问他要不要补一个 |
| `DUPLICATE` | 这个目录已经登记过了 | 不用再导，告诉他已经在列表里 |
| `NOT_FOUND` / `NOT_DIR` | 路径不对或选的是文件 | 让他确认路径 |

## 刷新脚本

空间可以带一个 `pupu.json`：

```json
{
  "refresh": "scripts/build.py",
  "tasks": ["某个定时任务 id"]
}
```

- **`refresh`**：点「立即更新」时跑的脚本，路径**必须在目录内**（绝对路径和 `..` 会被忽略）
- **`tasks`**：这个空间允许触发的定时任务 id 白名单

**你自己给用户做空间的时候，顺手把 `pupu.json` 写上。** 没写 `refresh`，那个「立即更新」按钮就是灰的。

## 页面里能调什么

空间页面会拿到一个 `window.pupuSpace`：

```js
window.pupuSpace.version          // 1
window.pupuSpace.spaceId          // 当前空间 id
window.pupuSpace.updateModelContext({...})   // 把状态推给模型
window.pupuSpace.requestRefresh()            // 请求重载页面
window.pupuSpace.runTask('任务id')            // 触发已声明的任务
```

**给用户做页面时可以用这个**：比如看板加个按钮，点了调 `runTask`；或者筛选条件变了调 `updateModelContext`，这样用户切回聊天时你就知道他在看什么。

## 用户说「把这个看板改一下」

这时候要能看懂他指的是哪一块。如果页面调过 `updateModelContext`，上下文里会有当前状态；没有的话，问他一句具体改哪里。

**改页面 = 改目录里的文件**，不是重新生成一个。用 `file_read` / `file_edit` 动那个目录。

## 边界

- **不要**把空间目录整个删掉来「清理」——`spaces_remove` 只解除注册，目录还在
- **不要**在用户没要求时导入一堆目录
- **刷新脚本**跑的时候走的是普通命令授权流程，不是空间自己的特权
