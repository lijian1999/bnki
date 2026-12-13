// bnki 侧边栏：连接检测、卡片集/目录选择、消息勾选与保存流程。

import {
  extractConversationMessages,
  groupDecksByFolder,
  buildSectionList,
  filterMessages,
  selectRangeBetween,
  computeQaMergeSummary,
  planMessagesByRules,
  resolveMessagePlan,
  stripJumpMessageParam,
} from './lib.js';

const BNKI_BASE = 'http://localhost:18420';
const THEME_KEY = 'bnkiTheme';
const LAST_DECK_KEY = 'bnkiLastDeckId';
const DECK_KEY_PREFIX = 'bnkiDeck:';
const QA_MERGE_KEY = 'bnkiQaMerge';
const CHATGPT_URL_RE = /^https:\/\/(chatgpt\.com|chat\.openai\.com)\//;

const state = {
  online: false,
  tabId: null,
  tabUrl: '',
  conversationId: null,
  conversation: null,
  conversationUrl: null,
  conversationTitle: null,
  title: '',
  guideError: '',
  folders: [],
  decks: [],
  deckId: null,
  sections: [],
  sectionId: null,
  savedIds: new Set(),
  lastSyncedAt: null,
  messages: [],
  selectedIds: new Set(),
  query: '',
  hideSaved: false,
  rangeMode: false,
  rangeAnchorId: null,
  lastClickedId: null,
  creatingSection: false,
  openMenu: null,
  saving: false,
  qaMerge: true,
  basePlan: [],
  planSource: 'rule',
  planWarning: '',
  planOverrides: new Map(),
  analyzeSeq: 0,
  selectionDirty: false,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatSyncedAt(timestamp) {
  if (!Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${month}-${day} ${hh}:${mm}`;
}

function isChatGptUrl(url) {
  return typeof url === 'string' && CHATGPT_URL_RE.test(url);
}

async function storageGet(key) {
  try {
    const result = await chrome.storage.local.get(key);
    return result[key];
  } catch (error) {
    return undefined;
  }
}

async function storageSet(key, value) {
  try {
    await chrome.storage.local.set({ [key]: value });
  } catch (error) {
    // 存储不可用时忽略
  }
}

/** 调用本地 bnki 接口；非 2xx 抛出带后端 message 的错误。 */
async function api(path, options = {}) {
  const response = await fetch(`${BNKI_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  let body = null;
  try {
    body = await response.json();
  } catch (error) {
    body = null;
  }
  if (!response.ok) {
    const message = (body && (body.message || body.error)) || `HTTP ${response.status}`;
    throw new Error(message);
  }
  return body;
}

async function getActiveTab() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs[0] ?? null;
  } catch (error) {
    return null;
  }
}

async function checkOnline() {
  try {
    await api('/api/folders');
    state.online = true;
  } catch (error) {
    state.online = false;
  }
}

// ---------- 问答合卡计划 ----------

/** 基准计划叠加用户手动覆盖后的最终计划。 */
function resolvedPlan() {
  return resolveMessagePlan(state.messages, state.basePlan, state.planOverrides);
}

function planById(plan) {
  const map = new Map();
  for (const item of Array.isArray(plan) ? plan : []) {
    if (item && item.messageId) map.set(item.messageId, item);
  }
  return map;
}

function initSessionPlan() {
  state.basePlan = planMessagesByRules(state.messages);
  state.planSource = 'rule';
  state.planWarning = '';
  state.planOverrides.clear();
}

function renderAnalyzePill() {
  const pill = $('analyzePill');
  if (!pill) return;
  const source = state.qaMerge ? state.planSource : 'rule';
  pill.classList.remove('loading', 'llm', 'rule');
  pill.classList.add(source === 'llm' ? 'llm' : source === 'loading' ? 'loading' : 'rule');
  if (source === 'llm') {
    pill.textContent = '✦ AI 已校对';
    pill.title = state.planWarning || '本地模型已校对切分方案';
  } else if (source === 'loading') {
    pill.textContent = 'AI 校对中…';
    pill.title = '正在请求本地模型校对切分方案…';
  } else {
    pill.textContent = '规则切分';
    pill.title = state.planWarning || '按规则自动切分，可点击消息标签微调';
  }
}

/** 只取消「尚未被手动改动」且新判为流程词的消息勾选。 */
function syncSelectionWithAnalyze() {
  if (!state.qaMerge) return;
  const plan = planById(state.basePlan);
  for (const message of state.messages) {
    if (state.planOverrides.has(message.id)) continue;
    const item = plan.get(message.id);
    if (item && item.action === 'skip' && !state.savedIds.has(message.id)) {
      state.selectedIds.delete(message.id);
    }
  }
}

/** 后台异步请求本地模型校对；旧会话的返回通过 analyzeSeq 丢弃。 */
async function runAnalyzeInBackground() {
  if (!state.qaMerge || !state.online || !state.conversation || state.messages.length === 0) return;
  const seq = ++state.analyzeSeq;
  state.planSource = 'loading';
  state.planWarning = '';
  renderAnalyzePill();
  try {
    const res = await api('/api/import/chatgpt/analyze', {
      method: 'POST',
      body: JSON.stringify({ conversation: state.conversation }),
    });
    if (seq !== state.analyzeSeq) return;
    if (!res || !Array.isArray(res.items)) throw new Error('分析结果格式不正确');
    state.basePlan = res.items;
    state.planSource = res.source === 'llm' ? 'llm' : 'rule';
    state.planWarning = res.warning || '';
    if (!state.selectionDirty) syncSelectionWithAnalyze();
    renderMsgList();
    renderFooter();
    renderAnalyzePill();
  } catch (error) {
    if (seq !== state.analyzeSeq) return;
    state.planSource = 'rule';
    state.planWarning = '';
    renderAnalyzePill();
  }
}

// ---------- 主题 ----------

function setTheme(dark) {
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : '');
  $('themeBtn').textContent = dark ? '☀️' : '🌙';
  $('themeBtn').title = dark ? '切换到浅色' : '切换到深色';
}

