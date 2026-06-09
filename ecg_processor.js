/**
 * ECG Signal Processor and R-Peak Detector
 * Includes Butterworth filters, Pan-Tompkins peak detection,
 * RR-interval extraction, and ectopic beat detection.
 */

class ButterworthFilter {
  constructor(type, cutoff, fs) {
    this.type = type; // 'lowpass' or 'highpass'
    this.cutoff = cutoff;
    this.fs = fs;
    
    const theta = Math.PI * cutoff / fs;
    if (type === 'lowpass') {
      const c = 1.0 / Math.tan(theta);
      this.d = c * c + Math.SQRT2 * c + 1.0;
      this.a0 = 1.0 / this.d;
      this.a1 = 2.0 * this.a0;
      this.a2 = this.a0;
      this.b1 = 2.0 * (1.0 - c * c) / this.d;
      this.b2 = (c * c - Math.SQRT2 * c + 1.0) / this.d;
    } else { // highpass
      const c = Math.tan(theta);
      this.d = c * c + Math.SQRT2 * c + 1.0;
      this.a0 = 1.0 / this.d;
      this.a1 = -2.0 * this.a0;
      this.a2 = this.a0;
      this.b1 = 2.0 * (c * c - 1.0) / this.d;
      this.b2 = (c * c - Math.SQRT2 * c + 1.0) / this.d;
    }
    
    this.x1 = this.x2 = this.y1 = this.y2 = 0.0;
  }
  
  filter(x) {
    const y = this.a0 * x + this.a1 * this.x1 + this.a2 * this.x2 - this.b1 * this.y1 - this.b2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
  
  // Resets filter state
  reset() {
    this.x1 = this.x2 = this.y1 = this.y2 = 0.0;
  }
}

/**
 * Filter ECG signal forward and backward to eliminate phase shift (Zero-phase filtering)
 */
function zeroPhaseFilter(data, filterObj) {
  const n = data.length;
  const filtered = new Float64Array(n);
  
  // Forward pass
  filterObj.reset();
  for (let i = 0; i < n; i++) {
    filtered[i] = filterObj.filter(data[i]);
  }
  
  // Backward pass
  filterObj.reset();
  const result = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    result[i] = filterObj.filter(filtered[i]);
  }
  
  return result;
}

/**
 * Detect R-Peaks using the Pan-Tompkins algorithm
 * @param {Array<number>} ecg - Raw ECG signal amplitudes
 * @param {number} fs - Sampling rate (Hz)
 * @returns {Array<number>} - Indices of R-peaks
 */
