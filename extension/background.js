// 后台 Service Worker：打开侧边栏、代理跨域图片转 data URL、广播活动标签页变化。

/** 点击工具栏图标时打开侧边栏；异常时静默忽略，不影响其它功能。 */
function enableActionClick() {
  try {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  } catch (error) {
    // 旧版 Chrome 可能不支持，忽略即可
  }
}

enableActionClick();
chrome.runtime.onInstalled.addListener(enableActionClick);
chrome.runtime.onStartup.addListener(enableActionClick);

/** ArrayBuffer → base64。Service Worker 里没有 FileReader，用分块 String.fromCharCode + btoa。 */
function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/** 拉取跨域图片字节并转成 data:<mime>;base64,...，避免截图画布被污染。 */
async function fetchImageDataUrl(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const mime = response.headers.get('content-type') || 'image/png';
  const buffer = await response.arrayBuffer();
  return `data:${mime};base64,${toBase64(buffer)}`;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== 'FETCH_IMAGE_DATA_URL') return false;
  fetchImageDataUrl(message.url)
    .then((dataUrl) => sendResponse({ ok: true, dataUrl }))
    .catch((error) => sendResponse({ ok: false, error: String((error && error.message) || error) }));
  return true;
});

/** 向侧边栏广播当前活动标签页变化；接收端不存在时忽略报错。 */
function broadcastActiveTab(tabId, url) {
  try {
    chrome.runtime.sendMessage({ type: 'ACTIVE_TAB_CHANGED', tabId, url }, () => {
      void chrome.runtime.lastError;
    });
  } catch (error) {
    // 侧边栏未打开时没有接收端，忽略
  }
}

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    broadcastActiveTab(tabId, tab.url || '');
  } catch (error) {
    broadcastActiveTab(tabId, '');
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!tab || !tab.active) return;
  if (!changeInfo.url && changeInfo.status !== 'complete') return;
  broadcastActiveTab(tabId, changeInfo.url || tab.url || '');
});
