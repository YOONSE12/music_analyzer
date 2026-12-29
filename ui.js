// ===== 화면(UI): 파일 받기 · 결과 표시 · 재생 · 미디 뽑기 · 원곡 찾기 =====
// core.js가 먼저 불러와져 있어야 해요.
(() => {
const $ = id => document.getElementById(id);
const NOTE_MAJ = ['C','D♭','D','E♭','E','F','F♯','G','A♭','A','B♭','B'];
const NOTE_MIN = ['C','C♯','D','E♭','E','F','F♯','G','G♯','A','B♭','B'];
const KO_MAJ = ['다','내림라','라','내림마','마','바','올림바','사','내림가','가','내림나','나'];
const KO_MIN = ['다','올림다','라','내림마','마','바','올림바','사','올림사','가','내림나','나'];
const SOL_S = ['도','도♯','레','레♯','미','파','파♯','솔','솔♯','라','라♯','시'];
const SOL_F = ['도','레♭','레','미♭','미','파','솔♭','솔','라♭','라','시♭','시'];
// (SHARP · FLAT · useFlats · nameOf 는 분석 코어 블록에 있어요)

// 조표: 장조 으뜸음(단조는 나란한조 장조)을 5도권 위치로 바꿔 ♯/♭ 개수를 셈
const SHARP_ORDER = ['F♯','C♯','G♯','D♯','A♯','E♯','B♯'], FLAT_ORDER = ['B♭','E♭','A♭','D♭','G♭','C♭','F♭'];
function keySig(k) {
  const n = (((k.minor ? k.pc + 3 : k.pc) % 12) * 7) % 12;
  const fl = n > 6 || (n === 6 && useFlats(k));
  const c = n === 0 ? 0 : fl ? 12 - n : n;
  return { flat: fl, count: c, notes: (fl ? FLAT_ORDER : SHARP_ORDER).slice(0, c) };
}
function keySigText(k) {
  const g = keySig(k);
  if (!g.count) return '조표 없음 · ♯도 ♭도 안 붙어요';
  const word = g.flat ? '플랫' : '샵';
  let t = `<b>${g.flat ? '♭' : '♯'} ${g.count}개</b> · ${word} 키 · ${g.notes.join(' ')}`;
  if (g.count === 6) {
    const alt = (k.minor ? (g.flat ? 'D♯' : 'E♭') : (g.flat ? 'F♯' : 'G♭')) + (k.minor ? ' minor' : ' major');
    t += ` (같은 소리로 ${alt}, ${g.flat ? '♯' : '♭'} 6개로도 써요)`;
  }
  return t;
}
const solOf = (pc, f) => (f ? SOL_F : SOL_S)[pc];
const pcColor = pc => `hsl(0 0% ${60 + ((pc * 7) % 12) * 3}%)`;
const fmtTime = s => { s = Math.max(0, s || 0); return Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0'); };
const fmtBpm = b => String(Math.round(b * 10) / 10);
const feelOfBpm = b => b < 76 ? '느긋한 빠르기예요' : b < 100 ? '편안한 빠르기예요' : b < 125 ? '경쾌한 빠르기예요' : b < 150 ? '신나는 빠르기예요' : '아주 빠른 노래예요';

let current = null, flats = false, lastSeg = -2;

function render(res, isExample) {
  current = res; lastSeg = -2;
  $('exampleTag').hidden = !isExample;
  $('cards').classList.toggle('example', !!isExample);

  const t = res.tempo;
  if (t) {
    $('bpmVal').textContent = fmtBpm(t.bpm);
    $('bpmFeel').textContent = feelOfBpm(t.bpm);
    $('bpmHint').textContent = (t.confidence === 'low' ? '확실하지 않아요. ' : '') +
      `박자를 반으로 세면 ${fmtBpm(t.bpm / 2)}, 두 배로 세면 ${fmtBpm(t.bpm * 2)}`;
  } else {
    $('bpmVal').textContent = '—'; $('bpmFeel').textContent = '노래가 너무 짧아요';
    $('bpmHint').textContent = '2초 넘는 파일을 넣어 주세요';
  }

  if (res.key) {
    const k = res.key.cands[0];
    flats = useFlats(k);
    $('keyVal').textContent = (k.minor ? NOTE_MIN : NOTE_MAJ)[k.pc];
    $('keyMode').textContent = k.minor ? 'minor' : 'major';
    $('keyFeel').textContent = (k.minor ? KO_MIN : KO_MAJ)[k.pc] + (k.minor ? '단조 · 살짝 어두운 느낌' : '장조 · 밝은 느낌');
    $('keySig').innerHTML = keySigText(k);
    const k2 = res.key.cands[1];
    $('keyHint').textContent = (res.key.confidence === 'low' ? '확실하지 않아요. ' : '') +
      (k2 ? `다음 후보는 ${(k2.minor ? NOTE_MIN : NOTE_MAJ)[k2.pc]} ${k2.minor ? 'minor' : 'major'}` : '');
  } else {
    flats = false; $('keySig').textContent = '';
    $('keyVal').textContent = '—'; $('keyMode').textContent = '';
    $('keyFeel').textContent = '소리가 너무 작아서 못 찾았어요'; $('keyHint').textContent = '';
  }
  showBass();
  drawAll();
}

function segAt(t) {
  const segs = current && current.bass && current.bass.segments;
  if (!segs) return -1;
  for (let i = 0; i < segs.length; i++) if (t < segs[i].end) return i;
  return segs.length - 1;
}
// 재생 중이면 "지금 나오는 베이스 음", 아니면 "가장 많이 나온 베이스 음"
function showBass() {
  const b = current && current.bass;
  if (!b || !b.summary.length) {
    lastSeg = -3;
    $('bassTitle').textContent = '베이스 음';
    $('bassVal').textContent = '—'; $('bassSol').textContent = '';
    $('bassMore').textContent = '낮은 소리가 거의 없어서 못 찾았어요';
    return;
  }
  const live = !!audio.src && duration > 0 && (!audio.paused || audio.currentTime > 0.01);
  const idx = live ? segAt(audio.currentTime) : -1;
  if (idx === lastSeg) return;
  lastSeg = idx;
  const seg = idx >= 0 ? b.segments[idx] : null;
  const pc = live ? (seg && seg.pc >= 0 ? seg.pc : -1) : b.summary[0].pc;
  $('bassTitle').textContent = live ? '지금 나오는 베이스 음' : '가장 많이 나온 베이스 음';
  $('bassVal').textContent = pc >= 0 ? nameOf(pc, flats) : '—';
  $('bassSol').textContent = pc >= 0 ? solOf(pc, flats) : '';
  $('bassMore').textContent = '자주 나온 음: ' + b.summary.slice(0, 4).map(s => `${solOf(s.pc, flats)}(${nameOf(s.pc, flats)})`).join(' · ');
}

/* ---------- 파형 + 베이스 띠 ---------- */
const wave = $('wave'), strip = $('bassStrip');
let peaks = null, duration = 0;
function computePeaks(x) {
  const cols = 1200, step = Math.max(1, Math.floor(x.length / cols)), p = new Float32Array(cols);
  let g = 0;
  for (let c = 0; c < cols; c++) {
    let m = 0; const s = c * step, e = Math.min(x.length, s + step);
    for (let i = s; i < e; i++) { const v = Math.abs(x[i]); if (v > m) m = v; }
    p[c] = m; if (m > g) g = m;
  }
  for (let c = 0; c < cols; c++) p[c] /= g || 1;
  return p;
}
function prep(cv) {
  const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
  return [ctx, w, h];
}
function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); ctx.fill();
}
function drawAll() {
  if (!peaks || !duration) return;
  const cs = getComputedStyle(document.documentElement);
  const acc = cs.getPropertyValue('--accent').trim(), dim = cs.getPropertyValue('--line').trim(), ink = cs.getPropertyValue('--ink').trim();
  const now = audio.currentTime, prog = now / duration;
  // 파형
  let [ctx, w, h] = prep(wave);
  const bw = 3, gap = 2, n = Math.floor(w / (bw + gap));
  for (let i = 0; i < n; i++) {
    const v = peaks[Math.floor(i / n * peaks.length)];
    const bh = Math.max(3, v * (h - 4));
    ctx.fillStyle = i / n <= prog ? acc : dim;
    roundRect(ctx, i * (bw + gap), (h - bh) / 2, bw, bh, 0);
  }
  // 베이스 띠
  [ctx, w, h] = prep(strip);
  const b = current && current.bass;
  if (!b) return;
  ctx.font = '500 10px "Helvetica Neue", Helvetica, Arial, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const s of b.segments) {
    if (s.pc < 0) continue;
    const x0 = s.start / duration * w, x1 = s.end / duration * w, sw = Math.max(2, x1 - x0 - 2);
    const isNow = s.start <= now && now < s.end && (now > 0.01 || !audio.paused);
    ctx.globalAlpha = isNow ? 1 : 0.7;
    ctx.fillStyle = pcColor(s.pc); roundRect(ctx, x0 + 1, 2, sw, h - 4, 0);
    ctx.globalAlpha = 1;
    if (sw > 20) { ctx.fillStyle = '#000'; ctx.fillText(nameOf(s.pc, flats), x0 + 1 + sw / 2, h / 2 + 1); }
    if (isNow) { ctx.strokeStyle = ink; ctx.lineWidth = 2; ctx.strokeRect(x0 + 1, 1, sw, h - 2); }
  }
}
window.addEventListener('resize', drawAll);

