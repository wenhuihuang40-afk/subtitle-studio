/* ============================================================
 * AI 字幕助手 —— 前端应用逻辑
 * 依赖: engine.js (SubEngine)
 * 存储: localStorage（模型配置 / 项目 / 术语表）
 * ============================================================ */
(function () {
  "use strict";
  const E = window.SubEngine;
  const LS_KEY = "subtitleStudio.v1";

  /* ---------------- 状态 ---------------- */
  let store = loadStore();
  let cur = null;           // 当前项目
  let spec = null;          // 当前规范
  let selected = new Set(); // 勾选的 cue id
  let reviewFilter = "all";

  function loadStore() {
    try {
      const s = JSON.parse(localStorage.getItem(LS_KEY));
      if (s && s.projects) return s;
    } catch (e) { /* ignore */ }
    return { projects: [], llm: { baseUrl: "", apiKey: "", model: "gpt-4o-mini" }, specKey: "netflix", customSpec: null };
  }
  function saveStore() { localStorage.setItem(LS_KEY, JSON.stringify(store)); }

  function getSpec() {
    const key = cur ? (cur.specKey || store.specKey) : store.specKey;
    let s = E.cloneSpec(E.SPECS[key] || E.SPECS.netflix);
    if (key === "custom" && cur && cur.customSpec) {
      const cs = Object.assign({}, cur.customSpec);
      const nb = cs.neverBreakAfter;
      // 自定义配置存档里禁断词表可能是数组或被 JSON 洗过的空对象，统一还原为 Set
      if (nb instanceof Set) cs.neverBreakAfter = new Set(nb);
      else if (Array.isArray(nb) && nb.length) cs.neverBreakAfter = new Set(nb);
      else delete cs.neverBreakAfter;
      Object.assign(s, cs);
    }
    return s;
  }

  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.from(document.querySelectorAll(sel));
  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function toast(msg, type) {
    const t = $("#toast");
    t.textContent = msg;
    t.className = "show " + (type || "");
    clearTimeout(t._tm);
    t._tm = setTimeout(() => { t.className = ""; }, 4000);
  }
  function fmtClock(ms) {
    const s = ms / 1000;
    const m = Math.floor(s / 60), sec = (s % 60);
    return String(m).padStart(2, "0") + ":" + (sec < 10 ? "0" : "") + sec.toFixed(1);
  }

  /* ---------------- 项目管理 ---------------- */
  function newProject(name, parsed) {
    const p = {
      id: "p" + Date.now() + Math.floor(Math.random() * 1000),
      name: name, createdAt: Date.now(),
      sourceFormat: parsed ? parsed.format : "srt",
      cues: parsed ? parsed.cues : [],
      glossary: [], specKey: store.specKey, customSpec: null
    };
    store.projects.unshift(p);
    saveStore();
    renderProjectList();
    openProject(p.id);
    return p;
  }

  function openProject(id) {
    cur = store.projects.find(p => p.id === id) || null;
    selected.clear();
    renderProjectList();
    renderToolbar();
    // 打开项目时按当前规范重新校验一遍，清除历史遗留的过期风险标记
    if (cur) recheck();
    else { renderCues(); renderReview(); renderStats(); }
  }

  function deleteProject(id) {
    if (!confirm("确定删除该项目？字幕数据将同时清除。")) return;
    store.projects = store.projects.filter(p => p.id !== id);
    if (cur && cur.id === id) cur = null;
    saveStore(); renderProjectList(); renderAll();
  }

  function renderProjectList() {
    const ul = $("#projectList");
    ul.innerHTML = store.projects.map(p =>
      '<li class="' + (cur && cur.id === p.id ? "active" : "") + '" data-id="' + p.id + '">' +
      '<span class="pname">' + esc(p.name) + '</span>' +
      '<span class="pdel" data-del="' + p.id + '" title="删除项目">×</span></li>').join("") ||
      '<li class="empty">还没有项目，请上传字幕文件</li>';
  }

  /* ---------------- 渲染 ---------------- */
  function renderAll() { renderProjectList(); renderToolbar(); renderCues(); renderReview(); renderStats(); }

  function renderToolbar() {
    $("#toolbar").style.display = cur ? "" : "none";
    if (!cur) { $("#emptyTip").style.display = ""; return; }
    $("#emptyTip").style.display = "none";
    $("#projName").textContent = cur.name;
    $("#specSel").value = cur.specKey;
    $("#customBox").style.display = cur.specKey === "custom" ? "" : "none";
    if (cur.specKey === "custom" && cur.customSpec) {
      $("#cMaxChars").value = cur.customSpec.maxCharsPerLine;
      $("#cMaxCps").value = cur.customSpec.maxCps;
      $("#cMinDur").value = cur.customSpec.minDuration;
    }
  }

  const BADGE = {
    untranslated: ["红·未翻译", "red"], overwidth: ["红·超宽", "red"], lines: ["红·超行数", "red"],
    cps: ["红·CPS超标", "red"], duration: ["黄·时长过短", "yellow"], gap: ["黄·间隔过短", "yellow"],
    break: ["黄·断句风险", "yellow"], condensed: ["黄·已缩译", "yellow"], conf: ["黄·低置信度", "yellow"],
    term: ["黄·术语不符", "yellow"]
  };

  function renderCues() {
    const list = $("#cueList");
    if (!cur) { list.innerHTML = ""; return; }
    list.innerHTML = cur.cues.map(c => {
      const risks = c.risks || [];
      const hasRed = risks.some(r => r.severity === "red");
      const badgeHtml = risks.map(r => {
        const b = BADGE[r.code] || [r.code, "yellow"];
        return '<span class="badge ' + b[1] + (c.confirmed ? " dim" : "") + '" title="' + esc(r.msg) + '">' + b[0] + "</span>";
      }).join("");
      const enText = c.lines && c.lines.length ? c.lines.join("\n") : (c.en || "");
      return '<div class="cue' + (hasRed ? " has-red" : "") + (c.confirmed ? " confirmed" : "") + '" data-id="' + c.id + '">' +
        '<div class="cue-head">' +
        '<input type="checkbox" class="sel" ' + (selected.has(c.id) ? "checked" : "") + ' title="勾选后只翻译所选条目">' +
        '<span class="idx">#' + c.id + '</span>' +
        '<span class="time">' + fmtClock(c.start) + " → " + fmtClock(c.end) + " · " + c.duration.toFixed(2) + "s</span>" +
        '<span class="metrics">' + metricsOf(c) + "</span>" +
        '<span class="badges">' + badgeHtml + "</span>" +
        '<button class="mini confirm-btn" title="人工复检完成后点击确认">' + (c.confirmed ? "已复检✓" : "确认复检") + "</button>" +
        "</div>" +
        '<div class="cue-body">' +
        '<div class="src">' + esc(c.src) + "</div>" +
        '<textarea class="en" rows="2" placeholder="英文译文（可直接修改，保存后实时重检）">' + esc(enText) + "</textarea>" +
        "</div></div>";
    }).join("");
  }

  function metricsOf(c) {
    const en = (c.en || "").replace(/\s/g, "");
    const cps = c.duration ? (en.length / c.duration) : 0;
    const maxLen = c.lines && c.lines.length ? Math.max(...c.lines.map(l => l.length)) : (c.en || "").length;
    return '<span title="每秒字符数 / 最长行字符数">CPS ' + cps.toFixed(1) + " · 最长行 " + maxLen + "</span>";
  }

  function renderStats() {
    if (!cur) { $("#statsBar").textContent = ""; return; }
    const r = E.buildReport(cur.cues);
    $("#statsBar").innerHTML = "共 " + r.total + " 条 · 已译 " + r.translated + " · 平均CPS " + r.avgCps +
      " · <span class='risk-red'>红 " + r.red + "</span> / <span class='risk-yellow'>黄 " + r.yellow + "</span> · 缩译 " + r.condensed;
  }

  function renderReview() {
    const box = $("#reviewList");
    if (!cur) { box.innerHTML = '<div class="empty">—</div>'; return; }
    const items = [];
    cur.cues.forEach(c => (c.risks || []).forEach(r => {
      if (reviewFilter === "red" && r.severity !== "red") return;
      if (reviewFilter === "yellow" && r.severity !== "yellow") return;
      items.push({ c, r });
    }));
    box.innerHTML = items.length ? items.map(it =>
      '<div class="review-item ' + it.r.severity + '" data-cue="' + it.c.id + '">' +
      "<b>#" + it.c.id + "</b> " + esc(it.r.msg) + "</div>").join("")
      : '<div class="empty">没有待复检的风险项 🎉</div>';
  }

  /* ---------------- LLM 调用 ---------------- */
  function llmReady() {
    return !!(store.llm.baseUrl && store.llm.model);
  }

  // Base URL 归一化：允许用户直接粘贴完整 endpoint
  function normalizeBaseUrl(u) {
    let s = String(u || "").trim().replace(/\s/g, "");
    s = s.replace(/\/+$/, "");
    s = s.replace(/\/chat\/completions$/i, "").replace(/\/completions$/i, "");
    s = s.replace(/\/+$/, "");
    return s;
  }
  function resolvedUrl() {
    const b = normalizeBaseUrl(store.llm.baseUrl);
    return b ? b + "/chat/completions" : "";
  }

  /* 请求日志：便于定位卡住/失败的具体原因 */
  const llmLog = [];
  function logLLM(entry) {
    llmLog.unshift(Object.assign({ t: new Date().toLocaleTimeString() }, entry));
    if (llmLog.length > 20) llmLog.pop();
    renderDebugLog();
  }
  function renderDebugLog() {
    const box = $("#debugLog");
    if (!box) return;
    box.innerHTML = llmLog.length
      ? llmLog.map(l => '<div class="log-row' + (l.err ? " err" : "") + '">[' + l.t + "] " + esc(l.msg) + "</div>").join("")
      : '<div class="log-row">暂无请求记录，可点「测试连接」发起一次探测</div>';
  }

  let currentAbort = null;   // 当前请求/批次的取消控制器
  let userCancelled = false; // 用户主动取消标记

  /* 连接方式：proxy = 经本站后端转发（绕开 CORS，推荐）；direct = 浏览器直连 */
  function connMode() {
    if (store.llm.mode === "proxy" || store.llm.mode === "direct") return store.llm.mode;
    return (location.protocol === "http:" || location.protocol === "https:") ? "proxy" : "direct";
  }

  /* 地址候选：用户少写/多写 /v1 时自动纠正 */
  function candidateUrls() {
    const base = normalizeBaseUrl(store.llm.baseUrl);
    if (!base) return [];
    const list = [base + "/chat/completions"];
    if (/\/v\d+$/.test(base)) {
      const noV = base.replace(/\/v\d+$/, "");
      if (noV) list.push(noV + "/chat/completions");
    } else {
      list.push(base + "/v1/chat/completions");
    }
    return Array.from(new Set(list));
  }

  async function llmChat(messages, opts) {
    opts = opts || {};
    if (!store.llm.baseUrl) throw new Error("未配置接口地址");
    if (!store.llm.model) throw new Error("未配置模型名");
    const urls = candidateUrls();
    let lastErr = null;
    for (const url of urls) {
      try {
        return await chatOnce(url, messages, opts);
      } catch (e) {
        if (e.proxyMissing) {
          store.llm.mode = "direct"; saveStore();
          logLLM({ msg: "本站未启用后端代理，已自动切换为浏览器直连", err: true });
          return await chatOnce(url, messages, opts);
        }
        lastErr = e;
        if (e.message === "已取消" || !/HTTP (404|405)/.test(e.message)) throw e;
        logLLM({ msg: "地址 " + url + " 返回 404，尝试备用路径" });
      }
    }
    throw lastErr || new Error("请求失败");
  }

  // 老浏览器可能没有 AbortController
  function newAbortController() {
    try { return new AbortController(); } catch (e) { return null; }
  }

  async function chatOnce(url, messages, opts) {
    const mode = connMode();
    const temperature = opts.temperature == null ? 0.3 : opts.temperature;
    const timeoutMs = opts.timeoutMs || 120000;
    const ctl = newAbortController();
    // 取消事件只能挂在 AbortController 的 signal 上（Controller 本身不是 EventTarget）
    const outerSig = currentAbort ? currentAbort.signal : null;
    const canListen = !!(outerSig && typeof outerSig.addEventListener === "function");
    const cancelOuter = () => { if (ctl) ctl.abort(); };
    if (canListen) outerSig.addEventListener("abort", cancelOuter);
    let timedOut = false;
    let rejectTimeout;
    const timeoutPromise = new Promise((_, rej) => { rejectTimeout = rej; });
    timeoutPromise.catch(() => {}); // 避免 fetch 先返回时产生未处理 rejection
    const timer = setTimeout(() => {
      timedOut = true;
      if (ctl) ctl.abort();
      rejectTimeout(new Error("__timeout__"));
    }, timeoutMs);
    const t0 = Date.now();

    try {
      let resp;
      try {
        const fetchOpts = { method: "POST" };
        if (mode === "proxy") {
          fetchOpts.headers = { "Content-Type": "application/json" };
          fetchOpts.body = JSON.stringify({ url, apiKey: store.llm.apiKey || "", model: store.llm.model, messages, temperature });
        } else {
          fetchOpts.headers = { "Content-Type": "application/json" };
          if (store.llm.apiKey) fetchOpts.headers["Authorization"] = "Bearer " + store.llm.apiKey;
          fetchOpts.body = JSON.stringify({ model: store.llm.model, messages, temperature });
        }
        if (ctl) fetchOpts.signal = ctl.signal;
        const fetchP = mode === "proxy" ? fetch("/api/llm", fetchOpts) : fetch(url, fetchOpts);
        resp = await Promise.race([fetchP, timeoutPromise]);
      } catch (e) {
        if (e && e.message === "__timeout__") {
          const msg = "请求超时（" + Math.round(timeoutMs / 1000) + " 秒无响应）：" + (mode === "proxy" ? "本站代理 → " : "") + url;
          logLLM({ msg: msg, err: true });
          throw new Error(msg);
        }
        if (userCancelled && outerSig && outerSig.aborted) {
          logLLM({ msg: "已取消本次请求", err: true });
          throw new Error("已取消");
        }
        const msg = (mode === "proxy"
          ? "无法连接本站代理（请确认页面是从本站打开的，而不是本地文件）：" + url
          : "无法连接接口（" + url + "）。浏览器直连失败，通常是该服务未放行跨域（CORS）；请把连接方式切换为「本站代理」");
        logLLM({ msg: msg, err: true });
        throw new Error(msg);
      }

      const ms = Date.now() - t0;
      const ct = resp.headers.get("content-type") || "";

      if (!resp.ok) {
        const txt = await resp.text().catch(() => "");
        // 静态托管下没有 /api/llm，会返回 404 HTML → 回退浏览器直连
        if (mode === "proxy" && resp.status === 404 && !/json/i.test(ct)) {
          const err = new Error("本站未启用后端代理");
          err.proxyMissing = true;
          throw err;
        }
        // 代理返回网页而非 JSON：通常是分享链接的会话失效
        if (mode === "proxy" && /text\/html/i.test(ct)) {
          throw new Error("本站代理拒绝访问（分享链接会话可能已失效，请重新打开分享链接后再试）");
        }
        let upstreamMsg = "";
        try { const j = JSON.parse(txt); upstreamMsg = (j.error && (j.error.message || j.error)) || j.message || ""; } catch (e) { upstreamMsg = txt.slice(0, 180); }
        let hint = "";
        if (resp.status === 401 || resp.status === 403) hint = "（API Key 无效或无权限）";
        else if (resp.status === 404) hint = "（接口路径不对，Base URL 填到 /v1 即可）";
        else if (resp.status === 429) hint = "（触发限流或额度不足）";
        else if (resp.status >= 500) hint = "（服务端异常，可稍后重试）";
        else if (resp.status === 502) hint = "（后端无法访问上游，可能是网络或域名不可达）";
        const msg = "HTTP " + resp.status + hint + "：" + (upstreamMsg || "无返回内容");
        logLLM({ msg: msg + " · " + ms + "ms · " + url, err: true });
        throw new Error(msg);
      }

      const data = await resp.json().catch(() => ({}));
      const m = data.choices && data.choices[0] && data.choices[0].message;
      let content = m && m.content;
      if (Array.isArray(content)) content = content.map(p => (p && p.text) || "").join("");
      if (!content) {
        const msg = "接口返回内容为空（模型：" + store.llm.model + "），请确认模型名是否被该接口支持";
        logLLM({ msg: msg, err: true });
        throw new Error(msg);
      }
      logLLM({ msg: "成功 · " + (mode === "proxy" ? "代理 " : "直连 ") + ms + "ms · " + store.llm.model + " · 输出 " + content.length + " 字符" });
      return content;
    } finally {
      clearTimeout(timer);
      if (canListen) outerSig.removeEventListener("abort", cancelOuter);
    }
  }

  function extractJSON(text) {
    let t = String(text).trim();
    const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) t = fence[1].trim();
    try { return JSON.parse(t); } catch (e) { /* continue */ }
    const m = t.match(/[[{][\s\S]*[\]}]/);
    if (m) { try { return JSON.parse(m[0]); } catch (e) { /* continue */ } }
    throw new Error("模型输出不是合法 JSON（可能被截断）：" + t.slice(0, 160));
  }

  /* ---------------- 翻译 ---------------- */
  function buildBatches(cues, size) {
    const batches = [];
    for (let i = 0; i < cues.length; i += size) batches.push(cues.slice(i, i + size));
    return batches;
  }

  async function translateCues(cueList, glossary) {
    const gloss = (glossary || []).filter(g => g.zh && g.en);
    const glossText = gloss.length
      ? "\n术语表（必须严格遵守，中文术语只能译为指定英文）:\n" + gloss.map(g => "- " + g.zh + " => " + g.en + (g.note ? "（" + g.note + "）" : "")).join("\n")
      : "";
    const BATCH = 20; // 单批条数：越小越稳，越大越快
    let pending = buildBatches(cueList, BATCH);
    let done = 0, batchNo = 0;
    const planned = pending.length;
    while (pending.length) {
      if (userCancelled) throw new Error("已取消");
      const batch = pending.shift();
      batchNo++;
      showProgress("正在翻译第 " + Math.min(batchNo, planned) + "/" + planned + " 批 · 已完成 " + done + "/" + cueList.length + " 条（可点取消）", true);
      const items = await translateBatchSafe(batch, glossText);
      for (const it of items) {
        const cue = cur.cues.find(c => c.id === it.id);
        if (cue && it.en) {
          cue.en = String(it.en).trim();
          cue.confidence = typeof it.confidence === "number" ? it.confidence : null;
          cue.lines = null; cue.condensed = false;
        }
      }
      done += batch.length;
      E.checkAll(cur.cues, spec, cur.glossary); // 先重算风险再保存/渲染，避免显示过期标记
      saveStore();
      renderCues(); renderStats(); // 每批完成即显示，避免「看起来卡住」
    }
  }

  async function translateBatchSafe(batch, glossText) {
    try {
      return await translateBatch(batch, glossText);
    } catch (e) {
      const msg = e.message || "";
      if (msg === "已取消") throw e;
      // 输出被截断 / JSON 不合法 / 超时 → 自动对半拆批重试（最多递归到 1 条）
      if (batch.length > 1 && /JSON|items|超时|为空/.test(msg)) {
        const mid = Math.ceil(batch.length / 2);
        logLLM({ msg: "该批失败，自动拆成 " + mid + " + " + (batch.length - mid) + " 条重试：" + msg.slice(0, 80), err: true });
        const a = await translateBatchSafe(batch.slice(0, mid), glossText);
        const b = await translateBatchSafe(batch.slice(mid), glossText);
        return a.concat(b);
      }
      throw e;
    }
  }

  async function translateBatch(batch, glossText) {
    const i0 = cur.cues.findIndex(c => c.id === batch[0].id);
    const i1 = cur.cues.findIndex(c => c.id === batch[batch.length - 1].id);
    const ctxHead = cur.cues.slice(Math.max(0, i0 - 2), i0);
    const ctxTail = cur.cues.slice(i1 + 1, i1 + 3);
    const system = "你是资深影视字幕翻译，把中文字幕翻译成英文。要求：1) 每条独立成句、口语自然；2) 简洁，字幕有严格的每行字符数与阅读速度限制，宁短勿长；3) 保留语气与标点；4) 只输出 JSON，格式 {\"items\":[{\"id\":数字,\"en\":\"英文\",\"confidence\":0到1}]}，id 原样返回，不要输出任何解释。" + glossText;
    const user = "前文参考: " + (ctxHead.map(c => c.src).join(" / ") || "（无）") +
      "\n后文参考: " + (ctxTail.map(c => c.src).join(" / ") || "（无）") +
      "\n请翻译以下字幕条目: " + JSON.stringify(batch.map(c => ({ id: c.id, src: c.src })));
    const content = await llmChat([
      { role: "system", content: system },
      { role: "user", content: user }
    ], { temperature: 0.3, timeoutMs: 90000 });
    const parsed = extractJSON(content);
    const items = Array.isArray(parsed) ? parsed : parsed.items;
    if (!Array.isArray(items)) throw new Error("模型返回缺少 items 数组");
    return items;
  }

  async function condenseCue(cue) {
    const budget = E.charBudget(cue.duration, spec) * 1.05;
    for (let round = 1; round <= 2; round++) {
      if (userCancelled) throw new Error("已取消");
      const content = await llmChat([
        { role: "system", content: "你是字幕压缩专家。把给出的英文字幕压缩到指定字符数以内（按非空格字符计），保留核心语义与语气。只输出 JSON：{\"en\":\"压缩后英文\",\"confidence\":0到1}" },
        { role: "user", content: "中文原文: " + cue.src + "\n当前英文: " + cue.en + "\n字符预算: ≤" + Math.floor(budget) + " 个非空格字符" }
      ], { temperature: 0.2, timeoutMs: 60000 });
      const parsed = extractJSON(content);
      if (parsed.en) {
        cue.en = String(parsed.en).trim();
        cue.lines = null;
        if (typeof parsed.confidence === "number") cue.confidence = parsed.confidence;
        if (!E.needsCondense(cue, spec)) break;
      }
    }
    cue.condensed = true; // 只要触发过缩译就打标，要求人工复检
  }

  async function runTranslate() {
    if (!cur) return;
    if (!llmReady()) { openLLMModal(); toast("请先配置 LLM 接口（模型设置）", "warn"); return; }
    const targets = selected.size ? cur.cues.filter(c => selected.has(c.id)) : cur.cues;
    const todo = targets.filter(c => !(c.en || "").trim() || selected.size > 0);
    if (!todo.length) { toast("没有需要翻译的条目", "warn"); return; }
    currentAbort = newAbortController();
    userCancelled = false;
    setBusy(true, "正在准备翻译…");
    try {
      await translateCues(todo, cur.glossary);
      await runCondensePass(todo);
      recheck();
      toast("翻译完成：共 " + todo.length + " 条，已自动断句、按规范校验并标记风险");
    } catch (e) {
      recheck();
      if (e.message === "已取消") toast("已取消，已完成的部分已保留", "warn");
      else toast("翻译中断：" + e.message, "err");
    } finally {
      currentAbort = null; userCancelled = false;
      setBusy(false);
    }
  }

  async function runCondensePass(cueList) {
    const need = cueList.filter(c => (c.en || "").trim() && E.needsCondense(c, spec));
    for (let i = 0; i < need.length; i++) {
      if (userCancelled) throw new Error("已取消");
      showProgress("自动缩译 " + (i + 1) + "/" + need.length + " 条超长字幕（缩译结果会打黄标待复检）", true);
      try { await condenseCue(need[i]); }
      catch (e) { if (e.message === "已取消") throw e; /* 缩译失败则保留超宽/超CPS风险标记 */ }
      E.checkAll(cur.cues, spec, cur.glossary);
      saveStore(); renderCues(); renderStats();
    }
  }

  /* ---------------- 规范重检 ---------------- */
  function recheck() {
    if (!cur) return;
    spec = getSpec();
    E.checkAll(cur.cues, spec, cur.glossary);
    saveStore();
    renderCues(); renderReview(); renderStats();
  }

  /* ---------------- 术语表 ---------------- */
  function parseGlossaryCSV(text) {
    const rows = text.replace(/\r/g, "").split("\n").map(l =>
      l.includes("\t") ? l.split("\t") : l.split(",")).map(cells => cells.map(c => c.trim().replace(/^"|"$/g, "")));
    const out = [];
    for (const cells of rows) {
      if (!cells.length || !cells[0]) continue;
      if (/中文|术语|zh/i.test(cells[0]) && !/[一-龥]/.test(cells[0])) continue; // 跳过表头
      out.push({ zh: cells[0] || "", en: cells[1] || "", note: cells[2] || "" });
    }
    return out.filter(g => g.zh && g.en);
  }

  /* ---------------- 导出 ---------------- */
  function download(name, content, mime) {
    const blob = new Blob([content], { type: mime || "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  function exportAs(format) {
    if (!cur) return;
    recheck();
    const ext = format === "sami" ? "smi" : format;
    download(cur.name + "." + ext, E.exportSubtitle(cur.cues, format));
    showReport(true);
  }

  /* ---------------- 质检报告 ---------------- */
  function showReport(afterExport) {
    if (!cur) return;
    recheck();
    const r = E.buildReport(cur.cues);
    $("#reportBody").innerHTML =
      "<table class='rep'><tr><th>指标</th><th>数值</th></tr>" +
      "<tr><td>字幕总条数</td><td>" + r.total + "</td></tr>" +
      "<tr><td>已翻译</td><td>" + r.translated + "</td></tr>" +
      "<tr><td>平均阅读速度</td><td>" + r.avgCps + " CPS</td></tr>" +
      "<tr><td>自动缩译条数（需人工复检语义）</td><td>" + r.condensed + "</td></tr>" +
      "<tr><td class='risk-red'>红色高风险（必须处理）</td><td>" + r.red + "</td></tr>" +
      "<tr><td class='risk-yellow'>黄色提示（建议复检）</td><td>" + r.yellow + "</td></tr>" +
      "</table>" +
      (afterExport && (r.red || r.yellow)
        ? "<p class='warn'>⚠ 已导出的文件仍包含未复检的风险项，建议先在复检面板处理。</p>"
        : "<p>" + (r.red + r.yellow === 0 ? "✅ 全部通过平台规范校验。" : "在复检面板中逐条处理后即可放心交付。") + "</p>");
    openModal("reportModal");
  }

  /* ---------------- 事件绑定 ---------------- */
  function showProgress(text, canCancel) {
    const box = $("#busy");
    if (!box) return;
    box.style.display = "";
    const tx = $("#busyText");
    if (tx) tx.textContent = text;
    const btn = $("#busyCancel");
    if (btn) btn.style.display = canCancel === false ? "none" : "";
  }
  function hideProgress() {
    const box = $("#busy");
    if (box) box.style.display = "none";
  }
  // 只锁翻译按钮，其他操作保持可用
  function setBusy(b, msg) {
    const btn = $("#translateBtn");
    if (btn) { btn.disabled = b; btn.textContent = b ? "翻译中…" : "翻译所选 / 全部"; }
    if (b) showProgress(msg || "处理中…", true); else hideProgress();
    $("#progressTip").textContent = "";
  }

  function openModal(id) { $$(".modal").forEach(m => m.classList.remove("open")); $("#" + id).classList.add("open"); }
  function closeModals() { $$(".modal").forEach(m => m.classList.remove("open")); }

  function updateUrlPreview() {
    const base = normalizeBaseUrl($("#llmBaseUrl").value);
    const mode = $("#llmMode") ? $("#llmMode").value : connMode();
    const target = base ? base + "/chat/completions" : "（请填写 Base URL，如 https://api.openai.com/v1）";
    $("#llmUrlPreview").textContent = "连接方式：" + (mode === "proxy" ? "本站后端代理" : "浏览器直连") + " ｜ 实际目标地址：" + target;
  }

  function openLLMModal() {
    $("#llmBaseUrl").value = store.llm.baseUrl || "";
    $("#llmApiKey").value = store.llm.apiKey || "";
    $("#llmModel").value = store.llm.model || "";
    $("#llmMode").value = connMode();
    updateUrlPreview();
    renderDebugLog();
    openModal("llmModal");
  }

  function openGlossaryModal() {
    renderGlossaryTable();
    openModal("glossModal");
  }
  function renderGlossaryTable() {
    const g = cur ? cur.glossary : [];
    $("#glossBody").innerHTML = g.map((t, i) =>
      "<tr><td><input data-gi='" + i + "' data-gf='zh' value='" + esc(t.zh) + "'></td>" +
      "<td><input data-gi='" + i + "' data-gf='en' value='" + esc(t.en) + "'></td>" +
      "<td><input data-gi='" + i + "' data-gf='note' value='" + esc(t.note || "") + "'></td>" +
      "<td><button class='mini' data-gdel='" + i + "'>删除</button></td></tr>").join("") ||
      "<tr><td colspan='4' class='empty'>暂无术语，可上传 CSV（中文,英文,备注）或手动添加</td></tr>";
  }

  function bindEvents() {
    // 上传
    $("#fileInput").addEventListener("change", async ev => {
      const f = ev.target.files[0];
      if (!f) return;
      const text = await f.text();
      try {
        const parsed = E.parseSubtitle(text);
        if (!parsed.cues.length) throw new Error("未解析到字幕内容");
        newProject(f.name.replace(/\.[^.]+$/, ""), parsed);
        recheck();
        toast("解析成功：" + parsed.cues.length + " 条字幕（" + parsed.format.toUpperCase() + " 格式）");
      } catch (e) { toast("解析失败：" + e.message, "err"); }
      ev.target.value = "";
    });
    $("#demoBtn").addEventListener("click", () => {
      const parsed = E.parseSubtitle(E.DEMO_SRV);
      newProject("示例项目", parsed);
      recheck();
      toast("已载入示例字幕，配置模型后点「翻译」即可体验全流程");
    });

    // 项目列表
    $("#projectList").addEventListener("click", ev => {
      const del = ev.target.getAttribute && ev.target.getAttribute("data-del");
      if (del) { deleteProject(del); return; }
      const li = ev.target.closest("li[data-id]");
      if (li) openProject(li.getAttribute("data-id"));
    });

    // 规范切换
    $("#specSel").addEventListener("change", ev => {
      if (!cur) return;
      cur.specKey = ev.target.value;
      if (cur.specKey === "custom" && !cur.customSpec) {
        cur.customSpec = {
          maxCharsPerLine: 42, maxCps: 17, minDuration: 0.833,
          neverBreakAfter: Array.from(E.SPECS.netflix.neverBreakAfter)
        };
      }
      saveStore(); recheck();
    });
    ["cMaxChars", "cMaxCps", "cMinDur"].forEach(id => {
      $("#" + id).addEventListener("change", () => {
        if (!cur) return;
        cur.customSpec = cur.customSpec || { neverBreakAfter: Array.from(E.SPECS.netflix.neverBreakAfter) };
        cur.customSpec.maxCharsPerLine = +$("#cMaxChars").value || 42;
        cur.customSpec.maxCps = +$("#cMaxCps").value || 17;
        cur.customSpec.minDuration = +$("#cMinDur").value || 0.833;
        saveStore(); recheck();
      });
    });

    // 主操作
    $("#translateBtn").addEventListener("click", runTranslate);
    $("#recheckBtn").addEventListener("click", () => { recheck(); toast("已按当前规范重新校验全部条目"); });
    $("#llmBtn").addEventListener("click", openLLMModal);
    $("#glossBtn").addEventListener("click", () => { if (!cur) { toast("请先创建项目", "warn"); return; } openGlossaryModal(); });
    $("#exportSel").addEventListener("change", ev => { const v = ev.target.value; if (v) { exportAs(v); ev.target.value = ""; } });
    $("#reportBtn").addEventListener("click", () => showReport(false));

    // 字幕列表（勾选 / 确认 / 行内编辑）
    $("#cueList").addEventListener("change", ev => {
      const row = ev.target.closest(".cue");
      if (!row) return;
      const id = +row.getAttribute("data-id");
      const cue = cur.cues.find(c => c.id === id);
      if (!cue) return;
      if (ev.target.classList.contains("sel")) {
        if (ev.target.checked) selected.add(id); else selected.delete(id);
        $("#selInfo").textContent = selected.size ? "（将只翻译勾选的 " + selected.size + " 条）" : "";
      } else if (ev.target.classList.contains("en")) {
        const v = ev.target.value;
        cue.en = v.replace(/\n+/g, " ").trim();
        cue.lines = v.trim() ? v.trim().split("\n") : null;
        cue.risks = E.checkCue(cue, spec, cur.glossary, prevOf(cue));
        saveStore();
        // 只刷新当前行与面板，避免打断编辑
        renderReview(); renderStats();
        const metrics = row.querySelector(".metrics");
        if (metrics) metrics.innerHTML = metricsOf(cue);
      }
    });
    $("#cueList").addEventListener("click", ev => {
      if (ev.target.classList.contains("confirm-btn")) {
        const row = ev.target.closest(".cue");
        const cue = cur.cues.find(c => c.id === +row.getAttribute("data-id"));
        cue.confirmed = !cue.confirmed;
        saveStore(); renderCues(); renderReview();
      }
    });

    // 复检面板
    $$("#reviewTabs button").forEach(b => b.addEventListener("click", () => {
      reviewFilter = b.getAttribute("data-f");
      $$("#reviewTabs button").forEach(x => x.classList.toggle("active", x === b));
      renderReview();
    }));
    $("#reviewList").addEventListener("click", ev => {
      const item = ev.target.closest(".review-item");
      if (!item) return;
      const row = document.querySelector('.cue[data-id="' + item.getAttribute("data-cue") + '"]');
      if (row) { row.scrollIntoView({ behavior: "smooth", block: "center" }); row.classList.add("flash"); setTimeout(() => row.classList.remove("flash"), 1500); }
    });

    // LLM 设置弹窗
    $("#llmBaseUrl").addEventListener("input", updateUrlPreview);
    $("#llmMode").addEventListener("change", updateUrlPreview);
    $("#llmSave").addEventListener("click", () => {
      store.llm = {
        baseUrl: normalizeBaseUrl($("#llmBaseUrl").value),
        apiKey: $("#llmApiKey").value.trim(),
        model: $("#llmModel").value.trim(),
        mode: $("#llmMode").value
      };
      saveStore(); closeModals();
      toast("模型配置已保存：" + (resolvedUrl() || "（空）"));
    });
    $("#llmTest").addEventListener("click", async () => {
      store.llm = {
        baseUrl: normalizeBaseUrl($("#llmBaseUrl").value),
        apiKey: $("#llmApiKey").value.trim(),
        model: $("#llmModel").value.trim(),
        mode: $("#llmMode").value
      };
      updateUrlPreview();
      if (!store.llm.baseUrl || !store.llm.model) { toast("请填写接口地址与模型名", "warn"); return; }
      currentAbort = newAbortController();
      userCancelled = false;
      showProgress("正在测试接口（最多等 45 秒）…", true);
      try {
        const r = await llmChat([{ role: "user", content: "回复两个字：成功" }], { temperature: 0, timeoutMs: 45000 });
        toast("接口连通成功，模型回复：" + r.slice(0, 40));
      } catch (e) {
        toast("连接失败：" + e.message, "err");
      } finally {
        currentAbort = null; userCancelled = false;
        hideProgress();
      }
    });
    $("#busyCancel").addEventListener("click", () => {
      userCancelled = true;
      if (currentAbort) currentAbort.abort();
      toast("正在取消…", "warn");
    });

    // 术语表弹窗
    $("#glossAdd").addEventListener("click", () => { cur.glossary.push({ zh: "", en: "", note: "" }); renderGlossaryTable(); });
    $("#glossBody").addEventListener("input", ev => {
      const i = ev.target.getAttribute && ev.target.getAttribute("data-gi");
      if (i == null) return;
      const f = ev.target.getAttribute("data-gf");
      cur.glossary[+i][f] = ev.target.value;
    });
    $("#glossBody").addEventListener("click", ev => {
      const d = ev.target.getAttribute && ev.target.getAttribute("data-gdel");
      if (d == null) return;
      cur.glossary.splice(+d, 1); renderGlossaryTable();
    });
    $("#glossCsv").addEventListener("change", async ev => {
      const f = ev.target.files[0];
      if (!f) return;
      const text = await f.text();
      try {
        const items = parseGlossaryCSV(text);
        if (!items.length) throw new Error("未解析到有效行（格式：中文,英文,备注）");
        cur.glossary = cur.glossary.concat(items);
        saveStore(); renderGlossaryTable();
        toast("已导入 " + items.length + " 条术语");
      } catch (e) { toast("术语导入失败：" + e.message, "err"); }
      ev.target.value = "";
    });
    $("#glossSave").addEventListener("click", () => {
      cur.glossary = cur.glossary.filter(g => g.zh && g.en);
      saveStore(); closeModals(); recheck();
      toast("术语表已保存并重新校验");
    });

    // 弹窗通用关闭
    $$(".modal .close, .modal .cancel").forEach(b => b.addEventListener("click", closeModals));
    $$(".modal").forEach(m => m.addEventListener("click", ev => { if (ev.target === m) closeModals(); }));
  }

  function prevOf(cue) {
    const i = cur.cues.findIndex(c => c.id === cue.id);
    return i > 0 ? cur.cues[i - 1] : null;
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    bindEvents();
    if (store.projects.length) openProject(store.projects[0].id);
    else renderAll();
  }
  init();
})();