function detectRPeaks(ecg, fs) {
  const n = ecg.length;
  if (n === 0) return [];
  
  // 1. Bandpass Filtering (5 - 15 Hz)
  const hpFilter = new ButterworthFilter('highpass', 5, fs);
  const lpFilter = new ButterworthFilter('lowpass', 15, fs);
  
  let filtered = zeroPhaseFilter(ecg, hpFilter);
  filtered = zeroPhaseFilter(filtered, lpFilter);
  
  // 2. Derivative Filter (5-point derivative)
  // y[n] = (1/8) * (2*x[n] + x[n-1] - x[n-3] - 2*x[n-4])
  const deriv = new Float64Array(n);
  for (let i = 4; i < n; i++) {
    deriv[i] = (2.0 * filtered[i] + filtered[i - 1] - filtered[i - 3] - 2.0 * filtered[i - 4]) / 8.0;
  }
  
  // 3. Squaring
  // y[n] = x[n]^2
  const squared = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    squared[i] = deriv[i] * deriv[i];
  }
  
  // 4. Moving Window Integration (MWI)
  // Window size is 150 ms
  const winSize = Math.round(0.150 * fs);
  const mwi = new Float64Array(n);
  let sum = 0;
  for (let i = 0; i < winSize; i++) {
    sum += squared[i];
    mwi[i] = sum / winSize;
  }
  for (let i = winSize; i < n; i++) {
    sum += squared[i] - squared[i - winSize];
    mwi[i] = sum / winSize;
  }
  
  // 5. Adaptive Thresholding on MWI signal
  // Find local maxima in MWI
  const localMaxima = [];
  for (let i = 1; i < n - 1; i++) {
    if (mwi[i] > mwi[i - 1] && mwi[i] > mwi[i + 1]) {
      localMaxima.push({ index: i, value: mwi[i] });
    }
  }
  
  // Initialize thresholds
  // We use the first 2 seconds to estimate thresholds
  const initSec = Math.min(n, fs * 2);
  let maxInitMwi = 0.0001;
  for (let i = 0; i < initSec; i++) {
    if (mwi[i] > maxInitMwi) maxInitMwi = mwi[i];
  }
  
  let thrSig = maxInitMwi * 0.3;
  let thrNoise = maxInitMwi * 0.1;
  let averageRR = fs * 0.8; // default 800ms
  
  const mwiPeaks = [];
  let lastPeakIndex = -1;
  
  for (let k = 0; k < localMaxima.length; k++) {
    const { index, value } = localMaxima[k];
    
    // Skip if it's too close to the last detected peak (refractory period of 200 ms)
    if (lastPeakIndex !== -1 && (index - lastPeakIndex) < (0.200 * fs)) {
      continue;
    }
    
    let isQRS = false;
    
    if (value > thrSig) {
      isQRS = true;
    } else {
      // Search-back: if it's been too long (166% of average RR)
      const timeSinceLast = index - lastPeakIndex;
      if (lastPeakIndex !== -1 && timeSinceLast > 1.66 * averageRR) {
        // Find the highest local maximum between lastPeakIndex and current
        let bestCandidate = null;
        let maxVal = -1;
        for (let j = 0; j < k; j++) {
          const cand = localMaxima[j];
          if (cand.index > lastPeakIndex && cand.index < index) {
            // Lower threshold is used for search-back (half of thrSig)
            if (cand.value > thrSig * 0.5 && cand.value > maxVal) {
              maxVal = cand.value;
              bestCandidate = cand;
            }
          }
        }
        
        if (bestCandidate) {
          mwiPeaks.push(bestCandidate.index);
          // Update running thresholds and averageRR
          thrSig = 0.125 * bestCandidate.value + 0.875 * thrSig;
          if (lastPeakIndex !== -1) {
            const currentRR = bestCandidate.index - lastPeakIndex;
            averageRR = 0.125 * currentRR + 0.875 * averageRR;
          }
          lastPeakIndex = bestCandidate.index;
          // Re-evaluate current peak from its new context
          if ((index - lastPeakIndex) < (0.200 * fs)) {
            continue;
          }
          if (value > thrSig) {
            isQRS = true;
          }
        }
      }
    }
    
    if (isQRS) {
      mwiPeaks.push(index);
      thrSig = 0.125 * value + 0.875 * thrSig;
      if (lastPeakIndex !== -1) {
        const currentRR = index - lastPeakIndex;
        averageRR = 0.125 * currentRR + 0.875 * averageRR;
      }
      lastPeakIndex = index;
    } else {
      // Noise peak
      thrNoise = 0.125 * value + 0.875 * thrNoise;
    }
  }
  
  // 6. Find exact R-peak in the original filtered signal
  // The MWI peak is slightly delayed. Look back about 200 ms to find the max positive/negative peak in the filtered ECG
  const rPeaks = [];
  const searchWin = Math.round(0.200 * fs);
  
  for (let i = 0; i < mwiPeaks.length; i++) {
    const mwiIdx = mwiPeaks[i];
    const searchStart = Math.max(0, mwiIdx - searchWin);
    const searchEnd = Math.min(n - 1, mwiIdx + Math.round(0.05 * fs));
    
    // Find the index of maximum absolute value in filtered signal
    let maxIdx = searchStart;
    let maxVal = -Infinity;
    
    for (let j = searchStart; j <= searchEnd; j++) {
      // Usually R peaks are positive, but let's check absolute amplitude in case of inversion
      const absVal = Math.abs(filtered[j]);
      if (absVal > maxVal) {
        maxVal = absVal;
        maxIdx = j;
      }
    }
    
    // Prevent duplicates and ensure they are sorted
    if (rPeaks.length === 0 || maxIdx > rPeaks[rPeaks.length - 1]) {
      rPeaks.push(maxIdx);
    }
  }
  
  return rPeaks;
}

/**
 * Extract RR intervals from R-peak indices
 * @param {Array<number>} peaks - Peak indices
 * @param {number} fs - Sampling rate
 * @returns {Array<object>} - Array of beat objects: { index: peakIndex, time: peakTimeSec, rr: rrIntervalMs, ectopic: boolean }
 */
function extractRRIntervals(peaks, fs) {
  const beats = [];
  if (peaks.length === 0) return beats;
  
  // First beat has no RR interval
  beats.push({
    index: peaks[0],
    time: peaks[0] / fs,
    rr: null,
    ectopic: false
  });
  
  for (let i = 1; i < peaks.length; i++) {
    const prevIdx = peaks[i - 1];
    const currIdx = peaks[i];
    const rrMs = ((currIdx - prevIdx) / fs) * 1000.0;
    
    beats.push({
      index: currIdx,
      time: currIdx / fs,
      rr: rrMs,
      ectopic: false
    });
  }
  
  // Flag ectopic beats based on deviations from local average RR
  // A beat is flagged as ectopic if its RR interval is >20% different from the median of the last 5 normal RR intervals
  flagEctopicBeats(beats);
  
  return beats;
}

/**
 * Automatically flag ectopic beats based on RR interval deviations
 * @param {Array<object>} beats - Array of beat objects
 */
function flagEctopicBeats(beats) {
  if (beats.length < 5) return;
  
  for (let i = 1; i < beats.length; i++) {
    // Get preceding normal RR intervals
    const localRRs = [];
    for (let j = i - 1; j >= 0 && localRRs.length < 5; j--) {
      if (beats[j].rr !== null && !beats[j].ectopic) {
        localRRs.push(beats[j].rr);
      }
    }
    
    if (localRRs.length >= 3) {
      // Calculate median RR
      localRRs.sort((a, b) => a - b);
      const medianRR = localRRs[Math.floor(localRRs.length / 2)];
      
      const rr = beats[i].rr;
      // If deviation is greater than 20%, flag as ectopic
      if (Math.abs(rr - medianRR) / medianRR > 0.20) {
        beats[i].ectopic = true;
      }
    }
  }
}
