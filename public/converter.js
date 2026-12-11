// 首页转换向导：1 添加来源 → 2 选择客户端 → 3 预览与导出。
// 原生 ES 模块，载入后自动挂到 #converter；所有动态文字都用 textContent，不拼 HTML。
// 生成成功后发出 window 事件 myclash:created { token, format }，原管理清单据此收进「我的合并订阅」。

const MAX_SOURCES = 30;
const PREVIEW_LIMIT = 64 * 1024; // 预览最多显示的字符数
const STORE_KEY = 'myclash.converter.tokens'; // 来源指纹 → TOKEN（不存原始网址）

const FORMATS = [
  { id: 'mihomo', label: 'Mihomo', file: 'YAML', use: 'Clash Verge Rev、Mihomo Party、FlClash 等：完整配置（分组、规则、DNS）', ext: 'yaml' },
  { id: 'singbox', label: 'sing-box', file: 'JSON', use: 'sing-box 官方客户端（SFA / SFI / SFM）：完整 JSON 配置', ext: 'json' },
  { id: 'shadowrocket', label: '小火箭', file: 'Base64 节点', use: 'Shadowrocket：节点链接订阅，分流另用配置文件链接', ext: 'txt' },
  { id: 'raw', label: '原始订阅', file: 'YAML 节点', use: '只合并节点、不改分组与规则，交给客户端自己的覆写', ext: 'yaml' },
  { id: 'auto', label: '自动识别', file: '按 User-Agent', use: '同一个链接，小火箭、sing-box、Mihomo 各拿自己的格式；认不出的（含浏览器）给原始订阅', ext: null },
];
const EXT_BY_FORMAT = { mihomo: 'yaml', raw: 'yaml', singbox: 'json', shadowrocket: 'txt' };
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

// ---------- 小工具 ----------

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

const isLoopback = () => LOOPBACK.has(location.hostname);

/** 每行一个链接；空行忽略。返回 { urls, errors: [{ line, reason }] } */
export function parseSources(text) {
  const urls = [];
  const errors = [];
  const seen = new Set();
  String(text).split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    let url;
    try {
      url = new URL(line);
    } catch {
      return errors.push({ line: i + 1, reason: '不是有效的网址' });
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return errors.push({ line: i + 1, reason: '只支持 http(s) 链接' });
    if (seen.has(url.href)) return errors.push({ line: i + 1, reason: '与前面的链接重复' });
    seen.add(url.href);
    urls.push(url.href);
  });
  if (urls.length > MAX_SOURCES) errors.push({ line: 0, reason: `最多 ${MAX_SOURCES} 个来源` });
  return { urls, errors };
}

/** 遮蔽敏感部分：只留协议、主机与路径首段，查询参数与长段落打码 */
export function maskUrl(href) {
  try {
    const u = new URL(href);
    const segs = u.pathname.split('/').filter(Boolean);
    const path = segs.length ? `/${segs[0].length > 12 ? `${segs[0].slice(0, 3)}…` : segs[0]}${segs.length > 1 ? '/…' : ''}` : '/';
    const host = u.username || u.password ? `***@${u.host}` : u.host;
    return `${u.protocol}//${host}${path}${u.search ? '?…' : ''}`;
  } catch {
    return '（无效链接）';
  }
}

/** 订阅链接打码：TOKEN 只留头尾 4 位 */
export function maskSubLink(link) {
  return link.replace(/\/sub\/([a-f0-9]{32})/, (_, t) => `/sub/${t.slice(0, 4)}…${t.slice(-4)}`);
}

async function fingerprint(urls) {
  const text = [...urls].sort().join('\n');
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    // 非安全上下文没有 crypto.subtle：退回 FNV-1a（只用来查本机记录，不用于安全）
    let x = 0x811c9dc5;
    for (const ch of text) x = Math.imul(x ^ ch.codePointAt(0), 0x01000193) >>> 0;
    return `fnv-${x.toString(16)}`;
  }
}

