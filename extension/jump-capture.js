// 在 document_start 阶段立刻捕获 URL 中的 bnki_msg，避免 ChatGPT 前端路由在 document_idle 前把查询参数清掉。
(() => {
  try {
    const url = new URL(location.href);
    let msgId = url.searchParams.get('bnki_msg');
    if (!msgId && url.hash) {
      const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));
      msgId = hashParams.get('bnki_msg');
    }
    if (typeof msgId === 'string' && msgId.trim()) {
      const match = url.pathname.match(/\/c\/([0-9a-f-]+)/i);
      sessionStorage.setItem(
        'bnki_pending_jump',
        JSON.stringify({
          messageId: msgId.trim(),
          conversationId: match ? match[1] : null,
          at: Date.now(),
        }),
      );
    }
  } catch {
    // 忽略受限上下文异常
  }
})();
