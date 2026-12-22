// Seller share cards: draws a picture of a published product with its price,
// the shop name and a scan code, in the size WhatsApp Status and TikTok use
// (1080 x 1920) or a square Facebook post (1080 x 1080). The seller shares it
// straight from the phone, downloads it, or copies a caption with the link.
(() => {
  const panel = document.querySelector('[data-share-card]');
  const canvas = panel?.querySelector('[data-share-canvas]');
  if (!panel || !canvas?.getContext) return;
  const data = panel.dataset;
  const status = panel.querySelector('[data-share-status]');
  const say = text => window.ClassicMartLanguage?.translate?.(text) || text;
  const SIZES = { story: [1080, 1920], square: [1080, 1080] };
  const ORANGE = '#ff6500';
  const NAVY = '#122033';
  const GREY = '#6b7480';
  let size = 'story';
  let images = null;

  const show = text => { if (status) status.textContent = text; };
  const money = value => {
    try { return new Intl.NumberFormat(data.locale || undefined, { style: 'currency', currency: data.currency }).format(Number(value) || 0); }
    catch { return `${data.currency} ${Number(value || 0).toLocaleString()}`; }
  };
  const font = (weight, px) => {
    const family = getComputedStyle(document.body).fontFamily || 'Arial, sans-serif';
    return `${weight} ${px}px ${family}`;
  };
  const load = src => new Promise(resolve => {
    if (!src) return resolve(null);
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });

  function roundRect(ctx, x, y, width, height, radius, fill) {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + width, y, x + width, y + height, radius);
    ctx.arcTo(x + width, y + height, x, y + height, radius);
    ctx.arcTo(x, y + height, x, y, radius);
    ctx.arcTo(x, y, x + width, y, radius);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }

  // Splits text into at most `lines` lines that fit `width`; the last one ends with "…".
  function wrap(ctx, text, width, lines) {
    const words = String(text || '').split(/\s+/).filter(Boolean);
    const rows = [];
    let row = '';
    for (const word of words) {
      const next = row ? `${row} ${word}` : word;
      if (ctx.measureText(next).width <= width || !row) { row = next; continue; }
      rows.push(row);
      row = word;
      if (rows.length === lines) break;
    }
    if (rows.length < lines && row) rows.push(row);
    const used = rows.join(' ').split(/\s+/).length;
    if (used < words.length || ctx.measureText(rows[rows.length - 1] || '').width > width) {
      let last = rows[rows.length - 1] || '';
      while (last && ctx.measureText(`${last}…`).width > width) last = last.slice(0, -1);
      rows[rows.length - 1] = `${last.trimEnd()}…`;
    }
    return rows;
  }

  function photo(ctx, image, x, y, side) {
    roundRect(ctx, x, y, side, side, 44, '#ffffff');
    if (!image) return;
    const pad = side * 0.06;
    const room = side - pad * 2;
    const scale = Math.min(room / image.naturalWidth, room / image.naturalHeight) || 1;
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    ctx.drawImage(image, x + (side - width) / 2, y + (side - height) / 2, width, height);
  }

  function discountBadge(ctx, x, y, scale) {
    const price = Number(data.price);
    const old = Number(data.oldPrice);
    if (!(old > price && price > 0)) return;
    const label = `-${Math.round((1 - price / old) * 100)}%`;
    ctx.font = font(900, 44 * scale);
    const width = ctx.measureText(label).width + 48 * scale;
    roundRect(ctx, x, y, width, 76 * scale, 38 * scale, ORANGE);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, x + 24 * scale, y + 54 * scale);
  }

  // The largest font size, from `px` down, at which `measure()` fits `room`.
  function fit(ctx, weight, px, room, measure, smallest = 24) {
    let size = px;
    ctx.font = font(weight, size);
    while (size > smallest && measure() > room) { size -= 2; ctx.font = font(weight, size); }
    return size;
  }

  // The price never gets cut. The old price sits beside it when a slightly
  // smaller size makes room, and moves below it otherwise.
  function priceLine(ctx, x, y, px, room) {
    const price = money(data.price);
    const old = Number(data.oldPrice) > Number(data.price) ? money(data.oldPrice) : '';
    const widths = size => {
      ctx.font = font(900, size);
      const priceWidth = ctx.measureText(price).width;
      ctx.font = font(700, Math.round(size * 0.5));
      return [priceWidth, old ? ctx.measureText(old).width : 0];
    };
    let size = px;
    let beside = Boolean(old);
    while (old && size > px * 0.72) {
      const [priceWidth, oldWidth] = widths(size);
      if (priceWidth + size * 0.3 + oldWidth <= room) break;
      size -= 2;
    }
    if (old && (() => { const [priceWidth, oldWidth] = widths(size); return priceWidth + size * 0.3 + oldWidth > room; })()) {
      beside = false;
      size = fit(ctx, 900, px, room, () => ctx.measureText(price).width);
    } else if (!old) {
      size = fit(ctx, 900, px, room, () => ctx.measureText(price).width);
    }
    ctx.font = font(900, size);
    ctx.fillStyle = ORANGE;
    ctx.fillText(price, x, y);
    if (!old) return y;
    const priceWidth = ctx.measureText(price).width;
    ctx.font = font(700, Math.round(size * 0.5));
    const oldWidth = ctx.measureText(old).width;
    const oldX = beside ? x + priceWidth + size * 0.3 : x;
    const oldY = beside ? y : y + size * 0.75;
    ctx.fillStyle = GREY;
    ctx.fillText(old, oldX, oldY);
    ctx.fillRect(oldX, oldY - size * 0.17, oldWidth, Math.max(3, size * 0.04));
    return oldY;
  }

  function scanBlock(ctx, qr, x, y, width, height, qrSide, scale) {
    roundRect(ctx, x, y, width, height, 40 * scale, '#ffffff');
    const qrX = x + (height - qrSide) / 2;
    if (qr) ctx.drawImage(qr, qrX, y + (height - qrSide) / 2, qrSide, qrSide);
    const textX = qrX + qrSide + 40 * scale;
    const room = x + width - textX - 30 * scale;
    ctx.fillStyle = NAVY;
    ctx.font = font(900, 54 * scale);
    wrap(ctx, say('Scan to order'), room, 1).forEach(line => ctx.fillText(line, textX, y + height / 2 - 30 * scale));
    ctx.fillStyle = GREY;
    ctx.font = font(700, 38 * scale);
    wrap(ctx, say('No account needed.'), room, 1).forEach(line => ctx.fillText(line, textX, y + height / 2 + 24 * scale));
    ctx.font = font(600, 30 * scale);
    let host = '';
    try { host = new URL(data.link).host; } catch { host = ''; }
    if (host) wrap(ctx, host, room, 1).forEach(line => ctx.fillText(line, textX, y + height / 2 + 74 * scale));
  }

  function header(ctx, width, height) {
    const gradient = ctx.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, '#ff6500');
    gradient.addColorStop(1, '#ff9a4d');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
  }

  function draw() {
    const [width, height] = SIZES[size];
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.textBaseline = 'alphabetic';
    header(ctx, width, height);
    ctx.fillStyle = '#ffffff';
    ctx.font = font(900, 58);
    ctx.fillText('Classic Mart', 80, 120);
    ctx.font = font(700, 34);
    const shop = say(`Sold by ${data.shop}`);
    if (size === 'story') {
      ctx.fillText(wrap(ctx, shop, 920, 1)[0], 80, 180);
      photo(ctx, images.product, 80, 240, 920);
      discountBadge(ctx, 120, 280, 1);
      roundRect(ctx, 80, 1200, 920, 330, 44, '#ffffff');
      ctx.fillStyle = NAVY;
      ctx.font = font(900, 62);
      wrap(ctx, data.title, 840, 2).forEach((line, index) => ctx.fillText(line, 120, 1290 + index * 74));
      priceLine(ctx, 120, 1480, 92, 840);
      scanBlock(ctx, images.qr, 80, 1560, 920, 300, 250, 1);
    } else {
      ctx.fillText(wrap(ctx, shop, 920, 1)[0], 80, 170);
      photo(ctx, images.product, 60, 210, 560);
      discountBadge(ctx, 90, 240, 0.8);
      roundRect(ctx, 650, 210, 370, 560, 44, '#ffffff');
      ctx.fillStyle = NAVY;
      ctx.font = font(900, 44);
      const lines = wrap(ctx, data.title, 310, 4);
      lines.forEach((line, index) => ctx.fillText(line, 680, 276 + index * 54));
      priceLine(ctx, 680, 276 + lines.length * 54 + 56, 60, 310);
      scanBlock(ctx, images.qr, 60, 800, 960, 220, 180, 0.8);
    }
  }

  const picture = () => new Promise((resolve, reject) => canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('empty'))), 'image/png'));
  // The picture file is made as soon as the card is drawn, so pressing
  // "Share picture" opens the share sheet straight away (phones only allow
  // sharing for a moment after the tap).
  let ready = null;
  let drawnLanguage = '';

  async function render() {
    images ||= await Promise.all([load(data.image), load(data.qr)]).then(([product, qr]) => ({ product, qr }));
    if (document.fonts?.ready) await document.fonts.ready.catch(() => {});
    redraw();
    if (!images.qr) show(say('The scan code could not be loaded. Refresh to try again.'));
  }

  function redraw() {
    draw();
    drawnLanguage = window.ClassicMartLanguage?.current || 'en';
    ready = picture();
    ready.catch(() => {});
  }
  const fileName = () => `${String(data.title || 'product').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'product'}-${size}.png`;
  const caption = () => `${data.title} · ${money(data.price)} · ${data.shop}\n${say('Order here. No account needed.')} ${data.link}`;

  function download(blob) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName();
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    show(say('Picture saved. Post it from your phone gallery.'));
  }

  panel.addEventListener('click', async event => {
    const sizeButton = event.target.closest('[data-share-size]');
    if (sizeButton) {
      size = sizeButton.dataset.shareSize === 'square' ? 'square' : 'story';
      panel.querySelectorAll('[data-share-size]').forEach(button => button.setAttribute('aria-pressed', String(button === sizeButton)));
      panel.classList.toggle('is-square', size === 'square');
      await render();
      return;
    }
    if (event.target.closest('[data-share-caption]')) {
      try { await navigator.clipboard.writeText(caption()); show(say('Caption copied. Paste it under your post.')); }
      catch { show(caption()); }
      return;
    }
    const sending = event.target.closest('[data-share-send]');
    if (!sending && !event.target.closest('[data-share-download]')) return;
    try {
      if (!ready || drawnLanguage !== (window.ClassicMartLanguage?.current || 'en')) await render();
      const blob = await ready;
      const file = new File([blob], fileName(), { type: 'image/png' });
      if (sending && navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file], text: caption() });
          show(say('Shared. Thank you for selling on Classic Mart.'));
        } catch (error) {
          if (error?.name !== 'AbortError') download(blob);
        }
        return;
      }
      // Computers cannot share pictures straight to apps: save it instead.
      download(blob);
    } catch {
      show(say('The picture could not be made. Refresh to try again.'));
    }
  });

  window.addEventListener('classicmart:languagechange', () => { if (images) redraw(); });
  render();
  // The page language may still be loading: draw again once it has arrived.
  let tries = 0;
  const settle = setInterval(() => {
    tries += 1;
    const language = window.ClassicMartLanguage?.current || 'en';
    if (language === 'en' || say('Scan to order') !== 'Scan to order' || tries > 12) {
      clearInterval(settle);
      if (images && language !== 'en') redraw();
    }
  }, 300);
})();
