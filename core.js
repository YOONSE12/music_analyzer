// ===== 분석 코어: BPM(템포) + 키(조성) =====
// 화면 없이도 돌아가요. analysisCore 함수 하나에 전부 들어 있어서,
// ui.js가 이 함수의 글자를 그대로 백그라운드 작업(Web Worker)으로 띄울 수 있어요.
// (파일을 직접 열었을 때(file://)는 core.js를 Worker로 바로 못 불러서 이렇게 해요.)
function analysisCore() {
const tick = () => new Promise(r => setTimeout(r, 0));
// 음 이름 (코드 이름 붙일 때도 써서 여기에 둠)
const SHARP = ['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'];
const FLAT  = ['C','D♭','D','E♭','E','F','G♭','G','A♭','A','B♭','B'];
const useFlats = k => !!k && (k.minor ? [2, 7, 0, 5, 10, 3] : [5, 10, 3, 8, 1]).includes(k.pc);
const nameOf = (pc, f) => (f ? FLAT : SHARP)[pc];

function hann(n) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1));
  return w;
}

const fftCache = {};
function getFFT(n) {
  if (fftCache[n]) return fftCache[n];
  const levels = Math.round(Math.log2(n));
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0, x = i;
    for (let j = 0; j < levels; j++) { r = (r << 1) | (x & 1); x >>= 1; }
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
  return (fftCache[n] = { rev, cos, sin });
}

// 제자리(in-place) 복소 FFT
function fft(re, im) {
  const n = re.length;
  const { rev, cos, sin } = getFFT(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = i, k = 0; j < i + half; j++, k += step) {
        const l = j + half;
        const tre = re[l] * cos[k] + im[l] * sin[k];
        const tim = im[l] * cos[k] - re[l] * sin[k];
        re[l] = re[j] - tre; im[l] = im[j] - tim;
        re[j] += tre; im[j] += tim;
      }
    }
  }
}

// ---------- 1) 소리가 "새로 터지는" 순간(온셋) 곡선 ----------
const ON_N = 1024, ON_H = 128;
async function onsetEnvelope(x, sr, onProg) {
  const N = ON_N, H = ON_H, nb = N / 2;
  const win = hann(N);
  const frames = Math.max(0, Math.floor((x.length - N) / H) + 1);
  const env = new Float32Array(frames);
  const re = new Float64Array(N), im = new Float64Array(N);
  let prev = new Float64Array(nb), cur = new Float64Array(nb);
  // 200Hz 아래(킥·베이스)가 새로 터지는 건 4배로 쳐요: 박은 보통 킥과 스네어가 만들고, 하이햇은 잘게 쪼개져 있어서
  const kLow = Math.round(200 * N / sr);
  for (let f = 0; f < frames; f++) {
    const o = f * H;
    for (let i = 0; i < N; i++) { re[i] = x[o + i] * win[i]; im[i] = 0; }
    fft(re, im);
    let s = 0;
    for (let k = 1; k < nb; k++) {
      const m = Math.log1p(10 * Math.sqrt(re[k] * re[k] + im[k] * im[k]));
      cur[k] = m;
      const d = m - prev[k];
      if (d > 0) s += k <= kLow ? 4 * d : d;
    }
    env[f] = f === 0 ? 0 : s;
    const t = prev; prev = cur; cur = t;
    if ((f & 511) === 0) { onProg && onProg(f / frames); await tick(); }
  }
  return env;
}

function autocorr(x, maxLag) {
  const n = x.length;
  let P = 1; while (P < 2 * n) P <<= 1;
  const re = new Float64Array(P), im = new Float64Array(P);
  let mean = 0; for (let i = 0; i < n; i++) mean += x[i]; mean /= n;
  for (let i = 0; i < n; i++) re[i] = x[i] - mean;
  fft(re, im);
  for (let k = 0; k < P; k++) { re[k] = re[k] * re[k] + im[k] * im[k]; im[k] = 0; }
  fft(re, im); // 파워 스펙트럼은 실수·대칭이라 정방향 FFT = P × 역FFT
  const L = Math.min(maxLag, n - 1);
  const acf = new Float32Array(L + 1);
  const z = re[0] || 1;
  // 길이 보정(n/(n-l))은 하지 않아요: 긴 간격을 부풀려서 짧은 곡에서 BPM을 절반으로 세게 만들었어요
  for (let l = 0; l <= L; l++) acf[l] = re[l] / z;
  return acf;
}

// ---------- 2) 온셋 곡선의 반복 주기 → BPM ----------
function tempoFromEnvelope(envIn, fps, offsetSec) {
  const n = envIn.length;
  if (n < fps * 1.5) return null;
  const w = Math.max(1, Math.round(0.4 * fps));
  const cs = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cs[i + 1] = cs[i] + envIn[i];
  const e = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - w), b = Math.min(n, i + w + 1);
    e[i] = Math.max(0, envIn[i] - (cs[b] - cs[a]) / (b - a));
  }
  const acf = autocorr(e, Math.round(fps * 40));
  const top = acf.length - 2;
  const at = lag => {
    if (lag >= top) return 0;
    const i = Math.floor(lag), fr = lag - i;
    return acf[i] * (1 - fr) + acf[i + 1] * fr;
  };

  // 거친 탐색: 1~8박 뒤가 모두 잘 겹치는 빠르기를 찾고, 사람이 흔히 느끼는 120 근처를 선호
  let best = 120, bestS = -Infinity;
  for (let bpm = 55; bpm <= 215; bpm += 0.25) {
    const L = 60 * fps / bpm;
    let s = 0;
    for (let k = 1; k <= 8; k++) s += at(k * L) / Math.pow(k, 0.4);
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 118) / 0.6, 2));
    if (s * prior > bestS) { bestS = s * prior; best = bpm; }
  }
  // 셋잇단 하이햇이 많은 곡(트랩 등)은 2/3 빠르기로 잘못 세기 쉬워요.
  // 1.5배 빠르기도 박이 잘 겹치면(선호 없이 비교해서 90% 이상) 그쪽으로 바꿔요.
  const comb = bpm => { const L = 60 * fps / bpm; let s = 0; for (let k = 1; k <= 8; k++) s += at(k * L) / Math.pow(k, 0.4); return s; };
  let up = best * 1.5, upS = -Infinity;
  for (let v = best * 1.47; v <= best * 1.53; v += 0.05) { const s = comb(v); if (s > upS) { upS = s; up = v; } }
  if (up <= 215 && upS >= 0.9 * comb(best)) best = up;
  // 정밀 탐색: 여러 박 뒤까지 겹쳐 보며 소수점 단위로 맞춤
  let fine = best, fineS = -Infinity;
  for (let bpm = best * 0.985; bpm <= best * 1.015; bpm += 0.01) {
    const L = 60 * fps / bpm;
    const K = Math.max(1, Math.min(32, Math.floor(top / L)));
    let s = 0;
    for (let k = 1; k <= K; k++) s += at(k * L);
    s /= K;
    if (s > fineS) { fineS = s; fine = bpm; }
  }
  // 정수에 아주 가까우면 정수로 (대부분의 곡은 정수 BPM)
  const r = Math.round(fine);
  if (Math.abs(fine - r) < 0.12) fine = r;

  // 박자 위치(위상)
  const L = 60 * fps / fine;
  let bestPh = 0, bestSum = -1;
  for (let ph = 0; ph < L; ph += 0.5) {
    let s = 0;
    for (let t = ph; t < n; t += L) s += e[Math.round(t)] || 0;
    if (s > bestSum) { bestSum = s; bestPh = ph; }
  }
  const strength = at(L);
  return {
    bpm: fine,
    strength,
    confidence: strength > 0.3 ? 'high' : strength > 0.15 ? 'mid' : 'low',
    beatOffset: bestPh / fps + offsetSec,
  };
}

