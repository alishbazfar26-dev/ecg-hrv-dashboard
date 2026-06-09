// /**
//  * Telemetry Dashboard — app.js (Definitive)
//  * Key fix: measure container heights before Plotly render to prevent overflow.
//  */

// ─── State ────────────────────────────────────────────────────────────────────
const state = {
  ecgTime: null, ecgAmp: null,
  fs: 250,
  peaks: [], beats: [],
  selectedRange: [0, 30],
  filename: 'sample_ecg.csv',
  thresholdPct: 0.40,
  minBeatDistMs: 350
};

// ─── Plotly Config (defined once) ──────────────────────────────────────────────
const CFG = {
  responsive: false,
  displayModeBar: true,
  displaylogo: false,
  modeBarButtonsToRemove: ['toImage','lasso2d','select2d','resetScale2d','autoScale2d']
};

const C = {
  bg:      'rgba(0,0,0,0)',
  plot:    'rgba(5, 10, 25, 0.55)',
  grid:    '#182038',
  text:    '#6a7e9e',
  cyan:    '#00d4ff',
  teal:    '#00e5a0',
  purple:  '#b06eff',
  pink:    '#ff5fa0',
  red:     '#ff4d6d',
  yellow:  '#ffd166',
  ecg:     '#aabcd8'
};

// Map chart wrapper IDs to Plotly div IDs
const CHARTS = {
  'ecg-wrap':              'ecg-chart',
  'poincare-local-wrap':   'poincare-local-chart',
  'psd-wrap':              'psd-chart',
  'segment-wrap':          'segment-chart',
  'poincare-global-wrap':  'poincare-global-chart'
};

// ─── Init ─────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  initUI();
  loadDefaultSample();

  // On resize: re-render all charts with updated heights
  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (state.beats.length) updateAll(); }, 200);
  });
});

// ─── Container Height Helper ──────────────────────────────────────────────────
function getH(wrapperId) {
  const el = document.getElementById(wrapperId);
  if (!el) return 160;
  const h = el.getBoundingClientRect().height;
  return Math.max(60, Math.floor(h));
}

// ─── Plotly Base Config ───────────────────────────────────────────────────────
function baseLayout(wrapperId, overrides = {}) {
  return Object.assign({
    paper_bgcolor: C.bg,
    plot_bgcolor:  C.plot,
    margin: { l: 44, r: 8, t: 6, b: 28, pad: 0 },
    height: getH(wrapperId),
    autosize: false,
    font: { family: 'Inter, sans-serif', color: C.text, size: 10 },
    xaxis: {
      gridcolor: C.grid, linecolor: C.grid, zeroline: false,
      tickfont: { size: 9 }
    },
    yaxis: {
      gridcolor: C.grid, linecolor: C.grid, zeroline: false,
      tickfont: { size: 9 }
    },
    hoverlabel: {
      bgcolor: '#0c1526', bordercolor: C.cyan,
      font: { family: 'Inter', size: 10 }
    },
    modebar: {
      bgcolor: 'rgba(0,0,0,0)', color: '#384055', activecolor: C.cyan,
      orientation: 'v'
    }
  }, overrides);
}

function initUI() {
    document.getElementById('btn-export').addEventListener('click', exportCSV);
    document.getElementById('file-upload').addEventListener('change', handleUpload);
    document.getElementById('btn-load-sample').addEventListener('click', loadDefaultSample);
    document.getElementById('btn-reset').addEventListener('click', () => {
        if (state.ecgAmp) { toast('Resetting annotations…'); processSignal(); }
    });
    document.getElementById('btn-save-footprint').addEventListener('click', saveFootprint);
    document.getElementById('btn-clear-footprint').addEventListener('click', clearFootprint);

    const slT = document.getElementById('slider-threshold');
    const slD = document.getElementById('slider-min-dist');
    slT.addEventListener('input', e => { state.thresholdPct = e.target.value/100; document.getElementById('val-threshold').textContent = e.target.value + '%'; });
    slT.addEventListener('change', () => { if (state.ecgAmp) processSignal(); });
    slD.addEventListener('input', e => { state.minBeatDistMs = +e.target.value; document.getElementById('val-min-dist').textContent = e.target.value + ' ms'; });
    slD.addEventListener('change', () => { if (state.ecgAmp) processSignal(); });
}

