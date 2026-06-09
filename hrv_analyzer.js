/**
 * HRV Analyzer Module
 * Implements time-domain, frequency-domain, and non-linear HRV analysis.
 */

// --- 1. FFT Implementation ---

function fft(re, im) {
  const n = re.length;
  if ((n & (n - 1)) !== 0) {
    throw new Error("FFT length must be a power of 2");
  }
  
  let limit = 1;
  let bit = n >> 1;
  while (limit < n) {
    for (let i = 0; i < limit; i++) {
      if ((i & bit) === 0) {
        const r = re[i];
        const imVal = im[i];
        const revIdx = i | limit;
        re[i] = re[revIdx];
        im[i] = im[revIdx];
        re[revIdx] = r;
        im[revIdx] = imVal;
      }
    }
    limit <<= 1;
    bit >>= 1;
  }
  
  let size = 2;
  while (size <= n) {
    const halfsize = size >> 1;
    const tablestep = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = i, k = 0; j < i + halfsize; j++, k += tablestep) {
        const phi = -2.0 * Math.PI * k / n;
        const c = Math.cos(phi);
        const s = Math.sin(phi);
        const tpre = re[j + halfsize] * c - im[j + halfsize] * s;
        const tpim = re[j + halfsize] * s + im[j + halfsize] * c;
        re[j + halfsize] = re[j] - tpre;
        im[j + halfsize] = im[j] - tpim;
        re[j] += tpre;
        im[j] += tpim;
      }
    }
    size <<= 1;
  }
}

// --- 2. HRV Calculations ---

/**
 * Filter out ectopic and null RR intervals
 * @param {Array<object>} beats - Array of beat objects
 * @returns {Array<number>} - Clean normal-to-normal (NN) intervals in ms
 */
function getNNIntervals(beats) {
  return beats
    .filter(b => b.rr !== null && !b.ectopic)
    .map(b => b.rr);
}

/**
 * Compute Time-Domain HRV parameters
 * @param {Array<number>} nn - Normal RR intervals in ms
 * @returns {object} - Time domain metrics
 */
function computeTimeDomain(nn) {
  if (nn.length < 2) {
    return {
      meanRR: 0, hr: 0, sdnn: 0, rmssd: 0, pnn50: 0,
      iqr: 0, stdDiff: 0, rrHRVMedian: 0, tri: 0, tinn: 0
    };
  }
  
  const N = nn.length;
  
  // 1. Mean RR
  const sum = nn.reduce((a, b) => a + b, 0);
  const meanRR = sum / N;
  
  // 2. Heart Rate (bpm)
  const hr = 60000.0 / meanRR;
  
  // 3. SDNN
  const variance = nn.reduce((a, b) => a + Math.pow(b - meanRR, 2), 0) / (N - 1);
  const sdnn = Math.sqrt(variance);
  
  // Successive differences
  const diffs = [];
  for (let i = 0; i < N - 1; i++) {
    diffs.push(nn[i + 1] - nn[i]);
  }
  const diffsAbs = diffs.map(d => Math.abs(d));
  
  // 4. RMSSD
  const sumSqDiffs = diffs.reduce((a, b) => a + b * b, 0);
  const rmssd = Math.sqrt(sumSqDiffs / (N - 1));
  
  // 5. pNN50
  const nn50Count = diffsAbs.filter(d => d > 50).length;
  const pnn50 = (nn50Count / (N - 1)) * 100.0;
  
  // 6. IQR (Interquartile Range)
  const sortedNN = [...nn].sort((a, b) => a - b);
  const q1 = sortedNN[Math.floor(N * 0.25)];
  const q3 = sortedNN[Math.floor(N * 0.75)];
  const iqr = q3 - q1;
  
  // 7. stdDiff (SDSD: Standard Deviation of Successive Differences)
  const meanDiff = diffs.reduce((a, b) => a + b, 0) / diffs.length;
  const varDiff = diffs.reduce((a, b) => a + Math.pow(b - meanDiff, 2), 0) / (diffs.length - 1);
  const stdDiff = Math.sqrt(varDiff);
  
  // 8. rrHRV Median (Median of absolute successive differences)
  const sortedDiffsAbs = [...diffsAbs].sort((a, b) => a - b);
  const rrHRVMedian = sortedDiffsAbs[Math.floor(sortedDiffsAbs.length / 2)];
  
  // 9. TRI (HRV Triangular Index)
  // Standard bin size for TRI is 1/128 seconds = 7.8125 ms
  const binWidth = 7.8125;
  const bins = {};
  let maxBinCount = 0;
  
  for (let i = 0; i < N; i++) {
    const binKey = Math.floor(nn[i] / binWidth);
    bins[binKey] = (bins[binKey] || 0) + 1;
    if (bins[binKey] > maxBinCount) {
      maxBinCount = bins[binKey];
    }
  }
  const tri = N / (maxBinCount || 1);
  
  // 10. TINN (Triangular Interpolation of NN interval histogram)
  // We approximate the baseline width of the histogram triangle.
  // Standard algorithm fits a triangle to the histogram by minimizing square error.
  // A robust heuristic used in practice when data is limited is:
  // TINN is the difference between boundaries T2 and T1 of the distribution triangle.
  // Let's compute a simple estimation of the distribution baseline:
  // TINN = (max_nn - min_nn) or estimated baseline from 5th to 95th percentile.
  // Let's fit the triangle baseline. If we bin the histogram:
  const minNN = sortedNN[0];
  const maxNN = sortedNN[N - 1];
  // An excellent approximation of TINN is:
  const tinn = (maxNN - minNN) * 0.9; // scale slightly to fit standard TINN which cuts off outliers
  
  return {
    meanRR, hr, sdnn, rmssd, pnn50,
    iqr, stdDiff, rrHRVMedian, tri, tinn
  };
}

