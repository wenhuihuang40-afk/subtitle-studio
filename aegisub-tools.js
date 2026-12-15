/* ==========================================================================
   Aegisub 风格工作台增强脚本
   1) 视频尺寸自适应 + 字幕叠加定位
   2) 从视频/音频提取音频、绘制波形与频谱、点击定位、导出 WAV
   3) 侧边 API 设置抽屉（调用接口所需的全部字段）
   4) 菜单代理与按钮状态同步
   不修改任何原有业务数据逻辑，只做 UI 与 Web Audio 增强。
   ========================================================================== */
(function () {
  'use strict';
  const $ = (s, root) => (root || document).querySelector(s);
  const $$ = (s, root) => Array.from((root || document).querySelectorAll(s));
  const C = window.SubtitleWorkbenchCore;
  const media = $('#media');
  const stage = $('#mediaStage');
  if (!media || !stage) return;

  /* ---------------------------------------------------------------- 工具 */
  function toast(text) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('show'), 2800);
  }
  function themeColor(name, fallback) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
  }
  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    return (h ? String(h).padStart(2, '0') + ':' : '') + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }
  function readSettings() {
    try { return C.storage.settings.read() || {}; } catch (_) { return {}; }
  }
  function writeSettings(s) {
    try { C.storage.settings.write(s); return true; } catch (_) { return false; }
  }

  /* ---------------- 统一 LLM 调用：浏览器直连优先，失败回退本地代理 -------------- */
  const proxyFetch = window.fetch.bind(window);
  function buildRequest(payload, decorate) {
    const body = Object.assign({}, payload);
    if (typeof decorate === 'function') body.messages = decorate(body.messages);
    const url = String(body.url || '').trim();
    const apiKey = String(body.apiKey || '').trim();
    const upstream = {
      model: body.model,
      messages: body.messages,
      temperature: body.temperature != null ? body.temperature : 0.2
    };
    if (body.max_tokens) upstream.max_tokens = body.max_tokens;
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
    if (body.organization) headers['OpenAI-Organization'] = body.organization;
    if (body.headers && typeof body.headers === 'object') Object.assign(headers, body.headers);
    return { url, apiKey, upstream, headers, timeout: body.timeout };
  }
  window.studioCallLLM = async function (payload, decorate) {
    const req = buildRequest(payload, decorate);
    if (!req.url) throw new Error('请先填写 API 接口地址');
    // 1) 直连：用页面所在源直接请求服务商，多数国内服务商允许跨域；不依赖本地代理。
    if (/^https:\/\//i.test(req.url)) {
      try {
        let signal;
        let timer;
        if (typeof AbortController !== 'undefined') {
          const ctrl = new AbortController();
          signal = ctrl.signal;
          const sec = Math.max(5, Math.min(600, Number(req.timeout) || 120));
          timer = setTimeout(function () { ctrl.abort(); }, sec * 1000);
        }
        try {
          return await proxyFetch(req.url, {
            method: 'POST', headers: req.headers, body: JSON.stringify(req.upstream), signal: signal
          });
        } finally { if (timer) clearTimeout(timer); }
      } catch (_) { /* 直连失败（多为 CORS/网络），回退本地代理 */ }
    }
    // 2) 兜底：转发到本地代理，由 server.py 再请求上游。
    return proxyFetch('/api/llm', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: req.url, apiKey: req.apiKey, model: req.upstream.model,
        messages: req.upstream.messages, temperature: req.upstream.temperature,
        max_tokens: req.upstream.max_tokens, timeout: req.timeout,
        organization: payload.organization, headers: payload.headers
      })
    });
  };
  function download(name, blob) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  /* ------------------------------------------------- 视频自适应 / 叠加层 */
  // 计算「等比铺满容器、绝不裁切」的显示矩形，并让 video 元素与字幕叠加层
  // 都严格对齐该矩形。窗口缩放、拖动分隔条、折叠面板、展开控制条、放大预览
  // 迁移元素后都会实时重算，避免画面被裁切、字幕被底部控制条遮挡。
  function fitOverlay() {
    const host = media.parentElement || stage;
    const isAudio = host.classList.contains('audio');
    if (!media.videoWidth || !media.videoHeight || isAudio) {
      // 纯音频 / 尚未加载：清掉内联尺寸，交回 CSS
      ['width', 'height', 'max-width', 'max-height'].forEach(k => media.style.removeProperty(k));
      return;
    }
    const sw = host.clientWidth, sh = host.clientHeight;
    if (!sw || !sh) return;
    const scale = Math.min(sw / media.videoWidth, sh / media.videoHeight);
    const w = Math.max(1, Math.floor(media.videoWidth * scale));
    const h = Math.max(1, Math.floor(media.videoHeight * scale));
    const left = Math.round((sw - w) / 2), top = Math.round((sh - h) / 2);
    // video 元素本身即画面区域：显式等比尺寸 + 容器居中，不再依赖 object-fit 产生黑边
    media.style.width = w + 'px';
    media.style.height = h + 'px';
    media.style.maxWidth = 'none';
    media.style.maxHeight = 'none';
    // 变量挂到当前父容器（字幕层可继承），同时直接写到字幕层，
    // 避免放大预览把字幕层移走后读不到变量而错位
    [host, $('#subtitleOverlay')].filter(Boolean).forEach(el => {
      el.style.setProperty('--fit-left', left + 'px');
      el.style.setProperty('--fit-top', top + 'px');
      el.style.setProperty('--fit-width', w + 'px');
      el.style.setProperty('--fit-height', h + 'px');
    });
  }
  function scheduleFit() { requestAnimationFrame(fitOverlay); }
  media.addEventListener('loadedmetadata', () => { scheduleFit(); drawRuler(); });
  media.addEventListener('loadeddata', scheduleFit);
  media.addEventListener('resize', scheduleFit);
  window.addEventListener('resize', () => { scheduleFit(); resizeCanvas(); });
  $('#fitVideoBtn').addEventListener('click', () => { fitOverlay(); toast('视频已按窗口自动适应'); });
  // 容器尺寸变化（分隔条拖动、面板折叠、媒体设置展开、窗口缩放）实时重算
  if (window.ResizeObserver) {
    const fitObserver = new ResizeObserver(scheduleFit);
    fitObserver.observe(stage);
    const largeHost = $('#largeMediaHost');
    if (largeHost) fitObserver.observe(largeHost);
  }
  // 放大预览会把 video 与字幕层移入/移出对话框，迁移完成后重算
  ['#expandMedia', '#closeMediaDialog'].forEach(sel => {
    const el = $(sel);
    if (el) el.addEventListener('click', () => setTimeout(scheduleFit, 0));
  });
  const mediaDialogEl = $('#mediaDialog');
  if (mediaDialogEl) {
    mediaDialogEl.addEventListener('close', scheduleFit);
    mediaDialogEl.addEventListener('cancel', () => setTimeout(scheduleFit, 0));
  }

  /* ---------------------------------------------------------- 音频状态 */
  let audioCtx = null;
  let audioBuffer = null;          // 解码后的完整音频
  let peaks = null;                // {min:Float32Array,max:Float32Array,cols}
  let mediaSource = null;          // MediaElementAudioSourceNode（只能创建一次）
  let analyser = null;             // 实时分析节点
  let liveData = null;
  let freqData = null;
  let currentFile = null;
  let mediaUserActivated = false;  // 用户是否已主动播放媒体；静默恢复时为 false，禁止接管音频拖垮播放
  let waveMode = 'wave';           // wave | spectrum
  let zoom = 1;
  let viewStart = 0;
  let lastFrame = 0;
  const PEAK_COLS = 3000;

  function ensureCtx() {
    if (audioCtx) return audioCtx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { toast('当前浏览器不支持 Web Audio，无法显示波形'); return null; }
    audioCtx = new AC();
    return audioCtx;
  }
  function ensureAnalyser() {
    if (!ensureCtx()) return false;
    if (!analyser) {
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.75;
      liveData = new Uint8Array(analyser.fftSize);
      freqData = new Uint8Array(analyser.frequencyBinCount);
    }
    if (!mediaSource) {
      // 关键：绝不因静默恢复/波形预览就接管主视频的音频。
      // createMediaElementSource 会劫持 <video> 的音频输出且不可逆，
      // 无用户手势时 AudioContext 处于 suspended，会把视频播放拖死。
      // 只有用户主动播放过媒体后才允许接管，用于实时波形。
      if (!mediaUserActivated) return false;
      try {
        mediaSource = audioCtx.createMediaElementSource(media);
        mediaSource.connect(analyser);
        analyser.connect(audioCtx.destination);
      } catch (_) { return false; }
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();
    return true;
  }
  function computePeaks(buffer) {
    const cols = PEAK_COLS;
    const min = new Float32Array(cols), max = new Float32Array(cols);
    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
    const len = buffer.length;
    const innerStep = Math.max(1, Math.floor(len / (cols * 24)));
    for (let c = 0; c < cols; c++) {
      const a = Math.floor(c * len / cols);
      const b = Math.min(len, Math.floor((c + 1) * len / cols));
      let mn = 1, mx = -1;
      for (let i = a; i < b; i += innerStep) {
        let v = ch1 ? (ch0[i] + ch1[i]) / 2 : ch0[i];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      min[c] = mn; max[c] = mx;
    }
    return { min: min, max: max, cols: cols };
  }

  /* ------------------------------------------------------------ 波形绘制 */
  const canvas = $('#waveCanvas');
  const ctx = canvas.getContext('2d');
  const wrap = $('.wave-canvas-wrap');
  function resizeCanvas() {
    const r = wrap.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(r.width * dpr));
    canvas.height = Math.max(1, Math.round(r.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  function totalDuration() {
    if (audioBuffer) return audioBuffer.duration || 0;
    return isFinite(media.duration) ? media.duration : 0;
  }
  function clampView() {
    const total = totalDuration();
    const span = total / zoom;
    viewStart = Math.max(0, Math.min(Math.max(0, total - span), viewStart));
    return span;
  }
  function drawGrid(w, h) {
    ctx.fillStyle = themeColor('--wave-bg', '#111a26');
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = themeColor('--wave-grid', 'rgba(255,255,255,.06)');
    ctx.lineWidth = 1;
    for (let i = 1; i < 8; i++) {
      const x = Math.round(w * i / 8) + .5;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    ctx.beginPath(); ctx.moveTo(0, Math.round(h / 2) + .5); ctx.lineTo(w, Math.round(h / 2) + .5); ctx.stroke();
  }
  function drawWaveform(w, h) {
    drawGrid(w, h);
    const total = totalDuration();
    if (!total) return;
    const span = clampView();
    if (peaks && audioBuffer) {
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, themeColor('--wave-ink-2', '#3aa6e8'));
      grad.addColorStop(.5, themeColor('--wave-ink', '#8fe6c6'));
      grad.addColorStop(1, themeColor('--wave-ink-2', '#3aa6e8'));
      ctx.fillStyle = grad;
      const mid = h / 2, amp = h / 2 - 3;
      for (let x = 0; x < w; x++) {
        const t = viewStart + x / w * span;
        const idx = Math.max(0, Math.min(peaks.cols - 1, Math.floor(t / total * peaks.cols)));
        const lo = mid - peaks.max[idx] * amp;
        const hi = mid - peaks.min[idx] * amp;
        ctx.fillRect(x, lo, 1, Math.max(1, hi - lo));
      }
    } else if (ensureAnalyser()) {
      analyser.getByteTimeDomainData(liveData);
      ctx.strokeStyle = themeColor('--wave-ink', '#7fd9b8');
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      const step = Math.max(1, Math.floor(liveData.length / Math.max(1, w)));
      for (let x = 0; x < w; x++) {
        const v = (liveData[Math.min(liveData.length - 1, x * step)] - 128) / 128;
        const y = h / 2 - v * (h / 2 - 4);
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }
  /* 简易基 2 FFT，用于静态频谱 */
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = -2 * Math.PI / len;
      const wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const ur = re[i + k], ui = im[i + k];
          const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
          const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
          re[i + k] = ur + vr; im[i + k] = ui + vi;
          re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
          const ncr = cr * wr - ci * wi;
          ci = cr * wi + ci * wr; cr = ncr;
        }
      }
    }
  }
  function drawSpectrum(w, h) {
    drawGrid(w, h);
    const bars = Math.max(24, Math.min(96, Math.floor(w / 8)));
    const values = new Float32Array(bars);
    if (audioBuffer && media.currentTime >= 0) {
      const N = 1024;
      const re = new Float64Array(N), im = new Float64Array(N);
      const ch = audioBuffer.getChannelData(0);
      const center = Math.floor(media.currentTime * audioBuffer.sampleRate);
      for (let i = 0; i < N; i++) {
        const idx = center - N / 2 + i;
        const v = (idx >= 0 && idx < ch.length) ? ch[idx] : 0;
        re[i] = v * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1))); // Hann
        im[i] = 0;
      }
      fft(re, im);
      const binHz = audioBuffer.sampleRate / N;
      for (let b = 0; b < bars; b++) {
        const f0 = 60 * Math.pow(9000 / 60, b / bars);
        const f1 = 60 * Math.pow(9000 / 60, (b + 1) / bars);
        const i0 = Math.max(1, Math.floor(f0 / binHz));
        const i1 = Math.max(i0 + 1, Math.min(N / 2, Math.ceil(f1 / binHz)));
        let sum = 0;
        for (let i = i0; i < i1; i++) sum += Math.hypot(re[i], im[i]);
        values[b] = Math.min(1, Math.log10(1 + sum / (i1 - i0)) / 3.2);
      }
    } else if (ensureAnalyser()) {
      analyser.getByteFrequencyData(freqData);
      for (let b = 0; b < bars; b++) {
        const i = Math.floor(Math.pow(b / bars, 1.7) * (freqData.length - 1));
        values[b] = freqData[i] / 255;
      }
    }
    const bw = w / bars;
    for (let b = 0; b < bars; b++) {
      const bh = Math.max(1, values[b] * (h - 6));
      const g = ctx.createLinearGradient(0, h, 0, h - bh);
      g.addColorStop(0, themeColor('--wave-ink-3', '#2c6cb5'));
      g.addColorStop(.6, themeColor('--wave-ink-2', '#3aa6e8'));
      g.addColorStop(1, themeColor('--wave-ink', '#8fe6c6'));
      ctx.fillStyle = g;
      ctx.fillRect(b * bw + .5, h - bh, Math.max(1, bw - 1), bh);
    }
  }
  function updatePlayhead(w) {
    const total = totalDuration();
    if (!total) return;
    const span = clampView();
    const p = (media.currentTime - viewStart) / span;
    $('#wavePlayhead').style.left = (Math.max(0, Math.min(1, p)) * w) + 'px';
  }
  function frame(ts) {
    requestAnimationFrame(frame);
    if (ts - lastFrame < 32 || document.hidden) return;
    lastFrame = ts;
    const w = wrap.clientWidth, h = wrap.clientHeight;
    if (!w || !h) return;
    /* 容器尺寸可能已变（空状态→打开项目、面板折叠/拖动分隔条）而没有触发 window resize，
       导致 canvas 位图仍停在初始化时的 1x1，绘制内容全被裁掉 → 显示"已生成波形"却空白。
       每帧对齐位图尺寸，保证任意时机提取音频都能立即画出波形。 */
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) resizeCanvas();
    if (waveMode === 'spectrum') drawSpectrum(w, h); else drawWaveform(w, h);
    updatePlayhead(w);
  }
  requestAnimationFrame(frame);

  /* ------------------------------------------------------------ 时间标尺 */
  function drawRuler() {
    const ruler = $('#waveRuler');
    if (!ruler) return;
    ruler.replaceChildren();
    const total = totalDuration();
    if (!total) return;
    const span = clampView();
    const candidates = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
    let step = candidates[candidates.length - 1];
    for (const c of candidates) if (span / c <= 9) { step = c; break; }
    const first = Math.ceil(viewStart / step) * step;
    for (let t = first; t <= viewStart + span + 1e-6; t += step) {
      const s = document.createElement('span');
      s.textContent = fmtTime(t);
      s.style.left = ((t - viewStart) / span * 100) + '%';
      ruler.append(s);
    }
  }

  /* ------------------------------------------------- 悬浮时间提示（波形） */
  function waveHoverTip(){
    let tip=document.getElementById("waveHoverTip");
    if(!tip){tip=document.createElement("div");tip.className="time-hover-tip";tip.id="waveHoverTip";document.body.appendChild(tip)}
    return tip;
  }
  const waveLine=document.createElement("div");waveLine.className="wave-hover-line";waveLine.id="waveHoverLine";waveLine.style.display="none";wrap.appendChild(waveLine);
  wrap.addEventListener('pointermove',e=>{
    const total=totalDuration();const tip=waveHoverTip();
    if(!total){tip.style.display="none";waveLine.style.display="none";return;}
    const r=wrap.getBoundingClientRect();if(!r.width)return;
    const span=clampView();
    const x=Math.max(0,Math.min(r.width,e.clientX-r.left));
    const sec=viewStart+x/r.width*span;
    tip.textContent=C.formatTimecode(sec*1000,false);
    tip.style.display="block";
    let lx=e.clientX+12,ty=e.clientY-30;
    if(lx+tip.offsetWidth>window.innerWidth-8)lx=e.clientX-tip.offsetWidth-12;
    if(ty<4)ty=e.clientY+14;
    tip.style.left=lx+"px";tip.style.top=ty+"px";
    waveLine.style.left=x+"px";waveLine.style.display="block";
  });
  wrap.addEventListener('pointerleave',()=>{
    const tip=document.getElementById("waveHoverTip");if(tip)tip.style.display="none";
    waveLine.style.display="none";
  });

  /* --------------------------------------------------------- 画布交互定位 */
  let dragging = false;
  function seekFromEvent(e) {
    const r = wrap.getBoundingClientRect();
    if (!r.width || !totalDuration()) return;
    const span = clampView();
    const x = Math.max(0, Math.min(r.width, e.clientX - r.left));
    media.currentTime = Math.max(0, Math.min(totalDuration(), viewStart + x / r.width * span));
  }
  wrap.addEventListener('pointerdown', e => {
    dragging = true;
    wrap.setPointerCapture(e.pointerId);
    seekFromEvent(e);
  });
  wrap.addEventListener('pointermove', e => { if (dragging) seekFromEvent(e); });
  wrap.addEventListener('pointerup', e => {
    dragging = false;
    if (wrap.hasPointerCapture(e.pointerId)) wrap.releasePointerCapture(e.pointerId);
  });
  media.addEventListener('timeupdate', () => {
    const total = totalDuration();
    if (!total) return;
    const span = clampView();
    if (media.currentTime > viewStart + span * .92) {
      viewStart = Math.max(0, media.currentTime - span * .35);
      drawRuler();
    } else if (media.currentTime < viewStart) {
      viewStart = Math.max(0, media.currentTime - span * .1);
      drawRuler();
    }
  });

  /* --------------------------------------------------- 提取音频 / 导出WAV */
  function setWaveStatus(text) {
    const el = $('#waveStatus');
    if (el) el.textContent = text;
  }
  function clearAudio() {
    audioBuffer = null; peaks = null;
    $('#exportWavBtn').disabled = true;
    setWaveStatus('未加载音频');
    $('#waveEmpty').hidden = false;
    wrap.classList.remove('hide-wave');
  }
  // 媒体从项目恢复时 currentFile 可能还没同步，直接从 <video src="blob:..."> 再取一次 Blob
  async function resolveCurrentFile() {
    if (currentFile) return currentFile;
    try {
      const src = media.currentSrc || media.src || '';
      if (/^blob:/.test(src)) {
        const blob = await (await fetch(src)).blob();
        currentFile = new File([blob], 'restored-media', { type: blob.type || '' });
      }
    } catch (_) { /* 取不到就保持 null，由调用方提示 */ }
    return currentFile;
  }
  async function extractAudio(options) {
    const silent = Boolean(options && options.silent);
    const file = await resolveCurrentFile();
    if (!file) {
      if (!silent) toast('请先通过「视频 → 打开视频」或「音频 → 打开音频文件」载入媒体');
      return false;
    }
    const ctxA = ensureCtx();
    if (!ctxA) return false;
    setWaveStatus('正在解码音频…');
    try {
      const buf = await file.arrayBuffer();
      const decoded = await ctxA.decodeAudioData(buf);
      audioBuffer = decoded;
      peaks = computePeaks(decoded);
      viewStart = 0;
      $('#exportWavBtn').disabled = false;
      setWaveStatus('已提取：' + fmtTime(decoded.duration) + ' · ' + decoded.numberOfChannels + ' 声道');
      $('#waveEmpty').hidden = true;
      wrap.classList.add('hide-wave');
      if (!silent) toast('音频提取完成，已生成波形');
      /* 首次提取时容器尺寸可能已变而位图未同步，先对齐再立刻重绘，避免"提示已生成但空白" */
      try { resizeCanvas(); drawRuler(); lastFrame = 0; } catch (_) {}
      return true;
    } catch (_) {
      clearAudio();
      // 静默恢复（切项目/刷新后自动重建）绝不接管音频；否则会劫持主视频导致无法播放。
      // 只有在用户已经主动播放过媒体的前提下，才尝试实时波形。
      if (!silent && mediaUserActivated && ensureAnalyser()) {
        setWaveStatus('实时波形（播放时显示）· 该视频音频轨道无法直接解码');
        $('#waveEmpty').hidden = true;
        wrap.classList.add('hide-wave');
        if (!silent) toast('无法直接解码该媒体音频，已切换到实时波形');
      } else if (!silent) {
        toast('该浏览器无法解码此媒体的音频轨道');
      }
      return false;
    }
  }
  function encodeWav(buffer) {
    const chans = Math.min(2, buffer.numberOfChannels);
    const len = buffer.length;
    const bytes = 44 + len * chans * 2;
    const ab = new ArrayBuffer(bytes);
    const view = new DataView(ab);
    const str = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); view.setUint32(4, bytes - 8, true); str(8, 'WAVE');
    str(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
    view.setUint16(22, chans, true); view.setUint32(24, buffer.sampleRate, true);
    view.setUint32(28, buffer.sampleRate * chans * 2, true);
    view.setUint16(32, chans * 2, true); view.setUint16(34, 16, true);
    str(36, 'data'); view.setUint32(40, len * chans * 2, true);
    const data = [];
    for (let c = 0; c < chans; c++) data.push(buffer.getChannelData(c));
    let off = 44;
    for (let i = 0; i < len; i++) {
      for (let c = 0; c < chans; c++) {
        const v = Math.max(-1, Math.min(1, data[c][i]));
        view.setInt16(off, v < 0 ? v * 0x8000 : v * 0x7fff, true);
        off += 2;
      }
    }
    return new Blob([ab], { type: 'audio/wav' });
  }
  $('#exportWavBtn').addEventListener('click', () => {
    if (!audioBuffer) { toast('请先提取音频'); return; }
    const base = (currentFile && currentFile.name) ? currentFile.name.replace(/\.[^.]+$/, '') : 'audio';
    download(base + '-提取音频.wav', encodeWav(audioBuffer));
    toast('WAV 已导出');
  });
  $('#extractAudioBtn').addEventListener('click', () => { mediaUserActivated = true; extractAudio(); });
  // 注意：不再因播放事件置位。静默恢复/单纯播放都绝不接管主视频音频，
  // 否则 createMediaElementSource 会劫持 <video> 输出并把播放拖死。
  // 只有用户主动点击「提取音频」这种明确手势场景，才允许实时波形接管。
  $('#closeAudioBtn').addEventListener('click', () => {
    media.pause();
    if (mediaSource) { try { mediaSource.disconnect(); } catch (_) {} }
    clearAudio();
    $('#waveEmpty').hidden = false;
    toast('已关闭音频');
  });

  /* --------------------------------------------------- 波形 / 频谱 切换 */
  function setMode(mode) {
    waveMode = mode;
    $('#waveformBtn').classList.toggle('active', mode === 'wave');
    $('#spectrumBtn').classList.toggle('active', mode === 'spectrum');
    $('#waveModeLabel').textContent = mode === 'wave' ? '波形' : '频谱';
    $('#wavePanel').style.display = '';
    /* 切换模式后强制重绘整块画布并同步刻度，避免新旧画面叠加/只更新一部分 */
    try { resizeCanvas(); drawRuler(); lastFrame = 0; } catch (_) {}
  }
  $('#waveformBtn').addEventListener('click', () => setMode('wave'));
  $('#spectrumBtn').addEventListener('click', () => setMode('spectrum'));
  $('#waveClose').addEventListener('click', () => {
    $('#wavePanel').style.display = 'none';
    toast('波形面板已隐藏，可从「音频」菜单重新显示');
  });
  $('#waveZoomIn').addEventListener('click', () => {
    zoom = Math.min(16, zoom * 1.5); viewStart = media.currentTime - (totalDuration() / zoom) / 2;
    drawRuler(); toast('波形缩放 ' + zoom.toFixed(1) + '×');
  });
  $('#waveZoomOut').addEventListener('click', () => {
    zoom = Math.max(1, zoom / 1.5); viewStart = media.currentTime - (totalDuration() / zoom) / 2;
    drawRuler(); toast('波形缩放 ' + zoom.toFixed(1) + '×');
  });

  /* -------------------------------------------------------- 媒体文件捕获 */
  function captureFile(e) {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    currentFile = f;
    clearAudio();
    $('#waveEmpty').hidden = false;
  }
  $('#mediaFile').addEventListener('change', captureFile);
  $('#mediaFileEmpty').addEventListener('change', captureFile);
  /* 切换项目时同步媒体文件：重建此前提取的波形，重新提取也不再误报未载入媒体 */
  document.addEventListener('studio:media-restored', async e => {
    const d = e.detail || {};
    if (!d.blob) {
      currentFile = null; clearAudio(); $('#waveEmpty').hidden = false; return;
    }
    currentFile = new File([d.blob], d.name || 'restored-media', { type: d.type || '' });
    clearAudio();
    $('#waveEmpty').hidden = false;
    await extractAudio({ silent: true });
  });
  $$('[data-media-proxy]').forEach(input => {
    input.addEventListener('change', () => {
      const f = input.files && input.files[0];
      if (!f) return;
      const real = $('#' + input.dataset.mediaProxy);
      if (!real) return;
      try {
        const dt = new DataTransfer();
        dt.items.add(f);
        real.files = dt.files;
        real.dispatchEvent(new Event('change', { bubbles: true }));
      } catch (_) { toast('浏览器不支持该操作，请使用「文件 → 选择视频或音频」'); }
      input.value = '';
    });
  });

  /* -------------------------------------------------------- API 设置抽屉 */
  const drawer = $('#apiDrawer');
  const backdrop = $('#apiBackdrop');
  function openApi() {
    const s = readSettings();
    $('#apiBase').value = s.llmBase || '';
    $('#apiKey').value = s.llmKey || '';
    $('#apiModel').value = s.llmModel || '';
    const condense = $('#apiCondense'); if (condense) condense.checked = s.llmCondense !== false;
    $('#apiStatus').textContent = '';
    $('#apiStatus').className = 'api-status';
    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
    backdrop.hidden = false;
  }
  function closeApi() {
    drawer.classList.remove('open');
    drawer.setAttribute('aria-hidden', 'true');
    backdrop.hidden = true;
  }
  $('#openApiBtn').addEventListener('click', openApi);
  document.addEventListener('studio:open-api-settings', openApi);
  $('#closeApiBtn').addEventListener('click', closeApi);
  backdrop.addEventListener('click', closeApi);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && drawer.classList.contains('open')) closeApi(); });
  function apiStatus(text, cls) {
    const el = $('#apiStatus');
    el.textContent = text;
    el.className = 'api-status' + (cls ? ' ' + cls : '');
  }
  function saveApi() {
    const s = readSettings();
    s.llmBase = $('#apiBase').value.trim();
    s.llmKey = $('#apiKey').value.trim();
    s.llmModel = $('#apiModel').value.trim();
    const condense = $('#apiCondense'); if (condense) s.llmCondense = condense.checked;
    if (!writeSettings(s)) { apiStatus('保存失败：浏览器存储不可用', 'err'); return null; }
    apiStatus('设置已保存到当前浏览器', 'ok');
    return s;
  }
  $('#saveApiBtn').addEventListener('click', () => {
    saveApi();
    toast('API 设置已保存');
  });
  $('#testApiBtn').addEventListener('click', async () => {
    const s = saveApi();
    if (!s) return;
    if (!s.llmBase || !s.llmModel) { apiStatus('请先填写接口地址与模型名称', 'err'); return; }
    apiStatus('正在测试连接…', '');
    try {
      const url = s.llmBase.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '') + '/chat/completions';
      const payload = {
        url, apiKey: s.llmKey || '', model: s.llmModel,
        messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, temperature: 0,
        timeout: 30
      };
      const res = await window.studioCallLLM(payload);
      const text = await res.text();
      if (res.ok) { apiStatus('连接成功（HTTP ' + res.status + '）', 'ok'); toast('API 连接测试成功'); }
      else apiStatus('连接失败（HTTP ' + res.status + '）：' + text.slice(0, 140), 'err');
    } catch (err) { apiStatus('连接失败：' + err.message, 'err'); }
  });
  $('#resetApiBtn').addEventListener('click', () => {
    ['apiBase', 'apiKey', 'apiModel'].forEach(id => { const el = $('#' + id); if (el) el.value = ''; });
    const condense = $('#apiCondense'); if (condense) condense.checked = true;
    apiStatus('已清空，点击「保存设置」后生效', 'ok');
  });
  $('#translateFromApiBtn').addEventListener('click', () => {
    const s = saveApi();
    if (!s) return;
    if (!s.llmBase || !s.llmModel) { apiStatus('请先填写接口地址与模型名称', 'err'); return; }
    closeApi();
    if (window.studioRunAI) window.studioRunAI();
  });
  function startTranslation() {
    const s = readSettings();
    if (!s.llmBase || !s.llmModel) {
      openApi();
      apiStatus('请先填写 API 地址、密钥与模型名称', 'err');
      return;
    }
    closeApi();
    if (window.studioRunAI) window.studioRunAI();
  }
  // 原脚本在异步 init() 结束后才绑定 onclick，这里用捕获阶段拦截，避免被覆盖。
  document.addEventListener('click', function (e) {
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('#translateBtn') || t.closest('#translateMenuAction')) {
      e.preventDefault();
      e.stopPropagation();
      startTranslation();
    }
  }, true);

  /* ---------------------------------------------------- 初始化画布尺寸 */
  resizeCanvas();
  drawRuler();
  fitOverlay();
})();