async function applyTheme() {
  const stored = await storageGet(THEME_KEY);
  let dark;
  if (stored === 'dark' || stored === 'light') dark = stored === 'dark';
  else dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  setTheme(dark);
}

async function toggleTheme() {
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  setTheme(!dark);
  await storageSet(THEME_KEY, dark ? 'light' : 'dark');
}

// ---------- 会话与库数据 ----------

async function loadLibrary() {
  try {
    const [folders, decks] = await Promise.all([
      api('/api/folders'),
      api('/api/decks?view=all&sort=updated'),
    ]);
    state.folders = Array.isArray(folders) ? folders : [];
    state.decks = Array.isArray(decks) ? decks : [];
  } catch (error) {
    state.folders = [];
    state.decks = [];
  }
}

/** 记住每个会话上次选的卡片集；无记录时用全局上次选择。 */
async function pickDeck() {
  const perConversationKey = state.conversationId ? `${DECK_KEY_PREFIX}${state.conversationId}` : null;
  let deckId = perConversationKey ? await storageGet(perConversationKey) : undefined;
  if (!deckId) deckId = await storageGet(LAST_DECK_KEY);
  if (deckId && state.decks.some((deck) => deck.id === deckId)) state.deckId = deckId;
  else state.deckId = state.decks[0] ? state.decks[0].id : null;
}

function applyDefaultSelection() {
  const plan = planById(state.basePlan);
  const selected = state.messages.filter((message) => {
    if (state.savedIds.size > 0 && state.savedIds.has(message.id)) return false;
    if (!state.qaMerge) return true;
    const item = plan.get(message.id);
    return !item || item.action !== 'skip';
  });
  state.selectedIds = new Set(selected.map((message) => message.id));
  state.rangeAnchorId = null;
  state.rangeMode = false;
  state.selectionDirty = false;
}

/** 拉取目录列表与同步状态，并按增量场景给出默认勾选。 */
async function loadDeckContext() {
  state.sections = [];
  state.savedIds = new Set();
  state.lastSyncedAt = null;
  state.sectionId = null;
  if (!state.deckId || !state.conversationId) {
    applyDefaultSelection();
    return;
  }
  try {
    const deckId = encodeURIComponent(state.deckId);
    const conversationId = encodeURIComponent(state.conversationId);
    const [items, status] = await Promise.all([
      api(`/api/decks/${deckId}/items`),
      api(`/api/import/chatgpt/status?deckId=${deckId}&conversationId=${conversationId}`),
    ]);
    state.sections = buildSectionList(items);
    state.savedIds = new Set(Array.isArray(status?.savedMessageIds) ? status.savedMessageIds : []);
    state.lastSyncedAt = status?.lastSyncedAt ?? null;
    const lastSectionId = status?.lastSectionId;
    state.sectionId = lastSectionId && state.sections.some((s) => s.id === lastSectionId) ? lastSectionId : null;
  } catch (error) {
    showToast(`读取卡片集目录失败：${error.message}`);
  }
  applyDefaultSelection();
}

async function refreshSession() {
  state.analyzeSeq += 1;
  state.basePlan = [];
  state.planSource = 'rule';
  state.planWarning = '';
  state.planOverrides.clear();
  state.selectionDirty = false;
  await checkOnline();
  if (!state.online) {
    renderViews();
    return;
  }
  const tab = await getActiveTab();
  state.tabId = tab ? tab.id : null;
  state.tabUrl = tab ? tab.url || '' : '';
  state.guideError = '';
  state.conversation = null;
  state.conversationId = null;
  state.conversationUrl = null;
  state.conversationTitle = null;
  state.messages = [];
  if (!isChatGptUrl(state.tabUrl)) {
    renderViews();
    return;
  }
  try {
    const response = await chrome.tabs.sendMessage(state.tabId, { type: 'GET_CONVERSATION' });
    if (!response || !response.ok) {
      state.guideError = (response && response.error) || '';
      renderViews();
      return;
    }
    state.conversationId = response.conversationId;
    state.conversation = response.conversation;
    state.conversationUrl = stripJumpMessageParam(response.url || '') || null;
    state.conversationTitle = (response.title || '').trim() || null;
    state.title = response.title || 'ChatGPT 会话';
    state.messages = extractConversationMessages(response.conversation);
    initSessionPlan();
  } catch (error) {
    state.guideError = '扩展脚本尚未注入当前页面，请刷新 ChatGPT 页面后再试';
    renderViews();
    return;
  }
  await loadLibrary();
  await pickDeck();
  await loadDeckContext();
  renderViews();
  runAnalyzeInBackground();
}