// ---------- 3) 어떤 음이 많이 나왔는지(크로마) ----------
async function chromaFromAudio(x, sr, onProg) {
  const N = 8192, H = 2048, df = sr / N;
  const win = hann(N);
  const frames = Math.max(0, Math.floor((x.length - N) / H) + 1);
  const re = new Float64Array(N), im = new Float64Array(N), mag = new Float64Array(N / 2);
  // 27Hz(808 같은 낮은 베이스)부터 1800Hz까지: 더 높은 곳은 대부분 배음이라 키를 헷갈리게 해요
  const kmin = Math.ceil(27 / df), kmax = Math.min(N / 2 - 2, Math.floor(1800 / df));
  const hist = new Float64Array(120); // 10센트 단위, A 기준
  const fh = new Float64Array(120);
  let used = 0;
  // 베이스용: E1(41Hz) ~ G3(196Hz) 후보 음마다 1~4배음 위치의 주파수 칸 범위
  const M0 = 28, M1 = 55, HARM = [1, 0.5, 0.33, 0.25];
  const nb = [];
  for (let m = M0; m <= M1; m++) {
    const f0 = 440 * Math.pow(2, (m - 69) / 12), r = [];
    for (let h = 1; h <= HARM.length; h++) {
      r.push(Math.max(1, Math.floor(f0 * h * Math.pow(2, -0.4 / 12) / df)), Math.ceil(f0 * h * Math.pow(2, 0.4 / 12) / df));
    }
    nb.push(r);
  }
  const bLo = Math.ceil(35 / df), bHi = Math.floor(250 / df);
  const pk = (lo, hi) => { let m = 0; for (let k = lo; k <= hi; k++) if (mag[k] > m) m = mag[k]; return m; };
  // 봉우리 목록 (주파수 낮은 순): 배음 거르기에 써요
  const pF = new Float64Array(N / 2), pM = new Float64Array(N / 2);
  // 이 봉우리가 더 낮은 봉우리의 3·5·6·7·9·10번째 배음이면 빼요.
  // (3배음은 5도 위, 5배음은 장3도 위 음으로 들려서, 그대로 두면 Cm을 Gm으로, 단조를 장조로 잘못 읽어요)
  // 오차는 ±0.4%만 봐요: 평균율 장3도는 5배음과 0.8% 어긋나서, 이렇게 해야 진짜 코드 음은 남아요
  const OVERTONES = [3, 5, 6, 7, 9, 10];
  const isOvertone = (freq, b, np) => {
    for (const h of OVERTONES) {
      const t = freq / h; if (t < 27) break;
      for (let i = 0; i < np && pF[i] <= t * 1.004; i++) if (pF[i] >= t * 0.996 && pM[i] >= 0.1 * b) return true;
    }
    return false;
  };
  const bassFrames = [];
  for (let f = 0; f < frames; f++) {
    const o = f * H;
    let rms = 0;
    for (let i = 0; i < N; i++) { const v = x[o + i]; rms += v * v; re[i] = v * win[i]; im[i] = 0; }
    rms = Math.sqrt(rms / N);
    if (rms > 1e-3) {
      fft(re, im);
      let mmax = 0;
      for (let k = 1; k <= kmax + 1; k++) {
        const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
        mag[k] = m; if (m > mmax) mmax = m;
      }
      const thr = mmax * 0.02;
      fh.fill(0);
      let fmax = 0, np = 0;
      for (let k = Math.max(2, kmin); k <= kmax; k++) {
        const b = mag[k];
        if (b > thr && b > mag[k - 1] && b >= mag[k + 1]) {
          const a = Math.log(mag[k - 1] + 1e-12), c = Math.log(mag[k + 1] + 1e-12), lb = Math.log(b);
          const den = a - 2 * lb + c;
          pF[np] = (k + (den < 0 ? 0.5 * (a - c) / den : 0)) * df; pM[np++] = b;
        }
      }
      for (let j = 0; j < np; j++) {
        const freq = pF[j], b = pM[j];
        if (isOvertone(freq, b, j)) continue;
        const w = Math.pow(b, 1.5); // 큰 소리에 더 무게 (작은 잡음 봉우리 영향 줄임)
        const cents = 1200 * Math.log2(freq / 440);
        const pos = ((cents / 10) % 120 + 120) % 120;
        const i0 = Math.floor(pos) % 120, fr = pos - Math.floor(pos);
        fh[i0] += w * (1 - fr); fh[(i0 + 1) % 120] += w * fr;
      }
      for (let i = 0; i < 120; i++) if (fh[i] > fmax) fmax = fh[i];
      if (fmax > 0) { for (let i = 0; i < 120; i++) hist[i] += fh[i] / fmax; used++; }
      // 베이스: 각 후보 음의 기본음+배음 세기를 더해 음이름(12개)별로 기록
      let bandMax = 0, be = 0;
      for (let k = bLo; k <= bHi; k++) { if (mag[k] > bandMax) bandMax = mag[k]; be += mag[k] * mag[k]; }
      const v = new Float32Array(12);
      for (let i = 0; i < nb.length; i++) {
        const r = nb[i], a = pk(r[0], r[1]);
        if (a < 0.2 * bandMax) continue;
        let s = 0;
        for (let h = 0; h < HARM.length; h++) s += HARM[h] * pk(r[2 * h], r[2 * h + 1]);
        const pc = (M0 + i) % 12;
        if (s > v[pc]) v[pc] = s;
      }
      bassFrames.push({ t: (o + N / 2) / sr, v, e: be });
    } else {
      bassFrames.push({ t: (o + N / 2) / sr, v: null, e: 0 });
    }
    if ((f & 31) === 0) { onProg && onProg(f / frames); await tick(); }
  }
  // 튜닝(440Hz에서 얼마나 어긋났는지) 추정
  let cx = 0, cy = 0;
  for (let b = 0; b < 120; b++) {
    const ang = 2 * Math.PI * (b % 10) / 10;
    cx += hist[b] * Math.cos(ang); cy += hist[b] * Math.sin(ang);
  }
  const off = Math.atan2(cy, cx) / (2 * Math.PI) * 10; // 단위: 10센트 칸
  const chromaA = new Float64Array(12);
  for (let b = 0; b < 120; b++) {
    const d = b - off;
    const s = Math.round(d / 10);
    const dist = Math.abs(d - s * 10);
    chromaA[((s % 12) + 12) % 12] += hist[b] * Math.max(0, 1 - dist / 5);
  }
  const chroma = new Array(12);
  for (let s = 0; s < 12; s++) chroma[(s + 9) % 12] = chromaA[s]; // A 기준 → C 기준
  return { chroma, tuningCents: off * 10, frames: used, bassFrames };
}