/* ---------- 재생 ---------- */
const audio = new Audio();
let audioURL = null, raf = 0, lastBeat = -1;
const PLAY = '<path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/>';
const PAUSE = '<rect x="6" y="5" width="4.5" height="14" rx="1.2"/><rect x="13.5" y="5" width="4.5" height="14" rx="1.2"/>';
function setPlayIcon(playing) { $('playIcon').innerHTML = playing ? PAUSE : PLAY; $('playBtn').setAttribute('aria-label', playing ? '일시정지' : '재생'); }
audio.addEventListener('loadedmetadata', () => { duration = audio.duration || duration; updateTime(); drawAll(); });
audio.addEventListener('ended', () => setPlayIcon(false));
function updateTime() {
  const now = audio.currentTime, txt = `${fmtTime(now)} / ${fmtTime(duration)}`;
  if ($('time').textContent === txt) return; // 1초에 한 번만 바뀌니 그때만 갱신
  $('time').textContent = txt;
  for (const cv of [wave, strip]) {
    cv.setAttribute('aria-valuemax', String(Math.round(duration)));
    cv.setAttribute('aria-valuenow', String(Math.round(now)));
  }
  wave.setAttribute('aria-valuetext', txt);
  const s = current && current.bass && current.bass.segments[segAt(now)];
  strip.setAttribute('aria-valuetext', s && s.pc >= 0 ? `${fmtTime(now)} · 베이스 ${solOf(s.pc, flats)}(${nameOf(s.pc, flats)})` : txt);
}
async function play() {
  try { await audio.play(); setPlayIcon(true); loop(); }
  catch (e) { setMsg('재생이 안 됐어요. 재생 버튼을 한 번 더 눌러 주세요.', true); }
}
$('playBtn').addEventListener('click', () => { if (audio.paused) play(); else { audio.pause(); setPlayIcon(false); } });
function seekTo(t) {
  if (!audio.src || !duration) return;
  audio.currentTime = Math.max(0, Math.min(duration - 0.01, t));
  updateTime(); showBass(); drawAll();
}
wave.addEventListener('click', e => { const r = wave.getBoundingClientRect(); seekTo((e.clientX - r.left) / r.width * duration); });
strip.addEventListener('click', e => {
  const r = strip.getBoundingClientRect(); seekTo((e.clientX - r.left) / r.width * duration);
  if (audio.paused) play();
});
// 키보드: 파형은 ← → 5초, PageUp/PageDown 30초, Home/End 처음·끝 / 베이스 띠는 ← → 앞뒤 구간
wave.addEventListener('keydown', e => {
  const d = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5, PageDown: -30, PageUp: 30 }[e.key];
  if (d) seekTo(audio.currentTime + d);
  else if (e.key === 'Home') seekTo(0);
  else if (e.key === 'End') seekTo(duration);
  else if (e.key === 'Enter' || e.key === ' ') $('playBtn').click();
  else return;
  e.preventDefault();
});
strip.addEventListener('keydown', e => {
  const segs = current && current.bass && current.bass.segments;
  const dir = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
  if (!dir || !segs || !segs.length) return;
  e.preventDefault();
  let i = segAt(audio.currentTime) + dir;
  while (i >= 0 && i < segs.length && segs[i].pc < 0) i += dir; // 소리 없는 구간은 건너뜀
  if (i < 0 || i >= segs.length) return;
  seekTo(segs[i].start + 0.01);
  if (audio.paused) play();
});
function loop() {
  cancelAnimationFrame(raf);
  const step = () => {
    updateTime(); showBass(); drawAll();
    const tp = current && current.tempo;
    if (tp && !audio.paused) {
      const beat = Math.floor((audio.currentTime - tp.beatOffset) / (60 / tp.bpm));
      if (beat !== lastBeat && beat >= 0) {
        lastBeat = beat; const d = $('beatDot'); d.classList.add('on'); setTimeout(() => d.classList.remove('on'), 90);
      }
    }
    if (!audio.paused) raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
}

/* ---------- 파일 → 분석 ---------- */
const SR = 11025;
function setMsg(text, err) { $('msg').textContent = text; $('msg').classList.toggle('error', !!err); }
function setBar(p) { $('barFill').style.width = (p * 100).toFixed(1) + '%'; }

/* ---------- 무거운 계산은 백그라운드 작업(Web Worker)에서: 분석 중에도 화면이 멈추지 않게 ---------- */
// 백그라운드 작업을 못 쓰는 환경이면 예전처럼 이 화면에서 계산해요.
let worker = null, taskSeq = 0;
const tasks = new Map();
function dropWorker() {
  if (!worker) return;
  try { worker.terminate(); } catch (e) {}
  worker = null;
  const left = [...tasks.values()]; tasks.clear();
  for (const t of left) runAnalysisTask(t.m, t.onProg).then(t.res, t.rej);
}
try {
  const wurl = URL.createObjectURL(new Blob(['(' + analysisCore + ')()'], { type: 'text/javascript' }));
  worker = new Worker(wurl);
  worker.onmessage = ({ data: d }) => {
    const t = tasks.get(d.id); if (!t) return;
    if ('p' in d) { t.onProg && t.onProg(d.p); return; }
    tasks.delete(d.id);
    if (d.err) t.rej(new Error(d.err)); else t.res(d.r);
  };
  worker.onerror = e => { if (e && e.preventDefault) e.preventDefault(); dropWorker(); };
} catch (e) { worker = null; }
function runTask(m, onProg) {
  if (!worker) return runAnalysisTask(m, onProg);
  return new Promise((res, rej) => {
    const id = ++taskSeq;
    tasks.set(id, { m, onProg, res, rej });
    try { worker.postMessage({ ...m, id }); } catch (e) { dropWorker(); }
  });
}

// 너무 큰 파일은 브라우저 메모리가 모자라 탭이 꺼질 수 있어서 미리 막아요
const MAX_MB = 200, MAX_MIN = 20;
async function decode(file) {
  const ab = await file.arrayBuffer();
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  try { return await new Promise((res, rej) => { const p = ctx.decodeAudioData(ab, res, rej); if (p && p.then) p.then(res, rej); }); }
  finally { try { ctx.close(); } catch (e) {} }
}
async function toMono(buf) {
  try {
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const off = new OAC(1, Math.ceil(buf.duration * SR), SR);
    const src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start();
    return (await off.startRendering()).getChannelData(0);
  } catch (e) {
    const ratio = buf.sampleRate / SR, len = Math.floor(buf.length / ratio), out = new Float32Array(len);
    const ch = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
    for (let i = 0; i < len; i++) {
      const s = Math.floor(i * ratio), e = Math.max(s + 1, Math.floor((i + 1) * ratio)); let sum = 0;
      for (const c of ch) for (let j = s; j < e; j++) sum += c[j];
      out[i] = sum / ((e - s) * ch.length);
    }
    return out;
  }
}
const history = [];
async function analyzeFile(file, idx, total) {
  const tag = total > 1 ? `(${idx + 1}/${total}) ` : '';
  $('progress').hidden = false; setBar(0);
  $('dropTitle').textContent = `${tag}노래 여는 중…`; setMsg(file.name);
  if (file.size > MAX_MB * 1024 * 1024) {
    setMsg(`“${file.name}”은(는) 너무 커요 (${Math.round(file.size / 1048576)}MB). ${MAX_MB}MB보다 작은 파일을 넣어 주세요.`, true); return;
  }
  let buf;
  try { buf = await decode(file); }
  catch (e) { setMsg(`“${file.name}”은(는) 열 수 없어요. 노래 파일(MP3 등)이 맞는지 확인해 주세요.`, true); return; }
  if (buf.duration > MAX_MIN * 60) {
    setMsg(`“${file.name}”은(는) 너무 길어요 (${fmtTime(buf.duration)}). ${MAX_MIN}분보다 짧은 노래를 넣어 주세요.`, true); return;
  }
  let x, res;
  try {
    x = await toMono(buf); buf = null;
    res = await runTask({ cmd: 'analyze', x, sr: SR }, p => {
      setBar(p);
      $('dropTitle').textContent = tag + (p < 0.5 ? '박자 세는 중…' : p < 0.8 ? '음 듣는 중…' : '베이스 따라가는 중…');
    });
  } catch (e) {
    setMsg(`“${file.name}”을(를) 분석하다가 문제가 생겼어요. 다른 파일로 해 보세요.`, true); return;
  }
  res.name = file.name;
  peaks = computePeaks(x); duration = res.duration; resetMidi(x, file.name);
  if (audioURL) URL.revokeObjectURL(audioURL);
  audioURL = URL.createObjectURL(file);
  audio.pause(); setPlayIcon(false); audio.src = audioURL; lastBeat = -1;
  $('player').hidden = false; $('songName').textContent = file.name; drop.classList.add('compact');
  render(res, false); updateTime();
  history.unshift(res); renderHistory();
  fillSampleForm(file);
  setMsg('다 됐어요! 재생 버튼을 눌러 같이 들어보세요.');
}
function renderHistory() {
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  $('historyBox').hidden = history.length < 2;
  $('history').innerHTML = history.map(r => {
    const k = r.key && r.key.cands[0], f = useFlats(k);
    const parts = [
      r.tempo ? fmtBpm(r.tempo.bpm) + ' BPM' : 'BPM 모름',
      k ? (k.minor ? NOTE_MIN : NOTE_MAJ)[k.pc] + (k.minor ? ' minor' : ' major') : '키 모름',
      r.bass && r.bass.summary.length ? '베이스 ' + solOf(r.bass.summary[0].pc, f) : '',
    ].filter(Boolean);
    return `<li><span class="name">${esc(r.name)}</span><span class="facts">${parts.join(' · ')}</span></li>`;
  }).join('');
}

let busy = false;
async function handleFiles(list) {
  const files = [...list].filter(f => f.type.startsWith('audio/') || /\.(mp3|wav|m4a|aac|flac|ogg|oga|opus|webm)$/i.test(f.name));
  if (!files.length) { setMsg('노래 파일이 아니에요. MP3 같은 파일을 넣어 주세요.', true); return; }
  if (busy) { setMsg('지금 분석 중이에요. 끝난 뒤에 다시 넣어 주세요.'); return; }
  busy = true;
  try { for (let i = 0; i < files.length; i++) await analyzeFile(files[i], i, files.length); }
  finally {
    busy = false; $('progress').hidden = true;
    $('dropTitle').textContent = '다른 노래도 여기에 끌어다 놓으세요';
  }
}
$('file').addEventListener('change', e => { if (e.target.files.length) handleFiles(e.target.files); e.target.value = ''; });
const drop = $('drop');
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => { if (e.dataTransfer.files.length) handleFiles(e.dataTransfer.files); });
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => {
  e.preventDefault();
  if (!e.target.closest('#drop') && e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
});

