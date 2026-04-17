// ─────────────────────────────────────────
//  CHARSETS
// ─────────────────────────────────────────
const CHARSETS = {
  simple:  ' .:-=+*#%@',
  complex: ' .,;:!><~-_=+*&#$@%?',
  binary:  ' 01',
  blocks:  ' \u2591\u2592\u2593\u2588'
};

// ─────────────────────────────────────────
//  STATE
// ─────────────────────────────────────────
let stream        = null;
let animFrame     = null;
let mode          = 'matrix';
let charset       = 'complex';
let fontSize      = 12;
let gain          = 1.0;
let contrast      = 1.0;
let running       = false;
let lastTime      = 0;
let frameCount    = 0;
let fps           = 0;

// New features state
let invert        = false;
let flipV         = false;
let glitchOn      = false;
let fpsLimit      = 30;
let lastRenderTs  = 0;
let zoom          = 1.0;
let panX          = 0.5;
let panY          = 0.5;
let isDragging    = false;
let dragStartX, dragStartY, dragStartPanX, dragStartPanY;
let isRecording   = false;
let mediaRecorder = null;
let recChunks     = [];
let customCharVal = '';
let zoomHideTimer = null;

// Snapshot data (for PNG / recording)
let lastPixelData = null;
let lastCols      = 0;
let lastRows      = 0;

// ─────────────────────────────────────────
//  DOM REFERENCES
// ─────────────────────────────────────────
const video         = document.getElementById('video');
const output        = document.getElementById('ascii-output');
const captureCanvas = document.getElementById('capture-canvas');
const ctx           = captureCanvas.getContext('2d');
const noCam         = document.getElementById('no-cam');
const recCanvas     = document.getElementById('rec-canvas');
const recCtx        = recCanvas.getContext('2d');
const asciiArea     = document.getElementById('ascii-canvas-area');
const zoomInd       = document.getElementById('zoom-indicator');

// ─────────────────────────────────────────
//  CAMERA
// ─────────────────────────────────────────
function startCam() {
  navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }
  }).then(s => {
    stream = s;
    video.srcObject = s;
    video.play();
    noCam.style.display = 'none';
    setHUD('hud-cam',  'ACTIVE', true);
    setHUD('hud-feed', 'LIVE',   true);
    running = true;
    renderLoop();
  }).catch(e => {
    noCam.querySelectorAll('div')[1].textContent =
      '[ ACCESS DENIED: ' + e.message.toUpperCase() + ' ]';
  });
}

function stopCam() {
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
  if (animFrame) { cancelAnimationFrame(animFrame); animFrame = null; }
  running = false;
  noCam.style.display = 'flex';
  setHUD('hud-cam',  'IDLE', false);
  setHUD('hud-feed', 'OFF',  false);
  document.getElementById('hud-fps').textContent = '--';
  document.getElementById('hud-lat').textContent = '--ms';
  output.textContent = '';
}

function setHUD(id, text, active) {
  const el = document.getElementById(id);
  el.textContent = text;
  active ? el.classList.add('active') : el.classList.remove('active');
}

// ─────────────────────────────────────────
//  HELPERS
// ─────────────────────────────────────────
function clamp(v, lo = 0, hi = 255) {
  return Math.max(lo, Math.min(hi, v));
}

function getLum(r, g, b) {
  let lum = 0.299 * r + 0.587 * g + 0.114 * b;
  lum = clamp((lum - 128) * contrast + 128);
  lum = clamp(lum * gain);
  if (invert) lum = 255 - lum;
  return lum;
}

function getChars() {
  return customCharVal.length >= 2 ? customCharVal : CHARSETS[charset];
}

