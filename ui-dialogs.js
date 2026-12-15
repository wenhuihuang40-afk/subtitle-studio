/* ============================================================
   ui-dialogs.js — 页面内确认/输入对话框
   用途：替代原生 confirm() / prompt()。
   原生弹窗在 iframe、预览面板、沙箱环境里会被浏览器拦截
   （confirm 静默返回 false、prompt 返回 null），导致所有
   需要确认的功能“看起来全部失灵”。本模块用纯 DOM 实现同等
   交互，不依赖任何原生模态 API，在任何环境下都能工作。
   用法：
     if (!(await uiConfirm("删除这条字幕？"))) return;
     const v = await uiPrompt("输入偏移毫秒数", "0");
   ============================================================ */
(function () {
  'use strict';

  var STYLE_ID = 'ui-dialogs-style';
  var Z_BASE = 2147480000;

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    var st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = [
      '.ui-dlg-overlay{position:fixed;inset:0;background:rgba(15,18,24,.45);',
      'display:flex;align-items:center;justify-content:center;z-index:' + Z_BASE + ';',
      'font-family:system-ui,"Segoe UI","Microsoft YaHei",sans-serif;}',
      '.ui-dlg-card{background:#fff;color:#1f2430;border-radius:8px;box-shadow:0 18px 48px rgba(0,0,0,.28);',
      'width:min(420px,92vw);padding:18px 20px 16px;border:1px solid #d7dbe2;}',
      '.ui-dlg-title{font-size:14px;font-weight:700;margin:0 0 8px;}',
      '.ui-dlg-msg{font-size:13px;line-height:1.6;margin:0 0 16px;white-space:pre-wrap;word-break:break-word;color:#333}',
      '.ui-dlg-input{width:100%;box-sizing:border-box;font-size:13px;padding:7px 9px;margin:0 0 16px;',
      'border:1px solid #b9c0cb;border-radius:5px;outline:none;}',
      '.ui-dlg-input:focus{border-color:#3a6ea5;box-shadow:0 0 0 2px rgba(58,110,165,.18);}',
      '.ui-dlg-actions{display:flex;justify-content:flex-end;gap:8px;}',
      '.ui-dlg-btn{font-size:13px;padding:7px 16px;border-radius:5px;border:1px solid #b9c0cb;background:#f4f5f7;',
      'cursor:pointer;color:#1f2430;}',
      '.ui-dlg-btn:hover{background:#e8eaef;}',
      '.ui-dlg-btn.ui-dlg-ok{background:#2f6db5;border-color:#2f6db5;color:#fff;}',
      '.ui-dlg-btn.ui-dlg-ok:hover{background:#285f9d;}',
      '.ui-dlg-btn.ui-dlg-ok.ui-dlg-danger{background:#c23a3a;border-color:#c23a3a;}',
      '.ui-dlg-btn.ui-dlg-ok.ui-dlg-danger:hover{background:#a72f2f;}'
    ].join('');
    document.head.appendChild(st);
  }

  function build(opts) {
    ensureStyles();
    var overlay = document.createElement('div');
    overlay.className = 'ui-dlg-overlay';
    var card = document.createElement('div');
    card.className = 'ui-dlg-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');

    var title = document.createElement('h3');
    title.className = 'ui-dlg-title';
    title.textContent = opts.title || '确认操作';
    card.appendChild(title);

    var msg = document.createElement('p');
    msg.className = 'ui-dlg-msg';
    msg.textContent = opts.message || '';
    card.appendChild(msg);

    var input = null;
    if (opts.prompt) {
      input = document.createElement('input');
      input.className = 'ui-dlg-input';
      input.type = 'text';
      input.value = opts.defaultValue || '';
      card.appendChild(input);
    }

    var actions = document.createElement('div');
    actions.className = 'ui-dlg-actions';
    var cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'ui-dlg-btn';
    cancelBtn.textContent = opts.cancelText || '取消';
    var okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'ui-dlg-btn ui-dlg-ok' + (opts.danger ? ' ui-dlg-danger' : '');
    okBtn.textContent = opts.okText || '确定';
    actions.appendChild(cancelBtn);
    actions.appendChild(okBtn);
    card.appendChild(actions);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    return { overlay: overlay, card: card, input: input, okBtn: okBtn, cancelBtn: cancelBtn };
  }

  function open(opts, onDone) {
    var parts = build(opts);
    var settled = false;

    function finish(value) {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', keyHandler, true);
      if (parts.overlay.parentNode) parts.overlay.parentNode.removeChild(parts.overlay);
      onDone(value);
    }

    function keyHandler(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        finish(opts.prompt ? parts.input.value : true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(opts.prompt ? null : false);
      }
    }

    parts.okBtn.addEventListener('click', function () {
      finish(opts.prompt ? parts.input.value : true);
    });
    parts.cancelBtn.addEventListener('click', function () {
      finish(opts.prompt ? null : false);
    });
    // 点遮罩关闭（输入框模式下等同取消）
    parts.overlay.addEventListener('mousedown', function (e) {
      if (e.target === parts.overlay) finish(opts.prompt ? null : false);
    });
    document.addEventListener('keydown', keyHandler, true);

    // 焦点：输入框优先，否则确定键
    setTimeout(function () {
      (parts.input || parts.okBtn).focus();
      if (parts.input) parts.input.select();
    }, 0);
  }

  /* confirm(message, opts?) -> Promise<boolean> */
  window.uiConfirm = function (message, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      open({
        title: opts.title || '确认操作',
        message: message,
        danger: !!opts.danger,
        okText: opts.okText,
        cancelText: opts.cancelText
      }, resolve);
    });
  };

  /* prompt(message, defaultValue?) -> Promise<string|null> */
  window.uiPrompt = function (message, defaultValue) {
    return new Promise(function (resolve) {
      open({
        title: '输入数值',
        message: message,
        prompt: true,
        defaultValue: defaultValue,
        okText: '确定',
        cancelText: '取消'
      }, resolve);
    });
  };
})();