/* ---------- 샘플링 원곡 찾기 ---------- */
// 파일 속 ID3 태그(MP3)에서 제목·가수를 읽고, 없으면 파일 이름에서 짐작
async function readId3(file) {
  try {
    const h = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    if (h[0] !== 0x49 || h[1] !== 0x44 || h[2] !== 0x33) return {};
    const ver = h[3], size = (h[6] << 21) | (h[7] << 14) | (h[8] << 7) | h[9];
    if (ver < 3) return {};
    const b = new Uint8Array(await file.slice(10, 10 + Math.min(size, 2e6)).arrayBuffer());
    const out = {};
    let p = (h[5] & 0x40) ? 4 + (ver === 4 ? ((b[0] << 21) | (b[1] << 14) | (b[2] << 7) | b[3]) - 4 : ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3])) : 0;
    while (p + 10 <= b.length && b[p]) {
      const id = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
      const n = ver === 4 ? (b[p + 4] << 21) | (b[p + 5] << 14) | (b[p + 6] << 7) | b[p + 7]
                          : ((b[p + 4] << 24) | (b[p + 5] << 16) | (b[p + 6] << 8) | b[p + 7]) >>> 0;
      if (!n || p + 10 + n > b.length) break;
      if (id === 'TIT2' || id === 'TPE1') {
        const enc = b[p + 10], raw = b.subarray(p + 11, p + 10 + n);
        const dec = new TextDecoder(enc === 0 ? 'latin1' : enc === 1 ? 'utf-16' : enc === 2 ? 'utf-16be' : 'utf-8');
        const s = dec.decode(raw).replace(/\0/g, ' ').trim();
        if (s) out[id === 'TIT2' ? 'title' : 'artist'] = s;
      }
      p += 10 + n;
    }
    return out;
  } catch (e) { return {}; }
}
function guessFromName(name) {
  let s = name.replace(/\.[^.]+$/, '').replace(/_/g, ' ')
    .replace(/[\[(【][^\])】]*(official|audio|video|lyric|mv|m\/v|가사|음원|hq|hd|320|kbps)[^\])】]*[\])】]/gi, '')
    .replace(/^\s*\d{1,3}[\s.\-]+/, '').replace(/\s+/g, ' ').trim();
  const m = s.split(/\s+[-–—]\s+/);
  return m.length >= 2 ? { artist: m[0].trim(), title: m.slice(1).join(' - ').trim() } : { title: s };
}
let sampleApi = null, sampleWeb = false, sampleAbort = null;
async function fillSampleForm(file) {
  const tag = await readId3(file), g = guessFromName(file.name);
  $('sTitle').value = tag.title || g.title || '';
  $('sArtist').value = tag.artist || (tag.title ? '' : g.artist) || '';
  if (sampleAbort) sampleAbort.abort();
  $('sList').innerHTML = '';
  if (sampleApi) $('sStatus').textContent = '제목과 가수가 맞는지 보고 원곡 찾기를 누르세요.';
}
// 칸은 항상 보이고, Claude를 쓸 수 없으면 버튼을 끄고 이유를 알려 줌
function sampleOff(why) {
  sampleApi = null; $('sFind').disabled = true;
  $('sOff').hidden = false; $('sStatus').textContent = why || '';
}
if (window.claude && window.claude.use) {
  $('sStatus').textContent = 'Claude와 연결하는 중…';
  window.claude.use('sample').then(async s => {
    if (!s) { sampleOff(''); return; }
    sampleApi = s;
    try { sampleWeb = !!(await s.limits()).webSearch; } catch (e) {}
    $('sFind').disabled = false; $('sOff').hidden = true;
    $('sStatus').textContent = $('sTitle').value ? '제목과 가수가 맞는지 보고 원곡 찾기를 누르세요.' : '노래를 넣거나 곡 제목을 직접 적어 주세요.';
  }).catch(() => sampleOff(''));
} else sampleOff('');

