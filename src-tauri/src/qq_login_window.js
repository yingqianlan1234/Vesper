function styleLogin(qq, wx) {
  const embedded = window !== window.top;
  const { origin, pathname } = location;
  const wechat = origin === 'https://open.weixin.qq.com' && pathname === '/connect/qrconnect';
  const ptlogin = origin === 'https://xui.ptlogin2.qq.com' && pathname === '/cgi-bin/xlogin';
  const connect = origin === 'https://graph.qq.com' &&
    ['/connect', '/connect/', '/oauth2.0/show', '/oauth2.0/authorize', '/oauth2.0/login_jump'].includes(pathname);
  const music = origin === 'https://y.qq.com' &&
    (pathname.startsWith('/n/ryqq/') || pathname.startsWith('/n/ryqq_v2/'));
  const callback = (origin === 'https://y.qq.com' && pathname === '/portal/wx_redirect.html') ||
    (['https://ssl.ptlogin2.qq.com', 'https://ssl.ptlogin2.graph.qq.com'].includes(origin) && pathname === '/check_sig');
  if (!ptlogin && !wechat && (embedded || (!connect && !music && !callback))) return;
  const graphOrigin = 'https://graph.qq.com';
  // Only resize the existing login frame while it displays the card. Moving
  // the iframe to a new parent would reload it and invalidate the scan.
  if (connect && !window.__vesperFrameListener) {
    window.__vesperFrameListener = true;
    window.addEventListener('message', event => {
      if (event.origin !== 'https://xui.ptlogin2.qq.com' ||
          !['vesper-card-open', 'vesper-card-close'].includes(event.data)) return;
      const frame = Array.from(document.querySelectorAll('iframe')).find(el => el.contentWindow === event.source);
      if (frame) frame.toggleAttribute('data-vesper-card', event.data === 'vesper-card-open');
    });
  }

  function mount() {
    if (!document.body || document.getElementById('vesper-login-host')) return;
    const host = document.createElement('div');
    host.id = 'vesper-login-host';
    document.body.append(host);
    if (callback) {
      // Leave redirects and any provider errors interactive.
      host.textContent = '正在确认 QQ 音乐登录…';
      host.style.cssText = 'background:#11151e;color:#f1f4fa;text-align:center;padding:16px;font:16px system-ui';
      return;
    }
    document.title = '登录 QQ 音乐';
    const app = wechat ? '微信' : 'QQ';
    const bar = document.createElement('div');
    bar.id = 'vesper-login';
    const heading = document.createElement('strong');
    heading.textContent = app + ' 扫码';
    const link = document.createElement('a');
    if (!embedded) link.href = wechat ? qq : wx;
    link.textContent = wechat ? '切换到 QQ' : '切换到微信';
    bar.append(heading);
    if (!embedded) bar.append(link);
    if (connect) heading.textContent = 'QQ 音乐授权';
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
    if (connect) style.textContent += `
      iframe[data-vesper-card] {
        position:fixed!important; inset:48px 0 0!important; z-index:2147483646!important;
        width:100vw!important; height:calc(100vh - 48px)!important; border:none!important;
      }
      body:has(iframe[data-vesper-card]) > #vesper-login {
        position:fixed; inset:0 0 auto; z-index:2147483647;
      }
    `;
    document.head.append(style);
    if (!embedded && !music) document.body.prepend(bar);

    // Keep the provider's image, listeners and polling intact. Loading a second
    // copy of the image URL can issue a different login challenge.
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
      canvas[hidden] { display:none }
      @media (max-height:410px) {
        #vesper-login { padding:6px 14px }
        p { margin:4px 0 }
        canvas { width:min(232px,65vw,calc(100vh - 140px)); padding:8px }
        button[type=button] { padding:6px }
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
    const prompt = (wechat ? '用微信' : '用手机 QQ ') + '扫一扫';
    hint.setAttribute('role', 'status');
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-label', app + '登录二维码');
    const original = document.createElement('button');
    original.type = 'button';
    original.textContent = '切换到原版登录页';
    card.append(bar.cloneNode(true), hint, canvas, original);
    dialog.setAttribute('aria-label', app + '扫码登录');
    dialog.append(card);
    root.append(css, dialog);

    const selector = wechat ? 'img.qrcode, img[src*="/connect/qrcode/"]' : 'img#qrlogin_img, img[src*="/ptqrshow"]';
    const scanned = wechat ? '#wx_after_scan, .status_succ' : '#qrlogin_step2';
    const blocked = wechat
      ? '#wx_after_cancel, #wx_after_timeout, .status_fail'
      : '#qr_invalid, #verifyArea, #newVcodeArea, #error_tips';
    const showing = query => Array.from(document.querySelectorAll(query)).some(visible);
    function visible(el) {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return false;
      // Ignore tiny tracking frames, but yield to interactive verification.
      if (el.tagName === 'IFRAME' && Math.min(rect.width, rect.height) < 16) return false;
      const style = getComputedStyle(el);
      return style.visibility === 'visible' && style.opacity !== '0';
    }
    let source, scannedSource;
    // Presentation only. Storage can be unavailable in third-party frames.
    let continuing = false;
    try { continuing = sessionStorage.getItem('vesper-scan') === '1'; } catch {}
    function notifyParent(open) {
      if (embedded && ptlogin) window.parent.postMessage(open ? 'vesper-card-open' : 'vesper-card-close', graphOrigin);
    }
    if (embedded) window.addEventListener('pagehide', () => notifyParent(false));
    function dismiss() {
      if (dialog.open) {
        dialog.close();
        notifyParent(false);
      }
      source = scannedSource = null;
    }
    function show(message, hideCode) {
      hint.textContent = message;
      canvas.hidden = hideCode;
      if (!dialog.open) {
        dialog.showModal();
        notifyParent(true);
      }
      if (getComputedStyle(dialog).display !== 'grid') restore();
    }
    function restore() {
      observer.disconnect();
      document.removeEventListener('load', update, true);
      document.removeEventListener('error', update, true);
      dismiss();
      root.replaceChildren();
    }
    function update(event) {
      if (event && !event.target.matches?.(selector)) return;
      try {
        if (showing(blocked + ', iframe, [role="dialog"]') || event?.type === 'error') {
          dismiss();
          return;
        }
        const img = Array.from(document.querySelectorAll(selector)).find(visible);
        if (showing(scanned)) {
          if (!scannedSource) {
            try { sessionStorage.setItem('vesper-scan', '1'); } catch {}
            scannedSource = source || img || true;
          }
          show('已扫码，请在手机上确认', true);
          return;
        }
        // A disappearing status or the old image resurfacing during redirect
        // does not mean the user should scan that same code again.
        if (scannedSource && (!img || (img === scannedSource && !event))) {
          show('已扫码，正在确认登录…', true);
          return;
        }
        if (!img || !img.complete) {
          if (dialog.open) show('正在确认登录…', true);
          return;
        }
        if (img.naturalWidth < 64 || img.naturalWidth !== img.naturalHeight) {
          dismiss();
          return;
        }
        if (source === img && !event && !canvas.hidden) return;
        const next = continuing || !!scannedSource;
        continuing = false;
        scannedSource = null;
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.getContext('2d').drawImage(img, 0, 0);
        source = img;
        show(next ? '请扫码继续 QQ 音乐授权' : prompt, false);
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
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true });
  else mount();
}
