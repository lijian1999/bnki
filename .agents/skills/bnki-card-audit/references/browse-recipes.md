# browse 插件截图与测量配方

本机 bnki 服务固定跑在 `http://localhost:18420`（launchd `dev.kris.bnki`）。截图用 OpenCode Browse CLI（`browse`），它驱动用户真实的 Chrome。

## 前置检查

```sh
browse status          # Relay: running / Extension: connected
browse tabs            # 当前可用的标签页
```

relay 没起时：`browse serve`（后台跑；沙箱里若报 `Operation not permitted`，用后台任务启动）。

## 打开卡片查看器

卡片直达链接会 302 到 `/deck/<deckId>?card=<id>&open=view`，学习弹窗自动打开：

```sh
browse navigate "http://localhost:18420/card/ii7ojm2yc4qb" --group=batch-audit --waitUntil=settle
```

输出 JSON 里的 `tab` 是标签页 id，后续都用 `--tab=<id>`。参数一律用等号形式（`--tab=x`、`--waitUntil=settle`、`--group=x`）。

## 截组件框（工具栏 + iframe）

组件框选择器：`.study .md .widget-host-block`，第 N 个对应卡片里第 N 个组件（frameIndex）。

要点：

- 先 `scrollIntoView({block:"start"})`，再取组件框与 `.study-content` 的可见交集矩形，避免截到弹窗头部。
- clip 坐标按 CSS px；本机 `devicePixelRatio=2`，但 browse 的 `page.screenshot({clip})` 输出 1:1 CSS px，所以直接传 CSS px（不要乘 dpr/2）。
- `files.write(name, shot.image)` 写到临时目录，再用 `cp` 拷到 `reports/<批次>-assets/`。

```js
await page.goto("http://localhost:18420/card/<cardId>", { waitUntil: "load" });
await page.waitForTimeout(1500);
await page.evaluate((idx) => {
  const blocks = [...document.querySelectorAll(".study .md .widget-host-block")];
  if (blocks[idx]) blocks[idx].scrollIntoView({ block: "start", behavior: "instant" });
}, 0);
await page.waitForTimeout(500);
const info = await page.evaluate((idx) => {
  const blocks = [...document.querySelectorAll(".study .md .widget-host-block")];
  if (!blocks[idx]) return { error: "no block", n: blocks.length };
  const b = blocks[idx];
  const sc = b.closest(".study-content");
  const r = b.getBoundingClientRect();
  const q = sc.getBoundingClientRect();
  const y = Math.max(r.y, q.y);
  const bottom = Math.min(r.y + r.height, q.y + q.height);
  return { x: r.x, y, w: r.width, h: bottom - y, title: b.querySelector("iframe")?.title };
}, 0);
if (info.error) throw new Error(info.error);
const shot = await page.screenshot({ clip: { x: info.x, y: info.y, width: info.w, height: info.h } });
const p = await files.write("live-<cardId>.png", shot.image);
return { p, title: info.title, h: Math.round(info.h) };
```

组件高于可见内容区时按交集裁到 `.study-content` 底部，截图只显示上半部分，这是预期行为（不是失败）。

## 量高度：裁切 / 空白

iframe 是 `sandbox="allow-scripts"`（没有 `allow-same-origin`），宿主 DOM 不能直接读 iframe 内部；但 Playwright 的 `frameLocator` 可以跨沙箱读子 frame：

```js
const n = await page.evaluate(() => document.querySelectorAll(".study .md .widget-host-block iframe").length);
const out = [];
for (let i = 0; i < n; i++) {
  const loc = page.frameLocator(".study .md .widget-host-block iframe").nth(i);
  const inner = await loc.locator("body").evaluate((el) => el.scrollHeight);
  const outer = await page.evaluate(
    (idx) => document.querySelectorAll(".study .md .widget-host-block iframe")[idx].getBoundingClientRect().height,
    i,
  );
  out.push({ i, inner, outer });
}
return out;
```

判定：

- **裁切（clipped）**：`inner > outer + 2`（内容比 iframe 高，底部被切掉）。
- **空白（blank-space）**：`outer - inner > 40`（iframe 比内容高出一大截，下方是空白）。
- 正常：`inner` 与 `outer` 相差 2px 以内。

## 渲染占位封面 SVG

占位封面是 `data/media/<hash>.svg`，直接打开并截图：

```js
await page.goto("http://localhost:18420/media/57783357ee73b3bb.svg", { waitUntil: "load" });
const shot = await page.screenshot({ clip: { x: 0, y: 0, width: 640, height: 160 } });
const p = await files.write("placeholder-57783357ee73b3bb.png", shot.image);
```

## 封面合成与对比图

原对话封面大多是透明底 PNG。用 PIL 合成时**必须先 composite 到白底再缩放**，直接 `convert("RGB")` 会把透明区域变成黑色：

```python
im = Image.open("data/media/<cover>.png").convert("RGBA")
canvas = Image.new("RGBA", im.size, (255, 255, 255, 255))
canvas.alpha_composite(im)
rgb = canvas.convert("RGB")
```

对比图布局：左边「对话中（导入时截图）」，右边「卡片查看器（实时组件）」，两栏各缩放到 680px 宽，中间留 24px，顶部 40px 标题区。

## 关闭标签页

```sh
browse tabs --action=close --group=<group>
```