const KIND_KO = { sample: '샘플', interpolation: '멜로디 차용', reference: '가사·구절 인용' };
function safeUrl(u) { return typeof u === 'string' && /^https?:\/\//i.test(u) ? u : ''; }
function addLink(parent, url, text) {
  const a = document.createElement('a');
  a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = text;
  parent.appendChild(a);
}
$('sampleForm').addEventListener('submit', async e => {
  e.preventDefault();
  const title = $('sTitle').value.trim(), artist = $('sArtist').value.trim();
  if (!sampleApi) return;
  if (!title) { $('sStatus').textContent = '곡 제목을 적어 주세요.'; $('sTitle').focus(); return; }
  if (sampleAbort) sampleAbort.abort();
  const ac = sampleAbort = new AbortController();
  const btn = $('sFind'); btn.disabled = true;
  $('sList').innerHTML = '';
  $('sStatus').textContent = sampleWeb ? '웹에서 샘플링 정보를 찾는 중… (조금 걸려요)' : '찾는 중…';
  const prompt = `You identify which earlier recordings a song samples.
Song title: ${JSON.stringify(title)}
Artist: ${JSON.stringify(artist || 'unknown')}
${sampleWeb ? 'Search the web (e.g. WhoSampled, Genius credits, Wikipedia, liner notes) to confirm.' : 'Answer from what you know.'}
List only samples you are confident about: direct audio samples, interpolations (re-played melody/lyrics), or clear lyrical references. Do NOT guess. If the song cannot be identified or uses no known samples, return an empty list.
Reply with JSON only, no markdown:
{"identified": true|false, "song": "Artist - Title as identified", "samples": [{"title": "original song title", "artist": "original artist", "year": "release year or empty", "kind": "sample"|"interpolation"|"reference", "part": "Korean, one short sentence: which part of the original is used and where it appears in this song", "url": "https://source page or empty"}], "note": "Korean, one short sentence for the user, e.g. why nothing was found or a caveat"}`;
  try {
    const r = await sampleApi.json(prompt, { webSearch: sampleWeb, signal: ac.signal, modelTier: 'default' });
    if (ac !== sampleAbort) return;
    renderSamples(r || {});
  } catch (err) {
    if (ac !== sampleAbort || (err && err.name === 'AbortError')) return;
    const code = err && err.code;
    if (code === 'not_granted') { sampleOff('Claude 사용을 허락하지 않아서 찾을 수 없어요. 페이지를 새로 고치면 다시 물어봐요.'); return; }
    $('sStatus').textContent = code === 'rate_limited' ? '요청이 많아요. 잠시 뒤에 다시 눌러 주세요.' : '찾지 못했어요. 잠시 뒤에 다시 해 주세요.';
  } finally { if (ac === sampleAbort) btn.disabled = !sampleApi; }
});
function renderSamples(r) {
  const list = Array.isArray(r.samples) ? r.samples.filter(s => s && s.title) : [];
  const ul = $('sList'); ul.innerHTML = '';
  const who = typeof r.song === 'string' && r.song ? `“${r.song}”` : '이 노래';
  if (r.identified === false) $('sStatus').textContent = '어떤 노래인지 못 알아봤어요. 제목과 가수를 정확히 적고 다시 찾아 보세요.';
  else if (!list.length) $('sStatus').textContent = `${who}에서 알려진 샘플링 원곡을 찾지 못했어요.`;
  else $('sStatus').textContent = `${who}에 쓰인 원곡 ${list.length}곡을 찾았어요.` + (sampleWeb ? '' : ' 기억으로 답한 거라 틀릴 수 있어요.');
  if (typeof r.note === 'string' && r.note && (!list.length || r.identified === false)) $('sStatus').textContent += ' ' + r.note;
  for (const s of list) {
    const li = document.createElement('li');
    const head = document.createElement('div');
    const o = document.createElement('span'); o.className = 'orig';
    o.textContent = [s.artist, s.title].filter(Boolean).join(' - ') + (s.year ? ` (${s.year})` : '');
    head.appendChild(o);
    if (KIND_KO[s.kind]) { const k = document.createElement('span'); k.className = 'kind'; k.textContent = KIND_KO[s.kind]; head.appendChild(k); }
    li.appendChild(head);
    if (s.part) { const p = document.createElement('span'); p.className = 'part'; p.textContent = s.part; li.appendChild(p); }
    const u = safeUrl(s.url);
    if (u) addLink(li, u, '출처 보기');
    ul.appendChild(li);
  }
}

/* ---------- 미디로 뽑기 ---------- */
const MODE_KO = { melody: '멜로디', chord: '코드', bass: '베이스' };
const roll = $('roll');
let curX = null, curName = '', midiCache = {}, midiMode = null, midiBusy = false, midiGen = 0, pv = null, dl = null;
const inViewer = !!(window.claude && window.claude.use);
if (inViewer) window.claude.use('downloads').then(d => { dl = d; saveNote(); }).catch(() => {});
function saveNote() {
  $('saveNote').textContent = dl ? '여기서는 zip 파일로 저장돼요. 압축을 풀면 미디 파일(.mid)이 나와요.'
    : inViewer ? '이 화면에서는 저장이 안 될 수 있어요. 따로 배포한 사이트에서는 바로 저장돼요.' : '';
}
function resetMidi(x, name) {
  // 노래가 바뀌면 번호를 올려서, 앞 노래로 하던 계산 결과가 늦게 와도 버리게 함
  stopPreview(); curX = x; curName = name; midiCache = {}; midiMode = null; midiGen++; midiBusy = false;
  $('midiOut').hidden = true;
  $('midiHint').textContent = '어떤 소리를 미디로 뽑을까요?';
  document.querySelectorAll('#modes button').forEach(b => { b.disabled = false; b.setAttribute('aria-pressed', 'false'); });
}
// 박자에 맞추기를 켜면 16분음표 칸에 맞춰 옮김
// 코드는 새로 만든 8마디라서 노래 길이가 아니라 8마디 길이로 그려요
const loopOf = () => (midiMode === 'chord' && midiCache.chord && midiCache.chord.loop) || null;
const spanOf = () => { const l = loopOf(); return l ? l.len : duration; };
function shaped() {
  const notes = midiCache[midiMode] || [], tp = current && current.tempo;
  if (!$('quant').checked || !tp || loopOf()) return notes; // 코드는 이미 박자에 딱 맞아요
  const g = 60 / tp.bpm / 4, o = tp.beatOffset % (60 / tp.bpm);
  return notes.map(n => {
    const s = Math.max(0, Math.round((n.start - o) / g) * g + o);
    return { ...n, start: s, end: Math.max(s + g, Math.round((n.end - o) / g) * g + o) };
  });
}
function drawRoll() {
  const [ctx, w, h] = prep(roll);
  const notes = shaped(), duration = spanOf();
  if (!notes.length || !duration) return;
  const cs = getComputedStyle(document.documentElement), acc = cs.getPropertyValue('--accent').trim(), ink = cs.getPropertyValue('--ink').trim();
  let lo = 127, hi = 0;
  for (const n of notes) { if (n.midi < lo) lo = n.midi; if (n.midi > hi) hi = n.midi; }
  const labels = midiMode === 'chord' && midiCache.chord && midiCache.chord.chords;
  lo -= 2; hi += labels ? 7 : 2;
  const rh = Math.max(2, Math.min(10, (h - 8) / (hi - lo + 1)));
  const now = pv ? pv.ctx.currentTime - pv.t0 : -1;
  for (const n of notes) {
    const x0 = n.start / duration * w, x1 = n.end / duration * w;
    const y = 4 + (hi - n.midi) / (hi - lo + 1) * (h - 8);
    ctx.fillStyle = acc; ctx.globalAlpha = now >= n.start && now < n.end ? 1 : 0.6;
    roundRect(ctx, x0, y, Math.max(2, x1 - x0 - 1), rh, 2);
  }
  ctx.globalAlpha = 1;
  if (labels) {
    ctx.fillStyle = ink; ctx.font = '12px system-ui, sans-serif'; ctx.textBaseline = 'top';
    let lastX = -Infinity;
    for (const c of labels) {
      const x0 = c.start / duration * w + 2;
      if (x0 - lastX < ctx.measureText(c.name).width + 8) continue;
      ctx.globalAlpha = now >= c.start && now < c.end ? 1 : 0.65;
      ctx.fillText(c.name, x0, 6); lastX = x0;
    }
    ctx.globalAlpha = 1;
  }
  if (now >= 0) { ctx.fillStyle = ink; ctx.fillRect(now / duration * w, 0, 1.5, h); }
}
// 마디마다 | 로 나눠서 보여 줘요
function chordText(ch, loop) {
  const bars = [];
  for (const c of ch) (bars[c.bar] || (bars[c.bar] = [])).push(c.name);
  const src = loop && loop.from != null ? `원곡 ${fmtTime(loop.from)}–${fmtTime(loop.to)} 진행을 바탕으로 만든` : '키에 맞춰 만든';
  return `${src} 8마디 코드예요${loop && loop.mood ? ` (${loop.mood})` : ''}: ${bars.map(b => b.join(' ')).join(' | ')}`;
}
function midiInfo() {
  const n = (midiCache[midiMode] || []).length;
  const ch = midiMode === 'chord' && midiCache.chord && midiCache.chord.chords;
  $('midiInfo').textContent = !n ? '음을 찾지 못했어요. 다른 종류를 골라 보세요.'
    : ch ? chordText(ch, midiCache.chord.loop)
    : `${MODE_KO[midiMode]}에서 음 ${n}개를 찾았어요.`;
  $('midiPlay').disabled = $('midiSave').disabled = !n;
  $('dragFl').setAttribute('aria-disabled', String(!n));
}
async function pickMode(mode) {
  if (midiBusy || !curX) return;
  stopPreview(); midiMode = mode;
  document.querySelectorAll('#modes button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
  $('midiOut').hidden = false; saveNote();
  if (!midiCache[mode]) {
    const g = midiGen;
    midiBusy = true; $('midiPlay').disabled = $('midiSave').disabled = true; $('dragFl').setAttribute('aria-disabled', 'true');
    prep(roll);
    const onP = p => { if (g === midiGen) $('midiInfo').textContent = `${MODE_KO[mode]} 음을 찾는 중… ${Math.round(p * 100)}%`; };
    let notes;
    try {
      if (mode === 'bass') notes = bassNotes(current && current.bass);
      else if (mode === 'melody') notes = await runTask({ cmd: 'melody', x: curX, sr: SR }, onP);
      else { const r = await runTask({ cmd: 'chord', x: curX, sr: SR, info: current }, onP); notes = Object.assign(r.notes, { chords: r.chords, loop: r.loop }); }
    } catch (e) { notes = []; }
    if (g !== midiGen) return; // 계산하는 사이에 다른 노래가 들어왔으면 버림
    midiCache[mode] = notes;
    midiBusy = false;
  }
  midiInfo(); drawRoll();
}
$('modes').addEventListener('click', e => { const b = e.target.closest('button[data-mode]'); if (b && !b.disabled) pickMode(b.dataset.mode); });
$('quant').addEventListener('change', () => { stopPreview(); drawRoll(); });
window.addEventListener('resize', drawRoll);
// 다크·라이트가 바뀌면 파형·베이스 띠·피아노 롤을 새 색으로 다시 그림
const redrawForTheme = () => { drawAll(); drawRoll(); };
const themeWatch = new MutationObserver(redrawForTheme);
themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', redrawForTheme);

function stopPreview() {
  if (!pv) return;
  cancelAnimationFrame(pv.raf); try { pv.ctx.close(); } catch (e) {}
  pv = null; $('midiPlay').textContent = '들어보기'; drawRoll();
}
$('midiPlay').addEventListener('click', () => {
  if (pv) { stopPreview(); return; }
  const notes = shaped(); if (!notes.length) return;
  audio.pause(); setPlayIcon(false);
  let ctx;
  try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return; }
  const out = ctx.createGain(); out.gain.value = 0.22; out.connect(ctx.destination);
  const t0 = ctx.currentTime + 0.1; let end = 0;
  for (const n of notes) {
    const o = ctx.createOscillator(), g = ctx.createGain(), s = t0 + n.start, e = t0 + n.end, v = (n.vel || 90) / 127;
    o.type = 'triangle'; o.frequency.value = 440 * Math.pow(2, (n.midi - 69) / 12);
    g.gain.setValueAtTime(0, s); g.gain.linearRampToValueAtTime(v, s + 0.01);
    g.gain.setValueAtTime(v, Math.max(s + 0.01, e - 0.03)); g.gain.linearRampToValueAtTime(0, e);
    o.connect(g).connect(out); o.start(s); o.stop(e + 0.02);
    if (n.end > end) end = n.end;
  }
  pv = { ctx, t0, raf: 0 }; $('midiPlay').textContent = '멈추기';
  const step = () => { if (!pv) return; if (pv.ctx.currentTime - pv.t0 > end + 0.2) { stopPreview(); return; } drawRoll(); pv.raf = requestAnimationFrame(step); };
  pv.raf = requestAnimationFrame(step);
});
function midiFile() {
  const notes = shaped(); if (!notes.length) return null;
  const tp = current && current.tempo, bpm = tp ? tp.bpm : 120;
  const base = ((curName.replace(/\.[^.]+$/, '') || '노래') + '-' + MODE_KO[midiMode]).replace(/[\\/:*?"<>|]/g, '_');
  const bytes = buildMidi(notes, bpm, { origin: tp && !loopOf() ? tp.beatOffset % (60 / bpm) : 0, quantize: $('quant').checked, name: MODE_KO[midiMode] });
  return { base, bytes };
}
// 크롬·엣지는 끌어놓을 때 파일을 함께 건네줄 수 있어요 (FL 스튜디오에 바로 놓기)
$('dragFl').addEventListener('dragstart', e => {
  const f = $('dragFl').getAttribute('aria-disabled') === 'true' ? null : midiFile();
  if (!f) { e.preventDefault(); return; }
  let bin = ''; for (let i = 0; i < f.bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, f.bytes.subarray(i, i + 0x8000));
  const dataUrl = 'data:audio/midi;base64,' + btoa(bin);
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData('DownloadURL', `audio/midi:${f.base}.mid:${dataUrl}`);
  try { e.dataTransfer.items.add(new File([f.bytes], f.base + '.mid', { type: 'audio/midi' })); } catch (err) {}
  e.dataTransfer.setData('text/plain', f.base + '.mid');
});
// 끌 수 없는 경우(키보드·터치)에는 누르면 그냥 저장
$('dragFl').addEventListener('click', () => { if ($('dragFl').getAttribute('aria-disabled') !== 'true') $('midiSave').click(); });
$('dragFl').addEventListener('dragend', e => {
  $('midiInfo').textContent = e.dataTransfer.dropEffect === 'none'
    ? '놓을 곳을 못 찾았어요. FL 스튜디오 창 위에 놓아 주세요. 안 되면 「미디 파일 저장」을 써 주세요.'
    : 'FL 스튜디오에 넣었어요.';
});
$('midiSave').addEventListener('click', async () => {
  const f = midiFile(); if (!f) return;
  const { base, bytes } = f;
  if (dl) {
    try { await dl.save({ filename: base + '.zip', data: zipOne(base + '.mid', bytes) }); $('midiInfo').textContent = '저장했어요. zip을 풀면 미디 파일이 나와요.'; }
    catch (e) { $('midiInfo').textContent = e && e.code === 'declined' ? '저장을 취소했어요.' : '여기서는 저장이 안 돼요. 따로 배포한 사이트에서 저장해 주세요.'; }
    return;
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/midi' }));
  const a = document.createElement('a'); a.href = url; a.download = base + '.mid';
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  $('midiInfo').textContent = inViewer ? '저장을 시도했어요. 파일이 안 받아지면 따로 배포한 사이트에서 저장해 주세요.' : `${base}.mid 파일로 저장했어요.`;
});
$('playBtn').addEventListener('click', stopPreview);

// 처음 화면: 예시 결과
render({
  tempo: { bpm: 128, confidence: 'high' },
  key: { cands: [{ pc: 9, minor: true }], confidence: 'high' },
  bass: { segments: [], summary: [9, 5, 0, 7].map(pc => ({ pc, share: 0.25 })) },
  duration: 0,
}, true);
})();

// ===== 다크 · 라이트 모드 버튼 =====
{
  const root = document.documentElement, btn = document.getElementById('themeBtn');
  const sys = matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => root.dataset.theme ? root.dataset.theme === 'dark' : sys.matches;
  const label = () => { btn.textContent = isDark() ? '라이트' : '다크'; btn.setAttribute('aria-pressed', String(isDark())); };
  // 그림 다시 그리기는 앞 블록이 data-theme 변화를 보고 직접 해요
  try { const t = localStorage.getItem('bpmTheme'); if (t === 'dark' || t === 'light') root.dataset.theme = t; } catch (e) {}
  label();
  btn.addEventListener('click', () => {
    const t = isDark() ? 'light' : 'dark';
    root.dataset.theme = t;
    try { localStorage.setItem('bpmTheme', t); } catch (e) {}
    label();
  });
  sys.addEventListener('change', label);
  new MutationObserver(label).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
}