// ---------- 视图切换 ----------

function renderGuide() {
  if (!isChatGptUrl(state.tabUrl)) {
    $('guideTitle').textContent = '请切换到 ChatGPT 会话标签页';
    $('guideDesc').textContent = '当前标签页不是 chatgpt.com 会话页。打开一个 ChatGPT 对话后回到这里，或点击刷新。';
  } else {
    $('guideTitle').textContent = '还没有读到会话内容';
    $('guideDesc').textContent = state.guideError || '请刷新 ChatGPT 页面让扩展脚本重新注入，然后点击刷新。';
  }
}

function renderViews() {
  const badge = $('connBadge');
  badge.classList.toggle('offline', !state.online);
  badge.innerHTML = `<span class="sp-conn-dot"></span>${state.online ? '已连接' : '未连接'}`;
  $('offlineView').style.display = state.online ? 'none' : 'block';
  const ready = state.online && !!state.conversation;
  renderGuide();
  $('guideView').style.display = state.online && !ready ? 'block' : 'none';
  $('onlineView').style.display = ready ? 'flex' : 'none';
  if (ready) renderAll();
}

function renderAll() {
  renderDeckTrigger();
  renderSyncHint();
  renderAnalyzePill();
  renderMsgList();
  renderFooter();
}

// ---------- 卡片集 / 目录选择 ----------

function currentDeck() {
  return state.decks.find((deck) => deck.id === state.deckId) ?? null;
}

function renderDeckTrigger() {
  const deck = currentDeck();
  $('deckValText').textContent = deck ? deck.title : '选择卡片集…';
  const section = state.sections.find((s) => s.id === state.sectionId);
  $('sectionValText').textContent = section ? `H${section.level} · ${section.title}` : '卡片集末尾（不放入目录）';
}

function renderDeckDropdown() {
  const query = ($('deckSearch').value || '').trim();
  const groups = groupDecksByFolder(state.decks, state.folders, query);
  let html = '';
  for (const group of groups) {
    html += `<div class="dd-group">${escapeHtml(group.folderName)}</div>`;
    for (const deck of group.decks) {
      const count = deck.counts?.total ?? 0;
      html += `
        <div class="dd-item ${deck.id === state.deckId ? 'selected' : ''}" data-deck-id="${escapeHtml(deck.id)}">
          <span class="dd-item-left"><span>📚</span><span class="dd-item-title">${escapeHtml(deck.title)}</span></span>
          <span class="dd-meta">${count} 张</span>
        </div>`;
    }
  }
  $('deckList').innerHTML = html || '<div class="empty-state" style="padding:16px">没有匹配的卡片集</div>';
}

function renderSectionDropdown() {
  const deck = currentDeck();
  const query = ($('sectionSearch').value || '').trim().toLowerCase();
  let html = '';
  if (!query || '末尾'.includes(query) || '根目录'.includes(query)) {
    html += `
      <div class="dd-item ${state.sectionId === null ? 'selected' : ''}" data-section-id="">
        <span class="dd-item-left"><span>📄</span><span class="dd-item-title">卡片集末尾（不放入目录）</span></span>
      </div>`;
  }
  for (const section of state.sections) {
    if (query && !String(section.title).toLowerCase().includes(query)) continue;
    const indent = (section.level - 1) * 14;
    const prefix = section.level > 1 ? '└ ' : '';
    html += `
      <div class="dd-item ${state.sectionId === section.id ? 'selected' : ''}" data-section-id="${escapeHtml(section.id)}" style="padding-left:${8 + indent}px">
        <span class="dd-item-left">
          <span style="font-size:10.5px;color:var(--text-3);font-family:var(--mono);">H${section.level}</span>
          <span class="dd-item-title">${prefix}${escapeHtml(section.title)}</span>
        </span>
        <span class="dd-meta">${section.count}</span>
      </div>`;
  }
  $('sectionList').innerHTML = html || '<div class="empty-state" style="padding:16px">没有匹配的目录</div>';
  renderSectionFooter(deck);
}

function renderSectionFooter(deck) {
  const footer = $('sectionFooter');
  if (!state.creatingSection) {
    footer.innerHTML = `<button class="dd-create-btn" data-action="open-new">＋ 在「${escapeHtml(deck ? deck.title : '卡片集')}」中新建目录…</button>`;
    return;
  }
  footer.innerHTML = `
    <div class="new-sec-form">
      <div class="new-sec-row">
        <select id="newSecLevel">
          <option value="1">H1 一级</option>
          <option value="2" selected>H2 二级</option>
          <option value="3">H3 三级</option>
        </select>
        <input type="text" id="newSecTitle" placeholder="目录名（如：2.3 练习补充）" />
      </div>
      <div class="new-sec-actions">
        <button class="mini-btn" data-action="cancel-new">取消</button>
        <button class="mini-btn primary" data-action="confirm-new">创建并选中</button>
      </div>
    </div>`;
  setTimeout(() => {
    const input = $('newSecTitle');
    if (input) input.focus();
  }, 20);
}

