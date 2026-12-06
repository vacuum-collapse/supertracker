//! Probes of [`AudioEngine`]: the post-fader signal of mixer strips, read from the engine while
//! it renders, sample-aligned across strips. For measuring what plays ([`crate::analysis`]).
//!
//! ```text
//!  render thread (Plan::process, after a strip's fader)        the thread that measures
//!  ----------------------------------------------------        ------------------------
//!  ProbeBank::capture(strip, block, signal)  ~~ rings ~~>      StripProbes::drain / finish
//! ```
//!
//! Arming a probe compiles nothing and changes nothing the engine renders
//! ([`crate::graph::tap::ProbeBank`]). Every block says at which graph frame it starts and how
//! many frames the strip's signal lags the engine there (the plan's delay compensation), so
//! each strip's frames are placed in the engine's time: frame `n` of every [`Capture`] of one
//! [`StripProbes::finish`] is the same instant of the song, whatever latency the strips'
//! inserts have.

use super::AudioEngine;
use crate::graph::tap::{strip_number, Probe};

/// What one strip carried after its fader.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Capture {
    /// The strip: `track:<id>`, `bus:<id>` or `master`.
    pub owner: String,
    pub left: Vec<f32>,
    pub right: Vec<f32>,
    /// Frames the strip's signal lagged the engine (already taken out of the alignment).
    pub arrival: u32,
    /// Frames lost because the reader fell behind; they are silence in the capture.
    pub dropped: u64,
}

struct Channel {
    owner: String,
    probe: Probe,
    left: Vec<f32>,
    right: Vec<f32>,
    /// The engine time of `left[0]`.
    start: Option<i64>,
    arrival: u32,
}

/// Armed probes on some strips and what they have delivered so far. Dropping it releases them.
pub struct StripProbes {
    channels: Vec<Channel>,
    sample_rate: f64,
    scratch: (Vec<f32>, Vec<f32>),
}

impl AudioEngine {
    /// Arms a post-fader probe on each of the strips `owners` (`track:<id>`, `bus:<id>`,
    /// `master`). The render thread fills them from its next block on; [`StripProbes::drain`]
    /// must be called a few times a second (a probe holds two seconds).
    pub fn probe_strips(&self, owners: &[String]) -> Result<StripProbes, String> {
        let state = self.lock();
        if let Some(missing) = owners.iter().find(|owner| state.core.spec.strip(owner).is_none()) {
            return Err(format!("The mixer has no channel {missing}."));
        }
        let sample_rate = state.core.compiler.sample_rate();
        let numbers: Vec<u64> = owners.iter().map(|owner| strip_number(owner)).collect();
        let probes = state.core.compiler.probes().arm(&numbers, (sample_rate * 2.0) as usize)?;
        let channels = owners.iter().zip(probes).map(|(owner, probe)| Channel { owner: owner.clone(), probe, left: Vec::new(), right: Vec::new(), start: None, arrival: 0 }).collect();
        Ok(StripProbes { channels, sample_rate, scratch: (Vec::new(), Vec::new()) })
    }
}

impl StripProbes {
    pub fn sample_rate(&self) -> f64 {
        self.sample_rate
    }

    /// Takes what the probes hold. Returns how many frames every strip has by now over the
    /// same stretch of time.
    pub fn drain(&mut self) -> usize {
        let (left, right) = &mut self.scratch;
        for channel in &mut self.channels {
            loop {
                left.clear();
                right.clear();
                let Some(block) = channel.probe.pop(left, right) else { break };
                let at = block.time as i64 - block.arrival as i64;
                let position = at - *channel.start.get_or_insert(at);
                // A block from before the first one, or from another clock (the engine was
                // restarted): not part of this capture.
                if position < 0 || position > channel.left.len() as i64 + 60 * self.sample_rate as i64 {
                    continue;
                }
                let (position, frames) = (position as usize, block.frames as usize);
                if channel.left.len() < position + frames {
                    channel.left.resize(position + frames, 0.0);
                    channel.right.resize(position + frames, 0.0);
                }
                channel.left[position..position + frames].copy_from_slice(left);
                channel.right[position..position + frames].copy_from_slice(right);
                channel.arrival = block.arrival;
            }
        }
        self.window().map_or(0, |(_, frames)| frames)
    }

    /// The stretch of engine time every strip has: its start and length.
    fn window(&self) -> Option<(i64, usize)> {
        let mut window: Option<(i64, i64)> = None;
        for channel in &self.channels {
            let start = channel.start?;
            let end = start + channel.left.len() as i64;
            window = Some(window.map_or((start, end), |(from, to)| (from.max(start), to.min(end))));
        }
        window.map(|(from, to)| (from, (to - from).max(0) as usize))
    }

    /// Releases the probes. The captures, in the order the strips were asked for: the same
    /// stretch of time for every strip, at most `frames` frames. Empty captures when a strip
    /// delivered nothing.
    pub fn finish(mut self, frames: usize) -> Vec<Capture> {
        self.drain();
        let window = self.window();
        self.channels
            .iter_mut()
            .map(|channel| {
                let (mut left, mut right) = (std::mem::take(&mut channel.left), std::mem::take(&mut channel.right));
                match (window, channel.start) {
                    (Some((from, length)), Some(start)) => {
                        let skip = (from - start) as usize;
                        let length = length.min(frames);
                        left.drain(..skip.min(left.len()));
                        right.drain(..skip.min(right.len()));
                        left.truncate(length);
                        right.truncate(length);
                    }
                    _ => {
                        left.clear();
                        right.clear();
                    }
                }
                Capture { owner: channel.owner.clone(), left, right, arrival: channel.arrival, dropped: channel.probe.dropped() }
            })
            .collect()
    }
}