// ─────────────────────────────────────────
//  RENDER LOOP
// ─────────────────────────────────────────
function renderLoop(ts = 0) {
  if (!running) return;

  // FPS cap
  const now = performance.now();
  if (now - lastRenderTs < 1000 / fpsLimit) {
    animFrame = requestAnimationFrame(renderLoop);
    return;
  }
  lastRenderTs = now;

  const t0 = now;
  frameCount++;
  const elapsed = ts - lastTime;
  if (elapsed >= 1000) {
    fps = Math.round((frameCount * 1000) / elapsed);
    document.getElementById('hud-fps').textContent = fps;
    frameCount = 0;
    lastTime   = ts;
  }

  const W     = asciiArea.clientWidth;
  const H     = asciiArea.clientHeight;
  const charW = fontSize * 0.6;
  const charH = fontSize;
  const cols  = Math.floor(W / charW);
  const rows  = Math.floor(H / charH);

  captureCanvas.width  = cols;
  captureCanvas.height = rows;

  // Zoom/pan source rect
  const vW   = video.videoWidth  || 640;
  const vH   = video.videoHeight || 480;
  const srcW = vW / zoom;
  const srcH = vH / zoom;
  const srcX = clamp(panX, 0, 1) * (vW - srcW);
  const srcY = clamp(panY, 0, 1) * (vH - srcH);

  // Draw with horizontal mirror (selfie) + optional vertical flip
  ctx.save();
  const scaleX = -1;
  const scaleY = flipV ? -1 : 1;
  ctx.translate(scaleX < 0 ? cols : 0, scaleY < 0 ? rows : 0);
  ctx.scale(scaleX, scaleY);
  ctx.drawImage(video, srcX, srcY, srcW, srcH, 0, 0, cols, rows);
  ctx.restore();

  let imgData;
  try { imgData = ctx.getImageData(0, 0, cols, rows); }
  catch (e) { animFrame = requestAnimationFrame(renderLoop); return; }

  const data  = imgData.data;
  const chars = getChars();

  lastPixelData = data;
  lastCols      = cols;
  lastRows      = rows;

  output.style.fontSize   = fontSize + 'px';
  output.style.lineHeight = fontSize + 'px';

  if      (mode === 'edge')   renderEdge(data, cols, rows, chars);
  else if (mode === 'dither') renderDither(data, cols, rows, chars);
  else if (mode === 'color')  renderColor(data, cols, rows, chars);
  else                        renderMono(data, cols, rows, chars);

  // Draw recording frame
  if (isRecording) drawRecFrame(data, cols, rows, chars);

  document.getElementById('hud-lat').textContent =
    Math.round(performance.now() - t0) + 'ms';
  animFrame = requestAnimationFrame(renderLoop);
}

// ─────────────────────────────────────────
//  RENDER MODES
// ─────────────────────────────────────────
function renderMono(data, cols, rows, chars) {
  const lines = [];
  for (let y = 0; y < rows; y++) {
    let line = '';
    for (let x = 0; x < cols; x++) {
      const i   = (y * cols + x) * 4;
      const lum = getLum(data[i], data[i+1], data[i+2]);
      const ci  = Math.floor((lum / 255) * (chars.length - 1));
      let ch    = chars[ci];
      // Glitch: random char corruption
      if (glitchOn && Math.random() < 0.003)
        ch = chars[Math.floor(Math.random() * chars.length)];
      line += ch;
    }
    // Glitch: row shift
    if (glitchOn && Math.random() < 0.018) {
      const sh = Math.floor(Math.random() * 9) - 4;
      if (sh > 0) line = line.slice(sh) + line.slice(0, sh);
      else        line = line.slice(cols + sh) + line.slice(0, cols + sh);
    }
    lines.push(line);
  }
  output.textContent = lines.join('\n');
  output.className   = 'mode-' + mode;
}

function renderColor(data, cols, rows, chars) {
  let html = '';
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i  = (y * cols + x) * 4;
      const r  = data[i], g = data[i+1], b = data[i+2];
      const lum = getLum(r, g, b);
      const ci  = Math.floor((lum / 255) * (chars.length - 1));
      const ch  = chars[ci] === ' ' ? '&nbsp;' : chars[ci];
      const cr  = Math.round(clamp(r * gain));
      const cg  = Math.round(clamp(g * gain));
      const cb  = Math.round(clamp(b * gain));
      html += `<span style="color:rgb(${cr},${cg},${cb})">${ch}</span>`;
    }
    html += '\n';
  }
  output.innerHTML = html;
  output.className = '';
}