function closeDropdowns() {
  state.openMenu = null;
  $('deckDropdown').classList.remove('open');
  $('sectionDropdown').classList.remove('open');
}

function toggleDropdown(which) {
  state.openMenu = state.openMenu === which ? null : which;
  state.creatingSection = false;
  $('deckDropdown').classList.toggle('open', state.openMenu === 'deck');
  $('sectionDropdown').classList.toggle('open', state.openMenu === 'section');
  if (state.openMenu === 'deck') {
    $('deckSearch').value = '';
    renderDeckDropdown();
    setTimeout(() => $('deckSearch').focus(), 20);
  } else if (state.openMenu === 'section') {
    $('sectionSearch').value = '';
    renderSectionDropdown();
    setTimeout(() => $('sectionSearch').focus(), 20);
  }
}

async function selectDeck(deckId) {
  state.deckId = deckId;
  state.sectionId = null;
  state.creatingSection = false;
  closeDropdowns();
  await storageSet(LAST_DECK_KEY, deckId);
  if (state.conversationId) await storageSet(`${DECK_KEY_PREFIX}${state.conversationId}`, deckId);
  await loadDeckContext();
  renderAll();
  renderDeckDropdown();
  renderSectionDropdown();
}

function selectSection(sectionId) {
  state.sectionId = sectionId;
  closeDropdowns();
  renderDeckTrigger();
  renderFooter();
}

function openNewSectionForm() {
  state.creatingSection = true;
  renderSectionDropdown();
}

function cancelNewSection() {
  state.creatingSection = false;
  renderSectionDropdown();
}

async function confirmNewSection() {
  const titleInput = $('newSecTitle');
  const levelInput = $('newSecLevel');
  const title = (titleInput?.value || '').trim();
  const level = Number(levelInput?.value) || 2;
  if (!title || !state.deckId) return;
  try {
    const item = await api('/api/items', {
      method: 'POST',
      body: JSON.stringify({ deckId: state.deckId, kind: 'section', level, title }),
    });
    const items = await api(`/api/decks/${encodeURIComponent(state.deckId)}/items`);
    state.sections = buildSectionList(items);
    state.sectionId = item?.id ?? null;
    state.creatingSection = false;
    closeDropdowns();
    renderDeckTrigger();
    renderSectionDropdown();
    renderFooter();
  } catch (error) {
    showToast(`新建目录失败：${error.message}`);
  }
}

// ---------- 同步提示 ----------

function renderSyncHint() {
  const element = $('syncHint');
  const savedCount = state.savedIds.size;
  const unsavedCount = state.messages.filter((m) => !state.savedIds.has(m.id)).length;
  if (savedCount === 0) {
    element.innerHTML = '<span>本会话尚未导入过此卡片集</span><span class="badge-new">建议全量保存</span>';
  } else if (unsavedCount > 0) {
    const last = state.lastSyncedAt ? `（上次 ${formatSyncedAt(state.lastSyncedAt)}）` : '';
    element.innerHTML = `<span>已保存 ${savedCount} 条${last}</span><span class="badge-new">发现 ${unsavedCount} 条新增</span>`;
  } else {
    element.innerHTML = `<span style="color:var(--green-text)">✓ 本会话全部 ${savedCount} 条均已保存</span><span>可勾选覆盖更新</span>`;
  }
}

// ---------- 消息列表 ----------

function visibleMessages() {
  return filterMessages(state.messages, {
    savedIds: state.savedIds,
    query: state.query,
    hideSaved: state.hideSaved,
  });
}

function renderQuickChips() {
  const plan = resolvedPlan();
  const planMap = planById(plan);
  const summary = computeQaMergeSummary(state.messages, state.selectedIds, state.savedIds, plan, state.qaMerge);
  const unsavedBtn = $('btnSelectUnsaved');
  unsavedBtn.style.display = state.savedIds.size > 0 ? 'inline-flex' : 'none';
  unsavedBtn.textContent = `只选新增 (${summary.unsavedSelectableTotal})`;
  const selectable = state.messages.filter((message) => {
    if (state.savedIds.has(message.id)) return false;
    if (!state.qaMerge) return true;
    const item = planMap.get(message.id);
    return !item || item.action !== 'skip';
  });
  const onlyUnsavedSelected =
    selectable.length > 0 &&
    selectable.every((message) => state.selectedIds.has(message.id)) &&
    summary.existingCount === 0;
  unsavedBtn.classList.toggle('active', onlyUnsavedSelected);

  const visible = visibleMessages();
  const candidates = state.qaMerge
    ? visible.filter((message) => {
        const item = planMap.get(message.id);
        return !item || item.action !== 'skip';
      })
    : visible;
  const allSelected = candidates.length > 0 && candidates.every((m) => state.selectedIds.has(m.id));
  $('btnSelectAll').textContent = allSelected ? '取消全选' : '全选';
  $('btnSelectAll').classList.toggle('active', allSelected);
  $('btnRangeMode').classList.toggle('range-on', state.rangeMode);
  $('rangeBanner').classList.toggle('show', state.rangeMode);
  $('hideSavedWrap').style.display = state.savedIds.size > 0 ? 'inline-flex' : 'none';
}