// ---------- 4) 음 분포를 장조/단조 표준 패턴과 비교 → 키 ----------
const PROF_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const PROF_MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
function pearson(a, b) {
  const n = a.length;
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma, y = b[i] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}
function keyFromChroma(chroma) {
  const cands = [];
  for (let t = 0; t < 12; t++) {
    for (const minor of [false, true]) {
      const prof = minor ? PROF_MIN : PROF_MAJ;
      const p = new Array(12);
      for (let i = 0; i < 12; i++) p[i] = prof[(i - t + 12) % 12];
      cands.push({ pc: t, minor, r: pearson(chroma, p) });
    }
  }
  cands.sort((a, b) => b.r - a.r);
  const gap = cands[0].r - cands[1].r;
  return { cands, confidence: gap > 0.08 ? 'high' : gap > 0.03 ? 'mid' : 'low' };
}

// ---------- 5) 박마다 베이스 음 → 같은 음끼리 묶어 구간으로 ----------
function bassSegments(bf, tempo, duration) {
  if (!bf.length) return null;
  const period = tempo ? 60 / tempo.bpm : 0.5;
  const t0 = tempo ? tempo.beatOffset % period : 0;
  const bounds = [0];
  for (let t = t0; t < duration - 0.05; t += period) if (t > 0.05) bounds.push(t);
  bounds.push(duration);
  const beats = [];
  let fi = 0;
  for (let i = 0; i < bounds.length - 1; i++) {
    const s = bounds[i], e = bounds[i + 1];
    const acc = new Float64Array(12); let en = 0, cnt = 0;
    while (fi < bf.length && bf[fi].t < s) fi++;
    let j = fi;
    for (; j < bf.length && bf[j].t < e; j++) {
      const f = bf[j]; en += f.e; cnt++;
      if (f.v) for (let p = 0; p < 12; p++) acc[p] += f.v[p];
    }
    if (!cnt) { // 박이 프레임보다 짧으면 가장 가까운 프레임 사용
      const f = bf[Math.min(bf.length - 1, fi)];
      en = f.e; cnt = 1; if (f.v) for (let p = 0; p < 12; p++) acc[p] += f.v[p];
    }
    let best = -1, bv = 0;
    for (let p = 0; p < 12; p++) if (acc[p] > bv) { bv = acc[p]; best = p; }
    beats.push({ s, e, pc: best, en: en / cnt });
  }
  const ens = beats.map(b => b.en).sort((a, b) => a - b);
  const thr = 0.03 * (ens[Math.floor(ens.length * 0.9)] || 0);
  let pcs = beats.map(b => (b.en < thr ? -1 : b.pc));
  // 한 박짜리 튀는 값은 앞뒤에 맞춤
  const sm = pcs.slice();
  for (let i = 1; i < pcs.length - 1; i++) if (pcs[i - 1] === pcs[i + 1] && pcs[i] !== pcs[i - 1]) sm[i] = pcs[i - 1];
  pcs = sm;
  const segments = [];
  for (let i = 0; i < beats.length; i++) {
    const last = segments[segments.length - 1];
    if (last && last.pc === pcs[i]) last.end = beats[i].e;
    else segments.push({ start: beats[i].s, end: beats[i].e, pc: pcs[i] });
  }
  const dur = new Array(12).fill(0); let total = 0;
  for (const s of segments) if (s.pc >= 0) { dur[s.pc] += s.end - s.start; total += s.end - s.start; }
  const summary = dur.map((d, pc) => ({ pc, share: total ? d / total : 0 })).filter(x => x.share > 0).sort((a, b) => b.share - a.share);
  return { segments, summary };
}

