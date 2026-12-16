function styleLogin(qq, wx) {
  if (window !== window.top) return;
  const wechat = location.origin === 'https://open.weixin.qq.com' && location.pathname === '/connect/qrconnect';
  if (!wechat && !(location.origin === 'https://xui.ptlogin2.qq.com' && location.pathname === '/cgi-bin/xlogin')) return;

  document.addEventListener('DOMContentLoaded', () => {
    document.title = '登录 QQ 音乐';
    const app = wechat ? '微信' : 'QQ';
    const bar = document.createElement('div');
    bar.id = 'vesper-login';
    const heading = document.createElement('strong');
    heading.textContent = app + ' 扫码';
    const link = document.createElement('a');
    link.href = wechat ? qq : wx;
    link.textContent = wechat ? '切换到 QQ' : '切换到微信';
    bar.append(heading, link);
    const headerStyle = `
      #vesper-login {
        display:flex; align-items:center; justify-content:space-between;
        box-sizing:border-box; padding:12px 24px; width:100%;
        background:#080a0f; color:#f1f4fa; font:16px/24px system-ui,sans-serif;
      }
      #vesper-login a { color:#9ad9ff; font-size:14px; text-decoration:none }
      #vesper-login a:hover { text-decoration:underline }
    `;
    const style = document.createElement('style');
    style.textContent = headerStyle;
    document.head.append(style);
    document.body.prepend(bar);

    // Keep the provider's image, listeners and polling intact. Loading a second
    // copy of the image URL can issue a different login challenge.
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'closed' });
    const dialog = document.createElement('dialog');
    if (!dialog.showModal) return;
    const css = document.createElement('style');
    css.textContent = headerStyle + `
      dialog {
        box-sizing:border-box; margin:0; padding:4px; border:0; inset:0;
        width:100vw; height:100vh; max-width:none; max-height:none;
        background:#080a0f; color:#f1f4fa; font:14px/22px system-ui,sans-serif;
        text-align:center; color-scheme:dark;
      }
      dialog[open] { display:grid; place-items:center }
      dialog::backdrop { background:#080a0f }
      section { width:min(336px,100%); background:#11151e; border-radius:18px }
      #vesper-login { background:transparent; padding:18px 24px 14px; border-bottom:1px solid #303643 }
      #vesper-login strong { font-size:18px }
      p { margin:14px 0; color:#c1cbdb }
      canvas {
        display:block; width:min(232px,65vw,54vh); height:auto; margin:auto;
        padding:12px; background:white; border-radius:12px; image-rendering:pixelated;
      }
      @media (prefers-reduced-motion:no-preference) {
        dialog[open] section { animation:card-in 200ms cubic-bezier(.22,.82,.32,1) }
        @keyframes card-in { from { opacity:.8; transform:translateY(3px) } }
        button, #vesper-login a { transition:color 160ms ease-out }
        button:hover, #vesper-login a:hover { color:white }
      }
      button:hover { text-decoration:underline }
      button {
        border:0; padding:14px; background:transparent; cursor:pointer;
        font:inherit; color:#9ad9ff;
      }
    `;
    const card = document.createElement('section');
    const hint = document.createElement('p');
    hint.textContent = (wechat ? '用微信' : '用手机 QQ ') + '扫一扫';
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-label', app + '登录二维码');
    const original = document.createElement('button');
    original.textContent = '切换到原版登录页';
    card.append(bar.cloneNode(true), hint, canvas, original);
    dialog.setAttribute('aria-label', app + '扫码登录');
    dialog.append(card);
    root.append(css, dialog);
    document.body.append(host);

    const selector = wechat ? 'img.qrcode, img[src*="/connect/qrcode/"]' : 'img#qrlogin_img, img[src*="/ptqrshow"]';
    const status = wechat
      ? '#wx_after_scan, #wx_after_cancel, #wx_after_timeout, .status_succ, .status_fail'
      : '#qr_invalid, #qrlogin_step2, #verifyArea, #newVcodeArea, #error_tips';
    function visible(el) {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return false;
      // Ignore tiny tracking frames, but yield to interactive verification.
      if (el.tagName === 'IFRAME' && Math.min(rect.width, rect.height) < 16) return false;
      const style = getComputedStyle(el);
      return style.visibility === 'visible' && style.opacity !== '0';
    }
    let source;
    function restore() {
      observer.disconnect();
      document.removeEventListener('load', update, true);
      document.removeEventListener('error', update, true);
      if (dialog.open) dialog.close();
      host.remove();
    }
    function update(event) {
      if (event && !event.target.matches?.(selector)) return;
      try {
        const img = Array.from(document.querySelectorAll(selector)).find(visible);
        if (!img || !img.complete || img.naturalWidth < 64 || img.naturalWidth !== img.naturalHeight ||
            Array.from(document.querySelectorAll(status + ', iframe, [role="dialog"]')).some(visible)) {
          if (dialog.open) dialog.close();
          source = null;
          return;
        }
        if (source === img && !event) return;
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.getContext('2d').drawImage(img, 0, 0);
        source = img;
        if (!dialog.open) dialog.showModal();
        if (getComputedStyle(dialog).display !== 'grid') restore();
      } catch {
        restore();
      }
    }
    const observer = new MutationObserver(() => update());
    observer.observe(document.body, {
      subtree:true, childList:true, attributes:true, attributeFilter:['src', 'style', 'class', 'hidden']
    });
    document.addEventListener('load', update, true);
    document.addEventListener('error', update, true);
    original.onclick = restore;
    dialog.oncancel = restore;
    update();
  }, { once: true });
}