/** 用户消息的合卡归属胶囊；点击可循环切换。 */
function planPillHtml(message, planItem) {
  if (!state.qaMerge || !message || message.role !== 'user' || !planItem) return '';
  let label;
  if (planItem.action === 'merge_to_prev') {
    const target = state.messages.find((item) => item.id === planItem.targetAssistantId);
    label = `↳ 合入 #${target ? target.index : '?'} 背面`;
  } else if (planItem.action === 'skip') {
    label = '流程词·跳过';
  } else {
    label = planItem.reason === 'opening' ? '开场·独立成卡' : '独立成卡';
  }
  const pillClass = planItem.action === 'merge_to_prev' ? 'merge' : planItem.action;
  return `<button class="plan-pill ${pillClass}" data-plan-id="${escapeHtml(message.id)}" title="点击切换：合入 / 独立成卡 / 跳过">${escapeHtml(label)}</button>`;
}

/** AI 消息底部评价剥离提示；点击可开关本条拆分。 */
function evalHintHtml(message, planItem, planMap) {
  if (!state.qaMerge || !message || message.role !== 'assistant') return '';
  const index = state.messages.indexOf(message);
  if (index <= 0) return '';
  const prevUser = state.messages[index - 1];
  if (!prevUser || prevUser.role !== 'user') return '';
  const prevPlan = planMap.get(prevUser.id);
  if (!prevPlan || prevPlan.action !== 'merge_to_prev') return '';
  const override = state.planOverrides.get(message.id);
  const disabled = !!(override && override.disableEvalSplit === true);
  const enabled = !!planItem && planItem.evalEndLine != null;
  if (!enabled && !disabled) return '';
  if (disabled || !enabled) {
    return `<button class="eval-hint off" data-eval-id="${escapeHtml(message.id)}" title="点击恢复本条评价剥离">✂ 评价保留在正面（点击恢复剥离）</button>`;
  }
  const target = state.messages.find((item) => item.id === prevPlan.targetAssistantId);
  const snippet = planItem.evalSnippet || '';
  const label = `✂ 开头评价归入 #${target ? target.index : '?'} 背面${snippet ? `：“${snippet}”` : ''}`;
  return `<button class="eval-hint" data-eval-id="${escapeHtml(message.id)}" title="点击关闭本条评价剥离">${escapeHtml(label)}</button>`;
}

function renderMsgList() {
  renderQuickChips();
  const list = visibleMessages();
  const plan = resolvedPlan();
  const planMap = planById(plan);
  const container = $('msgList');
  if (list.length === 0) {
    container.innerHTML = '<div class="empty-state">没有符合条件的消息</div>';
    return;
  }
  let html = '';
  let insertedNewDivider = false;
  for (const message of list) {
    const isSaved = state.savedIds.has(message.id);
    const isChecked = state.selectedIds.has(message.id);
    if (state.savedIds.size > 0 && !isSaved && !insertedNewDivider && !state.hideSaved) {
      insertedNewDivider = true;
      html += '<div class="list-divider">新增消息（未保存）</div>';
    }
    const statusPill = isSaved
      ? '<span class="status-pill saved">已保存</span>'
      : state.savedIds.size > 0
        ? '<span class="status-pill unsaved">新增</span>'
        : '';
    const tags = message.hasWidget || message.hasCode
      ? `<div class="msg-tags">${message.hasWidget ? '<span class="mini-tag widget">🧩 图示组件</span>' : ''}${message.hasCode ? '<span class="mini-tag">&lt;/&gt; 代码块</span>' : ''}</div>`
      : '';
    const planItem = planMap.get(message.id);
    html += `
      <div class="msg-item ${isChecked ? 'checked' : ''} ${isSaved ? 'saved' : ''} ${state.rangeAnchorId === message.id ? 'range-anchor' : ''}" data-msg-id="${escapeHtml(message.id)}">
        <input type="checkbox" class="msg-cb" ${isChecked ? 'checked' : ''} />
        <div class="msg-body">
          <div class="msg-top">
            <span class="msg-idx">${message.index}</span>
            <span class="role-badge ${message.role}">${message.role === 'user' ? '用户' : 'ChatGPT'}</span>
            <span class="msg-time">${escapeHtml(message.timeLabel)}</span>
            ${planPillHtml(message, planItem)}
            ${statusPill}
          </div>
          <div class="msg-snippet">${escapeHtml(message.snippet || message.text)}</div>
          ${tags}
          ${evalHintHtml(message, planItem, planMap)}
        </div>
      </div>`;
  }
  container.innerHTML = html;
}

function toggleSelected(id) {
  if (state.selectedIds.has(id)) state.selectedIds.delete(id);
  else state.selectedIds.add(id);
  state.selectionDirty = true;
}

