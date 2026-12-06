//! Measuring what the live mixer plays: levels, stereo image and spectra of mixer strips after
//! their faders, and how pairs of strips interfere, from a few seconds of the running engine.
//!
//! ```text
//!  render thread                        the thread that measures (never the render thread)
//!  -------------                        ---------------------------------------------------
//!  probes on the strips  ~~ rings ~~>   capture_live: StripProbes, aligned Captures
//!  (graph::tap::ProbeBank)              analyze:      Welch spectra, bands, peaks, pairs
//!                                       report:       the answer as JSON, CSV and WAV files
//! ```
//!
//! # What the numbers are
//!
//! * Levels are dBFS: a sine that reaches full scale has a peak of 0 dBFS and an RMS of
//!   -3.01 dBFS. A stereo strip's RMS is the mean power of its two sides.
//! * A [`Spectrum`] is what a spectrum analyser draws: Hann-windowed transforms of
//!   [`Spectrum::fft_size`] frames (32768 up to 50 kHz, 65536 above; fewer for a short
//!   capture) that overlap by three quarters, as the mean power over the capture
//!   ([`Spectrum::average`], Welch's method) and as the largest value any transform had
//!   ([`Spectrum::hold`], which keeps transients the mean hides). A bin's level is that of a
//!   sine with the bin's magnitude, so a full-scale sine reads 0 dBFS; the two sides of a
//!   strip are averaged in power (mean) and the louder one is held (hold).
//! * Third-octave bands sum the power of their bins: a band's level is the RMS of what the
//!   strip carries in the band, and the bands add up to the strip's RMS.
//! * Peaks are local maxima of the mean spectrum, with the frequency and the level
//!   interpolated between bins.
//! * A pair of strips is compared through their mono sums, per third-octave band, from the
//!   cross spectrum averaged over the capture: `correlation` (1 the strips add in the band, -1
//!   they cancel), `coherence` (0 to 1: how fixed their phase relation is), `phaseDeg` and
//!   `sumDb` (the level of their sum against the sum of their powers: about +3 when they
//!   reinforce each other, 0 when they are unrelated, negative when they cancel).

use crate::engine::probe::Capture;
use crate::AudioEngine;
use rustfft::num_complex::Complex;
use rustfft::FftPlanner;
use serde_json::{json, Value};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// The level reported for nothing at all.
pub const FLOOR_DB: f64 = -160.0;
/// A strip that never exceeds this is silent.
pub const SILENT_DB: f64 = -90.0;
/// The longest capture.
pub const MAX_SECONDS: f64 = 30.0;

fn power_db(power: f64) -> f64 {
    if power > 1e-16 {
        10.0 * power.log10()
    } else {
        FLOOR_DB
    }
}

fn rounded(value: f64, digits: i32) -> f64 {
    let scale = 10f64.powi(digits);
    (value * scale).round() / scale
}

/// The averaged and the held magnitude spectrum of a strip. See the module documentation.
#[derive(Debug, Clone, PartialEq)]
pub struct Spectrum {
    pub fft_size: usize,
    /// How many transforms were averaged.
    pub frames: usize,
    /// The distance between two bins, in Hz. Bin `k` is at `k * bin_hz`.
    pub bin_hz: f64,
    /// dBFS per bin, 0 to Nyquist: the mean power over the capture.
    pub average: Vec<f64>,
    /// dBFS per bin: the largest value of any transform.
    pub hold: Vec<f64>,
}

/// How much of the spectra an answer carries.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Resolution {
    /// Third-octave bands and peaks only.
    Bands,
    /// Points a 24th of an octave apart from 20 Hz to Nyquist.
    Fine,
    /// Every bin.
    Full,
}

impl Resolution {
    pub fn parse(text: &str) -> Option<Resolution> {
        match text {
            "bands" => Some(Resolution::Bands),
            "fine" => Some(Resolution::Fine),
            "full" => Some(Resolution::Full),
            _ => None,
        }
    }
}