// ─── Loader ───────────────────────────────────────────────────────────────────
function showLoader(msg) {
  document.getElementById('loading-message').textContent = msg || 'Analyzing…';
  document.getElementById('loading-overlay').classList.add('on');
}
function hideLoader() {
  document.getElementById('loading-overlay').classList.remove('on');
}

// ─── Toast ────────────────────────────────────────────────────────────────────
function toast(msg, err = false) {
  const el = document.getElementById('toast');
  document.getElementById('toast-msg').textContent = msg;
  el.classList.toggle('err', err);
  el.classList.add('on');
  setTimeout(() => el.classList.remove('on'), 3200);
}

// ─── Data Loading ─────────────────────────────────────────────────────────────
async function loadDefaultSample() {
  showLoader('Loading sample ECG…');
  try {
    const r = await fetch(`${window.location.origin}/sample_ecg.csv`);
    if (!r.ok) throw new Error('Cannot fetch sample_ecg.csv — is the server running?');
    state.filename = 'sample_ecg.csv';
    loadCSV(await r.text());
    toast('Sample loaded ✓');
  } catch (e) { toast(e.message, true); hideLoader(); }
}

function handleUpload(e) {
  const f = e.target.files[0]; if (!f) return;
  state.filename = f.name;
  showLoader(`Reading ${f.name}…`);
  const reader = new FileReader();
  reader.onload = ev => { loadCSV(ev.target.result); toast(`Loaded ${f.name} ✓`); };
  reader.onerror = () => { toast('File read error', true); hideLoader(); };
  reader.readAsText(f);
}

function loadCSV(csv) {
  showLoader('Parsing CSV…');
  const lines = csv.split(/\r?\n/);
  if (lines.length < 10) { toast('Invalid CSV', true); hideLoader(); return; }
  const hdr = lines[0];
  const d = hdr.includes('\t') ? '\t' : hdr.includes(';') ? ';' : ',';
  const cols = hdr.split(d).map(c => c.trim().toLowerCase());
  let ti = cols.findIndex(c => c.includes('time') || c === 't');
  let ai = cols.findIndex(c => c.includes('amp') || c.includes('ecg') || c.includes('mv') || c === 'v');
  if (ti < 0) ti = 0;
  if (ai < 0) ai = cols.length > 1 ? 1 : 0;
  const ts = [], amps = [];
  for (let i = 1; i < lines.length; i++) {
    const p = lines[i].trim().split(d);
    if (p.length <= Math.max(ti, ai)) continue;
    const t = parseFloat(p[ti]), a = parseFloat(p[ai]);
    if (!isNaN(t) && !isNaN(a)) { ts.push(t); amps.push(a); }
  }
  if (amps.length < 100) { toast('Not enough data', true); hideLoader(); return; }
  state.ecgTime = new Float64Array(ts);
  state.ecgAmp  = new Float64Array(amps);
  let dtSum = 0; const ns = Math.min(1000, ts.length - 1);
  for (let i = 0; i < ns; i++) dtSum += ts[i+1] - ts[i];
  state.fs = Math.round(1 / (dtSum / ns));
  const dur = ts[ts.length - 1];
  state.selectedRange = [0, Math.min(30, dur)];
  const m = Math.floor(dur/60), s = Math.floor(dur%60);
  document.getElementById('lbl-filename').textContent = state.filename;
  document.getElementById('lbl-details').textContent  = `${state.fs} Hz · ${m}:${String(s).padStart(2,'0')}`;
  processSignal();
}