async function analyzeSamples(x, sr, onProg) {
  const prog = (a, b) => p => onProg && onProg(a + (b - a) * p);
  const env = await onsetEnvelope(x, sr, prog(0, 0.5));
  const fps = sr / ON_H;
  const tempo = tempoFromEnvelope(env, fps, ON_N / 2 / sr);
  const ch = await chromaFromAudio(x, sr, prog(0.5, 0.8));
  const key = ch.frames > 0 ? keyFromChroma(ch.chroma) : null;
  const bass = (await bassTrack(x, sr, prog(0.8, 1))) || bassSegments(ch.bassFrames, tempo, x.length / sr);
  onProg && onProg(1);
  return { tempo, key, bass, duration: x.length / sr };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { analyzeSamples, keyFromChroma };

// ===== 미디 뽑기: 멜로디(한 음씩) · 코드(여러 음) · 베이스 =====
function medianOf(a) {
  const b = Array.from(a).sort((p, q) => p - q), n = b.length;
  return n ? (n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2) : NaN;
}
function pctl(arr, p) {
  const b = Array.from(arr).filter(v => v > 0).sort((x, y) => x - y);
  return b.length ? b[Math.min(b.length - 1, Math.floor(b.length * p))] : 0;
}

// ---------- 멜로디: 순간마다 음 높이 하나를 찾고(YIN), 같은 음끼리 묶음 ----------
async function melodyNotes(x, sr, onProg) {
  const W = 1024, H = 256, tMin = Math.max(2, Math.floor(sr / 1000)), tMax = Math.ceil(sr / 70);
  const frames = Math.max(0, Math.floor((x.length - W - tMax) / H) + 1);
  const pitch = new Float32Array(frames).fill(NaN), rms = new Float32Array(frames);
  const d = new Float64Array(tMax + 2);
  for (let f = 0; f < frames; f++) {
    const o = f * H;
    let e = 0;
    for (let j = 0; j < W; j++) e += x[o + j] * x[o + j];
    rms[f] = Math.sqrt(e / W);
    if (rms[f] > 0.003) {
      for (let tau = 1; tau <= tMax; tau++) {
        let s = 0;
        for (let j = 0; j < W; j++) { const q = x[o + j] - x[o + j + tau]; s += q * q; }
        d[tau] = s;
      }
      let run = 0;
      for (let tau = 1; tau <= tMax; tau++) { run += d[tau]; d[tau] = run ? d[tau] * tau / run : 1; }
      let tau = -1;
      for (let t = tMin; t <= tMax; t++) {
        if (d[t] < 0.15) { while (t + 1 <= tMax && d[t + 1] < d[t]) t++; tau = t; break; }
      }
      if (tau < 0) {
        let mn = tMin;
        for (let t = tMin; t <= tMax; t++) if (d[t] < d[mn]) mn = t;
        if (d[mn] < 0.3) tau = mn;
      }
      if (tau > 0) {
        let shift = 0;
        if (tau > 1 && tau < tMax) {
          const a = d[tau - 1], b = d[tau], c = d[tau + 1], den = a - 2 * b + c;
          if (den > 0) shift = 0.5 * (a - c) / den;
        }
        pitch[f] = 69 + 12 * Math.log2(sr / (tau + shift) / 440);
      }
    }
    if ((f & 127) === 0) { onProg && onProg(f / frames); await tick(); }
  }
  const loud = pctl(rms, 0.9), gate = 0.08 * loud;
  let cx = 0, cy = 0;
  for (let f = 0; f < frames; f++) {
    if (rms[f] < gate) pitch[f] = NaN;
    if (!isNaN(pitch[f])) { const a = 2 * Math.PI * (pitch[f] - Math.floor(pitch[f])); cx += Math.cos(a); cy += Math.sin(a); }
  }
  const off = Math.atan2(cy, cx) / (2 * Math.PI); // 튜닝 어긋남 (반음 단위)
  const sm = new Float32Array(frames).fill(NaN);
  for (let f = 0; f < frames; f++) {
    const v = [];
    for (let k = Math.max(0, f - 2); k <= Math.min(frames - 1, f + 2); k++) if (!isNaN(pitch[k])) v.push(pitch[k] - off);
    if (v.length >= 3 && !isNaN(pitch[f])) sm[f] = medianOf(v);
  }
  const tOf = f => (f * H + W / 2) / sr;
  const notes = [];
  let cur = null, gap = 0;
  const close = () => {
    if (cur && cur.vals.length >= 4) {
      let e = 0; for (let k = cur.s; k <= cur.e; k++) e += rms[k];
      e /= cur.e - cur.s + 1;
      notes.push({ start: tOf(cur.s), end: tOf(cur.e + 1), midi: Math.round(medianOf(cur.vals)), vel: Math.max(50, Math.min(115, Math.round(60 + 50 * e / (loud || 1)))) });
    }
    cur = null;
  };
  for (let f = 0; f < frames; f++) {
    const p = sm[f];
    if (isNaN(p)) { if (cur && ++gap > 2) close(); continue; }
    if (cur && Math.abs(p - medianOf(cur.vals.slice(-12))) < 0.7) { cur.vals.push(p); cur.e = f; gap = 0; }
    else { close(); cur = { s: f, e: f, vals: [p] }; gap = 0; }
  }
  close();
  // 같은 음이 거의 붙어 있으면 하나로
  const out = [];
  for (const n of notes) {
    const l = out[out.length - 1];
    if (l && l.midi === n.midi && n.start - l.end < 0.04) l.end = n.end; else out.push(n);
  }
  onProg && onProg(1);
  return out.filter(n => n.midi >= 24 && n.midi <= 108);
}

// ---------- 코드: 마디마다 들리는 음 분포와 베이스로 원곡 진행을 찾고, 그걸 바탕으로 8마디 코드를 만들어요 ----------
async function chordNotes(x, sr, info, onProg) {
  info = info || {};
  const N = 4096, H = 1024, df = sr / N, nb = N / 2;
  const win = hann(N);
  const frames = Math.max(0, Math.floor((x.length - N) / H) + 1);
  const kmin = Math.ceil(70 / df), kmax = Math.min(nb - 2, Math.floor(2100 / df));
  const re = new Float64Array(N), im = new Float64Array(N), mag = new Float64Array(nb);
  const F = new Float32Array(frames * 120), E = new Float32Array(frames), hist = new Float64Array(120);
  for (let f = 0; f < frames; f++) {
    const o = f * H;
    let e = 0;
    for (let i = 0; i < N; i++) { const v = x[o + i]; e += v * v; re[i] = v * win[i]; im[i] = 0; }
    E[f] = Math.sqrt(e / N);
    if (E[f] > 1e-3) {
      fft(re, im);
      let mmax = 0;
      for (let k = 1; k <= kmax + 1; k++) { const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]); mag[k] = m; if (k >= kmin && m > mmax) mmax = m; }
      const thr = mmax * 0.03, b0 = f * 120;
      for (let k = kmin; k <= kmax; k++) {
        const b = mag[k];
        if (b > thr && b > mag[k - 1] && b >= mag[k + 1]) {
          const a = Math.log(mag[k - 1] + 1e-12), c = Math.log(mag[k + 1] + 1e-12), lb = Math.log(b);
          const den = a - 2 * lb + c, p = den < 0 ? 0.5 * (a - c) / den : 0;
          const pos = ((1200 * Math.log2((k + p) * df / 440) / 10) % 120 + 120) % 120;
          const i0 = Math.floor(pos) % 120, fr = pos - Math.floor(pos);
          F[b0 + i0] += b * (1 - fr); F[b0 + (i0 + 1) % 120] += b * fr;
          hist[i0] += b * (1 - fr) / mmax; hist[(i0 + 1) % 120] += b * fr / mmax;
        }
      }
    }
    if ((f & 31) === 0) { onProg && onProg(0.8 * f / frames); await tick(); }
  }
  // 튜닝 보정 후 10센트 칸 → 12음
  let cx = 0, cy = 0;
  for (let b = 0; b < 120; b++) { const ang = 2 * Math.PI * (b % 10) / 10; cx += hist[b] * Math.cos(ang); cy += hist[b] * Math.sin(ang); }
  const off = Math.atan2(cy, cx) / (2 * Math.PI) * 10;
  const fold = new Array(120);
  for (let b = 0; b < 120; b++) {
    const d = b - off, s = Math.round(d / 10), w = Math.max(0, 1 - Math.abs(d - s * 10) / 5);
    fold[b] = [(((s % 12) + 12) % 12 + 9) % 12, w]; // A 기준 → C 기준
  }
  // 박 경계
  const dur = x.length / sr, tp = info.tempo;
  const period = tp ? 60 / tp.bpm : 0.5, t0 = tp ? ((tp.beatOffset % period) + period) % period : 0;
  const bounds = [0];
  for (let t = t0; t < dur - 0.05; t += period) if (t > 0.05) bounds.push(t);
  bounds.push(dur);
  const tOf = f => (f * H + N / 2) / sr;
  const B = bounds.length - 1, chroma = [], bEn = new Float64Array(B);
  let fi = 0;
  for (let i = 0; i < B; i++) {
    const c = new Float64Array(12); let cnt = 0;
    while (fi < frames && tOf(fi) < bounds[i]) fi++;
    for (let j = fi; j < frames && tOf(j) < bounds[i + 1]; j++) {
      cnt++; bEn[i] += E[j];
      const b0 = j * 120;
      for (let b = 0; b < 120; b++) if (F[b0 + b]) c[fold[b][0]] += F[b0 + b] * fold[b][1];
    }
    if (cnt) bEn[i] /= cnt;
    let mx = 0; for (let p = 0; p < 12; p++) if (c[p] > mx) mx = c[p];
    let nrm = 0;
    for (let p = 0; p < 12; p++) { c[p] = mx ? Math.log(1 + 20 * c[p] / mx) : 0; nrm += c[p] * c[p]; }
    nrm = Math.sqrt(nrm) || 1;
    for (let p = 0; p < 12; p++) c[p] /= nrm;
    chroma.push(c);
  }
  const quiet = 0.08 * (pctl(bEn, 0.9) || 0);
  // 후보 코드: 장3화음 12개 + 단3화음 12개
  const chords = [];
  for (let r = 0; r < 12; r++) for (const [q, iv] of [['', [0, 4, 7]], ['m', [0, 3, 7]]]) chords.push({ root: r, q, pcs: iv.map(v => (r + v) % 12) });
  const k = info.key && info.key.cands[0];
  const segs = info.bass && info.bass.segments;
  const bassAt = t => { if (!segs) return -1; for (const s of segs) if (t < s.end) return s.pc; return -1; };
  // 마디 첫 박: 소리 색깔과 베이스가 가장 크게 바뀌는 박
  let ph = 0, most = -1;
  for (let c = 0; c < 4; c++) {
    let n = 0, cnt = 0;
    for (let i = c || 4; i < B; i += 4) {
      let dot = 0; for (let p = 0; p < 12; p++) dot += chroma[i][p] * chroma[i - 1][p];
      n += 1 - dot; cnt++;
      const b1 = bassAt((bounds[i] + bounds[i + 1]) / 2), b0 = bassAt((bounds[i - 1] + bounds[i]) / 2);
      if (b1 >= 0 && b0 >= 0 && b1 !== b0) n += 0.5;
    }
    if (cnt && n / cnt > most) { most = n / cnt; ph = c; }
  }
  // 마디마다: 그 마디에 들린 음 분포와 베이스 음으로 코드마다 점수를 매겨요
  const S = chords.length, nBars = Math.max(0, Math.floor((B - ph) / 4)), barScores = [];
  for (let b = 0; b < nBars; b++) {
    const i0 = ph + b * 4, c = new Float64Array(12);
    let en = 0;
    for (let j = 0; j < 4; j++) { const w = j === 0 ? 1.5 : 1; for (let p = 0; p < 12; p++) c[p] += w * chroma[i0 + j][p]; en += bEn[i0 + j]; }
    if (en / 4 < quiet) { barScores.push(null); continue; }
    let nrm = 0; for (let p = 0; p < 12; p++) nrm += c[p] * c[p];
    nrm = Math.sqrt(nrm * 3) || 1;
    // 베이스가 머문 시간 (첫 박은 두 배로)
    const bw = new Float64Array(12), ta = bounds[i0], tb = bounds[i0 + 4], t1 = bounds[i0 + 1];
    let bt = 0;
    if (segs) for (const s of segs) {
      if (s.pc < 0 || s.end <= ta || s.start >= tb) continue;
      const ov = Math.min(s.end, tb) - Math.max(s.start, ta) + Math.max(0, Math.min(s.end, t1) - Math.max(s.start, ta));
      bw[s.pc] += ov; bt += ov;
    }
    const row = new Float64Array(S);
    for (let j = 0; j < S; j++) {
      const ch = chords[j];
      let v = 0; for (const p of ch.pcs) v += c[p];
      v /= nrm;
      if (bt) v += 0.35 * bw[ch.root] / bt + 0.1 * (bw[ch.pcs[1]] + bw[ch.pcs[2]]) / bt;
      row[j] = v;
    }
    barScores.push(row);
  }
  const res = chordLoop(barScores, chords, k, tp ? tp.bpm : 120);
  const notes = res ? res.notes : [];
  const sb = res && res.startBar != null ? ph + res.startBar * 4 : null;
  notes.chords = res ? res.named : [];
  notes.loop = res ? { bars: res.bars, len: res.len, mood: res.mood, from: sb == null ? null : bounds[sb], to: sb == null ? null : bounds[Math.min(B, sb + res.bars * 4)] } : null;
  onProg && onProg(1);
  return notes;
}