function renderEdge(data, cols, rows, chars) {
  // Build luminance grid
  const lums = new Float32Array(cols * rows);
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      const i = (y * cols + x) * 4;
      lums[y * cols + x] = getLum(data[i], data[i+1], data[i+2]);
    }

  // Sobel edge detection
  const edges = new Float32Array(cols * rows);
  let maxE = 0;
  for (let y = 1; y < rows - 1; y++) {
    for (let x = 1; x < cols - 1; x++) {
      const tl = lums[(y-1)*cols+(x-1)], tc = lums[(y-1)*cols+x], tr = lums[(y-1)*cols+(x+1)];
      const ml = lums[ y   *cols+(x-1)],                           mr = lums[ y   *cols+(x+1)];
      const bl = lums[(y+1)*cols+(x-1)], bc = lums[(y+1)*cols+x], br = lums[(y+1)*cols+(x+1)];
      const gx = -tl - 2*ml - bl + tr + 2*mr + br;
      const gy = -tl - 2*tc - tr + bl + 2*bc + br;
      const m  = Math.sqrt(gx*gx + gy*gy);
      edges[y*cols+x] = m;
      if (m > maxE) maxE = m;
    }
  }

  const lines = [];
  for (let y = 0; y < rows; y++) {
    let line = '';
    for (let x = 0; x < cols; x++) {
      const norm = maxE > 0 ? edges[y*cols+x] / maxE : 0;
      line += chars[Math.floor(norm * (chars.length - 1))];
    }
    lines.push(line);
  }
  output.textContent = lines.join('\n');
  output.className   = 'mode-edge';
}

function renderDither(data, cols, rows, chars) {
  // Floyd-Steinberg dithering
  const lums = new Float32Array(cols * rows);
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      const i = (y * cols + x) * 4;
      lums[y * cols + x] = getLum(data[i], data[i+1], data[i+2]);
    }

  const lines = [];
  for (let y = 0; y < rows; y++) {
    let line = '';
    for (let x = 0; x < cols; x++) {
      const old = lums[y*cols+x];
      const nw  = old < 128 ? 0 : 255;
      const err = old - nw;
      lums[y*cols+x] = nw;
      if (x+1 < cols)             lums[ y   *cols+(x+1)] += err * 7/16;
      if (y+1 < rows) {
        if (x-1 >= 0)             lums[(y+1)*cols+(x-1)] += err * 3/16;
                                   lums[(y+1)*cols+ x   ] += err * 5/16;
        if (x+1 < cols)           lums[(y+1)*cols+(x+1)] += err * 1/16;
      }
      line += chars[Math.floor((nw / 255) * (chars.length - 1))];
    }
    lines.push(line);
  }
  output.textContent = lines.join('\n');
  output.className   = 'mode-matrix';
}

// ─────────────────────────────────────────
//  RECORDING
// ─────────────────────────────────────────
function drawRecFrame(data, cols, rows, chars) {
  const cW = Math.round(fontSize * 0.6);
  const cH = fontSize;
  const W  = cols * cW;
  const H  = rows * cH;
  if (recCanvas.width !== W || recCanvas.height !== H) {
    recCanvas.width  = W;
    recCanvas.height = H;
  }
  recCtx.fillStyle = document.getElementById('bg-color').value || '#000000';
  recCtx.fillRect(0, 0, W, H);
  recCtx.font         = `${cH}px 'Share Tech Mono', monospace`;
  recCtx.textBaseline = 'top';

  const modeCol = { matrix:'#00ff41', bw:'#e0e0e0', retro:'#ff8c00', edge:'#00cfff', dither:'#00ff41' };
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i   = (y*cols+x)*4;
      const r = data[i], g = data[i+1], b = data[i+2];
      const lum = getLum(r, g, b);
      const ci  = Math.floor((lum/255) * (chars.length-1));
      const ch  = chars[ci];
      if (ch === ' ') continue;
      recCtx.fillStyle = mode === 'color'
        ? `rgb(${Math.round(clamp(r*gain))},${Math.round(clamp(g*gain))},${Math.round(clamp(b*gain))})`
        : (modeCol[mode] || '#00ff41');
      recCtx.fillText(ch, x*cW, y*cH);
    }
  }
}

