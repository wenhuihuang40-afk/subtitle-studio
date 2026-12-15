/* ============================================================
 * SubEngine —— 字幕本地化引擎（纯函数库）
 * 解析: SRV(XML timedtext) / SAMI(SYNC) / SRT / VTT
 * 规范: Netflix / BBC / 自定义（JSON 配置）
 * 断句: 词级断点 + 禁断词表 + 平衡打分
 * 风险: 行宽 / CPS / 时长 / 间隔 / 断句位置 / 置信度 / 术语 / 缩译
 * 导出: SRV / SAMI / SRT / VTT
 * ============================================================ */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) module.exports = factory();
  else root.SubEngine = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /* ---------------- 平台规范配置 ---------------- */
  const SPECS = {
    netflix: {
      key: "netflix", name: "Netflix（成人向）",
      maxCharsPerLine: 42, maxLines: 2, maxCps: 17,
      minDuration: 0.833, minGapSec: 0.08,
      neverBreakAfter: NEVER_BREAK_AFTER(),
      desc: "每行≤42字符，2行，≤17 CPS，最短0.833秒"
    },
    netflixChild: {
      key: "netflixChild", name: "Netflix（儿童向）",
      maxCharsPerLine: 42, maxLines: 2, maxCps: 13,
      minDuration: 0.833, minGapSec: 0.08,
      neverBreakAfter: NEVER_BREAK_AFTER(),
      desc: "每行≤42字符，2行，≤13 CPS，最短0.833秒"
    },
    bbc: {
      key: "bbc", name: "BBC",
      maxCharsPerLine: 38, maxLines: 2, maxCps: 16,
      minDuration: 1.0, minGapSec: 0.1,
      neverBreakAfter: NEVER_BREAK_AFTER(),
      desc: "每行≤38字符，2行，≤16 CPS，最短1秒"
    },
    custom: {
      key: "custom", name: "自定义",
      maxCharsPerLine: 42, maxLines: 2, maxCps: 17,
      minDuration: 0.833, minGapSec: 0.08,
      neverBreakAfter: NEVER_BREAK_AFTER(),
      desc: "可在面板中调整参数"
    }
  };

  function NEVER_BREAK_AFTER() {
    return new Set(("a an the of in on at to for with by from into onto over under about after before " +
      "between through during without within along across behind beyond up down out off near since " +
      "until against among around upon per and but or nor so yet if because although though while " +
      "when where that which who whom whose as my your his her its our their this these those " +
      "some any every each all both few many much more most other another such is are was were " +
      "be been being have has had do does did will would can could should may might must").split(" "));
  }

  /* 深拷贝规范配置：JSON 克隆会把 Set 变成空对象（.has 丢失），这里手动重建禁断词表 */
  function cloneSpec(spec) {
    const base = spec || SPECS.netflix;
    const s = Object.assign({}, base);
    s.neverBreakAfter = new Set(normalizeBreakWords(base.neverBreakAfter));
    return s;
  }

  function normalizeBreakWords(raw) {
    if (!raw) return [];
    if (raw instanceof Set) return Array.from(raw);
    if (Array.isArray(raw)) return raw.filter(w => typeof w === "string");
    if (typeof raw === "object") {
      const keys = Object.keys(raw);
      // 被 JSON 洗过的 Set 会变成 {}，此时退回默认词表
      return keys.length ? keys : Array.from(SPECS.netflix.neverBreakAfter);
    }
    return [];
  }

  const UNITS = new Set(("percent km m cm mm kg g lb lbs kmh mph hour hours hr minute minutes min min(s) " +
      "second seconds sec day days week weeks month months year years dollars dollar yuan pounds miles " +
      "feet meters liters degrees celsius fahrenheit oc am pm o'clock").split(" "));

  /* ---------------- 时间工具 ---------------- */
  function parseTime(s) {
    if (typeof s === "number") return Math.round(s);
    s = String(s).trim();
    let m = s.match(/^(\d+):(\d+):(\d+)[,.](\d+)$/);          // 00:00:01,000
    if (m) return (+m[1]) * 3600000 + (+m[2]) * 60000 + (+m[3]) * 1000 + +m[4].padEnd(3, "0").slice(0, 3);
    m = s.match(/^(?:(\d+):)?(\d+):(\d+)[,.](\d+)$/);          // 00:01,000 / 0:00:01.000
    if (m) {
      const h = m[1] ? +m[1] : 0;
      return h * 3600000 + (+m[2]) * 60000 + (+m[3]) * 1000 + +m[4].padEnd(3, "0").slice(0, 3);
    }
    m = s.match(/^(\d+)[,.](\d+)$/);                            // 1.5 / 1,5
    if (m) return Math.round(parseFloat(m[1] + "." + m[2]) * 1000);
    return Math.round(parseFloat(s) * 1000) || 0;
  }

  function fmtSRT(ms) {
    const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60,
      s = Math.floor(ms / 1000) % 60, x = ms % 1000;
    const p = (n, w) => String(n).padStart(w, "0");
    return p(h, 2) + ":" + p(m, 2) + ":" + p(s, 2) + "," + p(x, 3);
  }
  function fmtVTT(ms) { return fmtSRT(ms).replace(",", "."); }

  function xmlEsc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  /* ---------------- 解析 ---------------- */
  function stripTags(s) {
    return String(s).replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
      .replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/\r/g, "").trim();
  }

  function detectFormat(text) {
    const t = text.slice(0, 4000);
    if (/WEBVTT/i.test(t)) return "vtt";
    if (/<transcript[\s>]|<timedtext[\s>]/i.test(t)) return "srv";
    if (/<sync[\s>]/i.test(t)) return "sami";
    if (/-->/.test(text)) return "srt";
    return null;
  }

  function parseSubtitle(text) {
    const fmt = detectFormat(text);
    if (!fmt) throw new Error("无法识别字幕格式：支持 SRV(XML)、SAMI(SYNC)、SRT、VTT");
    const cues = fmt === "vtt" ? parseVTT(text) : fmt === "srv" ? parseSRV(text) :
      fmt === "sami" ? parseSAMI(text) : parseSRT(text);
    cues.forEach((c, i) => {
      c.id = c.id || i + 1;
      c.duration = Math.max(0, (c.end - c.start) / 1000);
      c.src = c.src || "";
      c.en = c.en || "";
      c.risks = c.risks || [];
    });
    return { format: fmt, cues };
  }

  function mkCue(start, end, src) {
    return { id: 0, start, end, src: stripTags(src) };
  }

  function parseSRT(text) {
    const cues = [];
    const blocks = text.replace(/\r/g, "").replace(/^\uFEFF/, "").split(/\n\s*\n/);
    for (const b of blocks) {
      const lines = b.split("\n").filter(l => l.trim() !== "");
      if (!lines.length) continue;
      let li = 0;
      if (/^\d+$/.test(lines[0].trim())) li = 1;
      const tm = lines.slice(li).join("\n").match(/([\d:.,]+\s*-->\s*[\d:.,]+)/);
      if (!tm) continue;
      const [a, z] = tm[1].split("-->").map(x => parseTime(x.trim()));
      cues.push(mkCue(a, z, lines.slice(li + 1).join("\n")));
    }
    return cues;
  }

  function parseVTT(text) {
    const body = text.replace(/^WEBVTT[^\n]*\n/, "").replace(/\r/g, "");
    return parseSRT(body);
  }

  function parseSRV(text) {
    const cues = [];
    const re = /<(text|p)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let m;
    while ((m = re.exec(text))) {
      const attrs = m[2];
      const get = k => {
        const r = attrs.match(new RegExp(k + "\\s*=\\s*[\"']([^\"']*)[\"']", "i"));
        return r ? r[1] : null;
      };
      let start = get("start") != null ? Math.round(parseFloat(get("start")) * 1000)
        : (get("t") != null ? +get("t") : null);
      let dur = get("dur") != null ? Math.round(parseFloat(get("dur")) * 1000)
        : (get("d") != null ? +get("d") : null);
      if (start == null) continue;
      if (dur == null) {
        // 尝试用下一个元素起点推时长（start 为秒，t 为毫秒）
        const rest = text.slice(re.lastIndex);
        const nm = rest.match(/<(?:text|p)\b[^>]*\b(?:start|t)\s*=\s*["']([\d.]+)["']/i);
        dur = nm ? Math.round(parseFloat(nm[1]) * (nm[0].indexOf("start") >= 0 ? 1000 : 1)) - start : 2000;
      }
      cues.push(mkCue(Math.round(start), Math.round(start + dur), m[3]));
    }
    return cues;
  }

  function parseSAMI(text) {
    const cues = [];
    const re = /<sync\s+start\s*=\s*["']?(\d+)["']?\s*>([\s\S]*?)(?=<sync\s|$)/gi;
    let m, pend = null;
    while ((m = re.exec(text))) {
      const start = +m[1];
      const content = m[2];
      const txt = stripTags(content).replace(/&(?:nbsp|#160);/g, " ").trim();
      if (pend) { pend.end = start; if (pend.src) cues.push(pend); }
      pend = mkCue(start, start + 2000, txt);
    }
    if (pend && pend.src) { pend.end = pend.start + 2000; cues.push(pend); }
    return cues;
  }

  /* ---------------- 智能断句（自动换行） ---------------- */
  function isForbiddenBreak(word, spec) {
    if (!word) return false;
    const w = word.toLowerCase().replace(/[^a-z']/g, "");
    const raw = spec && spec.neverBreakAfter;
    if (!raw) return false;
    if (typeof raw.has === "function") return raw.has(w);   // Set / Map
    if (Array.isArray(raw)) return raw.indexOf(w) >= 0;     // 数组（自定义规范存档）
    if (typeof raw === "object") return Object.prototype.hasOwnProperty.call(raw, w);
    return false;
  }
  function isNumberUnitSplit(prev, next) {
    if (!prev || !next) return false;
    const n = next.toLowerCase().replace(/[^a-z]/g, "");
    if (/^\d+([.,]\d+)?[%°]?$/.test(prev) && UNITS.has(n)) return true; // 数字+单位 之间不许断行
    return false;
  }

  // 返回 {lines:[...], forced:boolean, reason:string|null}
  function wrapText(text, spec) {
    const words = String(text).trim().split(/\s+/).filter(Boolean);
    if (!words.length) return { lines: [], forced: false, reason: null };
    const maxC = spec.maxCharsPerLine, maxL = spec.maxLines;
    const total = words.join(" ").length;
    if (total <= maxC) return { lines: [words.join(" ")], forced: false, reason: null };

    // 需要断句：枚举断点组合（行数 ≤ maxLines，最多尝试 3 行）
    const widths = w => w.length;
    const minLines = Math.ceil(total / maxC);
    const tryLines = Math.max(minLines, 2);
    let best = null;
    const combos = [];
    function rec(startIdx, linesAcc, depth) {
      if (depth === tryLines - 1) {
        const rest = words.slice(startIdx);
        if (!rest.length) return;
        combos.push(linesAcc.concat([rest]));
        return;
      }
      for (let i = startIdx + 1; i < words.length; i++) {
        rec(i, linesAcc.concat([words.slice(startIdx, i)]), depth + 1);
      }
    }
    rec(0, [], 0);

    for (const lines of combos) {
      const strs = lines.map(l => l.join(" "));
      if (strs.some(s => s.length > maxC)) continue;
      // 禁断检查
      let bad = null;
      for (let i = 0; i < lines.length - 1; i++) {
        const last = lines[i][lines[i].length - 1], next = lines[i + 1][0];
        if (isNumberUnitSplit(last, next)) { bad = "拆开了数字与单位「" + last + " " + next + "」"; break; }
        if (isForbiddenBreak(last, spec)) { bad = "断行落在禁断词「" + last + "」之后"; break; }
      }
      const maxW = Math.max(...strs.map(s => s.length));
      const diff = Math.abs(strs[0].length - strs[strs.length - 1].length);
      const score = (bad ? 1000 : 0) + maxW * 10 + diff;
      if (!best || score < best.score) best = { lines: strs, forced: !!bad, reason: bad, score };
    }
    if (best) return { lines: best.lines, forced: best.forced, reason: best.reason };

    // 无合法断法 → 硬断（超宽），最后手段
    const out = [];
    let cur = "";
    for (const w of words) {
      if (!cur) cur = w;
      else if (cur.length + 1 + w.length <= maxC) cur += " " + w;
      else { out.push(cur); cur = w; }
    }
    if (cur) out.push(cur);
    return { lines: out, forced: true, reason: "无法在行宽内优雅断句，已硬断（建议缩译或人工调整）" };
  }

  /* ---------------- 规范检查 / 风险 ---------------- */
  // cue: {id,start,end,duration,src,en,lines?,condensed?,confidence?}
  function checkCue(cue, spec, glossary, prevCue) {
    const risks = [];
    const add = (code, severity, msg) => risks.push({ code, severity, msg });

    const en = (cue.en || "").trim();
    if (!en) { add("untranslated", "red", "尚未翻译"); return risks; }

    const lines = cue.lines && cue.lines.length ? cue.lines : wrapText(en, spec).lines;
    for (const l of lines) {
      if (l.length > spec.maxCharsPerLine)
        add("overwidth", "red", "行宽 " + l.length + " 超限（限 " + spec.maxCharsPerLine + "）：「" + l.slice(0, 30) + "…」");
    }
    if (lines.length > spec.maxLines)
      add("lines", "red", "行数 " + lines.length + " 超限（限 " + spec.maxLines + " 行）");

    const cps = en.replace(/\s/g, "").length / Math.max(cue.duration, 0.001);
    if (cps > spec.maxCps * 1.05)
      add("cps", "red", "阅读速度 CPS=" + cps.toFixed(1) + " 超标（限 " + spec.maxCps + "）");
    else if (cps > spec.maxCps)
      add("cps", "yellow", "阅读速度 CPS=" + cps.toFixed(1) + " 略超（限 " + spec.maxCps + "）");

    if (cue.duration < spec.minDuration)
      add("duration", "yellow", "时长 " + cue.duration.toFixed(2) + "s 低于最短 " + spec.minDuration + "s");

    if (prevCue && (cue.start - prevCue.end) / 1000 < spec.minGapSec && cue.start >= prevCue.end)
      add("gap", "yellow", "与上一条间隔 " + ((cue.start - prevCue.end) / 1000).toFixed(2) + "s 小于 " + spec.minGapSec + "s");

    // 断句位置风险（仅在使用自动断行时评估）
    if (!cue.lines || !cue.lines.length) {
      const w = wrapText(en, spec);
      if (w.forced && w.reason) add("break", "yellow", w.reason);
    }
    if (cue.condensed) add("condensed", "yellow", "译文经过自动缩译，请复检语义是否完整");
    if (cue.confidence != null && cue.confidence < 0.7)
      add("conf", "yellow", "翻译置信度较低（" + Math.round(cue.confidence * 100) + "%）");

    // 术语校验
    if (glossary && glossary.length) {
      for (const g of glossary) {
        if (!g.zh || !g.en) continue;
        if (cue.src && cue.src.includes(g.zh) && !en.toLowerCase().includes(String(g.en).toLowerCase()))
          add("term", "yellow", "术语未命中：原文含「" + g.zh + "」但译文缺少「" + g.en + "」");
      }
    }
    return risks;
  }

  function checkAll(cues, spec, glossary) {
    let prev = null;
    for (const c of cues) {
      try { c.risks = checkCue(c, spec, glossary, prev); }
      catch (e) { c.risks = [{ code: "check", severity: "yellow", msg: "校验异常：" + e.message }]; }
      prev = c;
    }
    return cues;
  }

  /* ---------------- 缩译预算 ---------------- */
  // 可容纳的非空格字符数（按规范上限估）
  function charBudget(duration, spec) {
    return Math.floor(spec.maxCps * duration);
  }
  function needsCondense(cue, spec) {
    const en = (cue.en || "").replace(/\s/g, "");
    return en.length > charBudget(cue.duration, spec);
  }

  /* ---------------- 导出 ---------------- */
  function joinLines(cue) {
    return cue.lines && cue.lines.length ? cue.lines.join("\n") : (cue.en || "");
  }
  function toSRT(cues) {
    return cues.map((c, i) => (i + 1) + "\n" + fmtSRT(c.start) + " --> " + fmtSRT(c.end) + "\n" + joinLines(c)).join("\n\n") + "\n";
  }
  function toVTT(cues) {
    return "WEBVTT\n\n" + cues.map(c => fmtVTT(c.start) + " --> " + fmtVTT(c.end) + "\n" + joinLines(c)).join("\n\n") + "\n";
  }
  function toSRV(cues) {
    return '<?xml version="1.0" encoding="utf-8"?>\n<transcript>\n' +
      cues.map(c => '  <text start="' + (c.start / 1000).toFixed(3) + '" dur="' + (c.duration.toFixed(3)) + '">' +
        xmlEsc(joinLines(c)) + "</text>").join("\n") + "\n</transcript>\n";
  }
  function toSAMI(cues) {
    return "<SAMI>\n<HEAD><TITLE>Subtitle</TITLE></HEAD>\n<BODY>\n" +
      cues.map(c => '<SYNC Start=' + c.start + '><P>' + xmlEsc(joinLines(c))) .join("\n") +
      "\n<SYNC Start=" + cues[cues.length - 1].end + "><P>&nbsp;\n</BODY>\n</SAMI>\n";
  }
  function exportSubtitle(cues, format) {
    const f = (format || "srt").toLowerCase();
    if (f === "srv") return toSRV(cues);
    if (f === "sami" || f === "smi") return toSAMI(cues);
    if (f === "vtt") return toVTT(cues);
    return toSRT(cues);
  }

  /* ---------------- 质检报告 ---------------- */
  function buildReport(cues) {
    const total = cues.length;
    const riskCues = cues.filter(c => c.risks && c.risks.length);
    const red = cues.filter(c => c.risks && c.risks.some(r => r.severity === "red")).length;
    const yellow = riskCues.length - red;
    const condensed = cues.filter(c => c.condensed).length;
    const translated = cues.filter(c => (c.en || "").trim()).length;
    const cpsList = cues.filter(c => (c.en || "").trim()).map(c => (c.en.replace(/\s/g, "").length) / Math.max(c.duration, 0.001));
    const avgCps = cpsList.length ? cpsList.reduce((a, b) => a + b, 0) / cpsList.length : 0;
    return { total, translated, riskCues: riskCues.length, red, yellow, condensed, avgCps: +avgCps.toFixed(1) };
  }

  /* ---------------- 示例字幕 ---------------- */
  const DEMO_SRV = '<?xml version="1.0" encoding="utf-8"?>\n<transcript>\n' +
    '  <text start="0.5" dur="2.2">大家好，欢迎收看本期节目。</text>\n' +
    '  <text start="3.0" dur="3.5">今天我们要讨论的是人工智能对影视行业的深远影响。</text>\n' +
    '  <text start="7.0" dur="1.2">这个话题非常重要。</text>\n' +
    '  <text start="8.6" dur="4.0">首先，AI 已经能够自动生成字幕，并按照平台规范进行断句处理。</text>\n' +
    '  <text start="13.0" dur="2.0">其次，它显著降低了翻译成本。</text>\n' +
    '  <text start="15.4" dur="4.8">不过，机器翻译仍然需要人工复检，尤其是在处理专业术语和上下文差异的时候。</text>\n' +
    '  <text start="20.6" dur="2.5">我们的术语表可以帮助保持翻译的一致性。</text>\n' +
    '  <text start="23.5" dur="1.5">感谢收看！</text>\n' +
    "</transcript>\n";

  return {
    SPECS, parseSubtitle, detectFormat, parseTime,
    wrapText, checkCue, checkAll, charBudget, needsCondense,
    cloneSpec, normalizeBreakWords,
    exportSubtitle, buildReport, DEMO_SRV,
    utils: { fmtSRT, fmtVTT, xmlEsc, stripTags, parseTime }
  };
});