// ─── Peak Detection ───────────────────────────────────────────────────────────
function processSignal() {
  showLoader('Detecting R-peaks (Pan-Tompkins)…');
  setTimeout(() => {
    try {
      const raw = detectRPeaks(state.ecgAmp, state.fs);
      const minD = Math.round((state.minBeatDistMs / 1000) * state.fs);
      const filt = [];
      for (const p of raw)
        if (!filt.length || p - filt[filt.length-1] >= minD) filt.push(p);
      state.peaks = filt;
      state.beats  = extractRRIntervals(filt, state.fs);
      updateAll();
      hideLoader();
    } catch (e) { console.error(e); toast('Error: ' + e.message, true); hideLoader(); }
  }, 30);
}

// ─── Full Render ──────────────────────────────────────────────────────────────
function updateAll() {
  if (!state.beats.length) return;
  const globalHRV = analyzeHRV(state.beats);
  const lBeats    = beatsIn(state.selectedRange);
  const localHRV  = lBeats.length >= 5 ? analyzeHRV(lBeats) : null;
  const segments  = computeSegmentwiseHRV(state.beats, 120, 5);
  updateKPIs(globalHRV);
  updateTable(globalHRV, localHRV);
  updateBadges(localHRV || globalHRV);
  drawECG();
  drawLocalPoincare(localHRV ? lBeats : state.beats, localHRV);
  drawPSD(localHRV || globalHRV);
  drawSegment(segments);

}

// Local-only update (on zoom)
function updateLocal() {
  const lBeats   = beatsIn(state.selectedRange);
  const localHRV = lBeats.length >= 5 ? analyzeHRV(lBeats) : null;
  const globalHRV = analyzeHRV(state.beats);
  updateTable(globalHRV, localHRV);
  updateBadges(localHRV || globalHRV);
  updateWindowLabel();
  drawLocalPoincare(localHRV ? lBeats : state.beats, localHRV);
  drawPSD(localHRV || globalHRV);
}

function beatsIn([t0, t1]) {
  return state.beats.filter(b => b.time >= t0 && b.time <= t1);
}

// ─── KPIs ────────────────────────────────────────────────────────────────────
function updateKPIs(h) {
  const s = (id, v, f) => { const el = document.getElementById(id); if (el) el.textContent = (v != null && !isNaN(v)) ? f(v) : '—'; };
  s('kpi-hr',     h.time.hr,         v => v.toFixed(0));
  s('kpi-sdnn',   h.time.sdnn,       v => v.toFixed(1));
  s('kpi-rmssd',  h.time.rmssd,      v => v.toFixed(1));
  s('kpi-pnn50',  h.time.pnn50,      v => v.toFixed(1)+'%');
  s('kpi-lfhf',   h.frequency.ratio, v => v.toFixed(3));
  s('kpi-sd1',    h.poincare.sd1,    v => v.toFixed(1));
  s('kpi-sd2',    h.poincare.sd2,    v => v.toFixed(1));
  s('kpi-sampen', h.entropy.sampEn,  v => v.toFixed(3));
  updateWindowLabel();
  const pc = document.getElementById('lbl-peaks-count');
  if (pc) pc.textContent = `${state.beats.length} beats`;
}

function updateWindowLabel() {
  const el = document.getElementById('kpi-window');
  if (el) el.textContent = `View: ${state.selectedRange[0].toFixed(1)}–${state.selectedRange[1].toFixed(1)} s`;
}

function updateBadges(h) {
  const el = document.getElementById('lbl-lfhf-ratio');
  if (el && h) el.textContent = `LF/HF = ${h.frequency.ratio.toFixed(3)}`;
}