/// What [`analyze`] found.
pub struct Analysis {
    pub sample_rate: f64,
    /// Frames measured (the same for every strip).
    pub frames: usize,
    /// Per strip: `{channel, silent, peakDb, rmsDb, crestDb, correlation, sideMidDb, balanceDb,
    /// overs, dominantHz, bands: [{hz, db, relDb}], peaks: [{hz, db, holdDb}], arrivalFrames,
    /// droppedFrames}`. A silent strip has its levels and a `note` only.
    pub channels: Vec<Value>,
    /// Per pair of strips that both sound: `{a, b, correlation, bands: [{hz, correlation,
    /// coherence, phaseDeg, sumDb}]}`.
    pub pairs: Vec<Value>,
    /// Per strip.
    pub spectra: Vec<Spectrum>,
}

const NOMINAL: [f64; 10] = [1.0, 1.25, 1.6, 2.0, 2.5, 3.15, 4.0, 5.0, 6.3, 8.0];

/// The third-octave bands from 20 Hz to Nyquist that hold at least one bin: the nominal centre
/// frequency and the bins.
fn third_octave_bands(bin_hz: f64, bins: usize) -> Vec<(f64, Range<usize>)> {
    let nyquist = bin_hz * (bins - 1) as f64;
    let mut bands = Vec::new();
    for number in 13usize.. {
        let centre = 1000.0 * 2f64.powf((number as f64 - 30.0) / 3.0);
        let (low, high) = (centre * 2f64.powf(-1.0 / 6.0), centre * 2f64.powf(1.0 / 6.0));
        if low >= nyquist {
            break;
        }
        let range = ((low / bin_hz).ceil() as usize).max(1)..((high / bin_hz).ceil() as usize).min(bins);
        if !range.is_empty() {
            bands.push((NOMINAL[number % 10] * 10f64.powi((number / 10) as i32), range));
        }
    }
    bands
}

/// The strongest local maxima of `spectrum.average`: `(hz, dB, held dB)`, loudest first.
fn peaks(spectrum: &Spectrum, count: usize) -> Vec<(f64, f64, f64)> {
    let levels = &spectrum.average;
    if levels.len() < 8 || count == 0 {
        return Vec::new();
    }
    let top = levels.iter().copied().fold(FLOOR_DB, f64::max);
    let threshold = (top - 80.0).max(-120.0);
    let first = ((10.0 / spectrum.bin_hz).ceil() as usize).max(2);
    let mut found: Vec<(f64, f64, f64)> = Vec::new();
    for bin in first..levels.len() - 2 {
        let (before, here, after) = (levels[bin - 1], levels[bin], levels[bin + 1]);
        if here <= threshold || here <= before || here < after || here <= levels[bin - 2] || here < levels[bin + 2] {
            continue;
        }
        // A sine between two bins of a Hann window: the ratio of the bin to its louder
        // neighbour says how far between, and by how much the bin reads low.
        let ratio = 10f64.powf((before.max(after) - here) / 20.0);
        let offset = ((2.0 * ratio - 1.0) / (ratio + 1.0)).clamp(0.0, 0.5);
        let low = if offset > 1e-6 { 20.0 * (std::f64::consts::PI * offset * (1.0 - offset * offset) / (std::f64::consts::PI * offset).sin()).log10() } else { 0.0 };
        found.push(((bin as f64 + if after > before { offset } else { -offset }) * spectrum.bin_hz, here + low, spectrum.hold[bin] + low));
    }
    found.sort_by(|a, b| b.1.total_cmp(&a.1));
    found.truncate(count);
    found
}

