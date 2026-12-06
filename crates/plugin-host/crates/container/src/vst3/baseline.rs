//! The base-patch protocol of hardware editor plug-ins (Studio Tools' `IHardwarePatchBaseline`).
//!
//! An editor for a hardware synth keeps two patches: the live one, which playback automation
//! moves, and the base patch, which is what the user means the sound to be. An editor with
//! this interface saves the base patch as its state, so that automation is never saved as the
//! starting patch. The host tells it which parameter edits are deliberate
//! ([`Baseline::set_parameter`]: the host's own controls, never automation) and when to take
//! the live patch as the new base ([`Baseline::capture`]). No call here sends MIDI or reads
//! the hardware.
//!
//! The interface is optional and found by `queryInterface` on the audio processor. It is not
//! part of the VST3 SDK, so its table is declared here:
//!
//! ```text
//! class IHardwarePatchBaseline : public FUnknown {
//!     virtual uint32  protocolVersion() = 0;       // 1
//!     virtual uint32  baselineCapabilities() = 0;  // BASE_PATCH_* bits
//!     virtual tresult captureBaseline() = 0;
//!     virtual tresult setBaselineParameter(uint32 id, double normalized) = 0;
//! };
//! ```

use std::ffi::c_void;

use vst3::Steinberg::{kResultOk, tresult, FUnknown, FUnknownVtbl, TUID};

pub use stpc_runtime::{BASE_PATCH_CAPTURE_READY, BASE_PATCH_MANUAL_EDITS, BASE_PATCH_STATE_IS_BASELINE};

/// The interface id, as the 16 bytes of its `TUID`.
const IID: [u8; 16] = [0x53, 0x54, 0x42, 0x50, 0x31, 0x46, 0x47, 0x61, 0x22, 0x16, 0x39, 0x11, 0x64, 0x03, 0x25, 0x01];
const PROTOCOL_VERSION: u32 = 1;

#[repr(C)]
struct Vtbl {
    base: FUnknownVtbl,
    protocol_version: unsafe extern "system" fn(this: *mut c_void) -> u32,
    capabilities: unsafe extern "system" fn(this: *mut c_void) -> u32,
    capture: unsafe extern "system" fn(this: *mut c_void) -> tresult,
    set_parameter: unsafe extern "system" fn(this: *mut c_void, id: u32, value: f64) -> tresult,
}

#[repr(C)]
struct Object {
    vtbl: *const Vtbl,
}

/// One reference to a plug-in's base-patch interface; released when dropped.
pub struct Baseline(*mut Object);

impl Baseline {
    /// The interface of `unknown`, if the plug-in has it in the version this host speaks.
    ///
    /// # Safety
    /// `unknown` is a live COM object; main thread.
    pub unsafe fn query(unknown: *mut FUnknown) -> Option<Baseline> {
        if unknown.is_null() {
            return None;
        }
        let iid: TUID = IID.map(|byte| byte as _);
        let mut object: *mut c_void = std::ptr::null_mut();
        if ((*(*unknown).vtbl).queryInterface)(unknown, &iid, &mut object) != kResultOk || object.is_null() {
            return None;
        }
        // From here on the reference is released by `Drop`.
        let baseline = Baseline(object.cast());
        (((*(*baseline.0).vtbl).protocol_version)(baseline.0.cast()) == PROTOCOL_VERSION).then_some(baseline)
    }

    /// The `BASE_PATCH_*` bits. Without [`BASE_PATCH_STATE_IS_BASELINE`] the plug-in's state is
    /// not its base patch and the rest of the protocol does not apply: 0.
    pub fn capabilities(&self) -> u32 {
        // SAFETY: the object is alive while this reference is held.
        let flags = unsafe { ((*(*self.0).vtbl).capabilities)(self.0.cast()) };
        if flags & BASE_PATCH_STATE_IS_BASELINE != 0 {
            flags & (BASE_PATCH_STATE_IS_BASELINE | BASE_PATCH_CAPTURE_READY | BASE_PATCH_MANUAL_EDITS)
        } else {
            0
        }
    }

    /// Promotes the cached live patch to the base patch. False: the plug-in declined.
    pub fn capture(&self) -> bool {
        // SAFETY: as above.
        unsafe { ((*(*self.0).vtbl).capture)(self.0.cast()) == kResultOk }
    }

    /// A deliberate edit of one parameter (normalized): it becomes part of the base patch.
    pub fn set_parameter(&self, id: u32, value: f64) {
        // SAFETY: as above.
        unsafe {
            ((*(*self.0).vtbl).set_parameter)(self.0.cast(), id, value);
        }
    }
}

impl Drop for Baseline {
    fn drop(&mut self) {
        // SAFETY: this is the reference `queryInterface` gave.
        unsafe {
            ((*(*self.0).vtbl).base.release)(self.0.cast());
        }
    }
}