const tokenStore = {
  read() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch { return {}; }
  },
  get(fp) { return this.read()[fp] ?? null; },
  set(fp, token) {
    const all = this.read();
    all[fp] = token;
    try { localStorage.setItem(STORE_KEY, JSON.stringify(all)); } catch { /* 隐私模式：只在本页有效 */ }
  },
  drop(fp) {
    const all = this.read();
    delete all[fp];
    try { localStorage.setItem(STORE_KEY, JSON.stringify(all)); } catch {}
  },
};

function filenameFrom(res, fallback) {
  const cd = res.headers.get('content-disposition') ?? '';
  const star = cd.match(/filename\*=UTF-8''([^;]+)/i);
  if (star) { try { return decodeURIComponent(star[1]); } catch {} }
  const plain = cd.match(/filename="?([^";]+)"?/i);
  return plain ? plain[1] : fallback;
}

// 服务端的错误文字是给人看的纯文字；HTML（例如网关错误页）不照搬，只给状态码
async function errorText(res) {
  const type = res.headers.get('content-type') ?? '';
  const body = await res.text().catch(() => '');
  if (/html/i.test(type) || /^\s*</.test(body)) return `HTTP ${res.status}`;
  try {
    const j = JSON.parse(body);
    if (j && typeof j.error === 'string') return j.error.slice(0, 200);
  } catch {}
  return (body.trim() || `HTTP ${res.status}`).slice(0, 200);
}

// ---------- 组件 ----------

