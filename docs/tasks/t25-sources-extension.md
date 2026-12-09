# 任务 t25-sources-extension：Chrome 扩展上传对话链接/标题 + 自动定位高亮目标回答

本任务按 `docs/contracts.md` 第 8.4 节改造 Chrome 扩展（`extension/`），完成两件事：
1. 导入卡片时把当前 ChatGPT 页面真实 `url` 和 `title` 传给服务端；
2. 打开带有 `?bnki_msg=<messageId>` 的 ChatGPT 链接时，自动等待消息加载、平滑滚动居中、短暂高亮并清理 URL 中的 `bnki_msg` 参数。

## 允许改动的文件

- `extension/lib.js`
- `extension/lib.test.mjs`
- `extension/sidepanel.js`
- `extension/content.js`

不要修改 `shared/`、`server/`、`web/`、`data/`、`package.json`。

---

## 第一步：纯逻辑函数与单测（`extension/lib.js`、`extension/lib.test.mjs`）

在 `extension/lib.js` 中新增并导出以下纯函数（不依赖 DOM / `chrome.*`）：
1. `extractJumpMessageId(rawUrl)`：
   - 解析 `rawUrl` 的查询参数 `bnki_msg`；存在且 trim 后非空时返回该字符串，否则返回 `null`。非法 URL 返回 `null`。
2. `stripJumpMessageParam(rawUrl)`：
   - 移除 `rawUrl` 中的 `bnki_msg` 查询参数并保留其他查询参数与 hash；非法 URL 原样返回。

在 `extension/lib.test.mjs` 中为这两个函数补充测试：
- 普通链接无 `bnki_msg` 返回 `null`、`stripJumpMessageParam` 原样返回；
- 带 `?bnki_msg=msg-123` 时正确提取，清理后无多余 `?`；
- 带多个参数（如 `?model=gpt-4o&bnki_msg=msg-123#top`）时仅移除 `bnki_msg`，保留 `model` 和 `#top`；
- 非法 URL 不抛异常。

检查命令：
```sh
node --test extension/lib.test.mjs
```
预期：全部测试通过。

---

## 第二步：侧边栏导入时上传 `url` 与 `title`（`extension/sidepanel.js`）

1. 在 `state` 中增加 `conversationUrl: null` 和 `conversationTitle: null`。
2. 每次刷新/重置会话时同步清空这两个字段；拉取 `FETCH_CONVERSATION` 成功后写入：
   - `state.conversationUrl = stripJumpMessageParam(response.url || '') || null`
   - `state.conversationTitle = (response.title || '').trim() || null`
3. 在调用 `POST /api/import/chatgpt` 的请求体中新增：
   - `url: state.conversationUrl`（非空时传）
   - `title: state.conversationTitle`（非空时传）

---

## 第三步：页面打开 `?bnki_msg=<messageId>` 自动滚动定位与高亮（`extension/content.js`）

1. 在 `extension/content.js` 中实现自包含的 URL 参数提取与清理逻辑（注意 `content.js` 是经典脚本，不走 ES module `import`，不要在 `content.js` 里写 `import` 语句）：
   - 读取当前 `location.href` 的 `bnki_msg` 参数；
   - 若存在目标 `messageId`（且与上一次已处理的 `location.href` 不同）：
     - 轮询查找 `[data-message-id="<messageId>"]`（每 250ms 查一次，最长等待 15000ms）；
     - 找到后复用现有的 `scrollToMessage(messageId)`（平滑滚动居中 + 醒目的柔和边框/背景高亮动画，持续约 2.5–3 秒后自动恢复）；
     - 无论找到还是超时，调用 `history.replaceState(null, '', cleanedUrl)` 清理掉 URL 里的 `bnki_msg` 参数（避免用户刷新页面时重复跳动）。
2. 触发时机：
   - `content.js` 注入执行时立即检查一次；
   - 同时监听 `popstate` 事件以及轻量检测 SPA 路由变化（ChatGPT 是 Next.js SPA，点击链接或路由切换可能不重新加载脚本），确保带 `?bnki_msg=...` 进入对话页时可靠触发且不会重复触发。
3. 检查现有 `scrollToMessage(messageId)` 的高亮样式，确保在浅色和深色主题下都清晰可见（例如 `outline: 2px solid #3b82f6; outline-offset: 4px; border-radius: 10px;` + 淡蓝背景过渡并在 2.5 秒后清理内联样式）。

检查命令：
```sh
node --check extension/content.js && node --check extension/sidepanel.js && node --test extension/lib.test.mjs
```
预期：语法检查无报错，全部测试通过。