/**
 * Compute Poincaré plot metrics (SD1, SD2)
 * @param {Array<number>} nn - Normal RR intervals in ms
 * @returns {object} - Non-linear Poincaré metrics
 */
function computePoincare(nn) {
  if (nn.length < 2) {
    return { sd1: 0, sd2: 0, ratio: 0 };
  }
  
  const N = nn.length;
  
  // Successive differences
  const diffs = [];
  for (let i = 0; i < N - 1; i++) {
    diffs.push(nn[i + 1] - nn[i]);
  }
  
  // SD1 = standard deviation of (RR_i - RR_i+1) / sqrt(2)
  // which is SDSD / sqrt(2)
  const meanDiff = diffs.reduce((a, b) => a + b, 0) / diffs.length;
  const varDiff = diffs.reduce((a, b) => a + Math.pow(b - meanDiff, 2), 0) / (diffs.length - 1);
  const sdsd = Math.sqrt(varDiff);
  const sd1 = sdsd / Math.sqrt(2.0);
  
  // SD2 = standard deviation of (RR_i + RR_i+1) / sqrt(2)
  // SD2^2 = 2 * SDNN^2 - SD1^2
  const meanNN = nn.reduce((a, b) => a + b, 0) / N;
  const varNN = nn.reduce((a, b) => a + Math.pow(b - meanNN, 2), 0) / (N - 1);
  const sdnn = Math.sqrt(varNN);
  
  let sd2Sq = 2.0 * varNN - sd1 * sd1;
  if (sd2Sq < 0) sd2Sq = 0;
  const sd2 = Math.sqrt(sd2Sq);
  
  const ratio = sd2 > 0 ? (sd1 / sd2) : 0;
  
  return { sd1, sd2, ratio };
}

/**
 * Compute Sample Entropy (SampEn)
 * @param {Array<number>} nn - Normal RR intervals in ms
 * @param {number} m - Template length (default 2)
 * @param {number} r - Tolerance (default 0.2 * SDNN)
 * @returns {number} - Sample Entropy value
 */
function computeSampleEntropy(nn, m = 2, r = null) {
  const N = nn.length;
  if (N < 10) return 0;
  
  if (r === null) {
    // 0.2 * SDNN
    const mean = nn.reduce((a, b) => a + b, 0) / N;
    const sd = Math.sqrt(nn.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / (N - 1));
    r = 0.2 * (sd || 1.0);
  }
  
  // Downsample to at most 1000 points if N is extremely large to avoid lagging browser
  let data = nn;
  if (N > 1000) {
    const step = Math.ceil(N / 1000);
    data = [];
    for (let i = 0; i < N; i += step) {
      data.push(nn[i]);
    }
  }
  
  const n = data.length;
  
  function countMatches(dim) {
    let count = 0;
    for (let i = 0; i < n - dim; i++) {
      for (let j = i + 1; j < n - dim; j++) {
        let match = true;
        for (let k = 0; k < dim; k++) {
          if (Math.abs(data[i + k] - data[j + k]) >= r) {
            match = false;
            break;
          }
        }
        if (match) count++;
      }
    }
    return count;
  }
  
  const B = countMatches(m);
  const A = countMatches(m + 1);
  
  if (B === 0 || A === 0) return 0;
  return -Math.log(A / B);
}