function hasPreviousAssistant(messageId) {
  const index = state.messages.findIndex((message) => message.id === messageId);
  if (index < 0) return false;
  for (let i = index - 1; i >= 0; i--) {
    if (state.messages[i] && state.messages[i].role === 'assistant') return true;
  }
  return false;
}

/** 点击用户归属胶囊：合入 → 独立成卡 → 跳过 → 合入（无前序 AI 时在成卡/跳过间切换）。 */
function cyclePlanAction(messageId) {
  if (state.saving) return;
  const message = state.messages.find((item) => item.id === messageId);
  if (!message || message.role !== 'user') return;
  const planItem = resolvedPlan().find((item) => item.messageId === messageId);
  const current = planItem ? planItem.action : 'card';
  let next;
  if (current === 'merge_to_prev') next = 'card';
  else if (current === 'card') next = 'skip';
  else next = hasPreviousAssistant(messageId) ? 'merge_to_prev' : 'card';
  const previous = state.planOverrides.get(messageId);
  state.planOverrides.set(messageId, { ...(previous || {}), action: next });
  if (next === 'skip') {
    if (state.selectedIds.has(messageId)) {
      state.selectedIds.delete(messageId);
      state.selectionDirty = true;
    }
  } else if (current === 'skip' && !state.selectedIds.has(messageId)) {
    state.selectedIds.add(messageId);
    state.selectionDirty = true;
  }
  renderMsgList();
  renderFooter();
}

/** 点击 AI 评价提示：切换本条评价剥离。 */
function toggleEvalSplit(messageId) {
  if (state.saving) return;
  const message = state.messages.find((item) => item.id === messageId);
  if (!message || message.role !== 'assistant') return;
  const previous = state.planOverrides.get(messageId);
  const disabled = !!(previous && previous.disableEvalSplit === true);
  state.planOverrides.set(messageId, { ...(previous || {}), disableEvalSplit: !disabled });
  renderMsgList();
  renderFooter();
}

function updateRangeBannerText(id) {
  const message = state.messages.find((m) => m.id === id);
  $('rangeBannerText').textContent = `已选起点 #${message ? message.index : ''}，请再点击终点消息`;
}

async function scrollToChatMessage(id) {
  if (state.tabId == null) return;
  try {
    await chrome.tabs.sendMessage(state.tabId, { type: 'SCROLL_TO_MESSAGE', messageId: id });
  } catch (error) {
    // 页面脚本未注入时忽略定位失败
  }
}

function handleItemClick(id, event, fromCheckbox) {
  if (state.saving) return;
  const isShift = !!(event && event.shiftKey);

  if (state.rangeMode) {
    if (!state.rangeAnchorId) {
      state.rangeAnchorId = id;
      state.selectedIds.add(id);
      updateRangeBannerText(id);
    } else {
      state.selectedIds = selectRangeBetween(state.messages, state.rangeAnchorId, id, state.selectedIds);
      state.rangeAnchorId = null;
      state.rangeMode = false;
    }
    state.selectionDirty = true;
    renderMsgList();
    renderFooter();
    scrollToChatMessage(id);
    return;
  }

  if (isShift && state.lastClickedId) {
    state.selectedIds = selectRangeBetween(state.messages, state.lastClickedId, id, state.selectedIds);
    state.selectionDirty = true;
    renderMsgList();
    renderFooter();
    scrollToChatMessage(id);
    return;
  }

  if (fromCheckbox) {
    toggleSelected(id);
    state.lastClickedId = id;
    renderMsgList();
    renderFooter();
    return;
  }

  scrollToChatMessage(id);
  toggleSelected(id);
  state.lastClickedId = id;
  renderMsgList();
  renderFooter();
}

function onSearchInput() {
  state.query = $('msgSearch').value;
  $('searchClear').classList.toggle('show', state.query.length > 0);
  renderMsgList();
  renderFooter();
}

function clearSearch() {
  $('msgSearch').value = '';
  state.query = '';
  $('searchClear').classList.remove('show');
  renderMsgList();
  renderFooter();
}

function selectUnsaved() {
  const plan = planById(resolvedPlan());
  const targets = state.messages.filter((message) => {
    if (state.savedIds.has(message.id)) return false;
    if (!state.qaMerge) return true;
    const item = plan.get(message.id);
    return !item || item.action !== 'skip';
  });
  state.selectedIds = new Set(targets.map((message) => message.id));
  state.selectionDirty = true;
  renderMsgList();
  renderFooter();
}

function toggleSelectAll() {
  const visible = visibleMessages();
  const plan = planById(resolvedPlan());
  const candidates = state.qaMerge
    ? visible.filter((message) => {
        const item = plan.get(message.id);
        return !item || item.action !== 'skip';
      })
    : visible;
  const allSelected = candidates.length > 0 && candidates.every((message) => state.selectedIds.has(message.id));
  if (allSelected) {
    for (const message of visible) state.selectedIds.delete(message.id);
  } else {
    for (const message of candidates) state.selectedIds.add(message.id);
  }
  state.selectionDirty = true;
  renderMsgList();
  renderFooter();
}