// ---------- 8마디 코드 만들기 ----------
// bars: 마디마다 코드 24개의 점수(조용한 마디는 null) · k: 키 · bpm: 빠르기
// 1) 키 안의 코드 중에서 마디마다 가장 어울리는 코드를 고르고 (같은 코드가 이어지면 살짝 감점)
// 2) 코드가 잘 움직이면서 곡에서 되풀이되는 8마디를 고르고
// 3) 장조/단조·빠르기에 맞춰 7th·9th를 입혀  4) 0초부터 시작하는 8마디 블록 화음으로
function chordLoop(bars, chords, k, bpm) {
  const S = chords.length, n = bars.length, BARS = 8, STAY = 0.1;
  const idOf = (root, q) => (((root % 12) + 12) % 12) * 2 + (q === 'm' ? 1 : 0);
  let cand = chords.map((c, i) => i);
  if (k) {
    const list = k.minor ? [[0, 'm'], [3, ''], [5, 'm'], [7, 'm'], [7, ''], [8, ''], [10, '']] : [[0, ''], [2, 'm'], [4, 'm'], [5, ''], [7, ''], [9, 'm']];
    cand = list.map(([d, q]) => idOf(k.pc + d, q));
  }
  // 곡 전체를 한 번에 봐서 마디마다 코드 정하기
  const C = cand.length, back = [];
  let prev = null;
  for (let b = 0; b < n; b++) {
    const row = bars[b], cur = new Float64Array(C), bk = new Int16Array(C);
    if (!prev) { for (let j = 0; j < C; j++) { cur[j] = row ? row[cand[j]] : 0; bk[j] = j; } }
    else {
      let b1 = 0, b2 = -1;
      for (let j = 1; j < C; j++) if (prev[j] > prev[b1]) { b2 = b1; b1 = j; } else if (b2 < 0 || prev[j] > prev[b2]) b2 = j;
      for (let j = 0; j < C; j++) {
        if (!row) { cur[j] = prev[j]; bk[j] = j; continue; }
        const o = j === b1 ? b2 : b1, stay = prev[j] - STAY, jump = o >= 0 ? prev[o] : -Infinity;
        if (stay >= jump) { cur[j] = stay + row[cand[j]]; bk[j] = j; } else { cur[j] = jump + row[cand[j]]; bk[j] = o; }
      }
    }
    back.push(bk); prev = cur;
  }
  const seq = new Array(n);
  if (n) {
    let bi = 0; for (let j = 1; j < C; j++) if (prev[j] > prev[bi]) bi = j;
    for (let b = n - 1; b >= 0; b--) { seq[b] = bars[b] ? cand[bi] : S; bi = back[b][bi]; }
  }
  // 8마디 고르기: 코드가 많이 움직이고, 다른 곳에서도 되풀이되는 구간
  let start = 0, top = -Infinity;
  const tonic = k ? idOf(k.pc, k.minor ? 'm' : '') : -1;
  for (let s = 0; s + BARS <= n; s++) {
    let empty = 0, moves = 0, rep = 0, cnt = 0;
    for (let j = 0; j < BARS; j++) { if (seq[s + j] === S) empty++; else if (seq[s + j] !== seq[s + (j + BARS - 1) % BARS]) moves++; }
    for (let t = 0; t + BARS <= n; t++) {
      if (Math.abs(t - s) < BARS) continue;
      let m = 0;
      for (let j = 0; j < BARS; j++) if (seq[s + j] !== S && seq[s + j] === seq[t + j]) m++;
      rep += m / BARS; cnt++;
    }
    const sc = (cnt ? rep / cnt : 0) + 0.8 * moves / BARS - 2 * empty / BARS + (seq[s] === tonic ? 0.05 : 0);
    if (sc > top) { top = sc; start = s; }
  }
  let win = [], startBar = null;
  const src = j => (n >= BARS ? start + j : j % n);
  if (seq.some(v => v !== S)) {
    for (let j = 0; j < BARS; j++) win.push(seq[src(j)]);
    startBar = n >= BARS ? start : 0;
    // 빈 마디는 앞 코드로 채워요
    for (let j = 0; j < BARS; j++) if (win[j] === S) { let q = j; for (let m = 0; m < BARS && win[q] === S; m++) q = (q + BARS - 1) % BARS; win[j] = win[q]; }
    // 같은 코드가 세 마디째 이어지면, 그 마디에 두 번째로 어울리는 코드로 바꿔요
    for (let j = 2; j < BARS; j++) if (win[j] === win[j - 1] && win[j] === win[j - 2]) {
      const row = bars[src(j)]; if (!row) continue;
      let alt = -1;
      for (const id of cand) if (id !== win[j] && (alt < 0 || row[id] > row[alt])) alt = id;
      if (alt >= 0) win[j] = alt;
    }
  } else {
    // 코드를 못 들었으면 키에서 가장 흔한 진행으로
    if (!k) return null;
    const tpl = k.minor ? [[0, 'm'], [8, ''], [3, ''], [10, '']] : [[0, ''], [7, ''], [9, 'm'], [5, '']];
    for (let j = 0; j < BARS; j++) { const [d, q] = tpl[j % 4]; win.push(idOf(k.pc + d, q)); }
  }
  // 분위기: 느리면 9th까지, 보통이면 7th, 빠르면 3화음 그대로
  const tier = bpm < 96 ? 0 : bpm <= 128 ? 1 : 2;
  const IV = { '': [0, 4, 7], m: [0, 3, 7], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], 7: [0, 4, 7, 10], maj9: [0, 4, 7, 11, 14], m9: [0, 3, 7, 10, 14] };
  const colour = ch => {
    if (!k || tier === 2) return ch.q;
    const d = (ch.root - k.pc + 12) % 12, slow = tier === 0;
    if (!k.minor) {
      if (ch.q === 'm') return d === 9 && slow ? 'm9' : 'm7';
      return d === 0 ? (slow ? 'maj9' : 'maj7') : d === 5 ? 'maj7' : '';
    }
    if (ch.q === 'm') return d === 0 && slow ? 'm9' : 'm7';
    return d === 3 || d === 8 ? 'maj7' : d === 7 ? '7' : d === 10 && slow ? '7' : '';
  };
  // 음 배치: 근음은 낮게, 위 화음은 앞 코드와 가깝게 (7th·9th는 위에서 근음을 빼요)
  // 같은 코드가 이어질 때는 똑같은 자리를 피해서 소리가 조금이라도 움직이게 해요
  const voice = (pcs, prev, avoid) => {
    let best = null, bd = Infinity;
    for (let inv = 0; inv < pcs.length; inv++) for (let oct = 4; oct <= 6; oct++) {
      const v = []; let b = oct * 12 + pcs[inv];
      for (let q = 0; q < pcs.length; q++) { const pc = pcs[(inv + q) % pcs.length]; while (b % 12 !== pc) b++; v.push(b); b++; }
      const lo = v[0], hi = v[v.length - 1];
      if (lo < 52 || hi > 81 || (avoid && prev && v.join() === prev.join())) continue;
      const mean = v.reduce((a, m) => a + m, 0) / v.length;
      const d = (prev ? Math.abs(hi - prev[prev.length - 1]) + 0.5 * Math.abs(lo - prev[0]) : 0) + 0.2 * Math.abs(mean - 64);
      if (d < bd) { bd = d; best = v; }
    }
    return best || pcs.map(pc => 60 + pc);
  };
  const fl = useFlats(k), beat = 60 / bpm, notes = [], named = [];
  let prevV = null;
  for (let b = 0; b < BARS; b++) {
    const ch = chords[win[b]], q = colour(ch);
    const pcs = IV[q].map(v => (ch.root + v) % 12);
    prevV = voice(pcs.length > 3 ? pcs.slice(1) : pcs, prevV, b > 0 && win[b] === win[b - 1]);
    const st = b * 4 * beat, en = (b + 1) * 4 * beat;
    named.push({ start: st, end: en, name: nameOf(ch.root, fl) + q, bar: b });
    notes.push({ start: st, end: en, midi: 40 + ((ch.root - 4 + 12) % 12), vel: 88 });
    for (const m of prevV) notes.push({ start: st, end: en, midi: m, vel: 78 });
  }
  notes.sort((a, b) => a.start - b.start || a.midi - b.midi);
  const mood = !k ? '' : (k.minor ? '단조' : '장조') + ' · ' + ['느린 곡이라 7th·9th를 넣었어요', '보통 빠르기라 7th를 넣었어요', '빠른 곡이라 3화음으로 깔끔하게 했어요'][tier];
  return { notes, named, bars: BARS, len: BARS * 4 * beat, startBar, mood };
}

