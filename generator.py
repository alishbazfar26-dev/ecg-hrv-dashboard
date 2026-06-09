import numpy as np
import csv
import os

def generate_ecg(duration_sec=300, fs=250):
    """
    Generates a highly realistic synthetic ECG signal with:
    - Heart Rate Variability (HRV) using the IPFM model (LF and HF bands)
    - Respiratory Sinus Arrhythmia (RSA)
    - Occasional Premature Ventricular Contractions (PVC) ectopic beats
    - Realistic P-Q-R-S-T morphology
    - Baseline wander (respiratory noise)
    - Powerline interference (50 Hz noise)
    - High-frequency muscle noise
    """
    N = int(duration_sec * fs)
    t = np.arange(N) / fs
    
    # 1. Generate Instantaneous Heart Rate (HR) time series for HRV (IPFM model input)
    # Base heart rate around 72 bpm (1.2 Hz)
    hr_base = 72.0
    # LF component: Mayer waves (sympathetic) around 0.1 Hz
    f_lf = 0.08
    a_lf = 4.0  # bpm amplitude
    # HF component: Respiration Sinus Arrhythmia (RSA) around 0.25 Hz
    f_hf = 0.25
    a_hf = 6.0  # bpm amplitude
    
    # Instantaneous HR(t) in bpm
    hr = hr_base + a_lf * np.sin(2 * np.pi * f_lf * t) + a_hf * np.sin(2 * np.pi * f_hf * t)
    # Add minor random walk to HR
    np.random.seed(42)
    hr_noise = np.cumsum(np.random.normal(0, 0.05, N))
    hr += hr_noise
    
    # Integrate HR/60 to get phase phi(t)
    # Since phi(t) = integral(HR/60 dt), beat occurs when phi(t) crosses integer values
    phi = np.cumsum(hr / (60.0 * fs))
    
    # Find beat times (R-peak positions)
    beat_phases = np.floor(phi)
    beat_indices = np.where(np.diff(beat_phases) > 0)[0] + 1
    beat_times = beat_indices / fs
    
    # 2. Add Ectopic Beats (PVCs)
    # We will force about 5-6 ectopic beats throughout the 5 minutes
    # A PVC beat comes early (short coupling interval) and has a compensatory pause.
    ectopic_times = [45.0, 95.0, 145.0, 205.0, 265.0]
    modified_beat_times = []
    is_ectopic = []
    
    i = 0
    while i < len(beat_times):
        b_time = beat_times[i]
        # Check if we should insert an ectopic beat near this time
        insert_ectopic = False
        for e_t in ectopic_times:
            if abs(b_time - e_t) < 1.5:
                insert_ectopic = True
                ectopic_times.remove(e_t)
                break
                
        if insert_ectopic and i > 2 and i < len(beat_times) - 2:
            # Current beat is normal, let's make the NEXT beat ectopic and early
            modified_beat_times.append(b_time)
            is_ectopic.append(False)
            
            # Ectopic beat comes early (e.g., 0.55s after instead of normal ~0.85s)
            pvc_time = b_time + 0.45
            modified_beat_times.append(pvc_time)
            is_ectopic.append(True)
            
            # The beat after the PVC is delayed (compensatory pause)
            # A full compensatory pause means: RR_pre + RR_pvc + RR_post = 2 * Mean_RR
            # Let's just set the post-ectopic beat to be delayed by ~1.3s
            post_time = pvc_time + 1.25
            modified_beat_times.append(post_time)
            is_ectopic.append(False)
            
            # Skip the next scheduled normal beats that would fall inside this window
            while i < len(beat_times) and beat_times[i] < post_time + 0.2:
                i += 1
        else:
            modified_beat_times.append(b_time)
            is_ectopic.append(False)
            i += 1
            
    # 3. Generate ECG waveform by overlaying heartbeat shapes at beat times
    ecg = np.zeros(N)
    
    # Normal P-Q-R-S-T parameters relative to R-peak (t=0)
    # format: (amp, offset, width)
    normal_pqrst = {
        'P': (0.12, -0.20, 0.022),
        'Q': (-0.15, -0.05, 0.008),
        'R': (1.4, 0.0, 0.006),
        'S': (-0.30, 0.04, 0.009),
        'T': (0.28, 0.22, 0.038)
    }
    
    # PVC morphology parameters: no P wave, wide inverted QRS complex, large T wave
    pvc_pqrst = {
        'Q': (0.1, -0.08, 0.015),
        'R': (-1.1, 0.0, 0.022),  # wide, deep negative R-peak
        'S': (0.2, 0.06, 0.015),
        'T': (0.5, 0.25, 0.06)    # large, wide T wave
    }
    
    for b_time, ectopic in zip(modified_beat_times, is_ectopic):
        center_idx = int(b_time * fs)
        # We model the beat in a window around R-peak (-0.4s to +0.6s)
        start_idx = max(0, center_idx - int(0.4 * fs))
        end_idx = min(N, center_idx + int(0.6 * fs))
        
        t_win = (np.arange(start_idx, end_idx) - center_idx) / fs
        beat_signal = np.zeros(len(t_win))
        
        params = pvc_pqrst if ectopic else normal_pqrst
        
        for name, (amp, offset, sigma) in params.items():
            beat_signal += amp * np.exp(-((t_win - offset) ** 2) / (2 * (sigma ** 2)))
            
        ecg[start_idx:end_idx] += beat_signal
        
    # 4. Add noises
    # Baseline wander: 0.15 Hz and 0.3 Hz low-frequency sine waves
    baseline_wander = 0.15 * np.sin(2 * np.pi * 0.12 * t) + 0.08 * np.sin(2 * np.pi * 0.28 * t)
    # Powerline interference: 50 Hz with harmonics
    powerline = 0.02 * np.sin(2 * np.pi * 50 * t) + 0.005 * np.sin(2 * np.pi * 100 * t)
    # High-frequency white noise
    white_noise = np.random.normal(0, 0.03, N)
    
    ecg_clean = ecg.copy()
    ecg_noisy = ecg + baseline_wander + powerline + white_noise
    
    return t, ecg_noisy, modified_beat_times, is_ectopic

def main():
    print("Generating synthetic ECG data...")
    duration = 300  # 5 minutes
    fs = 250       # 250 Hz sampling rate
    
    t, ecg_noisy, beat_times, is_ectopic = generate_ecg(duration_sec=duration, fs=fs)
    
    # Let's save the ECG signal in sample_ecg.csv
    # We will write: time_s, ecg_mv, and an optional column is_peak to help verify
    output_dir = r"C:\Users\cc\.gemini\antigravity-ide\scratch\ecg-hrv-dashboard"
    os.makedirs(output_dir, exist_ok=True)
    
    csv_path = os.path.join(output_dir, "sample_ecg.csv")
    
    # We can pre-mark R-peaks. Let's make an 'is_peak' column, but let the JS peak detector
    # run dynamically, or use it as a ground truth comparison.
    # Actually, let's keep it simple: write columns [Time_s, Amplitude_mV]
    # This is exactly what a real ECG file would have!
    with open(csv_path, mode='w', newline='') as file:
        writer = csv.writer(file)
        writer.writerow(["Time_s", "Amplitude_mV"])
        for i in range(len(t)):
            writer.writerow([f"{t[i]:.4f}", f"{ecg_noisy[i]:.6f}"])
            
    print(f"ECG file saved successfully to: {csv_path}")
    print(f"Total points: {len(t)}")
    print(f"Total true peaks: {len(beat_times)}")
    print(f"Ectopic peaks generated: {sum(is_ectopic)}")

if __name__ == "__main__":
    main()
