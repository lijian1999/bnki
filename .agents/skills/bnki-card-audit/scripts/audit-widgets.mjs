#!/usr/bin/env node
/**
 * bnki 卡片导入体检（静态部分）。
 *
 * 把一批卡片里的交互组件逐个编译、在 jsdom 里渲染一遍，标出内容层面的可疑问题，
 * 输出 CSV / JSON 供报告使用。高度裁切、空白这类需要真实布局的问题交给浏览器环节
 * （见 references/browse-recipes.md），jsdom 不做布局，量不出高度。
 *
 * 用法：
 *   npx tsx .agents/skills/bnki-card-audit/scripts/audit-widgets.mjs --deck b4onhboahmme
 *   npx tsx .agents/skills/bnki-card-audit/scripts/audit-widgets.mjs --cards 76dymkfnp01k,ii7ojm2yc4qb --out reports/batch4
 *
 * 参数：
 *   --deck <deckId>   体检整个卡片集（走 /api/decks/<id>/items）
 *   --cards <id,...>  只体检指定卡片（走 /api/items/<id>）
 *   --out <dir>       输出目录，默认 reports
 *   --base <url>      bnki 服务地址，默认 http://localhost:18420
 *   --data <dir>      数据目录，默认 data
 *   --theme light|dark 渲染主题，默认 light
 */
import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';
import { compileDilTemplate } from '@bnki/shared';
import { buildSandboxHtml } from '../../../../web/src/dil/sandboxHtml.ts';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf('--' + name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
}

const base = arg('base', 'http://localhost:18420');
const deck = arg('deck', null);
const cardsArg = arg('cards', null);
const outDir = arg('out', 'reports');
const dataDir = arg('data', 'data');
const theme = arg('theme', 'light');

async function getJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

/** 卡片 front Markdown 里的组件图片：![alt](media/<cover>#widget=<hash>) */
const WIDGET_RE = /!\[(.*?)\]\(media\/([^)#]+)#widget=([^)]+)\)/g;

function widgetsOf(item) {
  const out = [];
  let m;
  const front = item.front || '';
  while ((m = WIDGET_RE.exec(front))) out.push({ alt: m[1], cover: m[2], hash: m[3] });
  return out;
}

function readWidget(hash) {
  const file = path.join(dataDir, 'media', hash + '.widget.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function renderWidget(payload) {
  const code = compileDilTemplate(payload.bodies || [], payload.source || '');
  const html = buildSandboxHtml(code, { id: 'audit', theme, constants: {}, appData: {} });
  const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true });
  const root = dom.window.document.getElementById('root');
  return { code, text: root ? root.textContent : '' };
}

function isPlaceholderCover(cover) {
  if (!cover.endsWith('.svg')) return false;
  const file = path.join(dataDir, 'media', cover);
  if (!fs.existsSync(file)) return false;
  const svg = fs.readFileSync(file, 'utf8');
  return /width="640"\s+height="160"/.test(svg) && svg.includes('可交互组件');
}

/** 内容层面的问题判定；高度类问题由浏览器环节补。 */
function issuesOf(payload, alt, cover, code, text) {
  const source = payload.source || '';
  const issues = new Set();
  if (/{/.test(payload.title || '') || /{/.test(alt)) issues.add('raw-title');
  if (isPlaceholderCover(cover)) issues.add('placeholder-cover');
  if (/\*\*\{/.test(source) || text.includes('**')) issues.add('literal-**');
  if (source.includes('<escape')) issues.add('escape-tag');
  if (/&lt;|&gt;/.test(source) || text.includes('&lt;')) issues.add('html-entity');
  if (/__dil\.mdInline\(/.test(code) && code.includes('`')) issues.add('inline-code');
  return [...issues];
}

function csvEscape(value) {
  const s = String(value ?? '');
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

const items = [];
if (deck) {
  items.push(...(await getJSON(`${base}/api/decks/${deck}/items`)));
} else if (cardsArg) {
  for (const id of cardsArg.split(',').map((s) => s.trim()).filter(Boolean)) {
    items.push(await getJSON(`${base}/api/items/${id}`));
  }
} else {
  console.error('需要 --deck <deckId> 或 --cards <id,...>');
  process.exit(2);
}

const rows = [];
const cards = [];
for (const item of items) {
  // 只体检卡片；目录（kind=section）和用户消息卡片（没有组件）不产生 widget 行。
  if (item.kind !== 'card') continue;
  const widgets = widgetsOf(item);
  const cardRow = { cardId: item.id, position: item.position, widgets: [] };
  widgets.forEach((w, frameIndex) => {
    const payload = readWidget(w.hash);
    let code = '';
    let text = '';
    let compileError = '';
    try {
      ({ code, text } = renderWidget(payload));
    } catch (err) {
      compileError = String(err && err.message ? err.message : err);
    }
    const issues = issuesOf(payload, w.alt, w.cover, code, text);
    if (compileError) issues.push('compile-error');
    const row = {
      cardId: item.id,
      widgetHash: w.hash,
      frameIndex,
      position: item.position,
      title: payload.title || '',
      alt: w.alt,
      cover: w.cover,
      kind: payload.kind || '',
      tags: (payload.tags || []).join(','),
      issues: issues.join(','),
      compileError,
    };
    rows.push(row);
    cardRow.widgets.push(row);
  });
  cards.push(cardRow);
}

fs.mkdirSync(outDir, { recursive: true });
const header = ['cardId', 'widgetHash', 'frameIndex', 'position', 'title', 'alt', 'cover', 'kind', 'tags', 'issues', 'compileError'];
const csv = [header.join(',')].concat(rows.map((r) => header.map((k) => csvEscape(r[k])).join(','))).join('\n');
fs.writeFileSync(path.join(outDir, 'audit-widgets.csv'), csv + '\n');
fs.writeFileSync(
  path.join(outDir, 'audit-widgets.json'),
  JSON.stringify({ deck, base, generatedAt: new Date().toISOString(), cards, widgets: rows }, null, 1),
);

const counts = {};
for (const r of rows) for (const tag of r.issues.split(',').filter(Boolean)) counts[tag] = (counts[tag] || 0) + 1;
console.log(JSON.stringify({ cards: cards.length, widgets: rows.length, issues: counts }, null, 1));