/// Measures captures of the same stretch of time. `peak_count` is how many spectral peaks a
/// strip lists.
pub fn analyze(captures: &[Capture], sample_rate: f64, peak_count: usize) -> Analysis {
    let frames = captures.iter().map(|capture| capture.left.len().min(capture.right.len())).min().unwrap_or(0);
    let target: usize = if sample_rate > 50_000.0 { 65_536 } else { 32_768 };
    let mut size = 256;
    while size * 2 <= frames.min(target) {
        size *= 2;
    }
    let (hop, bins, bin_hz) = (size / 4, size / 2 + 1, sample_rate / size as f64);
    let window: Vec<f32> = (0..size).map(|index| 0.5 - 0.5 * (std::f64::consts::TAU * index as f64 / size as f64).cos() as f32).collect();
    // A capture shorter than the smallest transform is padded with zeros: only the part of the
    // window that meets signal counts.
    let used = &window[..size.min(frames.max(1))];
    let (window_sum, window_power) = used.iter().fold((0.0f64, 0.0f64), |(sum, power), value| (sum + *value as f64, power + (*value as f64).powi(2)));
    let transforms = if frames >= size { (frames - size) / hop + 1 } else { 1 };
    let bands = third_octave_bands(bin_hz, bins);
    let fft = FftPlanner::<f32>::new().plan_fft_forward(size);
    let mut buffer = vec![Complex::new(0.0f32, 0.0); size];
    let mut scratch = vec![Complex::new(0.0f32, 0.0); fft.get_inplace_scratch_len()];
    // Per strip: the summed power per bin (the mean of the two sides), the held power, and
    // the mono spectrum of the transform at hand.
    let mut mean = vec![vec![0.0f64; bins]; captures.len()];
    let mut hold = vec![vec![0.0f64; bins]; captures.len()];
    let mut mono = vec![vec![Complex::new(0.0f32, 0.0); bins]; captures.len()];
    let pairs: Vec<(usize, usize)> = (0..captures.len()).flat_map(|a| (a + 1..captures.len()).map(move |b| (a, b))).collect();
    // Per pair and band: the cross spectrum and the two powers.
    let mut cross = vec![vec![(Complex::new(0.0f64, 0.0), 0.0f64, 0.0f64); bands.len()]; pairs.len()];
    for transform in 0..transforms {
        let start = transform * hop;
        for (index, capture) in captures.iter().enumerate() {
            for (side, samples) in [&capture.left, &capture.right].into_iter().enumerate() {
                for (at, value) in buffer.iter_mut().enumerate() {
                    *value = Complex::new(samples.get(start + at).copied().unwrap_or(0.0) * window[at], 0.0);
                }
                fft.process_with_scratch(&mut buffer, &mut scratch);
                for bin in 0..bins {
                    let power = buffer[bin].norm_sqr() as f64;
                    mean[index][bin] += 0.5 * power;
                    hold[index][bin] = hold[index][bin].max(power);
                    mono[index][bin] = if side == 0 { buffer[bin] * 0.5 } else { mono[index][bin] + buffer[bin] * 0.5 };
                }
            }
        }
        for (pair, (a, b)) in pairs.iter().enumerate() {
            for (band, (_, range)) in bands.iter().enumerate() {
                let sums = &mut cross[pair][band];
                for bin in range.clone() {
                    let (x, y) = (mono[*a][bin], mono[*b][bin]);
                    let product = x * y.conj();
                    sums.0 += Complex::new(product.re as f64, product.im as f64);
                    sums.1 += x.norm_sqr() as f64;
                    sums.2 += y.norm_sqr() as f64;
                }
            }
        }
    }
    // A bin's power as the square of the amplitude of a sine, and as its share of the mean
    // square of the signal.
    let sine = 4.0 / (window_sum * window_sum).max(1e-30);
    let share = 2.0 / (used.len() as f64 * window_power).max(1e-30);
    let silent_peak = 10f64.powf(SILENT_DB / 20.0) as f32;
    let (mut channels, mut spectra, mut sounding) = (Vec::new(), Vec::new(), Vec::new());
    for (index, capture) in captures.iter().enumerate() {
        let spectrum = Spectrum {
            fft_size: size,
            frames: transforms,
            bin_hz,
            average: mean[index].iter().map(|power| power_db(power / transforms as f64 * sine)).collect(),
            hold: hold[index].iter().map(|power| power_db(power * sine)).collect(),
        };
        let (left, right) = (&capture.left[..frames], &capture.right[..frames]);
        let peak = left.iter().chain(right).fold(0.0f32, |peak, sample| peak.max(sample.abs()));
        let overs = left.iter().chain(right).filter(|sample| sample.abs() >= 1.0).count();
        let (mut ll, mut rr, mut lr) = (0.0f64, 0.0f64, 0.0f64);
        for (l, r) in left.iter().zip(right) {
            ll += (*l as f64).powi(2);
            rr += (*r as f64).powi(2);
            lr += *l as f64 * *r as f64;
        }
        let mean_square = if frames > 0 { (ll + rr) / (2.0 * frames as f64) } else { 0.0 };
        let (peak_db, rms_db) = (power_db((peak as f64).powi(2)), power_db(mean_square));
        let mut channel = json!({ "channel": capture.owner, "silent": peak < silent_peak, "peakDb": rounded(peak_db, 2), "rmsDb": rounded(rms_db, 2), "arrivalFrames": capture.arrival, "droppedFrames": capture.dropped });
        if peak < silent_peak {
            channel["note"] = json!(format!("Nothing sounded on this channel during the capture (it stayed below {SILENT_DB} dBFS)."));
        } else {
            let found = peaks(&spectrum, peak_count);
            channel["crestDb"] = json!(rounded(peak_db - rms_db, 2));
            channel["correlation"] = if ll > 1e-12 && rr > 1e-12 { json!(rounded(lr / (ll * rr).sqrt(), 3)) } else { Value::Null };
            channel["sideMidDb"] = json!(rounded(power_db((ll + rr - 2.0 * lr).max(0.0) / (ll + rr + 2.0 * lr).max(1e-30)), 2));
            channel["balanceDb"] = if ll > 1e-12 && rr > 1e-12 { json!(rounded(10.0 * (rr / ll).log10(), 2)) } else { Value::Null };
            channel["overs"] = json!(overs);
            channel["dominantHz"] = found.first().map_or(Value::Null, |(hz, _, _)| json!(rounded(*hz, 2)));
            channel["bands"] = bands
                .iter()
                .map(|(hz, range)| {
                    let level = power_db(mean[index][range.clone()].iter().sum::<f64>() / transforms as f64 * share);
                    json!({ "hz": hz, "db": rounded(level, 2), "relDb": rounded(level - rms_db, 2) })
                })
                .collect();
            channel["peaks"] = found.iter().map(|(hz, level, held)| json!({ "hz": rounded(*hz, 2), "db": rounded(*level, 2), "holdDb": rounded(*held, 2) })).collect();
            sounding.push(index);
        }
        channels.push(channel);
        spectra.push(spectrum);
    }
    let mut compared = Vec::new();
    for (pair, (a, b)) in pairs.iter().enumerate() {
        if !sounding.contains(a) || !sounding.contains(b) {
            continue;
        }
        let mid = |capture: &Capture, frame: usize| 0.5 * (capture.left[frame] as f64 + capture.right[frame] as f64);
        let (mut xx, mut yy, mut xy) = (0.0f64, 0.0f64, 0.0f64);
        for frame in 0..frames {
            let (x, y) = (mid(&captures[*a], frame), mid(&captures[*b], frame));
            xx += x * x;
            yy += y * y;
            xy += x * y;
        }
        // Bands in which either strip carries less than -100 dBFS say nothing.
        let quiet = 1e-10 / share * transforms as f64;
        let per_band: Vec<Value> = bands
            .iter()
            .zip(&cross[pair])
            .filter(|(_, (_, x, y))| *x > quiet && *y > quiet)
            .map(|((hz, _), (xy, x, y))| {
                json!({
                    "hz": hz, "correlation": rounded(xy.re / (x * y).sqrt(), 3), "coherence": rounded((xy.norm_sqr() / (x * y)).min(1.0), 3),
                    "phaseDeg": rounded(xy.im.atan2(xy.re).to_degrees(), 1), "sumDb": rounded(power_db(((x + y + 2.0 * xy.re) / (x + y)).max(0.0)).max(-60.0), 2),
                })
            })
            .collect();
        compared.push(json!({
            "a": captures[*a].owner, "b": captures[*b].owner,
            "correlation": if xx > 1e-12 && yy > 1e-12 { json!(rounded(xy / (xx * yy).sqrt(), 3)) } else { Value::Null },
            "bands": per_band,
        }));
    }
    Analysis { sample_rate, frames, channels, pairs: compared, spectra }
}