export function mount(root) {
  if (!root || root.dataset.cvMounted) return null;
  root.dataset.cvMounted = '1';
  root.classList.add('cv');

  const state = {
    urls: [],
    errors: [],
    editing: true,
    format: 'mihomo',
    token: null, // 当前来源对应的 TOKEN
    fp: null,
    creating: new Map(), // 来源指纹 → 进行中的创建 Promise（同一组来源只 POST 一次，不同来源互不复用）
    verified: new Set(), // 已核对过服务器来源的 TOKEN
    gen: 0, // 每次来源 / 格式变化 +1；过期的响应直接丢弃
    controller: null,
    result: null, // { format, actual, text, blob, filename, nodes, skipped, link }
  };

  // ----- 1 添加来源 -----
  const nameInput = h('input', { type: 'text', id: 'cv-name', maxlength: '60', placeholder: '例如：家里用（可不填）', autocomplete: 'off' });
  const srcInput = h('textarea', {
    id: 'cv-sources', rows: '5', spellcheck: 'false', autocomplete: 'off',
    placeholder: '每行一个机场订阅链接，例如\nhttps://example.com/api/v1/client/subscribe?token=…',
    'aria-describedby': 'cv-src-hint',
  });
  const srcHint = h('p', { class: 'cv-hint', id: 'cv-src-hint', 'aria-live': 'polite' });
  const maskedList = h('ul', { class: 'cv-masked', 'aria-label': '已添加的来源（已遮蔽）' });
  const editBtn = h('button', { type: 'button', class: 'btn sm', text: '编辑来源', onclick: () => setEditing(true) });
  const maskedBox = h('div', { class: 'cv-masked-box', hidden: true }, maskedList, editBtn);

  const exampleBox = isLoopback()
    ? (() => {
        const exampleUrl = location.port === '8793' ? 'http://127.0.0.1:8794/demo.yaml' : 'http://127.0.0.1:8790/demo.yaml';
        return h('div', { class: 'cv-example' },
          h('button', {
            type: 'button', class: 'btn sm', text: '使用示例',
            onclick: () => {
              srcInput.value = exampleUrl;
              if (!nameInput.value) nameInput.value = '本地示例';
              setEditing(true);
              onSourcesInput();
            },
          }),
          h('span', { class: 'cv-hint', text: '本机示例源：只用来验证格式转换，里面的节点不能联网。' }));
      })()
    : null;

  const step1 = h('section', { class: 'cv-step', 'aria-labelledby': 'cv-s1' },
    h('h3', { id: 'cv-s1' }, h('span', { class: 'cv-num', text: '1' }), '添加来源'),
    h('label', { class: 'cv-label', for: 'cv-name', text: '名称（可选）' }), nameInput,
    h('label', { class: 'cv-label', for: 'cv-sources', text: '订阅链接（每行一个）' }), srcInput, maskedBox, srcHint, exampleBox);

  // ----- 2 选择客户端 -----
  const formatList = h('div', { class: 'cv-formats', role: 'radiogroup', 'aria-labelledby': 'cv-s2' },
    FORMATS.map((f) => {
      const input = h('input', { type: 'radio', name: 'cv-format', value: f.id, checked: f.id === state.format, onchange: () => selectFormat(f.id) });
      return h('label', { class: 'cv-format' }, input,
        h('span', { class: 'cv-format-body' },
          h('span', { class: 'cv-format-title' }, f.label, h('span', { class: 'cv-tag', text: f.file })),
          h('span', { class: 'cv-format-use', text: f.use })));
    }));
  const step2 = h('section', { class: 'cv-step', 'aria-labelledby': 'cv-s2' },
    h('h3', { id: 'cv-s2' }, h('span', { class: 'cv-num', text: '2' }), '选择客户端'), formatList);

  // ----- 3 预览与导出 -----
  const genBtn = h('button', { type: 'button', class: 'btn primary', id: 'cv-generate', text: '生成预览', onclick: () => generate() });
  const status = h('p', { class: 'cv-status', role: 'status', 'aria-live': 'polite' });
  const retryBtn = h('button', { type: 'button', class: 'btn sm', text: '重试', hidden: true, onclick: () => generate() });
  const stats = h('dl', { class: 'cv-stats' });
  const linkText = h('code', { class: 'cv-link' });
  const copyBtn = h('button', { type: 'button', class: 'btn sm', text: '复制订阅链接', disabled: true, onclick: () => copy(state.result?.link, '订阅链接') });
  const dlBtn = h('button', { type: 'button', class: 'btn sm primary', id: 'cv-download', text: '下载', disabled: true, onclick: download });
  const rocketBox = h('div', { class: 'cv-note', hidden: true });
  const autoBox = h('div', { class: 'cv-note', hidden: true });
  const previewPre = h('pre', { class: 'cv-pre', tabindex: '0' });
  const preview = h('details', { class: 'cv-preview', hidden: true }, h('summary', { text: '展开预览内容' }), previewPre);
  const importBox = h('div', { class: 'cv-actions cv-import', hidden: true });
  const resultBox = h('div', { class: 'cv-result', hidden: true }, stats,
    h('div', { class: 'cv-linkrow' }, linkText), h('div', { class: 'cv-actions' }, copyBtn, dlBtn), importBox, rocketBox, autoBox, preview);
  const emptyBox = h('div', { class: 'cv-empty' },
    h('p', { class: 'cv-empty-title', text: '还没有来源' }),
    h('p', { class: 'cv-hint', text: '在第 1 步粘贴机场订阅链接（每行一个），选好客户端后在这里生成、预览和导出。' }),
    h('button', { type: 'button', class: 'btn primary', id: 'cv-start', text: '开始：添加订阅链接', onclick: () => { setEditing(true); srcInput.scrollIntoView({ block: 'center', behavior: 'smooth' }); } }));
  const step3 = h('section', { class: 'cv-step cv-step-result', 'aria-labelledby': 'cv-s3' },
    h('h3', { id: 'cv-s3' }, h('span', { class: 'cv-num', text: '3' }), '预览与导出'),
    emptyBox, h('div', { class: 'cv-actions' }, genBtn, retryBtn), status, resultBox);

  root.replaceChildren(
    h('div', { class: 'cv-head' }, h('h2', { text: '订阅转换' }), h('p', { class: 'cv-hint', text: '把一个或多个机场订阅合并，转换成你用的客户端格式。' })),
    h('div', { class: 'cv-grid' }, h('div', { class: 'cv-col' }, step1, step2), h('div', { class: 'cv-col' }, step3)),
  );

  // ----- 行为 -----

  function setStatus(text, kind = '') {
    status.textContent = text;
    status.dataset.kind = kind;
  }

  /** 来源或格式变了：旧结果作废、旧请求取消，导出全部禁用 */
  function invalidate(message) {
    state.gen += 1;
    state.controller?.abort();
    state.controller = null;
    state.result = null;
    resultBox.hidden = true;
    preview.hidden = true;
    preview.open = false;
    previewPre.textContent = '';
    copyBtn.disabled = true;
    dlBtn.disabled = true;
    importBox.hidden = true;
    importBox.replaceChildren();
    rocketBox.replaceChildren();
    retryBtn.hidden = true;
    if (message !== undefined) setStatus(message);
  }

  function renderHint() {
    const { urls, errors } = state;
    if (errors.length) {
      srcHint.dataset.kind = 'error';
      srcHint.textContent = errors.map((e) => (e.line ? `第 ${e.line} 行：${e.reason}` : e.reason)).join('；');
    } else {
      srcHint.dataset.kind = '';
      srcHint.textContent = urls.length ? `${urls.length} 个来源，格式正确` : '粘贴后会检查格式；离开输入框时链接会自动遮蔽。';
    }
    genBtn.disabled = !urls.length || errors.length > 0;
    emptyBox.hidden = urls.length > 0 || errors.length > 0;
  }

  function onSourcesInput() {
    const { urls, errors } = parseSources(srcInput.value);
    const changed = urls.join('\n') !== state.urls.join('\n');
    state.urls = urls;
    state.errors = errors;
    if (changed) {
      state.token = null;
      state.fp = null;
      invalidate(urls.length ? '来源已变更，请重新生成。' : '');
    }
    renderHint();
  }

  function setEditing(editing) {
    state.editing = editing;
    // 遮蔽框与输入框同高：失焦时布局不跳，用户正要点的按钮不会被挪走
    if (!editing) maskedBox.style.minHeight = `${srcInput.offsetHeight}px`;
    srcInput.hidden = !editing;
    maskedBox.hidden = editing;
    if (editing) {
      srcInput.focus();
    } else {
      maskedList.replaceChildren(...state.urls.map((u) => h('li', { text: maskUrl(u) })));
    }
  }

  srcInput.addEventListener('input', onSourcesInput);
  srcInput.addEventListener('paste', () => setTimeout(onSourcesInput));
  srcInput.addEventListener('blur', (e) => {
    onSourcesInput();
    // 焦点移到「使用示例」「编辑来源」等同一步骤里的按钮时先不遮蔽
    if (e.relatedTarget && step1.contains(e.relatedTarget) && e.relatedTarget !== nameInput) return;
    // 有内容且格式正确才遮蔽；有错时保留原文方便改
    if (state.urls.length && !state.errors.length) setEditing(false);
  });

  function selectFormat(id) {
    if (state.format === id) return;
    state.format = id;
    const hadResult = Boolean(state.result) || state.controller;
    invalidate();
    // 同一组来源换格式：复用 TOKEN 直接重新取，不再创建
    if (hadResult && state.token) generate();
    else setStatus(state.token ? '格式已切换，请重新生成。' : '');
  }

  const sameSources = (a, b) => {
    const norm = (list) => [...new Set(list.map((u) => { try { return new URL(u).href; } catch { return u; } }))].sort().join('\n');
    return norm(a) === norm(b);
  };

  /** 按来源指纹各自创建；同一指纹的并发请求共用一次 POST，不同指纹互不影响 */
  function createFor(fp, urls, name) {
    let pending = state.creating.get(fp);
    if (!pending) {
      pending = (async () => {
        const res = await fetch('/api/subs', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name, sources: urls.map((url) => ({ url })) }),
        });
        if (!res.ok) throw new Error(await errorText(res));
        const { token } = await res.json();
        if (!/^[a-f0-9]{32}$/.test(token ?? '')) throw new Error('服务器没有返回有效的 TOKEN');
        tokenStore.set(fp, token); // 记的是这次请求自己的指纹，与界面上现在的来源无关
        state.verified.add(token);
        return token;
      })().finally(() => state.creating.delete(fp));
      state.creating.set(fp, pending);
    }
    return pending;
  }

  /**
   * 本机记得的 TOKEN 要核对服务器上的来源：可能在管理页改过来源或已删除，对不上就不用。
   * 返回 true = 可复用；false = 记录作废（已从本机忘掉）
   */
  async function verifyRemembered(fp, token, urls) {
    if (state.verified.has(token)) return true;
    const res = await fetch(`/api/subs/${token}`, { cache: 'no-store' });
    if (res.status === 404) { tokenStore.drop(fp); return false; }
    if (!res.ok) throw new Error(await errorText(res));
    const record = await res.json();
    const recorded = Array.isArray(record?.sources) ? record.sources.map((s) => s?.url).filter(Boolean) : [];
    if (!sameSources(recorded, urls)) { tokenStore.drop(fp); return false; }
    state.verified.add(token);
    return true;
  }

  /** 取得这组来源的 TOKEN；生成已过期（来源 / 格式又变了）时返回 null，且不改 state */
  async function ensureToken(gen, urls, name) {
    const fp = await fingerprint(urls);
    if (gen !== state.gen) return null;
    if (state.token && state.fp === fp) return { token: state.token, fp };
    let token = tokenStore.get(fp);
    if (token && !(await verifyRemembered(fp, token, urls))) token = null;
    if (gen !== state.gen) return null;
    if (!token) token = await createFor(fp, urls, name);
    if (gen !== state.gen) return null;
    state.token = token;
    state.fp = fp;
    return { token, fp };
  }

  async function generate(retried = false) {
    if (!state.urls.length || state.errors.length) return;
    invalidate('');
    const gen = state.gen;
    const format = state.format;
    const urls = [...state.urls];
    const name = nameInput.value.trim() || '我的订阅';
    const controller = new AbortController();
    state.controller = controller;
    genBtn.disabled = true;
    setStatus('正在生成…', 'busy');
    const stale = () => gen !== state.gen;
    try {
      const got = await ensureToken(gen, urls, name);
      if (stale() || !got) return;
      const { token, fp } = got;
      const link = `${location.origin}/sub/${token}?format=${format}`;
      const res = await fetch(`/sub/${token}?format=${format}`, { signal: controller.signal, cache: 'no-store' });
      if (stale()) return;
      if (res.status === 404 && !retried) {
        // 本机记得的 TOKEN 已被删除：忘掉它，重新创建一次
        tokenStore.drop(fp);
        state.verified.delete(token);
        state.token = null;
        state.fp = null;
        return generate(true);
      }
      if (!res.ok) throw new Error(await errorText(res));
      const type = res.headers.get('content-type') ?? '';
      if (/html/i.test(type)) throw new Error('服务器返回了网页而不是配置，请稍后再试');
      const blob = await res.blob();
      if (stale()) return;
      const text = await blob.text();
      if (stale()) return;
      const actual = res.headers.get('x-myclash-format') || format;
      const ext = EXT_BY_FORMAT[actual] ?? (/json/i.test(type) ? 'json' : /yaml/i.test(type) ? 'yaml' : 'txt');
      const base = filenameFrom(res, name || 'myclash').replace(/\.(ya?ml|json|txt|conf)$/i, '');
      state.result = {
        format, actual, text, blob, link,
        filename: `${base}.${ext}`,
        name,
        source: res.headers.get('x-myclash-source-nodes'),
        nodes: res.headers.get('x-myclash-nodes'),
        skipped: res.headers.get('x-myclash-skipped'),
        filtered: res.headers.get('x-myclash-filtered'),
      };
      showResult(state.result);
      setStatus('已生成。', 'ok');
      window.dispatchEvent(new CustomEvent('myclash:created', { detail: { token, format } }));
    } catch (err) {
      if (stale() || err?.name === 'AbortError') return;
      invalidate();
      setStatus(`生成失败：${err?.message ?? '网络错误'}`, 'error');
      retryBtn.hidden = false;
    } finally {
      if (!stale()) {
        state.controller = null;
        genBtn.disabled = !state.urls.length || state.errors.length > 0;
      }
    }
  }

  function stat(label, value) {
    return [h('dt', { text: label }), h('dd', { text: value })];
  }

  const labelOf = (id) => FORMATS.find((f) => f.id === id)?.label ?? id;

  /** 一键导入：按选的格式用各客户端的导入链接；自动识别没有固定客户端，不提供 */
  function importLinks(r) {
    const enc = encodeURIComponent;
    if (r.format === 'mihomo' || r.format === 'raw') return [['一键导入 Clash / Mihomo', `clash://install-config?url=${enc(r.link)}&name=${enc(r.name)}`]];
    // sing-box 官方客户端的远程配置导入（sing-box 文档 clients/general.md）
    if (r.format === 'singbox') return [['一键导入 sing-box', `sing-box://import-remote-profile?url=${enc(r.link)}#${enc(r.name)}`]];
    return [];
  }

  function showResult(r) {
    const meta = FORMATS.find((f) => f.id === r.actual) ?? FORMATS.find((f) => f.id === r.format);
    const ext = r.filename.split('.').pop();
    stats.replaceChildren(
      ...stat('输出格式', r.actual !== r.format ? `${labelOf(r.actual)}（自动识别：这个浏览器拿到的）` : `${meta.label} · ${meta.file}`),
      ...stat('来源节点', r.source ?? '—'),
      ...stat('输出节点', r.nodes ?? '—'),
      ...(r.skipped ? stat('跳过', `${r.skipped} 个（该客户端不支持的协议）`) : []),
      ...(r.filtered ? stat('过滤', `${r.filtered} 个（信息节点或重名）`) : []),
      ...stat('文件', `${r.filename} · .${ext} · ${(r.blob.size / 1024).toFixed(1)} KB`),
    );
    linkText.textContent = maskSubLink(r.link);
    linkText.title = '完整链接请用「复制订阅链接」';
    copyBtn.disabled = false;
    dlBtn.disabled = false;
    dlBtn.textContent = `下载 .${ext}`;

    const links = importLinks(r);
    importBox.replaceChildren(...links.map(([label, href]) => h('a', { class: 'btn sm', href, text: label })));
    importBox.hidden = !links.length;

    rocketBox.hidden = r.format !== 'shadowrocket';
    if (!rocketBox.hidden) {
      const confUrl = `${location.origin}/shadowrocket.conf`;
      rocketBox.replaceChildren(
        h('p', { text: '小火箭要分两步导入（订阅只含节点，分流规则另用配置文件）：' }),
        h('ol', { class: 'cv-rocket-steps' },
          h('li', {}, h('span', { text: '第 1 步 导入节点：' }),
            h('a', { class: 'btn sm', href: `shadowrocket://add/${r.link}`, text: '导入节点到小火箭' })),
          h('li', {}, h('span', { text: '第 2 步 导入分流配置：' }),
            h('a', { class: 'btn sm', href: `shadowrocket://config/add/${confUrl}`, text: '导入分流配置' }),
            h('button', { type: 'button', class: 'btn sm', text: '复制配置链接', onclick: () => copy(confUrl, '配置链接') }))),
      );
    }
    autoBox.hidden = r.format !== 'auto';
    if (!autoBox.hidden) {
      autoBox.replaceChildren(h('p', {
        text: `自动识别按请求方的 User-Agent 决定格式。这里的预览是浏览器拿到的「${labelOf(r.actual)}」，不是客户端会拿到的内容；Mihomo 客户端拿 YAML 完整配置、sing-box 拿 JSON、小火箭拿节点链接。要预览某个客户端的完整配置，请在第 2 步选它。`,
      }));
    }

    const shown = r.text.length > PREVIEW_LIMIT ? `${r.text.slice(0, PREVIEW_LIMIT)}\n… 内容较长，已截断；完整内容请下载` : r.text;
    previewPre.textContent = shown;
    preview.hidden = false;
    resultBox.hidden = false;
  }

  function download() {
    const r = state.result;
    if (!r || dlBtn.disabled) return;
    const url = URL.createObjectURL(r.blob);
    const a = h('a', { href: url, download: r.filename, hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function copy(text, what) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setStatus(`已复制${what}。`, 'ok');
    } catch {
      setStatus(`无法自动复制${what}，请检查浏览器权限。`, 'error');
    }
  }

  renderHint();
  return { generate, selectFormat, state };
}

// ---------- 自动挂载 ----------

function ensureStyles() {
  const href = new URL('./converter.css', import.meta.url).href;
  if ([...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => l.href === href)) return;
  document.head.append(h('link', { rel: 'stylesheet', href }));
}

function autoMount() {
  const root = document.getElementById('converter');
  if (!root) return;
  ensureStyles();
  mount(root);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', autoMount, { once: true });
else autoMount();