function startRecording() {
  if (!running)    { showToast('[ START CAMERA FIRST ]'); return; }
  if (isRecording) { stopRecording(); return; }

  const cW = Math.round(fontSize * 0.6), cH = fontSize;
  recCanvas.width  = (lastCols || 100) * cW;
  recCanvas.height = (lastRows || 60 ) * cH;

  const s    = recCanvas.captureStream(30);
  const opts = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
    ? { mimeType: 'video/webm;codecs=vp9' }
    : { mimeType: 'video/webm' };
  mediaRecorder = new MediaRecorder(s, opts);
  recChunks = [];

  mediaRecorder.ondataavailable = e => { if (e.data.size > 0) recChunks.push(e.data); };
  mediaRecorder.onstop = () => {
    const blob = new Blob(recChunks, { type: 'video/webm' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href = url;
    a.download = 'glyphcam-' + Date.now() + '.webm';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    showToast('[ WEBM SAVED ]');
  };
  mediaRecorder.start();
  isRecording = true;
  document.getElementById('rec-btn').classList.add('recording');
  setHUD('hud-rec', '●REC', true);
}

function stopRecording() {
  if (mediaRecorder && isRecording) mediaRecorder.stop();
  isRecording = false;
  document.getElementById('rec-btn').classList.remove('recording');
  setHUD('hud-rec', 'OFF', false);
}

// ─────────────────────────────────────────
//  PNG SCREENSHOT
// ─────────────────────────────────────────
function saveAsPNG() {
  if (!lastPixelData || !lastCols) { showToast('[ NO ACTIVE FEED ]'); return; }
  const chars = getChars();
  const cols  = lastCols, rows = lastRows, data = lastPixelData;
  const scale = 2;
  const cW    = Math.round(fontSize * 0.6) * scale;
  const cH    = fontSize * scale;
  const snap  = document.createElement('canvas');
  snap.width  = cols * cW;
  snap.height = rows * cH;
  const sc    = snap.getContext('2d');

  sc.fillStyle = document.getElementById('bg-color').value || '#000000';
  sc.fillRect(0, 0, snap.width, snap.height);
  sc.font         = `${cH}px 'Share Tech Mono', monospace`;
  sc.textBaseline = 'top';

  const modeCol = { matrix:'#00ff41', bw:'#e0e0e0', retro:'#ff8c00', edge:'#00cfff', dither:'#00ff41' };
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i   = (y*cols+x)*4;
      const r = data[i], g = data[i+1], b = data[i+2];
      const lum = getLum(r, g, b);
      const ci  = Math.floor((lum/255) * (chars.length-1));
      const ch  = chars[ci];
      if (ch === ' ') continue;
      sc.fillStyle = mode === 'color'
        ? `rgb(${Math.round(clamp(r*gain))},${Math.round(clamp(g*gain))},${Math.round(clamp(b*gain))})`
        : (modeCol[mode] || '#00ff41');
      sc.fillText(ch, x*cW, y*cH);
    }
  }

  const a = document.createElement('a');
  a.href = snap.toDataURL('image/png');
  a.download = 'glyphcam-' + Date.now() + '.png';
  a.click();

  const fl = document.createElement('div');
  fl.className = 'flash';
  document.body.appendChild(fl);
  setTimeout(() => fl.remove(), 400);
  showToast('[ PNG SAVED ]');
}

// ─────────────────────────────────────────
//  TOAST
// ─────────────────────────────────────────
function showToast(msg) {
  const t = document.createElement('div');
  t.className = 'saved-toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2000);
}

// ─────────────────────────────────────────
//  ZOOM / PAN
// ─────────────────────────────────────────
function showZoomHUD() {
  const s = zoom.toFixed(1) + '×';
  document.getElementById('hud-zoom').textContent = s;
  zoomInd.textContent = 'ZOOM ' + s;
  zoomInd.classList.add('show');
  clearTimeout(zoomHideTimer);
  zoomHideTimer = setTimeout(() => zoomInd.classList.remove('show'), 1400);
}

// Wheel zoom
asciiArea.addEventListener('wheel', e => {
  e.preventDefault();
  zoom = clamp(zoom + (e.deltaY > 0 ? -0.12 : 0.12), 1.0, 4.0);
  if (zoom <= 1.0) { zoom = 1.0; panX = 0.5; panY = 0.5; }
  showZoomHUD();
}, { passive: false });

