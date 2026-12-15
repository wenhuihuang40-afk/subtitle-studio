(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SubtitleWorkbenchCore = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const VERSION = 2;
  const OLD_KEY = "subtitleStudio.v1";
  const SETTINGS_KEY = "subtitleStudio.settings.v2";
  const BACKUP_KEY = "subtitleStudio.v1.backup";
  const DB_NAME = "subtitleStudio.v2";
  const DB_STORE = "projects";
  const DB_MEDIA_STORE = "media";

  const TYPES = ["dialogue", "narration", "onscreen", "song", "sfx"];
  const STATUSES = ["untranslated", "translated", "reviewed", "final"];

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function finiteMs(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.round(n)) : Math.max(0, Math.round(Number(fallback) || 0));
  }

  function normalizeRisk(risk) {
    const raw = risk || {};
    const sev = raw.severity === "red" ? "error" : raw.severity === "yellow" ? "warning" : raw.severity;
    return {
      code: String(raw.code || "unknown"),
      severity: ["error", "warning", "info"].includes(sev) ? sev : "warning",
      title: String(raw.title || raw.code || "检查提示"),
      message: String(raw.message || raw.msg || "请人工复核"),
      suggestedFix: String(raw.suggestedFix || ""),
      fixable: Boolean(raw.fixable),
      category: String(raw.category || "general"),
      ignored: Boolean(raw.ignored)
    };
  }

  function migrateCue(cue, index, now) {
    const src = cue && typeof cue === "object" ? cue : {};
    const start = finiteMs(src.start, 0);
    const oldDuration = Number(src.duration);
    let end = finiteMs(src.end, start + (Number.isFinite(oldDuration) ? Math.round(oldDuration * (oldDuration < 100 ? 1000 : 1)) : 2000));
    if (end <= start) end = start + 1000;
    const en = String(src.en == null ? "" : src.en);
    return {
      id: src.id == null ? index + 1 : src.id,
      start,
      end,
      duration: end - start,
      src: String(src.src == null ? "" : src.src),
      en,
      lines: Array.isArray(src.lines) ? src.lines.map(String) : null,
      speaker: String(src.speaker || ""),
      type: TYPES.includes(src.type) ? src.type : "dialogue",
      status: STATUSES.includes(src.status) ? src.status : (en.trim() ? "translated" : "untranslated"),
      locked: Boolean(src.locked),
      confirmed: Boolean(src.confirmed),
      notes: String(src.notes || ""),
      style: {
        italic: Boolean(src.style && src.style.italic),
        position: src.style && src.style.position === "top" ? "top" : "bottom"
      },
      risks: Array.isArray(src.risks) ? src.risks.map(normalizeRisk) : [],
      ignoredRisks: Array.isArray(src.ignoredRisks) ? src.ignoredRisks.map(String) : [],
      condensed: Boolean(src.condensed),
      fullEn: String(src.fullEn == null ? "" : src.fullEn),
      condenseNote: String(src.condenseNote == null ? "" : src.condenseNote),
      confidence: Number.isFinite(Number(src.confidence)) ? Number(src.confidence) : null,
      createdAt: Number.isFinite(Number(src.createdAt)) ? Number(src.createdAt) : now,
      updatedAt: Number.isFinite(Number(src.updatedAt)) ? Number(src.updatedAt) : now
    };
  }

  function migrateProject(project, index) {
    const now = Date.now();
    const src = project && typeof project === "object" ? project : {};
    const cues = Array.isArray(src.cues) ? src.cues.map((cue, i) => migrateCue(cue, i, now)) : [];
    cues.sort((a, b) => a.start - b.start || a.end - b.end);
    cues.forEach((cue, i) => { cue.id = cue.id == null ? i + 1 : cue.id; });
    return {
      id: String(src.id || "p" + now + "-" + index),
      name: String(src.name || "未命名项目"),
      version: VERSION,
      createdAt: Number(src.createdAt) || now,
      updatedAt: Number(src.updatedAt) || now,
      sourceFormat: String(src.sourceFormat || "srt"),
      mediaRef: src.mediaRef ? String(src.mediaRef) : null,
      cues,
      glossary: Array.isArray(src.glossary) ? src.glossary.map(g => ({
        zh: String(g.zh || ""), en: String(g.en || ""), variants: String(g.variants || ""),
        forbidden: String(g.forbidden || ""), caseSensitive: Boolean(g.caseSensitive),
        wholeWord: Boolean(g.wholeWord), note: String(g.note || ""), category: String(g.category || "")
      })) : [],
      specKey: String(src.specKey || "netflix"),
      customSpec: src.customSpec && typeof src.customSpec === "object" ? clone(src.customSpec) : null,
      ignoredRules: Array.isArray(src.ignoredRules) ? src.ignoredRules.map(String) : [],
      backups: Array.isArray(src.backups) ? src.backups.slice(-10) : []
    };
  }

  function migrateStore(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    return {
      version: VERSION,
      projects: Array.isArray(src.projects) ? src.projects.map(migrateProject) : [],
      llm: {
        baseUrl: String(src.llm && src.llm.baseUrl || ""),
        apiKey: String(src.llm && src.llm.apiKey || ""),
        model: String(src.llm && src.llm.model || "gpt-4o-mini"),
        mode: String(src.llm && src.llm.mode || "proxy")
      },
      specKey: String(src.specKey || "netflix"),
      customSpec: src.customSpec || null
    };
  }

  function readLegacyStorage(storage) {
    const target = storage || (typeof localStorage !== "undefined" ? localStorage : null);
    if (!target) return migrateStore(null);
    const rawText = target.getItem(OLD_KEY);
    if (!rawText) return migrateStore(null);
    if (!target.getItem(BACKUP_KEY)) target.setItem(BACKUP_KEY, rawText);
    return migrateStore(JSON.parse(rawText));
  }

  function parseTimecode(value) {
    if (typeof value === "number") {
      if (!Number.isFinite(value) || value < 0) throw new Error("时间码必须是非负有限数值");
      return Math.round(value);
    }
    const text = String(value == null ? "" : value).trim();
    if (!text) throw new Error("时间码不能为空");
    let m = text.match(/^(?:(\d{1,3}):)?([0-5]?\d):([0-5]?\d)([.,])(\d{1,3})$/);
    if (m) {
      const h = Number(m[1] || 0), min = Number(m[2]), sec = Number(m[3]);
      const ms = Number(m[5].padEnd(3, "0"));
      return ((h * 60 + min) * 60 + sec) * 1000 + ms;
    }
    m = text.match(/^(\d+(?:\.\d{1,3})?)$/);
    if (m) return Math.round(Number(m[1]) * 1000);
    throw new Error("时间码格式应为 HH:MM:SS.mmm 或 HH:MM:SS,mmm");
  }

  function formatTimecode(ms, comma) {
    const n = finiteMs(ms, 0);
    const h = Math.floor(n / 3600000);
    const m = Math.floor(n / 60000) % 60;
    const s = Math.floor(n / 1000) % 60;
    const x = n % 1000;
    const p = (v, w) => String(v).padStart(w, "0");
    return p(h, 2) + ":" + p(m, 2) + ":" + p(s, 2) + (comma ? "," : ".") + p(x, 3);
  }

  function renumber(cues) {
    cues.forEach((cue, i) => { cue.id = i + 1; cue.duration = cue.end - cue.start; });
    return cues;
  }

  function setTimes(cue, start, end) {
    const s = parseTimecode(start);
    const e = parseTimecode(end);
    if (e <= s) throw new Error("结束时间必须晚于开始时间");
    cue.start = s; cue.end = e; cue.duration = e - s; cue.updatedAt = Date.now();
    return cue;
  }

  function splitCue(cues, index, options) {
    const cue = cues[index];
    if (!cue) throw new Error("未找到要拆分的字幕");
    const opts = options || {};
    const sourceText = opts.field === "src" ? cue.src : cue.en;
    const pos = Math.max(0, Math.min(sourceText.length, Number(opts.position)));
    const leftText = sourceText.slice(0, pos).trim();
    const rightText = sourceText.slice(pos).trim();
    if (!leftText || !rightText) throw new Error("拆分点两侧都必须有文本");
    const min = Number(opts.minDuration) || 300;
    let at = Number(opts.at);
    if (!Number.isFinite(at) || at <= cue.start || at >= cue.end) {
      at = cue.start + Math.round((cue.end - cue.start) * (pos / Math.max(1, sourceText.length)));
    }
    at = Math.max(cue.start + min, Math.min(cue.end - min, Math.round(at)));
    if (at <= cue.start || at >= cue.end) throw new Error("字幕时长太短，无法安全拆分");
    const left = migrateCue(clone(cue), index, Date.now());
    const right = migrateCue(clone(cue), index + 1, Date.now());
    left.end = at; left.duration = at - left.start;
    right.start = at; right.duration = right.end - at;
    if (opts.field === "src") { left.src = leftText; right.src = rightText; }
    else { left.en = leftText; right.en = rightText; left.lines = null; right.lines = null; }
    left.updatedAt = right.updatedAt = Date.now();
    cues.splice(index, 1, left, right);
    return renumber(cues);
  }

  function mergeCues(cues, firstIndex) {
    const a = cues[firstIndex], b = cues[firstIndex + 1];
    if (!a || !b) throw new Error("没有可合并的相邻字幕");
    const notes = [a.notes, b.notes].filter(Boolean);
    if (a.speaker && b.speaker && a.speaker !== b.speaker) notes.push("说话人冲突：" + a.speaker + " / " + b.speaker);
    const merged = migrateCue(a, firstIndex, Date.now());
    merged.end = Math.max(a.end, b.end);
    merged.duration = merged.end - merged.start;
    merged.src = [a.src, b.src].filter(Boolean).join(" ");
    merged.en = [a.en, b.en].filter(Boolean).join(" ");
    merged.lines = null;
    merged.notes = Array.from(new Set(notes)).join("\n");
    merged.status = a.status === b.status ? a.status : "translated";
    merged.confirmed = a.confirmed && b.confirmed;
    merged.updatedAt = Date.now();
    cues.splice(firstIndex, 2, merged);
    return renumber(cues);
  }

  function offsetCues(cues, indexes, delta, clamp) {
    const amount = Math.round(Number(delta));
    if (!Number.isFinite(amount)) throw new Error("偏移量无效");
    const target = new Set(indexes);
    const minStart = Math.min(...cues.filter((_, i) => target.has(i)).map(c => c.start));
    if (minStart + amount < 0 && !clamp) throw new Error("偏移后会出现负时间码");
    cues.forEach((cue, i) => {
      if (!target.has(i)) return;
      const applied = clamp ? Math.max(-cue.start, amount) : amount;
      cue.start += applied; cue.end += applied; cue.duration = cue.end - cue.start; cue.updatedAt = Date.now();
    });
    return cues;
  }

  function searchCues(cues, query, options) {
    const opts = options || {};
    const flags = opts.caseSensitive ? "g" : "gi";
    let source = opts.regex ? String(query) : String(query).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (opts.wholeWord) source = "\\b(?:" + source + ")\\b";
    const re = new RegExp(source, flags);
    const fields = opts.fields && opts.fields.length ? opts.fields : ["src", "en", "speaker"];
    const matches = [];
    cues.forEach((cue, index) => fields.forEach(field => {
      const value = String(cue[field] || "");
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(value))) {
        matches.push({ index, cueId: cue.id, field, offset: m.index, text: m[0] });
        if (!m[0]) re.lastIndex += 1;
      }
    }));
    return { matches, regex: re };
  }

  function replaceAll(cues, query, replacement, options) {
    const result = searchCues(cues, query, options);
    const fields = new Set(result.matches.map(m => m.index + ":" + m.field));
    fields.forEach(key => {
      const parts = key.split(":");
      const cue = cues[Number(parts[0])], field = parts[1];
      result.regex.lastIndex = 0;
      cue[field] = String(cue[field] || "").replace(result.regex, replacement);
      cue.updatedAt = Date.now();
    });
    return result.matches.length;
  }

  function parseCSV(text) {
    const rows = []; let row = []; let cell = ""; let quoted = false;
    const s = String(text || "").replace(/^\uFEFF/, "");
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (quoted) {
        if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') quoted = false;
        else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ",") { row.push(cell); cell = ""; }
      else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
      else if (ch !== "\r") cell += ch;
    }
    if (quoted) throw new Error("CSV 引号未闭合");
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  function escapeXml(value) {
    return String(value == null ? "" : value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function cueText(cue, mode) {
    const src = String(cue.src || ""), en = cue.lines && cue.lines.length ? cue.lines.join("\n") : String(cue.en || "");
    if (mode === "source") return src;
    if (mode === "bilingual") return [src, en].filter(Boolean).join("\n");
    return en;
  }

  function exportSubtitle(cues, format, mode) {
    const list = cues.map((c, i) => migrateCue(c, i, Date.now()));
    const f = String(format || "srt").toLowerCase();
    if (f === "vtt") return "WEBVTT\n\n" + list.map(c => formatTimecode(c.start, false) + " --> " + formatTimecode(c.end, false) + "\n" + cueText(c, mode)).join("\n\n") + "\n";
    if (f === "srv" || f === "xml") return '<?xml version="1.0" encoding="utf-8"?>\n<transcript>\n' + list.map(c => '  <text start="' + (c.start / 1000).toFixed(3) + '" dur="' + ((c.end - c.start) / 1000).toFixed(3) + '">' + escapeXml(cueText(c, mode)) + "</text>").join("\n") + "\n</transcript>\n";
    if (f === "sami" || f === "smi") return "<SAMI>\n<HEAD><TITLE>Subtitle</TITLE></HEAD>\n<BODY>\n" + list.map(c => '<SYNC Start=' + c.start + '><P>' + escapeXml(cueText(c, mode))).join("\n") + (list.length ? "\n<SYNC Start=" + list[list.length - 1].end + "><P>&nbsp;" : "") + "\n</BODY>\n</SAMI>\n";
    return list.map((c, i) => (i + 1) + "\n" + formatTimecode(c.start, true) + " --> " + formatTimecode(c.end, true) + "\n" + cueText(c, mode)).join("\n\n") + "\n";
  }

  function checkProject(cues, options) {
    const opts = Object.assign({ maxCps: 17, maxChars: 42, minDuration: 833, maxDuration: 7000, minGap: 80, maxLines: 2 }, options || {});
    const list = cues || [];
    list.forEach((cue, index) => {
      const risks = []; const ignored = new Set(cue.ignoredRisks || []);
      const add = (code, severity, title, message, category, fixable) => {
        if (!ignored.has(code)) risks.push({ code, severity, title, message, suggestedFix: "", fixable: Boolean(fixable), category: category || "general", ignored: false });
      };
      const text = String(cue.en || ""); const trimmed = text.trim(); const duration = cue.end - cue.start;
      if (cue.start < 0) add("negative-time", "error", "负时间码", "开始时间不能小于 0", "timing");
      if (cue.end <= cue.start) add("invalid-range", "error", "时间范围无效", "出点必须晚于入点", "timing");
      if (index && cue.start < list[index - 1].end) add("overlap", "error", "时间重叠", "与上一条字幕重叠", "timing");
      if (index && cue.start >= list[index - 1].end && cue.start - list[index - 1].end < opts.minGap) add("short-gap", "warning", "字幕间隔过短", "与上一条间隔不足 " + opts.minGap + "ms", "timing");
      if (duration > 0 && duration < opts.minDuration) add("short-duration", "warning", "持续时间过短", "当前持续时间为 " + duration + "ms", "timing");
      if (duration > opts.maxDuration) add("long-duration", "warning", "持续时间过长", "当前持续时间为 " + (duration / 1000).toFixed(2) + " 秒", "timing");
      if (!trimmed && cue.src.trim()) add("untranslated", "error", "尚未翻译", "原文有内容但译文为空", "translation");
      if (!trimmed && !cue.src.trim()) add("empty", "error", "空字幕", "原文和译文均为空", "text");
      if (trimmed && /^[\p{P}\p{S}\s]+$/u.test(trimmed)) add("punctuation-only", "warning", "只有标点", "字幕仅包含标点或符号", "text");
      if (trimmed && cue.src.trim() === trimmed) add("same-as-source", "info", "原译文相同", "请确认是否需要翻译", "translation");
      if (/  +/.test(text)) add("spaces", "warning", "连续空格", "译文包含连续多个普通空格", "text", true);
      if (/^\s|\s$/.test(text)) add("edge-space", "info", "首尾空格", "译文首尾有多余空格", "text", true);
      if ((text.match(/[“”"]/g) || []).length % 2) add("quotes", "warning", "引号未闭合", "译文中的引号可能未闭合", "text");
      if ((text.match(/[()（）]/g) || []).length % 2) add("brackets", "warning", "括号未闭合", "译文中的括号可能未闭合", "text");
      const lines = (cue.lines && cue.lines.length ? cue.lines : text.split("\n"));
      if (lines.length > opts.maxLines) add("too-many-lines", "error", "超过最大行数", "当前为 " + lines.length + " 行", "layout");
      if (lines.some(line => line.length > opts.maxChars)) add("line-length", "error", "单行过长", "单行超过 " + opts.maxChars + " 个字符", "layout");
      if (lines.length === 2 && Math.min(lines[0].length, lines[1].length) * 2 < Math.max(lines[0].length, lines[1].length)) add("unbalanced-lines", "warning", "两行不均衡", "两行长度差异较大", "layout");
      const cps = duration > 0 ? trimmed.replace(/\s/g, "").length / (duration / 1000) : Infinity;
      if (trimmed && cps > opts.maxCps) add("high-cps", "error", "CPS 过高", "当前 CPS " + cps.toFixed(1) + "，上限 " + opts.maxCps, "reading");
      if (trimmed && duration > 3000 && cps < 1) add("low-cps", "info", "CPS 异常偏低", "请确认时间码是否过长", "reading");
      if (index && trimmed && trimmed === String(list[index - 1].en || "").trim()) add("duplicate", "warning", "重复字幕", "与上一条译文完全相同", "text");
      if (cue.condensed) add("condensed", "warning", "已自动缩译", "译文为缩短版本，已保留缩译前完整译文供对照，请确认信息完整", "translation");
      if (cue.condenseNote) add("condense-note", "warning", "缩译未采用", cue.condenseNote, "translation");
      cue.risks = risks;
    });
    return list;
  }

  /* ---------- AI 翻译 / 缩译辅助（纯函数，便于测试） ---------- */
  // 估算当前字幕可容纳的非空格字符数：同时受阅读速度与两行行宽约束
  function translationBudget(cue, options) {
    const opts = Object.assign({ maxCps: 17, maxChars: 42, maxLines: 2, minChars: 12 }, options || {});
    const seconds = Math.max(0.1, ((cue && cue.end) || 0) - ((cue && cue.start) || 0)) / 1000;
    return Math.max(opts.minChars, Math.min(Math.floor(opts.maxCps * seconds), opts.maxChars * opts.maxLines));
  }
  function needsTranslationCondense(cue, options) {
    const text = String((cue && cue.en) || "").replace(/\s/g, "");
    return text.length > translationBudget(cue, options);
  }
  // 信息锚点：数字、否定词。缩译前后必须一致，否则判定为信息缺失
  const NEGATION_RE = /\b(no|not|never|none|nobody|nothing|neither|nor|without|hardly|barely|cannot|can't|don't|doesn't|didn't|won't|isn't|aren't|wasn't|weren't)\b/gi;
  function hardAnchors(text) {
    const source = String(text || "");
    const anchors = [];
    (source.match(/\d+(?:[.,]\d+)*\s*(?:%|percent|million|billion|thousand)?/gi) || []).forEach(v => anchors.push(v.replace(/\s+/g, "").toLowerCase()));
    (source.match(NEGATION_RE) || []).forEach(v => anchors.push(v.toLowerCase()));
    return anchors;
  }
  function anchorsPreserved(original, candidate) {
    const target = String(candidate || "").toLowerCase();
    const missing = hardAnchors(original).filter(a => !target.includes(a));
    return { ok: missing.length === 0, missing: Array.from(new Set(missing)) };
  }

  class History {
    constructor(limit) { this.limit = limit || 100; this.undoStack = []; this.redoStack = []; }
    push(label, before, after) {
      this.undoStack.push({ label, before: clone(before), after: clone(after), time: Date.now() });
      if (this.undoStack.length > this.limit) this.undoStack.shift();
      this.redoStack = [];
    }
    undo(current) {
      const item = this.undoStack.pop(); if (!item) return null;
      this.redoStack.push({ label: item.label, before: clone(item.before), after: clone(current), time: Date.now() });
      return clone(item.before);
    }
    redo(current) {
      const item = this.redoStack.pop(); if (!item) return null;
      this.undoStack.push({ label: item.label, before: clone(current), after: clone(item.after), time: Date.now() });
      return clone(item.after);
    }
    get canUndo() { return this.undoStack.length > 0; }
    get canRedo() { return this.redoStack.length > 0; }
  }

  function openDB() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") return reject(new Error("当前浏览器不支持 IndexedDB"));
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(DB_STORE)) req.result.createObjectStore(DB_STORE, { keyPath: "id" });
        if (!req.result.objectStoreNames.contains(DB_MEDIA_STORE)) req.result.createObjectStore(DB_MEDIA_STORE, { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("无法打开项目数据库"));
    });
  }

  async function dbRequest(mode, callback, storeName) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const name = storeName || DB_STORE;
      const tx = db.transaction(name, mode); const store = tx.objectStore(name);
      let req;
      try { req = callback(store); } catch (e) { db.close(); reject(e); return; }
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("数据库操作失败"));
      tx.oncomplete = () => db.close();
      tx.onerror = () => { db.close(); reject(tx.error || new Error("数据库事务失败")); };
    });
  }

  const storage = {
    putProject: project => dbRequest("readwrite", s => s.put(migrateProject(project, 0))),
    getProject: id => dbRequest("readonly", s => s.get(id)),
    getProjects: () => dbRequest("readonly", s => s.getAll()),
    deleteProject: id => dbRequest("readwrite", s => s.delete(id)),
    /* 媒体持久化：把视频/音频 Blob 存入 IndexedDB，按 id 读写删 */
    putMedia: (id, blob, name, type) => dbRequest("readwrite", s => s.put({ id: String(id), blob, name: String(name || ""), type: String(type || "") }), DB_MEDIA_STORE),
    getMedia: id => dbRequest("readonly", s => s.get(String(id)), DB_MEDIA_STORE),
    deleteMedia: id => dbRequest("readwrite", s => s.delete(String(id)), DB_MEDIA_STORE),
    settings: {
      read() { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}"); } catch (_) { return {}; } },
      write(value) { localStorage.setItem(SETTINGS_KEY, JSON.stringify(value)); }
    }
  };

  return {
    VERSION, OLD_KEY, SETTINGS_KEY, BACKUP_KEY, TYPES, STATUSES,
    clone, normalizeRisk, migrateCue, migrateProject, migrateStore, readLegacyStorage,
    parseTimecode, formatTimecode, renumber, setTimes, splitCue, mergeCues, offsetCues,
    searchCues, replaceAll, parseCSV, exportSubtitle, checkProject,
    translationBudget, needsTranslationCondense, hardAnchors, anchorsPreserved,
    History, storage
  };
});
