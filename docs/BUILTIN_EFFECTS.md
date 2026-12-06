# Built-in effects

SuperTracker hosts VST3, Audio Unit and CLAP effects and instruments, and has six basic insert
effects (EQ, compressor, limiter, delay, reverb, drive) and a send delay and reverbs built in.
The insert effects are internal effects: processors that run inside the host, in the mixer's
insert chain, next to hosted plug-ins. This document describes the interface they are written
against, with Gain as its worked example, and then [the six](#the-basic-effects).

## What an internal effect is

| Part | Where | What it holds |
| --- | --- | --- |
| Processor | `crates/tracker-engine/src/effects/common.rs` (`Processor`, `Core`) | the DSP: in-place stereo `process`, `reset`, optional latency and tail |
| Parameter table | `ParameterInfo` | id, name, unit, range and default in displayed physical units; logarithmic, integer and toggle flags; value labels |
| Descriptor | `Descriptor` | id, name, category, the parameter table, the factory and a control-side tail estimate |
| Catalogue | `crates/tracker-engine/src/effects/mod.rs` (`families`, `catalogue`, `find`) | the one place a family of descriptors is registered |
| Instance | `crates/tracker-engine/src/effects/handle.rs` (`Effect`) | parameter, tempo and bypass mailboxes any thread may write; silence gating; block splitting |
| Insert | `crates/st-audio/src/graph/insert.rs` (`BuiltinFactory`) | the effect as a node of the mixer's insert chain, with saved state |

A project names an internal effect by the component `stfx:<effect id>`, and saves its state as
normalized values by parameter id, so effect ids and parameter ids are persistent; catalogue
order is not. A project that names an effect this version does not have still loads: the insert
passes its signal through and reports that the effect is unavailable.

## Adding an effect

1. Write the processor in a module of `crates/tracker-engine/src/effects/`, as `example.rs` does:
   a struct with a `Core`, a `static` parameter table, an `impl Processor`, and a `descriptors()`
   function returning its `Descriptor`s.
2. Register the module in `families()` in `effects/mod.rs` (the basic effects are in
   `basic_families()` beside it). Nothing else in the engine, the host or the interface lists
   effects by name.
3. Keep to the real-time rules: `process` and `reset` never allocate, lock or block; every buffer
   is allocated in the factory. Sanitize what feedback paths can accumulate.
4. Optionally give it a curated page layout in `ui/effect-pages.js` (`LAYOUTS`: named pages of up
   to eight knobs in sections, with short labels). Without one, the pages list the parameters in
   table order, eight to a page.

The host then lists it (`builtin.effects`, `plugins.list` with the format `Builtin`), the insert
picker and the plug-in browser offer it under its category, its parameters can be automated and
locked per step like a plug-in's, and its state is saved with the song.

## Hosting contract

`tracker_engine::effects` exposes the catalogue, physical parameter metadata, normalized
conversion, instance creation, atomic parameter/tempo/bypass mailboxes, reset, latency/tail
metadata, and in-place stereo processing with an optional sidechain. Create and destroy are
non-render operations. Process and reset have one serialized owner; parameter, tempo, bypass and
metadata getters may overlap render. Rendering, including parameter changes and sidechain
copying, performs no heap allocation. Scratch capacity does not limit callback size: larger
calls are processed in chunks. Bypass returns the input exactly and freezes DSP state; the host
is responsible for bypass fading and latency alignment.

## Send effects

The send delay (with ping-pong) and the room and plate reverbs are not insert effects: they are
part of the mixer (`crates/st-audio/src/graph/sends.rs`) and every song has them.

## The basic effects

Six plain insert effects, in the insert picker and the plug-in browser under *Basic*. Each is a
standard textbook design, written for this engine from the references named below; none is
modelled on a product. They work at any sample rate the engine runs at, smooth every parameter
change, and are saved with the song like any internal effect (`stfx:<id>`). Their knob pages are
the generated ones: the parameters in the order below, eight to a page.

| Effect (id) | What it does | Parameters |
| --- | --- | --- |
| Basic EQ (`basiceq`) | Low shelf, two peaking bands and high shelf in series, then an output gain. All bands at 0 dB pass the signal unchanged. | Low Freq 20–500 Hz, Low Gain ±18 dB · Mid 1 and Mid 2: Freq 80 Hz–12 kHz, Gain ±18 dB, Q 0.3–8 · High Freq 1–18 kHz, High Gain ±18 dB · Output ±18 dB |
| Basic Compressor (`basiccomp`) | Feed-forward compressor with a soft knee; one detector for both channels (the louder one counts). Attack and release are time constants of the gain reduction. | Threshold −60–0 dB · Ratio 1:1–20:1 · Attack 0.1–200 ms · Release 10–2000 ms · Knee 0–24 dB · Make-Up 0–24 dB · Mix 0–100 % |
| Basic Limiter (`basiclimiter`) | Look-ahead peak limiter: the output never exceeds the ceiling (sample peaks). 2 ms of latency, which the mixer compensates. | Input Gain 0–24 dB · Ceiling −24–0 dB · Release 10–1000 ms |
| Basic Delay (`basicdelay`) | Stereo feedback delay, free or synced to the song tempo, with a low-pass in the feedback path and a ping-pong mode (echoes alternate left and right). A change of time crossfades: no click and no pitch glide. | Time 1–2000 ms · Sync on/off · Division 1/32 … 1 bar, straight, dotted (D) and triplet (T) · Feedback 0–95 % · Damping 500 Hz–20 kHz · Mode Stereo / Ping-Pong · Mix 0–100 % |
| Basic Reverb (`basicreverb`) | Feedback delay network of eight lines with input diffusion. Decay is the time for the tail to fall by 60 dB; Damping shortens it for the high frequencies (at 100 % the decay time at 5 kHz is a tenth of the set one). | Size 0–100 % · Decay 0.2–20 s · Damping 0–100 % · Pre-Delay 0–200 ms · Low Cut 20–500 Hz · Mix 0–100 % |
| Basic Drive (`basicdrive`) | Waveshaper run at twice the sample rate: Soft (tanh), Hard (clip) or Asymmetric (biased tanh, with the DC it makes removed), then a tone low-pass. Tube replaces the curve of the Shape by a triode stage (a second harmonic that grows with the level, one half of the wave rounded off before the other); Sag lets that stage get quieter while the signal is loud and recover in a fifth of a second. 31 frames of latency, compensated. | Drive 0–36 dB · Shape Soft / Hard / Asymmetric · Tone 500 Hz–20 kHz · Output −24–+12 dB · Mix 0–100 % · Tube on/off · Sag 0–100 % |

Notes on use:

- A synced Basic Delay takes a bar as four quarter notes. A synced time above 4 s (slow tempos)
  is halved until it fits.
- Basic Drive's tone filter acts on the driven signal only, so at a mix below 100 % the top
  octaves of the driven and the dry signal are slightly out of phase.
- Basic Drive's Tube is a switch of its own, not a fourth Shape, so that songs saved before it existed
  keep their Shape. While it is on, the Shape has no effect. Sag acts on the tube stage only: at 100 % a
  hard-driven stage is about 7 dB quieter, a quiet one is hardly changed. Driven hard, the tube stage is
  about 3 dB louder than the Soft curve; Output makes up for it.
- 2x oversampling lowers the aliasing of the drive; at high drive and high notes some remains.
- While Basic Limiter's ceiling is being turned down, peaks above the new ceiling are clipped
  for the few milliseconds the change takes.

How each is built, and what it was built from:

| Effect | Design | References |
| --- | --- | --- |
| Basic EQ | Four biquads in transposed direct form II with double-precision coefficients: `lowShelf` and `highShelf` with slope S = 1, two `peakingEQ`. | R. Bristow-Johnson, "Cookbook formulae for audio EQ biquad filter coefficients" (the Audio EQ Cookbook). |
| Basic Compressor | Level in dB, soft-knee gain computer, then a smooth branching peak detector on the gain reduction, all in the log domain. | D. Giannoulis, M. Massberg, J. D. Reiss, "Digital Dynamic Range Compressor Design: A Tutorial and Analysis", J. Audio Eng. Soc. 60(6), 2012. |
| Basic Limiter | Gain needed per frame; moving minimum over the look-ahead; exponential release; moving average over the look-ahead (a linear ramp that arrives with the peak); delayed signal times that gain; hard clip at the ceiling as a guard. | U. Zölzer (ed.), "DAFX: Digital Audio Effects", 2nd ed., chapter on dynamics processing. |
| Basic Delay | Two recirculating delay lines read at whole frames; one-pole low-pass in the feedback; crossed feedback for ping-pong; two read taps crossfaded over 30 ms when the time changes. | J. O. Smith, "Physical Audio Signal Processing" (delay lines, feedback comb filters); Zölzer, DAFX, chapter on delays. |
| Basic Reverb | Eight delay lines mixed by a scaled Hadamard matrix (orthogonal, so the loop itself is lossless). Line `i` is `20 ms * (75/20)^(i/7) * (0.3 + 0.7 * size)` long, moved up to the next unused prime number of frames. Per-line gain `10^(-3 * length / (decay * rate))` gives the decay time; a one-pole low-pass per line gives the high-frequency decay. Four Schroeder all-passes per input channel (delays `phi^k` ms and `phi^(k+1/2)` ms, k = 1..4, `phi` the golden ratio, also made prime), a second-order low cut before the network. | J.-M. Jot, A. Chaigne, "Digital delay networks for designing artificial reverberators", AES 90th Convention, 1991; M. R. Schroeder, "Natural sounding artificial reverberation", J. Audio Eng. Soc. 10(3), 1962; J. O. Smith, "Physical Audio Signal Processing" (feedback delay networks). |
| Basic Drive | Half-band FIR (63 taps, Kaiser window, beta 7: flat to 0.4 of the sample rate, 74 dB down from 0.6) for both rate changes; the three curves; a 10 Hz average subtracted for the asymmetric curve and the tube stage; second-order Butterworth tone low-pass as a trapezoidal state-variable filter. Tube: the three-halves law of a triode's plate current between cutoff and a grid held back by its own conduction (tanh), biased midway between the two; Sag: the stage's output divided by 1 + sag × its followed level (20 ms up, 200 ms down), per channel. | Zölzer, DAFX, chapter on nonlinear processing; J. Pakarinen, D. T. Yeh, "A Review of Digital Techniques for Modeling Vacuum-Tube Guitar Amplifiers", Computer Music Journal 33(2), 2009; N. Koren, "Improved Vacuum Tube Models for SPICE Simulations", Glass Audio 8(5), 1996; J. O. Smith, "Spectral Audio Signal Processing" (window method, Kaiser window); V. Zavalishin, "The Art of VA Filter Design"; A. Simper, "Linear Trapezoidal Integrated State Variable Filter". |

Tests: `crates/tracker-engine/tests/basic_effects.rs` and `tests/basic_effects_support/` measure
each effect against these designs (the EQ's response against the analytic one, the compressor's
static curve and time constants, the limiter's ceiling on noise, square waves and impulses, echo
times and levels, the reverb's decay time, the drive's aliasing against a shaper without
oversampling), and check for all six that the output does not depend on the block size, that a
saved setting restores, that a reset clears the tail and that no parameter or input gives a
value that is not finite. Nobody has listened to them yet.