/// The rows of a spectrum at `resolution` ([`Resolution::Bands`] counts as fine): `(hz, mean
/// dB, held dB)`. A fine point is the loudest bin of its 24th of an octave, as an analyser
/// draws it, or lies between the two bins around it where bins are further apart than points.
pub fn spectrum_rows(spectrum: &Spectrum, resolution: Resolution) -> Vec<(f64, f64, f64)> {
    let bins = spectrum.average.len();
    if resolution == Resolution::Full {
        return (0..bins).map(|bin| (bin as f64 * spectrum.bin_hz, spectrum.average[bin], spectrum.hold[bin])).collect();
    }
    let nyquist = spectrum.bin_hz * (bins - 1) as f64;
    let mut rows = Vec::new();
    for point in 0.. {
        let hz = 20.0 * 2f64.powf(point as f64 / 24.0);
        if hz > nyquist {
            break;
        }
        let range = ((hz * 2f64.powf(-1.0 / 48.0) / spectrum.bin_hz).ceil() as usize)..((hz * 2f64.powf(1.0 / 48.0) / spectrum.bin_hz).ceil() as usize).min(bins);
        let level = |levels: &[f64]| {
            if range.is_empty() {
                let at = hz / spectrum.bin_hz;
                let (below, part) = ((at.floor() as usize).min(bins - 2), at - at.floor());
                levels[below] * (1.0 - part) + levels[below + 1] * part
            } else {
                levels[range.clone()].iter().copied().fold(FLOOR_DB, f64::max)
            }
        };
        rows.push((hz, level(&spectrum.average), level(&spectrum.hold)));
    }
    rows
}