function selectOnlyAI() {
  const targets = state.messages.filter(
    (m) => m.role === 'assistant' && (state.savedIds.size === 0 || !state.savedIds.has(m.id)),
  );
  state.selectedIds = new Set(targets.map((m) => m.id));
  state.selectionDirty = true;
  renderMsgList();
  renderFooter();
}

function toggleRangeMode() {
  state.rangeMode = !state.rangeMode;
  state.rangeAnchorId = null;
  $('rangeBannerText').textContent = '连选模式：点击起点消息，再点击终点消息即可选中整段';
  renderMsgList();
  renderFooter();
}

// ---------- 底部统计与保存 ----------

function renderFooter() {
  const summary = computeQaMergeSummary(
    state.messages,
    state.selectedIds,
    state.savedIds,
    resolvedPlan(),
    state.qaMerge,
  );
  $('selMain').textContent = state.qaMerge
    ? `已选 ${summary.selectedCount} 条（含 ${summary.mergedUserSelectedCount} 条回答合并）`
    : `已选 ${summary.selectedCount} / ${summary.total}`;
  if (summary.selectedCount === 0) {
    $('selSub').textContent = '勾选消息后可保存到所选目录';
  } else {
    const parts = [];
    if (state.qaMerge) parts.push(`预计 ${summary.estimatedCards} 张卡`);
    if (summary.aiCount) parts.push(`${summary.aiCount} 条 AI`);
    if (summary.userCount) parts.push(`${summary.userCount} 条用户`);
    if (state.savedIds.size > 0) {
      parts.push(`${summary.newCount} 新增${summary.existingCount ? ` · ${summary.existingCount} 已存在` : ''}`);
    }
    $('selSub').textContent = parts.join(' · ');
  }

  const button = $('saveBtn');
  button.disabled = summary.selectedCount === 0 || state.saving;
  if (state.saving) button.textContent = '保存中…';
  else if (state.savedIds.size === 0 && summary.selectedCount === summary.total) {
    button.textContent = `全量保存 (${summary.selectedCount})`;
  } else if (state.savedIds.size > 0) {
    button.textContent = `增量保存 (${summary.selectedCount})`;
  } else {
    button.textContent = `保存选中 (${summary.selectedCount})`;
  }
}

function showProgress(text, percent) {
  $('progressBox').classList.add('show');
  $('progressText').textContent = text;
  $('progressFill').style.width = `${percent}%`;
}

function hideProgress() {
  $('progressBox').classList.remove('show');
}

function showResult(response, captureFailed) {
  const created = response?.created ?? response?.cards ?? 0;
  const updated = response?.updated ?? 0;
  const skipped = response?.skipped ?? 0;
  const widgets = response?.widgets ?? 0;
  const issues = Array.isArray(response?.issues) ? response.issues.length : 0;
  let text = `✓ 已新增 ${created} 条`;
  if (updated) text += `、更新 ${updated} 条`;
  if (skipped) text += `、跳过 ${skipped} 条`;
  text += `（保留 ${widgets} 个组件）`;
  if (issues) text += ` · ${issues} 张卡体检提示，可在卡片集里核对`;
  if (captureFailed) text += ' · 图示未采集，已降级为文字';
  $('resultText').textContent = text;
  $('resultBanner').classList.add('show');
}

async function runSave() {
  const selected = state.messages.filter((m) => state.selectedIds.has(m.id));
  if (selected.length === 0 || state.saving) return;
  if (!state.deckId || !state.conversation) return;

  state.saving = true;
  $('resultBanner').classList.remove('show');
  renderFooter();

  const deck = currentDeck();
  const section = state.sections.find((s) => s.id === state.sectionId);
  const destName = section ? `${deck ? deck.title : ''} / ${section.title}` : `${deck ? deck.title : ''}（末尾）`;
  const aiIds = selected.filter((m) => m.role === 'assistant').map((m) => m.id);
  let images = [];
  let captureFailed = false;

  if (aiIds.length > 0) {
    showProgress(`1/3 正在对已选的 ${selected.length} 条消息采集组件…`, 20);
    try {
      const response = await chrome.tabs.sendMessage(state.tabId, { type: 'CAPTURE_FIGURES', messageIds: aiIds });
      if (!response || !response.ok) throw new Error((response && response.error) || '采集失败');
      images = Array.isArray(response.images) ? response.images : [];
    } catch (error) {
      captureFailed = true;
      showToast('图示采集失败，请刷新 ChatGPT 页面后重试；本次先只保存文字内容');
    }
  } else {
    showProgress('1/3 已选消息均为用户消息，跳过图示采集…', 20);
  }

  showProgress(`2/3 正在写入「${destName}」…`, 70);
  try {
    const payload = {
      deckId: state.deckId,
      source: 'json',
      conversation: state.conversation,
      images,
      messageIds: selected.map((m) => m.id),
      sectionId: state.sectionId,
      qaMerge: state.qaMerge,
    };
    if (state.qaMerge) payload.plan = resolvedPlan();
    if (state.conversationUrl) payload.url = state.conversationUrl;
    if (state.conversationTitle) payload.title = state.conversationTitle;
    const response = await api('/api/import/chatgpt', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    showProgress('3/3 正在刷新同步状态与目录…', 100);
    await Promise.all([loadLibrary(), loadDeckContext()]);
    state.selectedIds.clear();
    state.saving = false;
    hideProgress();
    showResult(response, captureFailed);
    renderAll();
  } catch (error) {
    state.saving = false;
    hideProgress();
    showToast(`保存失败：${error.message}`);
    renderFooter();
  }
}

// ---------- 轻提示 ----------

let toastTimer = null;
function showToast(text) {
  const element = $('toast');
  element.textContent = text;
  element.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove('show'), 6000);
}