// ─── Table ────────────────────────────────────────────────────────────────────
const METRICS = [
  { id:'meanRR',     g:h=>h.time.meanRR,       f:v=>v.toFixed(1) },
  { id:'hr',         g:h=>h.time.hr,           f:v=>v.toFixed(0) },
  { id:'sdnn',       g:h=>h.time.sdnn,         f:v=>v.toFixed(1) },
  { id:'rmssd',      g:h=>h.time.rmssd,        f:v=>v.toFixed(1) },
  { id:'pnn50',      g:h=>h.time.pnn50,        f:v=>v.toFixed(1)+'%' },
  { id:'rrHRVMedian',g:h=>h.time.rrHRVMedian,  f:v=>v.toFixed(1) },
  { id:'iqr',        g:h=>h.time.iqr,          f:v=>v.toFixed(1) },
  { id:'stdDiff',    g:h=>h.time.stdDiff,      f:v=>v.toFixed(1) },
  { id:'tri',        g:h=>h.time.tri,          f:v=>v.toFixed(2) },
  { id:'tinn',       g:h=>h.time.tinn,         f:v=>v.toFixed(1) },
  { id:'sd1',        g:h=>h.poincare.sd1,      f:v=>v.toFixed(1) },
  { id:'sd2',        g:h=>h.poincare.sd2,      f:v=>v.toFixed(1) },
  { id:'sd1sd2',     g:h=>h.poincare.ratio,    f:v=>v.toFixed(3) },
  { id:'sampen',     g:h=>h.entropy.sampEn,    f:v=>v.toFixed(3) },
  { id:'lf',         g:h=>h.frequency.lf,      f:v=>v.toFixed(1) },
  { id:'hf',         g:h=>h.frequency.hf,      f:v=>v.toFixed(1) },
  { id:'lfhf',       g:h=>h.frequency.ratio,   f:v=>v.toFixed(3) }
];

function updateTable(global, local) {
  for (const m of METRICS) {
    cell(`m-${m.id}-global`, m.g(global), m.f);
    cell(`m-${m.id}-local`,  local ? m.g(local) : null, m.f);
  }
}

function cell(id, val, fmt) {
  const el = document.getElementById(id);
  if (el) el.textContent = (val != null && !isNaN(val)) ? fmt(val) : '—';
}