// ---------- 베이스: 이미 찾은 베이스 진행을 그대로 음표로 ----------
function bassNotes(bass) {
  if (!bass) return [];
  return bass.segments.filter(s => s.pc >= 0).map(s => ({ start: s.start, end: s.end, midi: 28 + ((s.pc - 4 + 12) % 12), vel: 96 }));
}

// ---------- 미디 파일 만들기 ----------
function buildMidi(notes, bpm, opts) {
  opts = opts || {};
  const PPQ = 480, origin = opts.origin || 0, q = PPQ / 4;
  const tk = t => Math.max(0, Math.round((t - origin) * bpm / 60 * PPQ));
  const byPitch = new Map();
  for (const n of notes) {
    let s = tk(n.start), e = tk(n.end);
    if (opts.quantize) { s = Math.round(s / q) * q; e = Math.max(s + q, Math.round(e / q) * q); }
    if (e <= s) e = s + 30;
    if (!byPitch.has(n.midi)) byPitch.set(n.midi, []);
    byPitch.get(n.midi).push({ s, e, v: n.vel || 90 });
  }
  const ev = [];
  for (const [m, list] of byPitch) {
    list.sort((a, b) => a.s - b.s);
    for (let i = 0; i < list.length; i++) {
      const n = list[i], nx = list[i + 1];
      if (nx && nx.s <= n.s) continue;           // 같은 자리에 겹친 음은 하나만
      if (nx && n.e > nx.s) n.e = nx.s;          // 같은 음이 겹치지 않게
      ev.push([n.s, 1, m, n.v], [n.e, 0, m, 0]);
    }
  }
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = [];
  const vlq = v => { const b = [v & 0x7f]; while ((v >>= 7) > 0) b.unshift((v & 0x7f) | 0x80); out.push(...b); };
  const us = Math.round(60000000 / bpm);
  out.push(0, 0xff, 0x51, 0x03, (us >> 16) & 255, (us >> 8) & 255, us & 255);
  out.push(0, 0xff, 0x58, 0x04, 4, 2, 24, 8);
  if (opts.name) { const nb = Array.from(new TextEncoder().encode(opts.name)).slice(0, 120); out.push(0, 0xff, 0x03); vlq(nb.length); out.push(...nb); }
  let last = 0;
  for (const [t, on, m, v] of ev) { vlq(t - last); last = t; out.push(on ? 0x90 : 0x80, m, v); }
  out.push(0, 0xff, 0x2f, 0);
  const len = out.length;
  const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, PPQ >> 8, PPQ & 255, 0x4d, 0x54, 0x72, 0x6b, (len >>> 24) & 255, (len >> 16) & 255, (len >> 8) & 255, len & 255];
  return new Uint8Array(head.concat(out));
}

