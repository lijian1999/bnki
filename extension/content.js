// 注入 ChatGPT 页面：拉取会话、定位消息、按需采集图示组件截图。

const TEXTISH = ['text', 'title', 'list', 'table', 'blockquote', 'divider'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 当前页面是不是 ChatGPT 会话页，是则返回会话 id。 */
function conversationId() {
  const match = location.pathname.match(/\/c\/([0-9a-f-]+)/i);
  return match ? match[1] : null;
}

/** 截图库不处理 ::before / ::after，ChatGPT 列表序号靠伪元素渲染，截图前实体化。 */
function resolveCounter(el, expr) {
  const match = expr.match(/counter\(\s*([^,)\s]+)/);
  if (!match) return '';
  const name = match[1];
  let base = 0;
  let resetEl = null;
  for (let cur = el; cur; cur = cur.parentElement) {
    const resetMatch = (getComputedStyle(cur).counterReset || '').match(new RegExp(`${name}\\s+(-?\\d+)`));
    if (resetMatch) {
      base = parseInt(resetMatch[1], 10);
      resetEl = cur;
      break;
    }
  }
  if (!resetEl) return '';
  let count = 0;
  const walk = (node) => {
    for (const child of node.children) {
      if (child.getAttribute('data-bnki-pseudo')) continue;
      if ((getComputedStyle(child).counterIncrement || '').includes(name)) count++;
      if (child === el) return true;
      if (walk(child)) return true;
    }
    return false;
  };
  walk(resetEl);
  return String(base + count);
}

function pseudoText(el, content) {
  if (/^["']/.test(content)) return content.slice(1, -1);
  if (/^counter\(/.test(content)) return resolveCounter(el, content);
  if (/^attr\(/.test(content)) {
    const match = content.match(/attr\(([^)]+)\)/);
    return match ? el.getAttribute(match[1]) || '' : '';
  }
  return '';
}

const PSEUDO_PROPS = [
  'display', 'position', 'width', 'height', 'color', 'font-family', 'font-size',
  'font-weight', 'font-style', 'line-height', 'margin', 'padding', 'text-align',
  'white-space', 'vertical-align', 'float', 'background-color', 'border-radius', 'opacity',
];

function materializePseudo(root) {
  const added = [];
  const all = [root, ...root.querySelectorAll('*')];
  for (const el of all) {
    for (const which of ['::before', '::after']) {
      const cs = getComputedStyle(el, which);
      const content = cs.content;
      if (!content || content === 'none' || content === 'normal') continue;
      const text = pseudoText(el, content);
      if (!text) continue;
      const span = document.createElement('span');
      span.textContent = text;
      span.setAttribute('data-bnki-pseudo', which);
      for (const prop of PSEUDO_PROPS) {
        const value = cs.getPropertyValue(prop);
        if (value) span.style.setProperty(prop, value);
      }
      if (which === '::before') el.insertBefore(span, el.firstChild);
      else el.appendChild(span);
      added.push(span);
    }
  }
  return added;
}

/** 跨域图片经后台代理转成 data URL，避免截图画布被污染。 */
function fetchAsDataUrl(url) {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage({ type: 'FETCH_IMAGE_DATA_URL', url }, (response) => {
        const lastError = chrome.runtime.lastError;
        if (lastError) {
          reject(new Error(lastError.message || '后台取图失败'));
          return;
        }
        if (response && response.ok) resolve(response.dataUrl);
        else reject(new Error((response && response.error) || '后台取图失败'));
      });
    } catch (error) {
      reject(error);
    }
  });
}

async function inlineCrossOriginImages(root) {
  const restore = [];
  for (const img of root.querySelectorAll('img')) {
    const src = img.currentSrc || img.src || '';
    if (!src || src.startsWith('data:')) continue;
    try {
      if (new URL(src, location.href).origin === location.origin) continue;
    } catch (error) {
      continue;
    }
    try {
      const dataUrl = await fetchAsDataUrl(src);
      restore.push([img, img.src]);
      img.src = dataUrl;
      await new Promise((resolve) => {
        if (img.complete) return resolve();
        img.addEventListener('load', resolve, { once: true });
        img.addEventListener('error', resolve, { once: true });
      });
    } catch (error) {
      // 取不到就保持原样，截图里空白，不会更糟
    }
  }
  return restore;
}

/** 取节点所在页面的实际背景色，避免截出透明底。 */
function pageBackground(node) {
  let el = node;
  while (el && el !== document.documentElement) {
    const bg = getComputedStyle(el).backgroundColor;
    if (bg && bg !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(bg)) return bg;
    el = el.parentElement;
  }
  return '#ffffff';
}

/** 截图一个节点：先内联跨域图片、实体化伪元素，截完还原页面。 */
async function captureNode(node, scale = 2) {
  const screenshot = globalThis.modernScreenshot;
  if (!screenshot || typeof screenshot.domToPng !== 'function') throw new Error('截图库未加载');
  const images = await inlineCrossOriginImages(node);
  const pseudos = materializePseudo(node);
  try {
    return await screenshot.domToPng(node, { scale, backgroundColor: pageBackground(node) });
  } finally {
    for (const span of pseudos) span.remove();
    for (const [img, src] of images) img.src = src;
  }
}

/** 采集指定消息里的图示（跳过纯文本组件和选择题）。 */
async function captureMounted(captured, targetSet) {
  for (const body of document.querySelectorAll('[data-response-body]')) {
    const messageId = body.getAttribute('data-response-body');
    if (!targetSet.has(messageId)) continue;
    const tops = [...body.querySelectorAll('[data-d-component]')].filter(
      (el) => !el.parentElement?.closest('[data-d-component]'),
    );
    const visuals = tops.filter((el) => {
      const type = el.getAttribute('data-d-component');
      if (TEXTISH.includes(type)) return false;
      if (type === 'math') return false;
      if (type === 'badge') return false;
      if (type === 'radio-group' || type === 'radio' || type === 'button') return false;
      // segmented-control 内部虽然渲染成 radio input，但服务端把它当可离线 widget 处理、
      // 会消费一张截图当封面，所以后代检查只跳过真正的选择题组件（含 radio-group / radio），
      // 保证截图队列与服务端消费顺序一致。
      return !el.querySelector('[data-d-component="radio-group"],[data-d-component="radio"]');
    });

    const writingBlocks = [...body.querySelectorAll('[class*="writing-block-editor"]')].filter(
      (el) => !el.parentElement?.closest('[class*="writing-block-editor"]'),
    );

    const blocks = [...visuals, ...writingBlocks].sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    );
    for (let i = 0; i < blocks.length; i++) {
      const key = `${messageId}-comp-${i}`;
      if (captured.has(key)) continue;
      try {
        const dataUrl = await captureNode(blocks[i]);
        captured.set(key, { messageId, domIndex: i, type: 'component', dataUrl });
      } catch (error) {
        // 单个失败不影响其它
      }
    }

    const badges = [...body.querySelectorAll('[data-d-component="badge"]')].filter((el) => {
      const ancestor = el.parentElement?.closest('[data-d-component]');
      return !ancestor || ancestor.getAttribute('data-d-component') === 'text';
    });
    for (let i = 0; i < badges.length; i++) {
      const key = `${messageId}-badge-${i}`;
      if (captured.has(key)) continue;
      try {
        const dataUrl = await captureNode(badges[i], 1);
        captured.set(key, { messageId, domIndex: i, type: 'badge', dataUrl });
      } catch (error) {
        // 单个失败不影响其它
      }
    }

    const mermaids = [...body.querySelectorAll('[class*="mermaid-preview"]')].filter(
      (el) => !el.parentElement?.closest('[class*="mermaid-preview"]'),
    );
    for (let i = 0; i < mermaids.length; i++) {
      const key = `${messageId}-mermaid-${i}`;
      if (captured.has(key)) continue;
      try {
        const dataUrl = await captureNode(mermaids[i]);
        captured.set(key, { messageId, domIndex: i, type: 'mermaid', dataUrl });
      } catch (error) {
        // 单个失败不影响其它
      }
    }
  }
}