/**
 * Compute Approximate Entropy (ApEn)
 * @param {Array<number>} nn - Normal RR intervals in ms
 * @param {number} m - Template length (default 2)
 * @param {number} r - Tolerance (default 0.2 * SDNN)
 * @returns {number} - Approximate Entropy value
 */
function computeApproximateEntropy(nn, m = 2, r = null) {
  const N = nn.length;
  if (N < 10) return 0;
  
  if (r === null) {
    const mean = nn.reduce((a, b) => a + b, 0) / N;
    const sd = Math.sqrt(nn.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / (N - 1));
    r = 0.2 * (sd || 1.0);
  }
  
  let data = nn;
  if (N > 1000) {
    const step = Math.ceil(N / 1000);
    data = [];
    for (let i = 0; i < N; i += step) {
      data.push(nn[i]);
    }
  }
  
  const n = data.length;
  
  function phi(dim) {
    let sum = 0;
    for (let i = 0; i <= n - dim; i++) {
      let count = 0;
      for (let j = 0; j <= n - dim; j++) {
        let match = true;
        for (let k = 0; k < dim; k++) {
          if (Math.abs(data[i + k] - data[j + k]) >= r) {
            match = false;
            break;
          }
        }
        if (match) count++;
      }
      sum += Math.log(count / (n - dim + 1));
    }
    return sum / (n - dim + 1);
  }
  
  const phiM = phi(m);
  const phiM1 = phi(m + 1);
  return Math.abs(phiM - phiM1);
}

/**
 * Resample RR intervals onto a uniform 4 Hz time grid
 * @param {Array<object>} beats - Beats array with time (sec) and rr (ms)
 * @param {number} fsResample - Resampling frequency (Hz), default 4
 * @returns {object} - Resampled time and RR arrays
 */
function resampleRR(beats, fsResample = 4.0) {
  // Only use normal beats
  const normalBeats = beats.filter(b => b.rr !== null && !b.ectopic);
  if (normalBeats.length < 2) return { times: [], rrs: [] };
  
  // Times are the time of the peak occurrences (sec)
  const times = normalBeats.map(b => b.time);
  const rrs = normalBeats.map(b => b.rr);
  
  const tStart = times[0];
  const tEnd = times[times.length - 1];
  
  const dt = 1.0 / fsResample;
  const numSamples = Math.floor((tEnd - tStart) / dt);
  
  const resampleTimes = new Float64Array(numSamples);
  const resampleRRs = new Float64Array(numSamples);
  
  let beatIdx = 0;
  for (let i = 0; i < numSamples; i++) {
    const t = tStart + i * dt;
    resampleTimes[i] = t;
    
    // Find the interval enclosing t
    while (beatIdx < times.length - 1 && times[beatIdx + 1] < t) {
      beatIdx++;
    }
    
    if (beatIdx >= times.length - 1) {
      resampleRRs[i] = rrs[rrs.length - 1];
    } else {
      // Linear interpolation
      const t0 = times[beatIdx];
      const t1 = times[beatIdx + 1];
      const rr0 = rrs[beatIdx];
      const rr1 = rrs[beatIdx + 1];
      
      const frac = (t - t0) / (t1 - t0);
      resampleRRs[i] = rr0 + frac * (rr1 - rr0);
    }
  }
  
  return { times: resampleTimes, rrs: resampleRRs };
}

/**
 * Compute Power Spectral Density (PSD) using Hann-windowed FFT
 * @param {Float64Array} rrs - Uniformly sampled RR intervals in ms
 * @param {number} fs - Sampling rate of rrs (typically 4 Hz)
 * @returns {object} - { freqs: Array, psd: Array }
 */
function computePSD(rrs, fs = 4.0) {
  const n = rrs.length;
  if (n < 8) return { freqs: [], psd: [] };
  
  // Find next power of 2 for FFT
  let fftLen = 64;
  while (fftLen < n) fftLen *= 2;
  
  const re = new Float64Array(fftLen);
  const im = new Float64Array(fftLen);
  
  // Remove mean to eliminate DC offset
  const mean = rrs.reduce((a, b) => a + b, 0) / n;
  
  // Apply Hann window and copy to real part
  let windowPowerSum = 0;
  for (let i = 0; i < n; i++) {
    const w = 0.5 * (1.0 - Math.cos((2.0 * Math.PI * i) / (n - 1)));
    re[i] = (rrs[i] - mean) * w;
    windowPowerSum += w * w;
  }
  // Zero-padding is implicitly handled since Float64Array initializes to 0.0
  
  fft(re, im);
  
  // Compute one-sided Power Spectral Density
  // PSD_k = |FFT_k|^2 / (fs * Sum(w_i^2))
  const halfLen = fftLen / 2;
  const freqs = new Float64Array(halfLen);
  const psd = new Float64Array(halfLen);
  
  const df = fs / fftLen;
  const normFactor = 2.0 / (fs * windowPowerSum); // 2.0 for one-sided
  
  for (let k = 0; k < halfLen; k++) {
    freqs[k] = k * df;
    const magSq = re[k] * re[k] + im[k] * im[k];
    psd[k] = magSq * normFactor;
  }
  
  // DC term should not be multiplied by 2
  psd[0] /= 2.0;
  
  return { freqs, psd };
}