// ─── Footprint ────────────────────────────────────────────────────────────────
function saveFootprint() {
  if (!state.beats.length) return;
  const src = beatsIn(state.selectedRange);
  const hrv = analyzeHRV(src.length >= 10 ? src : state.beats);
  METRICS.forEach(m => cell(`m-${m.id}-footprint`, m.g(hrv), m.f));
  toast('Footprint saved ✓');
}
function exportCSV() {
  const hrv = analyzeHRV(state.beats);
  const rows = ['Metric,Value'];
  METRICS.forEach(m => {
    const val = m.g(hrv);
    rows.push(`${m.id},${val != null && !isNaN(val) ? val : ''}`);
  });
  const csv = rows.join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'hrv_metrics.csv';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
function clearFootprint() {
  METRICS.forEach(m => cell(`m-${m.id}-footprint`, null, m.f));
  toast('Footprint cleared');
}

// ─── CHART 1: ECG ────────────────────────────────────────────────────────────
function drawECG() {
  const t = Array.from(state.ecgTime);
  const a = Array.from(state.ecgAmp);
  const nb = state.beats.filter(b => !b.ectopic);
  const eb = state.beats.filter(b =>  b.ectopic);
  const traces = [
    { x:t, y:a, type:'scatter', mode:'lines', name:'ECG',
      line:{ color:C.ecg, width:0.8 }, hoverinfo:'x+y', showlegend:false },
    { x:nb.map(b=>b.time), y:nb.map(b=>state.ecgAmp[b.index]),
      type:'scatter', mode:'markers', name:'R-Peak',
      marker:{ color:C.teal, size:6, symbol:'circle-open', line:{width:2,color:C.teal} },
      showlegend:false },
    { x:eb.map(b=>b.time), y:eb.map(b=>state.ecgAmp[b.index]),
      type:'scatter', mode:'markers+text', name:'PVC',
      marker:{ color:C.red, size:8, symbol:'square-open', line:{width:2,color:C.red} },
      text:eb.map(()=>'PVC'), textposition:'top center',
      textfont:{ color:C.red, size:8 }, showlegend:false }
  ];
  const layout = baseLayout('ecg-wrap', {
    margin: { l:44, r:8, t:4, b:24, pad:0 },
    xaxis: {
      gridcolor:C.grid, linecolor:C.grid, zeroline:false,
      title:{ text:'Time (s)', font:{size:9}, standoff:4 },
      range: state.selectedRange, tickfont:{ size:9 }
    },
    yaxis: {
      gridcolor:C.grid, linecolor:C.grid, zeroline:false,
      title:{ text:'mV', font:{size:9}, standoff:4 },
      tickfont:{ size:9 }, fixedrange:true
    },
    dragmode: 'pan',
    newshape:{ line:{ color:C.cyan } }
  });
  const div = document.getElementById('ecg-chart');
  Plotly.react(div, traces, layout, CFG);
  if (div._rl) { try { div.removeListener('plotly_relayout', div._rl); } catch(e){} }
  if (div._cl) { try { div.removeListener('plotly_click',    div._cl); } catch(e){} }
  div._rl = ev => {
    const x0 = ev['xaxis.range[0]'], x1 = ev['xaxis.range[1]'];
    if (x0 !== undefined && x1 !== undefined) {
      state.selectedRange = [x0, x1];
      updateLocal();
    } else if (ev['xaxis.range']) {
      state.selectedRange = ev['xaxis.range'];
      updateLocal();
    }
  };
  div._cl = data => {
    if (!data.points?.length) return;
    const cx = data.points[0].x;
    let ni = -1, minD = Infinity;
    for (let i = 0; i < state.beats.length; i++) {
      const d = Math.abs(state.beats[i].time - cx);
      if (d < 0.15 && d < minD) { minD = d; ni = i; }
    }
    if (ni >= 0) {
      if (data.event?.shiftKey) {
        state.beats[ni].ectopic = !state.beats[ni].ectopic;
        toast(`Beat @${state.beats[ni].time.toFixed(2)}s → ${state.beats[ni].ectopic?'Ectopic':'Normal'}`);
      } else {
        toast(`Removed peak @${state.beats[ni].time.toFixed(2)}s`);
        state.beats.splice(ni, 1);
      }
    } else {
      const hw = Math.round(0.075 * state.fs), ci = Math.round(cx * state.fs);
      let mx = -Infinity, mi = ci;
      for (let j = Math.max(0,ci-hw); j <= Math.min(state.ecgAmp.length-1,ci+hw); j++)
        if (Math.abs(state.ecgAmp[j]) > mx) { mx = Math.abs(state.ecgAmp[j]); mi = j; }
      if (!state.beats.some(b => b.index === mi)) {
        state.beats.push({ index:mi, time:mi/state.fs, rr:null, ectopic:false });
        state.beats.sort((a,b) => a.time - b.time);
        toast(`Added peak @${(mi/state.fs).toFixed(2)}s`);
      }
    }
    recomputeRR(); updateAll();
  };
  div.on('plotly_relayout', div._rl);
  div.on('plotly_click',    div._cl);
}

function recomputeRR() {
  for (let i = 0; i < state.beats.length; i++) {
    state.beats[i].rr = i === 0 ? null : ((state.beats[i].index - state.beats[i-1].index) / state.fs) * 1000;
  }
  flagEctopicBeats(state.beats);
}

// ─── CHART 2: Local Poincaré ──────────────────────────────────────────────────
function drawLocalPoincare(beats, hrv) {
  try {
    const rrs = beats.filter(b => b.rr !== null && !b.ectopic).map(b => b.rr);
    const rx = [], ry = [];
    for (let i = 0; i < rrs.length - 1; i++) { rx.push(rrs[i]); ry.push(rrs[i+1]); }
    const lo = Math.min(...rx.concat([400])) - 40;
    const hi = Math.max(...rx.concat([1000])) + 40;
    const data = [
      { x: rx, y: ry, type: 'scatter', mode: 'markers', showlegend: false,
        marker: { color: C.teal, size: 4, opacity: 0.7 } },
      { x: [lo, hi], y: [lo, hi], type: 'scatter', mode: 'lines', showlegend: false,
        line: { color: C.grid, dash: 'dash', width: 1 } }
    ];
    if (hrv?.poincare.sd1 > 0) {
      const { sd1, sd2 } = hrv.poincare, mr = hrv.time.meanRR, s2 = Math.SQRT1_2;
      const ex = [], ey = [];
      for (let i = 0; i <= 100; i++) {
        const th = (i * 2 * Math.PI) / 100, x0 = 2 * sd2 * Math.cos(th), y0 = 2 * sd1 * Math.sin(th);
        ex.push(mr + x0 * s2 - y0 * s2);
        ey.push(mr + x0 * s2 + y0 * s2);
      }
      data.push({ x: ex, y: ey, type: 'scatter', mode: 'lines', showlegend: false,
        line: { color: C.pink, dash: 'dot', width: 1.5 } });
    }
    const layout = baseLayout('poincare-local-wrap', {
      xaxis: { gridcolor: C.grid, linecolor: C.grid, zeroline: false,
        title: { text: 'RR_i (ms)', font: { size: 9 }, standoff: 4 }, range: [lo, hi], tickfont: { size: 9 } },
      yaxis: { gridcolor: C.grid, linecolor: C.grid, zeroline: false,
        title: { text: 'RR_i+1 (ms)', font: { size: 9 }, standoff: 4 }, range: [lo, hi],
        tickfont: { size: 9 }, scaleanchor: 'x', scaleratio: 1 }
    });
    Plotly.react('poincare-local-chart', data, layout, CFG);
  } catch (e) {
    console.error('Error drawing local Poincare:', e);
    toast('Failed to draw local Poincare plot', true);
  }
}

// ─── CHART 3: PSD ────────────────────────────────────────────────────────────
function drawPSD(hrv) {
  if (!hrv?.psdData?.freqs?.length) return;
  const { freqs, psd } = hrv.psdData;
  const pMax = Math.max(...psd);
  const lfX = [], lfY = [], hfX = [], hfY = [];
  for (let i = 0; i < freqs.length; i++) {
    const f = freqs[i];
    if (f >= 0.04 && f < 0.15) { lfX.push(f); lfY.push(psd[i]); }
    if (f >= 0.15 && f <= 0.40) { hfX.push(f); hfY.push(psd[i]); }
  }
  const data = [
    { x:freqs, y:psd, type:'scatter', mode:'lines', showlegend:false,
      line:{ color:C.cyan, width:1.5 } },
    { x:lfX, y:lfY, type:'scatter', mode:'lines', fill:'tozeroy', showlegend:false,
      fillcolor:'rgba(0,212,255,0.12)', line:{width:0} },
    { x:hfX, y:hfY, type:'scatter', mode:'lines', fill:'tozeroy', showlegend:false,
      fillcolor:'rgba(0,229,160,0.12)', line:{width:0} }
  ];
  const ann = [
    { x:0.095, y:pMax*0.82, xref:'x', yref:'y', text:'LF', showarrow:false,
      font:{ color:C.cyan, size:10, family:'Inter' } },
    { x:0.27,  y:pMax*0.82, xref:'x', yref:'y', text:'HF', showarrow:false,
      font:{ color:C.teal, size:10, family:'Inter' } },
    { x:0.41,  y:pMax*0.72, xref:'x', yref:'y',
      text:`LF/HF = ${hrv.frequency.ratio.toFixed(3)}`, showarrow:false,
      font:{ color:C.yellow, size:9, family:'Inter' },
      bgcolor:'rgba(10,18,38,0.75)', bordercolor:'rgba(255,209,102,0.2)',
      borderwidth:1, borderpad:3 }
  ];
  const layout = baseLayout('psd-wrap', {
    xaxis:{ gridcolor:C.grid, linecolor:C.grid, zeroline:false,
      title:{text:'Frequency (Hz)',font:{size:9},standoff:4},
      range:[0,0.5], tickfont:{size:9} },
    yaxis:{ gridcolor:C.grid, linecolor:C.grid, zeroline:false,
      title:{text:'PSD (ms²/Hz)',font:{size:9},standoff:4}, tickfont:{size:9} },
    annotations: ann
  });
  Plotly.react('psd-chart', data, layout, CFG);
}

// ─── CHART 4: Segmentwise HRV ─────────────────────────────────────────────────
function drawSegment(segs) {
  const layout = baseLayout('segment-wrap', {
    margin: { l:44, r:8, t:4, b:28 },
    xaxis:{ gridcolor:C.grid, linecolor:C.grid, zeroline:false, tickfont:{size:9},
      title:{text:'Time (min)',font:{size:9},standoff:4} },
    yaxis:{ gridcolor:C.grid, linecolor:C.grid, zeroline:false, tickfont:{size:9},
      title:{text:'HRV',font:{size:9},standoff:4} },
    legend:{ orientation:'h', x:0, y:1.12, font:{size:8},
      bgcolor:'rgba(0,0,0,0)', borderwidth:0 },
    showlegend:true
  });
  if (!segs.length) {
    layout.annotations = [{ text:'Signal too short (need > 2 min)',
      showarrow:false, font:{size:10,color:C.text} }];
    Plotly.react('segment-chart', [], layout, CFG); return;
  }
  const t0 = state.beats[0].time;
  const xv = segs.map(s => (s.time - t0) / 60);
  const traces = [
    { x:xv, y:segs.map(s=>s.hf),         type:'scatter', mode:'lines', name:'HF Power',
      line:{color:C.cyan, width:1.8} },
    { x:xv, y:segs.map(s=>s.rmssd),      type:'scatter', mode:'lines', name:'RMSSD (ms)',
      line:{color:C.pink, width:1.8} },
    { x:xv, y:segs.map(s=>s.rrMedian),   type:'scatter', mode:'lines', name:'rrMedian',
      line:{color:C.purple, width:1.8} },
    { x:xv, y:segs.map(s=>s.sd1sd2*100), type:'scatter', mode:'lines', name:'SD1/SD2×100',
      line:{color:C.teal, width:1.8} }
  ];
  Plotly.react('segment-chart', traces, layout, CFG);
}

// ─── CHART 5: Global Poincaré ────────────────────────────────────────────────
function drawGlobalPoincare(beats) {
  const rrs = beats.filter(b => b.rr !== null && !b.ectopic).map(b => b.rr);
  const rx = [], ry = [];
  for (let i = 0; i < rrs.length - 1; i++) { rx.push(rrs[i]); ry.push(rrs[i+1]); }
  const lo = Math.min(...rx.concat([400])) - 40;
  const hi = Math.max(...rx.concat([1000])) + 40;
  const data = [
    { x:rx, y:ry, type:'scatter', mode:'markers', showlegend:false,
      marker:{ color:C.purple, size:3, opacity:0.5 } },
    { x:[lo,hi], y:[lo,hi], type:'scatter', mode:'lines', showlegend:false,
      line:{ color:C.grid, dash:'dash', width:1 } }
  ];
  const layout = baseLayout('poincare-global-wrap', {
    xaxis:{ gridcolor:C.grid, linecolor:C.grid, zeroline:false,
      title:{text:'RR_i (ms)',font:{size:9},standoff:4}, range:[lo,hi], tickfont:{size:9} },
    yaxis:{ gridcolor:C.grid, linecolor:C.grid, zeroline:false,
      title:{text:'RR_i+1 (ms)',font:{size:9},standoff:4}, range:[lo,hi],
      tickfont:{size:9}, scaleanchor:'x', scaleratio:1 }
  });
  Plotly.react('poincare-global-chart', data, layout, CFG);
}

// CFG defined at top of file