/// The spectra as CSV: `hz`, then per strip its mean and its held level in dBFS.
pub fn spectrum_csv(spectra: &[Spectrum], labels: &[String], resolution: Resolution) -> String {
    let columns: Vec<Vec<(f64, f64, f64)>> = spectra.iter().map(|spectrum| spectrum_rows(spectrum, resolution)).collect();
    let mut text = String::from("hz");
    for label in labels {
        let label = label.replace([',', '"', '\n', '\r'], " ");
        text.push_str(&format!(",{label} avg dBFS,{label} hold dBFS"));
    }
    text.push('\n');
    for row in 0..columns.first().map_or(0, Vec::len) {
        text.push_str(&format!("{:.3}", columns[0][row].0));
        for column in &columns {
            text.push_str(&format!(",{:.2},{:.2}", column[row].1, column[row].2));
        }
        text.push('\n');
    }
    text
}

/// Captures `seconds` of the strips `owners` from the engine while a device renders it. The
/// captures cover the same stretch of time; they are shorter than asked when the strips stop
/// delivering (the mixer changed), and it is an error when nothing renders the engine.
pub fn capture_live(engine: &AudioEngine, owners: &[String], seconds: f64) -> Result<(Vec<Capture>, f64), String> {
    let mut probes = engine.probe_strips(owners)?;
    let rate = probes.sample_rate();
    let wanted = (seconds.clamp(0.05, MAX_SECONDS) * rate).round() as usize;
    let started = Instant::now();
    let patience = Duration::from_secs_f64(seconds.clamp(0.05, MAX_SECONDS) + 2.0);
    let mut have = 0;
    while have < wanted && started.elapsed() < patience {
        std::thread::sleep(Duration::from_millis(10));
        have = probes.drain();
    }
    if have == 0 {
        return Err("No audio arrived from the mixer: the audio engine is not running on a device.".into());
    }
    Ok((probes.finish(wanted), rate))
}

/// What a report carries besides the measurements.
#[derive(Debug, Clone, PartialEq)]
pub struct ReportOptions {
    pub resolution: Resolution,
    /// Spectral peaks per strip.
    pub peaks: usize,
    /// Names for the strips, in their order (CSV columns, WAV file names); their owners
    /// otherwise.
    pub labels: Vec<String>,
    /// Write the spectra here as CSV instead of answering with them.
    pub spectrum_path: Option<PathBuf>,
    /// Write the captures as 32-bit float WAV files: this path for one strip, and
    /// `<stem>-<label>.wav` beside it per strip for several.
    pub wav_path: Option<PathBuf>,
}

impl Default for ReportOptions {
    fn default() -> Self {
        ReportOptions { resolution: Resolution::Bands, peaks: 12, labels: Vec::new(), spectrum_path: None, wav_path: None }
    }
}

fn file_label(label: &str) -> String {
    let cleaned: String = label.chars().map(|character| if character.is_alphanumeric() || character == '-' || character == '_' { character } else { '_' }).collect();
    if cleaned.is_empty() {
        "channel".into()
    } else {
        cleaned
    }
}