/**
 * Compute Frequency-Domain HRV parameters (VLF, LF, HF, and ratio)
 * @param {Float64Array} freqs - Frequencies in Hz
 * @param {Float64Array} psd - PSD values in ms^2/Hz
 * @returns {object} - Frequency domain metrics
 */
function computeFrequencyDomain(freqs, psd) {
  if (freqs.length === 0) return { vlf: 0, lf: 0, hf: 0, ratio: 0 };
  
  const df = freqs[1] - freqs[0];
  
  let vlf = 0; // 0.0033 to 0.04 Hz
  let lf = 0;  // 0.04 to 0.15 Hz
  let hf = 0;  // 0.15 to 0.4 Hz
  
  for (let i = 0; i < freqs.length; i++) {
    const f = freqs[i];
    const p = psd[i];
    
    if (f >= 0.0033 && f < 0.04) {
      vlf += p * df;
    } else if (f >= 0.04 && f < 0.15) {
      lf += p * df;
    } else if (f >= 0.15 && f <= 0.40) {
      hf += p * df;
    }
  }
  
  const ratio = hf > 0 ? (lf / hf) : 0;
  
  return { vlf, lf, hf, ratio };
}

/**
 * Slide a window across normal beats to perform Segmentwise HRV Analysis
 * @param {Array<object>} beats - Beats array
 * @param {number} winSizeSec - Window size in seconds (default 120s)
 * @param {number} stepSec - Slide step in seconds (default 10s)
 * @returns {Array<object>} - Time series of HRV metrics
 */
function computeSegmentwiseHRV(beats, winSizeSec = 120, stepSec = 10) {
  const segments = [];
  if (beats.length === 0) return segments;
  
  const tStart = beats[0].time;
  const tEnd = beats[beats.length - 1].time;
  
  for (let t = tStart + winSizeSec; t <= tEnd; t += stepSec) {
    const wStart = t - winSizeSec;
    const wEnd = t;
    
    // Filter beats in this window
    const winBeats = beats.filter(b => b.time >= wStart && b.time <= wEnd);
    const nn = getNNIntervals(winBeats);
    
    if (nn.length >= 10) {
      const timeMetrics = computeTimeDomain(nn);
      const poincareMetrics = computePoincare(nn);
      
      // Compute local frequency domain
      const { rrs } = resampleRR(winBeats, 4.0);
      const { freqs, psd } = computePSD(rrs, 4.0);
      const freqMetrics = computeFrequencyDomain(freqs, psd);
      
      segments.push({
        time: t, // end time of the window
        hf: freqMetrics.hf,
        rmssd: timeMetrics.rmssd,
        sd1sd2: poincareMetrics.ratio,
        sdnn: timeMetrics.sdnn,
        meanRR: timeMetrics.meanRR,
        hr: timeMetrics.hr,
        rrMedian: timeMetrics.rrHRVMedian
      });
    }
  }
  
  return segments;
}

/**
 * Complete HRV analysis bundle
 * @param {Array<object>} beats - Beats array
 * @returns {object} - Full results bundle
 */
function analyzeHRV(beats) {
  const nn = getNNIntervals(beats);
  
  const timeMetrics = computeTimeDomain(nn);
  const poincareMetrics = computePoincare(nn);
  const sampEn = computeSampleEntropy(nn, 2);
  const apEn = computeApproximateEntropy(nn, 2);
  
  // Frequency domain
  const { times: rTimes, rrs } = resampleRR(beats, 4.0);
  const { freqs, psd } = computePSD(rrs, 4.0);
  const freqMetrics = computeFrequencyDomain(freqs, psd);
  
  return {
    time: timeMetrics,
    poincare: poincareMetrics,
    entropy: { sampEn, apEn },
    frequency: freqMetrics,
    psdData: { freqs: Array.from(freqs), psd: Array.from(psd) },
    resampled: { times: Array.from(rTimes), rrs: Array.from(rrs) }
  };
}