// ---------- 事件绑定 ----------

function bindEvents() {
  $('themeBtn').addEventListener('click', toggleTheme);
  $('refreshBtn').addEventListener('click', refreshSession);
  $('retryBtn').addEventListener('click', refreshSession);
  $('guideRefreshBtn').addEventListener('click', refreshSession);

  $('deckTrigger').addEventListener('click', () => toggleDropdown('deck'));
  $('sectionTrigger').addEventListener('click', () => toggleDropdown('section'));
  $('deckSearch').addEventListener('input', renderDeckDropdown);
  $('sectionSearch').addEventListener('input', renderSectionDropdown);

  $('deckList').addEventListener('click', (event) => {
    const item = event.target.closest('[data-deck-id]');
    if (item) selectDeck(item.dataset.deckId);
  });
  $('sectionList').addEventListener('click', (event) => {
    const item = event.target.closest('[data-section-id]');
    if (!item) return;
    selectSection(item.dataset.sectionId || null);
  });
  $('sectionFooter').addEventListener('click', (event) => {
    event.stopPropagation();
    const button = event.target.closest('[data-action]');
    if (!button) return;
    if (button.dataset.action === 'open-new') openNewSectionForm();
    else if (button.dataset.action === 'cancel-new') cancelNewSection();
    else if (button.dataset.action === 'confirm-new') confirmNewSection();
  });
  $('sectionFooter').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.id === 'newSecTitle') {
      event.preventDefault();
      confirmNewSection();
    } else if (event.key === 'Escape' && state.creatingSection) {
      event.preventDefault();
      cancelNewSection();
    }
  });

  $('msgSearch').addEventListener('input', onSearchInput);
  $('searchClear').addEventListener('click', clearSearch);
  $('btnSelectUnsaved').addEventListener('click', selectUnsaved);
  $('btnSelectAll').addEventListener('click', toggleSelectAll);
  $('btnSelectAI').addEventListener('click', selectOnlyAI);
  $('btnRangeMode').addEventListener('click', toggleRangeMode);
  $('rangeExitBtn').addEventListener('click', toggleRangeMode);
  $('hideSavedCb').addEventListener('change', () => {
    state.hideSaved = $('hideSavedCb').checked;
    renderMsgList();
    renderFooter();
  });
  $('qaMergeCb').addEventListener('change', async () => {
    state.qaMerge = $('qaMergeCb').checked;
    renderAll();
    await storageSet(QA_MERGE_KEY, state.qaMerge);
    if (state.qaMerge && state.planSource === 'rule') void runAnalyzeInBackground();
  });

  $('msgList').addEventListener('click', (event) => {
    const planPill = event.target.closest('.plan-pill');
    if (planPill) {
      event.stopPropagation();
      cyclePlanAction(planPill.dataset.planId);
      return;
    }
    const evalHint = event.target.closest('.eval-hint');
    if (evalHint) {
      event.stopPropagation();
      toggleEvalSplit(evalHint.dataset.evalId);
      return;
    }
    const item = event.target.closest('.msg-item');
    if (!item) return;
    const fromCheckbox = !!event.target.closest('input.msg-cb');
    handleItemClick(item.dataset.msgId, event, fromCheckbox);
  });

  $('saveBtn').addEventListener('click', runSave);
  $('resultLink').addEventListener('click', () => {
    if (state.deckId) chrome.tabs.create({ url: `${BNKI_BASE}/deck/${state.deckId}` });
  });

  document.addEventListener('click', (event) => {
    if (!event.target.closest('#deckPickerWrap') && !event.target.closest('#sectionPickerWrap')) closeDropdowns();
  });
}

function extractConversationIdFromUrl(url) {
  if (typeof url !== 'string') return null;
  const m = url.match(/\/c\/([0-9a-f-]+)/i);
  return m ? m[1] : null;
}

chrome.runtime.onMessage.addListener((message) => {
  if (!message || message.type !== 'ACTIVE_TAB_CHANGED') return false;
  if (state.saving) return false;
  // 同一个标签页、同一段已加载的会话发生非导航更新时，不打断用户当前勾选状态。
  const nextCid = extractConversationIdFromUrl(message.url);
  if (state.conversation && message.tabId === state.tabId && nextCid && nextCid === state.conversationId) {
    return false;
  }
  refreshSession();
  return false;
});

async function init() {
  await applyTheme();
  const storedQaMerge = await storageGet(QA_MERGE_KEY);
  state.qaMerge = storedQaMerge !== false;
  $('qaMergeCb').checked = state.qaMerge;
  bindEvents();
  await refreshSession();
}

init();