// ---------- 파일 하나를 담은 zip (압축 없이 담기만) ----------
function zipOne(name, data) {
  const table = zipOne.t || (zipOne.t = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })());
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = table[(crc ^ data[i]) & 255] ^ (crc >>> 8);
  crc = (crc ^ 0xffffffff) >>> 0;
  const nm = new TextEncoder().encode(name), n = data.length;
  const u16 = v => [v & 255, (v >> 8) & 255], u32 = v => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
  const common = [...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(n), ...u32(n), ...u16(nm.length), ...u16(0)];
  const local = [0x50, 0x4b, 3, 4, ...common, ...nm];
  const central = [0x50, 0x4b, 1, 2, ...u16(20), ...common, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(0), ...nm];
  const end = [0x50, 0x4b, 5, 6, 0, 0, 0, 0, ...u16(1), ...u16(1), ...u32(central.length), ...u32(local.length + n), ...u16(0)];
  const out = new Uint8Array(local.length + n + central.length + end.length);
  out.set(local, 0); out.set(data, local.length); out.set(central, local.length + n); out.set(end, local.length + n + central.length);
  return out;
}

if (typeof module !== 'undefined' && module.exports) Object.assign(module.exports, { melodyNotes, chordNotes, chordLoop, bassNotes, buildMidi, zipOne });

