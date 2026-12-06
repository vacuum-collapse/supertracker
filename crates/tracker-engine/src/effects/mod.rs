//! Built-in effects.
//!
//! First-party processors, written for this engine. Effect ids and parameter
//! ids are persistent (saved projects refer to them); catalogue indices are not project
//! identities. All ranges and defaults are in displayed physical units.
//!
//! | module         | holds                                                              |
//! |----------------|--------------------------------------------------------------------|
//! | (this one)     | the catalogue: [`catalogue`], [`find`], the parameter mapping      |
//! | [`handle`]     | [`Effect`]: an instance with parameter mailboxes, bypass and gating |
//! | [`common`]     | the [`Processor`] interface, metadata types and DSP building blocks |
//! | [`example`]    | Gain, the worked example of an effect                              |
//! | `basic_*`      | the six basic effects: EQ, compressor, limiter, delay, reverb, drive |
//!
//! Real-time rules: `Processor::process`/`reset` and `Effect::process`/`reset` never allocate,
//! lock or block (the same holds for every voice the engine ticks); every buffer is allocated when the
//! processor is created.
//!
//! Numerics: fixed `f32`/`f64` types and a fixed order of floating-point operations, so on a
//! given machine and libm the output is reproducible bit for bit (the engine's regression
//! tests compare hashes of it).

// The numeric literals are kept digit for digit (several are deliberately truncated
// approximations of well-known constants and must not be "corrected": the recorded output
// depends on them), and the index loops read as the algorithms are usually written.
#![allow(
    clippy::approx_constant,
    clippy::excessive_precision,
    clippy::needless_range_loop,
    clippy::manual_range_contains
)]

pub mod basic_comp;
pub mod basic_delay;
pub mod basic_drive;
pub mod basic_eq;
pub mod basic_limiter;
pub mod basic_reverb;
pub mod common;
pub mod example;
pub mod handle;

pub use common::{Core, Descriptor, EffectInfo, ParameterInfo, Processor};
pub use handle::{Effect, EffectControls, Sidechain};
use std::ffi::CStr;

/// Most descriptors the catalogue lists; further ones would be ignored.
const CATALOGUE_CAPACITY: usize = 64;

/// The effect families in catalogue order: the one place an effect family is registered.
/// Catalogue indices are not project identities; effect and parameter ids are.
fn families() -> [&'static [Descriptor]; 1] {
    [example::descriptors()]
}

/// The basic effects, in catalogue order. They follow the families of [`families`].
fn basic_families() -> [&'static [Descriptor]; 6] {
    [
        basic_eq::descriptors(),
        basic_comp::descriptors(),
        basic_limiter::descriptors(),
        basic_delay::descriptors(),
        basic_reverb::descriptors(),
        basic_drive::descriptors(),
    ]
}

/// Every catalogue descriptor, in catalogue order.
pub fn catalogue() -> impl Iterator<Item = &'static Descriptor> {
    families().into_iter().chain(basic_families()).flat_map(|family| family.iter()).take(CATALOGUE_CAPACITY)
}

/// Looks an effect up by its persistent id.
pub fn find(id: &CStr) -> Option<&'static Descriptor> {
    catalogue().find(|descriptor| descriptor.info.id() == id)
}

/// [`find`] for an id held as a Rust string.
pub fn find_str(id: &str) -> Option<&'static Descriptor> {
    catalogue().find(|descriptor| descriptor.info.id().to_bytes() == id.as_bytes())
}