/// Analyses `captures` and writes what `options` ask for. The answer: `{sampleRate, seconds,
/// frames, fftSize, binHz, spectrumFrames, channels: [...], pairs: [...], spectrumPath?}`
/// with [`Analysis::channels`] and [`Analysis::pairs`]; a channel also has `spectrum: {hz,
/// avgDb, holdDb}` (fine resolution without a spectrum path) and `wavPath`.
pub fn report(captures: &[Capture], sample_rate: f64, options: &ReportOptions) -> Result<Value, String> {
    if options.resolution == Resolution::Full && options.spectrum_path.is_none() {
        return Err("The full spectrum is too large for an answer: give spectrumPath to have it written as CSV.".into());
    }
    let analysis = analyze(captures, sample_rate, options.peaks);
    let label = |index: usize| options.labels.get(index).cloned().unwrap_or_else(|| captures[index].owner.clone());
    let mut channels = analysis.channels;
    if let Some(path) = &options.wav_path {
        let stem = path.file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_default();
        let mut used: Vec<PathBuf> = Vec::new();
        for (index, capture) in captures.iter().enumerate() {
            let mut file = if captures.len() == 1 { path.clone() } else { path.with_file_name(format!("{stem}-{}.wav", file_label(&label(index)))) };
            if used.contains(&file) {
                file = path.with_file_name(format!("{stem}-{}-{}.wav", file_label(&label(index)), index + 1));
            }
            let spec = st_samples::wav::WavSpec::stereo(sample_rate.round() as u32, st_samples::wav::WavEncoding::Float32);
            st_samples::wav::write_wav(&file, spec, &[&capture.left[..analysis.frames], &capture.right[..analysis.frames]], &[]).map_err(|error| format!("Could not write {}: {error}", file.display()))?;
            channels[index]["wavPath"] = json!(file);
            used.push(file);
        }
    }
    let first = analysis.spectra.first();
    let mut result = json!({
        "sampleRate": sample_rate, "frames": analysis.frames, "seconds": rounded(analysis.frames as f64 / sample_rate, 3),
        "fftSize": first.map_or(0, |spectrum| spectrum.fft_size), "binHz": first.map_or(0.0, |spectrum| rounded(spectrum.bin_hz, 4)), "spectrumFrames": first.map_or(0, |spectrum| spectrum.frames),
    });
    match &options.spectrum_path {
        Some(path) => {
            let labels: Vec<String> = (0..captures.len()).map(label).collect();
            write_text(path, &spectrum_csv(&analysis.spectra, &labels, options.resolution))?;
            result["spectrumPath"] = json!(path);
            result["spectrumResolution"] = json!(if options.resolution == Resolution::Full { "full" } else { "fine" });
        }
        None if options.resolution == Resolution::Fine => {
            for (channel, spectrum) in channels.iter_mut().zip(&analysis.spectra) {
                if channel["silent"] == json!(true) {
                    continue;
                }
                let rows = spectrum_rows(spectrum, Resolution::Fine);
                channel["spectrum"] = json!({
                    "hz": rows.iter().map(|row| rounded(row.0, 1)).collect::<Vec<_>>(),
                    "avgDb": rows.iter().map(|row| rounded(row.1, 1)).collect::<Vec<_>>(),
                    "holdDb": rows.iter().map(|row| rounded(row.2, 1)).collect::<Vec<_>>(),
                });
            }
        }
        None => {}
    }
    result["channels"] = Value::Array(channels);
    result["pairs"] = Value::Array(analysis.pairs);
    Ok(result)
}