// Mouse drag pan
asciiArea.addEventListener('mousedown', e => {
  if (e.button !== 0) return;
  isDragging    = true;
  dragStartX    = e.clientX;    dragStartY    = e.clientY;
  dragStartPanX = panX;         dragStartPanY = panY;
  asciiArea.classList.add('dragging');
});
window.addEventListener('mousemove', e => {
  if (!isDragging) return;
  const dx = (e.clientX - dragStartX) / asciiArea.clientWidth;
  const dy = (e.clientY - dragStartY) / asciiArea.clientHeight;
  panX = clamp(dragStartPanX - dx * zoom, 0, 1);
  panY = clamp(dragStartPanY - dy * zoom, 0, 1);
});
window.addEventListener('mouseup', () => {
  isDragging = false;
  asciiArea.classList.remove('dragging');
});

// Touch pinch-to-zoom
let lastTouchDist = null;
asciiArea.addEventListener('touchstart', e => {
  if (e.touches.length === 2) {
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    lastTouchDist = Math.sqrt(dx*dx + dy*dy);
  }
}, { passive: true });
asciiArea.addEventListener('touchmove', e => {
  if (e.touches.length === 2 && lastTouchDist) {
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    const d  = Math.sqrt(dx*dx + dy*dy);
    zoom = clamp(zoom * (d / lastTouchDist), 1.0, 4.0);
    lastTouchDist = d;
    showZoomHUD();
  }
}, { passive: true });
asciiArea.addEventListener('touchend', () => { lastTouchDist = null; });

// ─────────────────────────────────────────
//  EVENT LISTENERS
// ─────────────────────────────────────────
document.getElementById('start-btn').addEventListener('click', startCam);
document.getElementById('toggle-btn').addEventListener('click', () => running ? stopCam() : startCam());
document.getElementById('capture-float-btn').addEventListener('click', saveAsPNG);
document.getElementById('rec-btn').addEventListener('click', () => isRecording ? stopRecording() : startRecording());

// Font size slider
document.getElementById('font-slider').addEventListener('input', function () {
  fontSize = parseInt(this.value);
  document.getElementById('font-val').textContent = fontSize + 'px';
});

// Gain slider
document.getElementById('gain-slider').addEventListener('input', function () {
  gain = parseFloat(this.value);
  document.getElementById('gain-val').textContent = gain.toFixed(1);
});

// Contrast slider
document.getElementById('contrast-slider').addEventListener('input', function () {
  contrast = parseFloat(this.value);
  document.getElementById('contrast-val').textContent = contrast.toFixed(1);
});

// FPS cap slider
document.getElementById('fps-cap-slider').addEventListener('input', function () {
  fpsLimit = parseInt(this.value);
  document.getElementById('fps-cap-val').textContent = fpsLimit;
});

// Mode buttons
document.querySelectorAll('[data-mode]').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-mode]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    mode = btn.dataset.mode;
  });
});

// Charset buttons
document.querySelectorAll('[data-charset]').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-charset]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    charset = btn.dataset.charset;
    document.getElementById('hud-charset').textContent = charset.toUpperCase();
    document.getElementById('custom-charset').value = '';
    customCharVal = '';
  });
});

// FX toggle helper
function fxToggle(id, getter, setter) {
  document.getElementById(id).addEventListener('click', function () {
    setter(!getter());
    this.classList.toggle('on', getter());
  });
}
fxToggle('invert-btn', () => invert,   v => invert   = v);
fxToggle('vflip-btn',  () => flipV,    v => flipV    = v);
fxToggle('glitch-btn', () => glitchOn, v => glitchOn = v);

// Custom charset input
document.getElementById('custom-charset').addEventListener('input', function () {
  customCharVal = this.value;
  document.getElementById('hud-charset').textContent =
    customCharVal.length >= 2 ? 'CUSTOM' : charset.toUpperCase();
});

// Background color picker
document.getElementById('bg-color').addEventListener('input', function () {
  const c = this.value;
  document.getElementById('bg-color-label').textContent = c;
  document.documentElement.style.setProperty('--bg', c);
  asciiArea.style.background  = c;
  document.body.style.background = c;
});

// Zoom reset
document.getElementById('zoom-reset-btn').addEventListener('click', () => {
  zoom = 1.0; panX = 0.5; panY = 0.5;
  showZoomHUD();
});