// ===== 베이스 따라가기 (정밀판) =====
// 1) 낮은 음역만 잘게(0.05초 간격) 보고  2) 드럼처럼 짧게 치고 사라지는 소리는 걸러내고
// 3) 순간마다 가장 그럴듯한 베이스 음을 고른 뒤  4) 음이 너무 자주 튀지 않게 이어 붙임
async function bassTrack(x, sr, onProg) {
  const N = 2048, H = 512, df = sr / N;
  const win = hann(N);
  const frames = Math.max(0, Math.floor((x.length - N) / H) + 1);
  if (frames < 8) return null;
  const KB = Math.min(N / 2 - 2, Math.ceil(800 / df)), kLo = Math.max(2, Math.floor(33 / df));
  const re = new Float64Array(N), im = new Float64Array(N);
  const spec = [];
  for (let f = 0; f < frames; f++) {
    const o = f * H;
    for (let i = 0; i < N; i++) { re[i] = x[o + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const m = new Float32Array(KB + 2);
    for (let k = 0; k <= KB + 1; k++) m[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
    spec.push(m);
    if ((f & 63) === 0) { onProg && onProg(0.8 * f / frames); await tick(); }
  }
  const M0 = 28, M1 = 59, W = [1, 0.6, 0.4, 0.3], SIL = 12;
  const sal = [], energy = new Float32Array(frames);
  const mag = new Float32Array(KB + 2), buf = new Float32Array(5), cand = new Float32Array(M1 - M0 + 1), has1 = new Uint8Array(M1 - M0 + 1);
  for (let f = 0; f < frames; f++) {
    // 시간 방향 중간값: 길게 이어지는 소리(베이스)만 남고 킥 드럼 같은 순간 소리는 빠짐
    for (let k = 0; k <= KB + 1; k++) {
      for (let j = 0; j < 5; j++) buf[j] = spec[Math.min(frames - 1, Math.max(0, f - 2 + j))][k];
      buf.sort(); mag[k] = buf[2];
    }
    let mx = 0, en = 0;
    const kE = Math.floor(260 / df);
    for (let k = kLo; k <= KB; k++) { if (mag[k] > mx) mx = mag[k]; if (k <= kE) en += mag[k] * mag[k]; }
    energy[f] = en;
    cand.fill(0); has1.fill(0);
    for (let k = kLo; k <= KB; k++) {
      const b = mag[k];
      if (b < 0.06 * mx || b <= mag[k - 1] || b < mag[k + 1]) continue;
      const a = Math.log(mag[k - 1] + 1e-9), c = Math.log(mag[k + 1] + 1e-9), lb = Math.log(b), den = a - 2 * lb + c;
      const fr = (k + (den < 0 ? 0.5 * (a - c) / den : 0)) * df;
      for (let h = 1; h <= 4; h++) {
        const mf = 69 + 12 * Math.log2(fr / h / 440), m = Math.round(mf);
        if (m < M0 || m > M1 || Math.abs(mf - m) > 0.35) continue;
        cand[m - M0] += W[h - 1] * b;
        if (h === 1) has1[m - M0] = 1;
      }
    }
    const v = new Float32Array(12);
    for (let i = 0; i < cand.length; i++) if (has1[i]) {
      // 높은 음일수록 베이스가 아닐 가능성이 커서 점수를 조금 깎음
      const m = M0 + i, s = cand[i] * (m <= 45 ? 1 : 1 - 0.5 * (m - 45) / 14), pc = m % 12;
      if (s > v[pc]) v[pc] = s;
    }
    sal.push(v);
    if ((f & 63) === 0) { onProg && onProg(0.8 + 0.2 * f / frames); await tick(); }
  }
  // 가장 자연스러운 흐름 찾기 (음을 바꿀 때마다 벌점)
  const eThr = 0.03 * pctl(energy, 0.9), PEN = 1.3;
  const score = new Float32Array(13), next = new Float32Array(13), back = [];
  for (let f = 0; f < frames; f++) {
    let vm = 0; for (let p = 0; p < 12; p++) if (sal[f][p] > vm) vm = sal[f][p];
    const quiet = energy[f] < eThr || vm === 0;
    let bi = 0; for (let s = 1; s < 13; s++) if (score[s] > score[bi]) bi = s;
    const bp = new Uint8Array(13);
    for (let s = 0; s < 13; s++) {
      const em = s === SIL ? (quiet ? 1 : 0.2) : (quiet ? 0 : sal[f][s] / vm);
      if (score[s] >= score[bi] - PEN) { next[s] = score[s] + em; bp[s] = s; }
      else { next[s] = score[bi] - PEN + em; bp[s] = bi; }
    }
    score.set(next); back.push(bp);
  }
  let st = 0; for (let s = 1; s < 13; s++) if (score[s] > score[st]) st = s;
  const path = new Int8Array(frames);
  for (let f = frames - 1; f >= 0; f--) { path[f] = st; st = back[f][st]; }
  const tOf = f => f * H / sr + N / 2 / sr - H / 2 / sr;
  const dur = x.length / sr, raw = [];
  for (let f = 0; f < frames; f++) {
    const pc = path[f] === SIL ? -1 : path[f], l = raw[raw.length - 1];
    if (l && l.pc === pc) l.n++; else raw.push({ f, n: 1, pc });
  }
  // 아주 짧은 조각(0.1초 미만)은 앞 구간에 붙임
  const segs = [];
  for (const r of raw) {
    const l = segs[segs.length - 1];
    if (l && (r.n < 3 || l.pc === r.pc)) l.n += r.n; else segs.push({ ...r });
  }
  const segments = segs.map((s, i) => ({ start: i === 0 ? 0 : tOf(s.f), end: i === segs.length - 1 ? dur : tOf(s.f + s.n), pc: s.pc }));
  const d = new Array(12).fill(0); let total = 0;
  for (const s of segments) if (s.pc >= 0) { d[s.pc] += s.end - s.start; total += s.end - s.start; }
  const summary = d.map((v, pc) => ({ pc, share: total ? v / total : 0 })).filter(v => v.share > 0.005).sort((a, b) => b.share - a.share);
  onProg && onProg(1);
  return { segments, summary };
}
if (typeof module !== 'undefined' && module.exports) Object.assign(module.exports, { bassTrack });

// 무거운 계산 한 가지를 실행 (화면 쪽과 백그라운드 작업이 같이 씀)
async function runAnalysisTask(m, onProg) {
  if (m.cmd === 'analyze') return analyzeSamples(m.x, m.sr, onProg);
  if (m.cmd === 'melody') return melodyNotes(m.x, m.sr, onProg);
  if (m.cmd === 'chord') { const n = await chordNotes(m.x, m.sr, m.info, onProg); return { notes: Array.from(n), chords: n.chords, loop: n.loop }; }
  throw new Error('unknown task');
}
// 백그라운드 작업(Web Worker)으로 실행될 때: 메시지를 받아 계산하고 결과를 돌려줌
if (typeof window === 'undefined' && typeof importScripts === 'function') {
  self.onmessage = async ({ data: m }) => {
    let last = 0;
    const prog = p => { const now = Date.now(); if (now - last > 50 || p >= 1) { last = now; self.postMessage({ id: m.id, p }); } };
    try { self.postMessage({ id: m.id, r: await runAnalysisTask(m, prog) }); }
    catch (e) { self.postMessage({ id: m.id, err: String((e && e.message) || e) }); }
  };
}
// 화면(ui.js)에서 쓰는 것만 내보내요
return { SHARP, nameOf, useFlats, bassNotes, buildMidi, zipOne, runAnalysisTask };
}
const { SHARP, nameOf, useFlats, bassNotes, buildMidi, zipOne, runAnalysisTask } = analysisCore();