fn write_text(path: &Path, text: &str) -> Result<(), String> {
    std::fs::write(path, text).map_err(|error| format!("Could not write {}: {error}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f64 = 48_000.0;

    fn tone(parts: &[(f64, f64)], frames: usize, delay: usize) -> Vec<f32> {
        (0..frames).map(|frame| parts.iter().map(|(hz, level)| level * (std::f64::consts::TAU * hz * (frame + delay) as f64 / RATE).sin()).sum::<f64>() as f32).collect()
    }

    fn capture(owner: &str, left: Vec<f32>, right: Vec<f32>) -> Capture {
        Capture { owner: owner.into(), left, right, arrival: 0, dropped: 0 }
    }

    fn number(value: &Value) -> f64 {
        value.as_f64().unwrap_or_else(|| panic!("a number, not {value}"))
    }

    #[test]
    fn a_sine_is_measured_at_its_level_in_its_band_and_at_its_frequency() {
        let sine = tone(&[(1000.0, 0.5)], 2 * 48_000, 0);
        let analysis = analyze(&[capture("track:a", sine.clone(), sine)], RATE, 8);
        let channel = &analysis.channels[0];
        assert_eq!((channel["silent"].as_bool(), analysis.frames), (Some(false), 96_000));
        assert!((number(&channel["peakDb"]) + 6.02).abs() < 0.02 && (number(&channel["rmsDb"]) + 9.03).abs() < 0.02 && (number(&channel["crestDb"]) - 3.01).abs() < 0.03, "{channel}");
        assert_eq!((number(&channel["correlation"]), number(&channel["balanceDb"]), number(&channel["overs"])), (1.0, 0.0, 0.0));
        assert!(number(&channel["sideMidDb"]) < -100.0, "a mono signal has no side");
        assert!((number(&channel["dominantHz"]) - 1000.0).abs() < 0.2, "{}", channel["dominantHz"]);
        let loudest = channel["bands"].as_array().unwrap().iter().max_by(|a, b| number(&a["db"]).total_cmp(&number(&b["db"]))).unwrap();
        assert_eq!(number(&loudest["hz"]), 1000.0);
        assert!((number(&loudest["db"]) + 9.03).abs() < 0.1 && number(&loudest["relDb"]).abs() < 0.1, "the band holds the sine's RMS: {loudest}");
        let bands: Vec<f64> = channel["bands"].as_array().unwrap().iter().map(|band| number(&band["hz"])).collect();
        assert_eq!((bands[0], bands[2], bands[bands.len() - 1], bands.len()), (20.0, 31.5, 25_000.0, 32));
        let peak = &channel["peaks"][0];
        assert!((number(&peak["db"]) + 6.02).abs() < 0.1 && (number(&peak["holdDb"]) + 6.02).abs() < 0.1, "a peak reads the sine's amplitude: {peak}");
        let spectrum = &analysis.spectra[0];
        assert_eq!((spectrum.fft_size, spectrum.frames, spectrum.average.len()), (32_768, 8, 16_385));
        assert!(spectrum.average[(5000.0 / spectrum.bin_hz) as usize] < -120.0, "the window's skirt is far below the sine");
    }

    #[test]
    fn partials_are_listed_by_level_and_a_burst_shows_in_the_held_spectrum() {
        let frames = 4 * 48_000;
        let mut signal = tone(&[(110.0, 0.4), (220.0, 0.2), (3301.7, 0.05)], frames, 0);
        // A 20 ms burst at 9 kHz: far below the partials on average, as loud as them while it lasts.
        let burst = tone(&[(9000.0, 0.3)], 960, 0);
        for (frame, value) in burst.iter().enumerate() {
            signal[100_000 + frame] += value;
        }
        let analysis = analyze(&[capture("master", signal.clone(), signal)], RATE, 3);
        let peaks = analysis.channels[0]["peaks"].as_array().unwrap();
        let found: Vec<(f64, f64)> = peaks.iter().map(|peak| (number(&peak["hz"]), number(&peak["db"]))).collect();
        for ((hz, level), (wanted_hz, wanted_level)) in found.iter().zip([(110.0, -7.96), (220.0, -13.98), (3301.7, -26.02)]) {
            assert!((hz - wanted_hz).abs() < 0.3 && (level - wanted_level).abs() < 0.15, "{found:?}");
        }
        let spectrum = &analysis.spectra[0];
        let bin = (9000.0 / spectrum.bin_hz).round() as usize;
        assert!(spectrum.hold[bin] > spectrum.average[bin] + 6.0 && spectrum.hold[bin] > -45.0, "held {} mean {}", spectrum.hold[bin], spectrum.average[bin]);
        let fine = spectrum_rows(spectrum, Resolution::Fine);
        assert!((fine[0].0 - 20.0).abs() < 1e-9 && fine.len() > 240 && fine.last().unwrap().0 <= 24_000.0);
        let nearest = fine.iter().min_by(|a, b| (a.0 - 220.0).abs().total_cmp(&(b.0 - 220.0).abs())).unwrap();
        assert!((nearest.1 + 13.98).abs() < 0.5, "a fine point shows the partial inside it: {nearest:?}");
        let csv = spectrum_csv(&analysis.spectra, &["Mix, all".into()], Resolution::Full);
        let lines: Vec<&str> = csv.lines().collect();
        assert_eq!((lines[0], lines.len()), ("hz,Mix  all avg dBFS,Mix  all hold dBFS", 16_386));
        assert!(lines[2].starts_with("1.465,"), "{}", lines[2]);
    }

    #[test]
    fn silence_is_called_silence_and_short_captures_are_measured_with_a_smaller_transform() {
        let analysis = analyze(&[capture("bus:fx", vec![0.0; 48_000], vec![0.0; 48_000])], RATE, 8);
        let channel = &analysis.channels[0];
        assert_eq!((channel["silent"].as_bool(), number(&channel["peakDb"])), (Some(true), FLOOR_DB));
        assert!(channel["note"].as_str().unwrap().contains("Nothing sounded") && channel.get("bands").is_none() && analysis.pairs.is_empty());
        let sine = tone(&[(2000.0, 1.0)], 3000, 0);
        let short = analyze(&[capture("track:a", sine.clone(), vec![0.0; 3000])], RATE, 8);
        assert_eq!((short.spectra[0].fft_size, short.frames), (2048, 3000));
        assert!((number(&short.channels[0]["rmsDb"]) + 6.02).abs() < 0.05, "one side only: half the power");
        assert!(short.channels[0]["correlation"].is_null() && (number(&short.channels[0]["dominantHz"]) - 2000.0).abs() < 3.0);
        assert!(number(&short.channels[0]["overs"]) > 0.0, "samples at full scale are counted");
        assert!(analyze(&[], RATE, 8).channels.is_empty());
        assert_eq!(analyze(&[capture("master", Vec::new(), Vec::new())], RATE, 8).channels[0]["silent"], json!(true));
    }

    #[test]
    fn two_strips_that_cancel_reinforce_or_comb_are_told_apart_per_band() {
        let frames = 2 * 48_000;
        let parts = [(100.0, 0.3), (1000.0, 0.3)];
        let stereo = |owner: &str, signal: Vec<f32>| capture(owner, signal.clone(), signal);
        let direct = tone(&parts, frames, 0);
        let inverted: Vec<f32> = direct.iter().map(|sample| -sample).collect();
        // 24 frames are half a period at 1 kHz and 1/20 of one at 100 Hz.
        let delayed = tone(&parts, frames, 24);
        let analysis = analyze(&[stereo("track:a", direct.clone()), stereo("track:b", direct), stereo("track:c", inverted), stereo("track:d", delayed)], RATE, 4);
        let pair = |a: &str, b: &str| analysis.pairs.iter().find(|pair| pair["a"] == json!(a) && pair["b"] == json!(b)).unwrap().clone();
        let band = |pair: &Value, hz: f64| pair["bands"].as_array().unwrap().iter().find(|band| number(&band["hz"]) == hz).unwrap().clone();
        assert_eq!(analysis.pairs.len(), 6);
        let same = pair("track:a", "track:b");
        assert_eq!(number(&same["correlation"]), 1.0);
        assert!((number(&band(&same, 1000.0)["sumDb"]) - 3.01).abs() < 0.02 && number(&band(&same, 100.0)["coherence"]) > 0.999, "{same}");
        let opposite = pair("track:a", "track:c");
        assert_eq!((number(&opposite["correlation"]), number(&band(&opposite, 100.0)["correlation"])), (-1.0, -1.0));
        assert!(number(&band(&opposite, 1000.0)["sumDb"]) < -40.0 && number(&band(&opposite, 1000.0)["phaseDeg"]).abs() > 179.0);
        let comb = pair("track:a", "track:d");
        let (low, high) = (band(&comb, 100.0), band(&comb, 1000.0));
        assert!(number(&low["correlation"]) > 0.9 && number(&low["sumDb"]) > 2.5 && (number(&low["phaseDeg"]).abs() - 18.0).abs() < 1.0, "{low}");
        assert!(number(&high["correlation"]) < -0.99 && number(&high["sumDb"]) < -30.0 && number(&high["coherence"]) > 0.99, "{high}");
        assert!(comb["bands"].as_array().unwrap().iter().all(|band| number(&band["hz"]) != 8000.0), "bands in which a strip carries nothing are left out: {comb}");
    }
}
