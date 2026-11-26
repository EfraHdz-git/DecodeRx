// DecodeRx front end: text, photo and voice lookup. All model output is escaped before rendering.

const $ = (id) => document.getElementById(id);
const els = {
  form: $('codeForm'), input: $('codeInput'), image: $('medImageInput'), voice: $('voiceBtn'),
  status: $('status'), results: $('results'), name: $('medName'), maker: $('medMaker'), body: $('medBody'),
  similar: $('similarMeds'), spinner: $('spinnerOverlay'), spinnerText: $('spinnerText'),
  speak: $('speakBtn'), copy: $('copyBtn'), history: $('historyContent'),
};
const MOLESCOPE = 'https://molescope.codetrend.com/viewer?compound=';
const HISTORY_KEY = 'medicationHistory';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function busy(text) {
  els.spinnerText.textContent = text;
  els.spinner.hidden = false;
  els.status.hidden = true;
  els.results.hidden = true;
}

function showError(message) {
  els.status.textContent = message;
  els.status.hidden = false;
}

async function request(path, options) {
  busy(options.body instanceof FormData ? 'Reading the photo...' : 'Looking up medication...');
  try {
    const res = await fetch(path, options);
    const data = await res.json().catch(() => ({ error: 'Unexpected server response.' }));
    if (!res.ok) return showError(data.error || 'Something went wrong.');
    render(data.info);
    addToHistory(data.info.name);
  } catch {
    showError('Network error. Check your connection and try again.');
  } finally {
    els.spinner.hidden = true;
  }
}

// ---------- Rendering ----------

const section = (title, html) => (html ? `<h2 class="sec-title">${title}</h2>${html}` : '');
const para = (text) => (text ? `<p>${esc(text)}</p>` : '');
const list = (items) => (items && items.length ? `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : '');

function composition(items) {
  if (!items || !items.length) return '';
  return `<ul>${items.map((c) => {
    const link = MOLESCOPE + encodeURIComponent(c.compound.toUpperCase().replace(/\s+/g, ''));
    const amount = c.amount ? ` <span class="text-body-secondary">${esc(c.amount)}</span>` : '';
    return `<li><a href="${link}" target="_blank" rel="noopener">${esc(c.compound)}</a>${amount}</li>`;
  }).join('')}</ul>`;
}

function render(info) {
  els.name.textContent = info.name;
  els.maker.textContent = info.manufacturer || '';
  els.body.innerHTML = [
    section('Purpose', para(info.purpose)),
    section('Composition', composition(info.composition)),
    section('Dosage', para(info.dosage)),
    section('Common side effects', list(info.side_effects)),
    section('Interactions', list(info.interactions)),
    section('Storage', para(info.storage)),
    section('Cost and alternatives', para(info.cost_and_alternatives)),
    section('Notes', para(info.notes)),
  ].join('');

  const similar = info.similar || [];
  els.similar.innerHTML = similar.length
    ? similar.map((m) => `
      <button type="button" class="similar-item" data-name="${esc(m.name)}">
        <span class="similar-name">${esc(m.name)}</span>
        <span class="similar-meta">${esc(m.category)} &middot; ${esc(m.relation)}</span>
      </button>`).join('')
    : '<p class="text-body-secondary small">None found.</p>';
  els.results.hidden = false;
}

// ---------- Inputs ----------

function lookup(term) {
  const code = term.trim();
  if (!code) return;
  els.input.value = code;
  request('api/explain', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
}

els.form.addEventListener('submit', (e) => { e.preventDefault(); lookup(els.input.value); });
els.similar.addEventListener('click', (e) => {
  const item = e.target.closest('.similar-item');
  if (item) { lookup(item.dataset.name); window.scrollTo({ top: 0, behavior: 'smooth' }); }
});

// Shrink photos in the browser so uploads stay small on mobile networks.
function resizeImage(file, maxSide = 1600) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(img.src);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('resize'))), 'image/jpeg', 0.85);
    };
    img.onerror = () => reject(new Error('load'));
    img.src = URL.createObjectURL(file);
  });
}

els.image.addEventListener('change', async () => {
  const file = els.image.files[0];
  els.image.value = '';
  if (!file) return;
  let blob = file;
  try { blob = await resizeImage(file); } catch { /* send the original */ }
  const form = new FormData();
  form.append('image', blob, 'photo.jpg');
  request('api/identify_pill', { method: 'POST', body: form });
});

// Voice search uses the browser's speech recognition (Chrome, Edge, Safari). Hidden where unsupported.
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (!Recognition) {
  els.voice.hidden = true;
} else {
  const rec = new Recognition();
  rec.lang = 'en-US';
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  const label = els.voice.querySelector('span');
  let listening = false;
  const setListening = (on) => { listening = on; label.textContent = on ? 'Listening...' : 'Voice'; els.voice.classList.toggle('active', on); };
  rec.onresult = (e) => lookup(e.results[0][0].transcript);
  rec.onerror = (e) => { if (e.error !== 'no-speech' && e.error !== 'aborted') showError('Voice input is unavailable. Check microphone permissions.'); };
  rec.onend = () => setListening(false);
  els.voice.addEventListener('click', () => {
    if (listening) return rec.stop();
    setListening(true);
    rec.start();
  });
}

// ---------- Result actions ----------

const resultText = () => `${els.name.textContent}\n${els.maker.textContent}\n\n${els.body.innerText}`;

els.copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(resultText());
    els.copy.innerHTML = '<i class="bi bi-check2"></i>';
    setTimeout(() => { els.copy.innerHTML = '<i class="bi bi-copy"></i>'; }, 1500);
  } catch { /* clipboard blocked */ }
});

if (!('speechSynthesis' in window)) els.speak.hidden = true;
els.speak.addEventListener('click', () => {
  if (speechSynthesis.speaking) return speechSynthesis.cancel();
  speechSynthesis.speak(new SpeechSynthesisUtterance(resultText()));
});

// ---------- History ----------

function readHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]').filter((h) => typeof h === 'string'); } catch { return []; }
}

function addToHistory(name) {
  const history = [name, ...readHistory().filter((h) => h !== name)].slice(0, 10);
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)); } catch { /* storage blocked */ }
  renderHistory();
}

function renderHistory() {
  const history = readHistory();
  els.history.innerHTML = history.length
    ? `<div class="list-group">${history.map((h) => `<button type="button" class="list-group-item list-group-item-action" data-name="${esc(h)}" data-bs-dismiss="offcanvas">${esc(h)}</button>`).join('')}</div>
       <button type="button" id="clearHistory" class="btn btn-sm btn-link text-danger mt-3 px-0">Clear history</button>`
    : '<p class="text-body-secondary">No recent lookups.</p>';
}

els.history.addEventListener('click', (e) => {
  if (e.target.id === 'clearHistory') {
    try { localStorage.removeItem(HISTORY_KEY); } catch { /* storage blocked */ }
    return renderHistory();
  }
  const item = e.target.closest('[data-name]');
  if (item) lookup(item.dataset.name);
});

renderHistory();
if (initialSearch) lookup(initialSearch);