/** 页面上可能有多个 thread-scroll-container，挑可见且最高的那个。 */
function findScrollContainer() {
  const all = [...document.querySelectorAll('[class*="thread-scroll-container"]')];
  const visible = all.filter((el) => el.clientHeight > 0);
  return visible.sort((a, b) => b.clientHeight - a.clientHeight)[0] ?? null;
}

/** 当前 DOM 里已挂载的 data-response-body 消息 id 集合。 */
function mountedMessageIds() {
  const ids = new Set();
  for (const body of document.querySelectorAll('[data-response-body]')) {
    ids.add(body.getAttribute('data-response-body'));
  }
  return ids;
}

/** 按需采集：只截 targetSet 里的消息，已全部挂载时不撑高滚动容器。 */
async function captureFigures(messageIds) {
  const targetSet = new Set((Array.isArray(messageIds) ? messageIds : []).map(String));
  const captured = new Map();
  if (targetSet.size === 0) return [];

  const allMounted = () => {
    const mounted = mountedMessageIds();
    for (const id of targetSet) if (!mounted.has(id)) return false;
    return true;
  };

  const style = document.createElement('style');
  style.textContent =
    '[class*="Reveal-"], [class*="Reveal-"] * { visibility: visible !important; animation: none !important; }';
  document.head.appendChild(style);

  if (allMounted()) {
    try {
      await captureMounted(captured, targetSet);
    } finally {
      style.remove();
    }
    return [...captured.values()];
  }

  const scrollContainer = findScrollContainer();
  if (!scrollContainer) {
    try {
      await captureMounted(captured, targetSet);
    } finally {
      style.remove();
    }
    return [...captured.values()];
  }

  const originalTop = scrollContainer.scrollTop;
  const originalHeight = scrollContainer.style.height;
  const originalMaxHeight = scrollContainer.style.maxHeight;
  try {
    scrollContainer.style.maxHeight = 'none';
    let prevMounted = -1;
    let stable = 0;
    for (let i = 0; i < 100; i++) {
      if (allMounted()) break;
      scrollContainer.style.height = scrollContainer.scrollHeight + 2000 + 'px';
      await sleep(1000);
      const mountedCount = mountedMessageIds().size;
      if (mountedCount === prevMounted) {
        stable++;
        if (stable >= 2) break;
      } else {
        stable = 0;
        prevMounted = mountedCount;
      }
    }
    await sleep(800);
    await captureMounted(captured, targetSet);
  } finally {
    scrollContainer.style.height = originalHeight;
    scrollContainer.style.maxHeight = originalMaxHeight;
    scrollContainer.scrollTop = originalTop;
    style.remove();
  }
  return [...captured.values()];
}

/** 拉取会话原始 JSON（先取登录态 accessToken）。 */
async function loadConversation() {
  const id = conversationId();
  if (!id) return { ok: false, code: 'NOT_CONVERSATION', error: '当前标签页不是 ChatGPT 会话页' };
  const session = await fetch('/api/auth/session').then((r) => r.json());
  const token = session && session.accessToken;
  if (!token) throw new Error('没有登录态');
  const response = await fetch(`/backend-api/conversation/${id}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const conversation = await response.json();
  return {
    ok: true,
    conversationId: id,
    title: conversation.title || document.title || 'ChatGPT 会话',
    url: location.href,
    conversation,
  };
}

/** 滚动定位并高亮页面里的消息：平滑居中、淡蓝背景与蓝色描边，2.5 秒后还原内联样式。 */
function scrollToMessage(messageId) {
  const id = String(messageId || '');
  if (!id) return { ok: true, found: false };
  const escaped = CSS.escape(id);
  const target =
    document.querySelector(`[data-message-id="${escaped}"]`) ||
    document.querySelector(`[data-response-body="${escaped}"]`);
  if (!target) return { ok: true, found: false };
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const prevOutline = target.style.outline;
  const prevOffset = target.style.outlineOffset;
  const prevRadius = target.style.borderRadius;
  const prevBackground = target.style.backgroundColor;
  const prevTransition = target.style.transition;
  target.style.transition = 'background-color 0.4s ease, outline-color 0.4s ease';
  target.style.outline = '2px solid #3b82f6';
  target.style.outlineOffset = '4px';
  target.style.borderRadius = '10px';
  target.style.backgroundColor = 'rgba(59, 130, 246, 0.18)';
  setTimeout(() => {
    target.style.outline = prevOutline;
    target.style.outlineOffset = prevOffset;
    target.style.borderRadius = prevRadius;
    target.style.backgroundColor = prevBackground;
    target.style.transition = prevTransition;
  }, 2500);
  return { ok: true, found: true };
}

// ---------- 跳转定位 ----------

/** 从当前链接提取 `bnki_msg` 目标消息 id；不存在、空白或非法链接时返回 null。 */
function jumpMessageId(rawUrl) {
  try {
    const value = new URL(rawUrl).searchParams.get('bnki_msg');
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  } catch (error) {
    return null;
  }
}

/** 移除链接中的 `bnki_msg` 参数并保留其他参数与 hash；非法链接原样返回。 */
function stripJumpParam(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (!url.searchParams.has('bnki_msg')) return rawUrl;
    url.searchParams.delete('bnki_msg');
    return url.toString();
  } catch (error) {
    return rawUrl;
  }
}

let lastJumpHref = '';

/** 等待目标消息挂载（每 250ms 一次、最长 15 秒），定位高亮后清理 URL 参数。 */
async function handleJumpMessage() {
  const href = location.href;
  const messageId = jumpMessageId(href);
  if (!messageId || href === lastJumpHref) return;
  lastJumpHref = href;
  const cleanedUrl = stripJumpParam(href);
  const escaped = CSS.escape(messageId);
  const deadline = Date.now() + 15000;
  while (Date.now() <= deadline) {
    if (document.querySelector(`[data-message-id="${escaped}"]`)) {
      scrollToMessage(messageId);
      break;
    }
    await sleep(250);
  }
  try {
    history.replaceState(null, '', cleanedUrl);
  } catch (error) {
    // 清理失败不影响定位结果
  }
}

// 注入时立即检查一次；popstate 与轻量轮询覆盖 Next.js SPA 路由切换。
handleJumpMessage();
window.addEventListener('popstate', () => handleJumpMessage());
setInterval(() => handleJumpMessage(), 500);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === 'GET_CONVERSATION') {
    loadConversation()
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: String((error && error.message) || error) }));
    return true;
  }

  if (message.type === 'SCROLL_TO_MESSAGE') {
    sendResponse(scrollToMessage(message.messageId));
    return true;
  }

  if (message.type === 'CAPTURE_FIGURES') {
    captureFigures(message.messageIds)
      .then((images) => sendResponse({ ok: true, images }))
      .catch((error) => sendResponse({ ok: false, error: String((error && error.message) || error) }));
    return true;
  }

  return false;
});
