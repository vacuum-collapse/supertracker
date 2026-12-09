//! The `Pipe` wake mode on Windows: one auto-reset event object per direction.
//!
//! [`pipe_pair`] creates the event and a second handle to it; one handle stays with the
//! side that waits, the other is duplicated into the process that wakes. `SetEvent` on an
//! event that is already set changes nothing, so wake-ups coalesce like bytes in a pipe that
//! the sleeper drains at once.
//!
//! Waits with a timeout also wait for a high-resolution waitable timer: a plain
//! `WaitForSingleObject` timeout counts in scheduler ticks (15.6 ms unless some process has
//! raised the timer resolution), far coarser than an audio block.
//!
//! An event does not tell that the other process has ended, as a pipe's hang-up does. The host
//! learns it from the control socket instead, and wakes its own waiter through a second
//! handle to the event ([`Waiter::local_notifier`]); no handle to the peer process is kept,
//! so nothing holds on to a process that has ended.

use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::sync::atomic::{AtomicU32, Ordering};

use windows_sys::Win32::Foundation::{
    DuplicateHandle, DUPLICATE_SAME_ACCESS, FALSE, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows_sys::Win32::System::Threading::{
    CreateEventW, CreateWaitableTimerExW, GetCurrentProcess, SetEvent, SetWaitableTimer, WaitForMultipleObjects,
    CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, INFINITE, TIMER_ALL_ACCESS,
};

use super::{WaitOutcome, WakeMode};

fn owned(handle: HANDLE) -> io::Result<OwnedHandle> {
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a handle this process just created and nobody else owns.
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}

/// Creates an auto-reset event and a second handle to it: `(waiting end, waking end)`, the
/// same order as the Unix pipe's `(read end, write end)`. Neither handle is inheritable.
pub fn pipe_pair() -> io::Result<(OwnedHandle, OwnedHandle)> {
    // SAFETY: no security attributes (not inheritable), auto-reset, initially clear, no name.
    let event = owned(unsafe { CreateEventW(std::ptr::null(), FALSE, FALSE, std::ptr::null()) })?;
    let mut copy: HANDLE = std::ptr::null_mut();
    // SAFETY: duplicating a valid handle of this process into this process.
    let ok = unsafe {
        DuplicateHandle(
            GetCurrentProcess(),
            event.as_raw_handle(),
            GetCurrentProcess(),
            &mut copy,
            0,
            FALSE,
            DUPLICATE_SAME_ACCESS,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((event, owned(copy)?))
}

/// The waking side of one direction of the handshake. `notify` is real-time safe: one
/// system call, no allocation, no lock, never blocks.
pub struct Notifier {
    event: Option<OwnedHandle>,
}

impl Notifier {
    /// Address waits do not exist on Windows; such a notifier does nothing.
    pub fn address() -> Notifier {
        Notifier { event: None }
    }
    pub fn pipe(event: OwnedHandle) -> Notifier {
        Notifier { event: Some(event) }
    }
    pub fn mode(&self) -> WakeMode {
        if self.event.is_some() {
            WakeMode::Pipe
        } else {
            WakeMode::Address
        }
    }
    /// Call after storing the new value into `word`.
    #[inline]
    pub fn notify(&self, word: &AtomicU32) {
        match &self.event {
            None => super::address::wake(word),
            Some(event) => {
                // SAFETY: a valid event handle. Failure (the handle was closed) needs no handling.
                unsafe { SetEvent(event.as_raw_handle()) };
            }
        }
    }
}

struct Objects {
    event: OwnedHandle,
    /// High-resolution waitable timer for timeouts; None if it could not be created (then
    /// the wait's own millisecond timeout is used).
    timer: Option<OwnedHandle>,
}

/// The sleeping side of one direction of the handshake. `wait` is real-time safe apart from
/// the sleep itself: no allocation, no lock. One thread waits at a time.
pub struct Waiter {
    objects: Option<Objects>,
}

// SAFETY: the handles are plain kernel object references; the timer is only used by the one
// thread that waits (the handshake has one waiter per direction).
unsafe impl Sync for Waiter {}

impl Waiter {
    pub fn address() -> Waiter {
        Waiter { objects: None }
    }

    pub fn pipe(event: OwnedHandle) -> Waiter {
        // SAFETY: no attributes, no name; a synchronization (auto-reset) timer. Windows 10 1803
        // and later know the high-resolution flag; older systems refuse it, then a normal one.
        let timer = unsafe {
            let timer = CreateWaitableTimerExW(
                std::ptr::null(),
                std::ptr::null(),
                CREATE_WAITABLE_TIMER_HIGH_RESOLUTION,
                TIMER_ALL_ACCESS,
            );
            if timer.is_null() {
                CreateWaitableTimerExW(std::ptr::null(), std::ptr::null(), 0, TIMER_ALL_ACCESS)
            } else {
                timer
            }
        };
        Waiter { objects: Some(Objects { event, timer: owned(timer).ok() }) }
    }

    /// A notifier that wakes this waiter from within this process (a second handle to its
    /// event): the host uses it to release its audio thread when it learns that the container
    /// has ended. None in address mode.
    pub fn local_notifier(&self) -> Option<Notifier> {
        let objects = self.objects.as_ref()?;
        let mut copy: HANDLE = std::ptr::null_mut();
        // SAFETY: duplicating our own event handle within this process.
        let ok = unsafe {
            DuplicateHandle(
                GetCurrentProcess(),
                objects.event.as_raw_handle(),
                GetCurrentProcess(),
                &mut copy,
                0,
                FALSE,
                DUPLICATE_SAME_ACCESS,
            )
        };
        if ok == 0 {
            return None;
        }
        owned(copy).ok().map(Notifier::pipe)
    }

    pub fn mode(&self) -> WakeMode {
        if self.objects.is_some() {
            WakeMode::Pipe
        } else {
            WakeMode::Address
        }
    }

    /// Sleeps while `*word == expected`, at most `timeout_ns` (None: until woken).
    /// May return [`WaitOutcome::Woken`] spuriously: callers loop on the word.
    pub fn wait(&self, word: &AtomicU32, expected: u32, timeout_ns: Option<u64>) -> WaitOutcome {
        let objects = match &self.objects {
            None => return super::address::wait(word, expected, timeout_ns),
            Some(objects) => objects,
        };
        if word.load(Ordering::SeqCst) != expected {
            return WaitOutcome::Woken;
        }
        let mut handles: [HANDLE; 2] = [objects.event.as_raw_handle(), std::ptr::null_mut()];
        let mut count = 1usize;
        let mut timer_index = usize::MAX;
        let mut wait_ms = INFINITE;
        if let Some(ns) = timeout_ns {
            match &objects.timer {
                Some(timer) => {
                    // Negative: relative, in 100 ns units (at least one).
                    let due = -((ns / 100).max(1).min(i64::MAX as u64) as i64);
                    // SAFETY: a valid timer handle; no period, no completion routine. Setting
                    // an active timer restarts it and clears its signalled state.
                    if unsafe { SetWaitableTimer(timer.as_raw_handle(), &due, 0, None, std::ptr::null(), FALSE) } != 0
                    {
                        timer_index = count;
                        handles[count] = timer.as_raw_handle();
                        count += 1;
                    } else {
                        wait_ms = ns.div_ceil(1_000_000).min(INFINITE as u64 - 1) as u32;
                    }
                }
                None => wait_ms = ns.div_ceil(1_000_000).min(INFINITE as u64 - 1) as u32,
            }
        }
        // SAFETY: `count` valid handles; wait for any one of them.
        let rc = unsafe { WaitForMultipleObjects(count as u32, handles.as_ptr(), FALSE, wait_ms) };
        if rc == WAIT_TIMEOUT {
            return WaitOutcome::TimedOut;
        }
        let index = rc.wrapping_sub(WAIT_OBJECT_0) as usize;
        if index == timer_index {
            WaitOutcome::TimedOut
        } else {
            WaitOutcome::Woken // the event, or a failed wait: the caller re-checks the word
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn event_wait_times_out_wakes_and_reports_ended_process() {
        let (wait_end, wake_end) = pipe_pair().unwrap();
        let waiter = Waiter::pipe(wait_end);
        let notifier = Notifier::pipe(wake_end);
        let word = AtomicU32::new(1);
        // A 2 ms timeout ends near 2 ms, not at the next 15.6 ms tick.
        let mut fastest = Duration::MAX;
        for _ in 0..5 {
            let start = Instant::now();
            assert_eq!(waiter.wait(&word, 1, Some(2_000_000)), WaitOutcome::TimedOut);
            let took = start.elapsed();
            assert!(took >= Duration::from_micros(1900), "{took:?}");
            fastest = fastest.min(took);
        }
        assert!(fastest < Duration::from_millis(10), "fastest 2 ms wait took {fastest:?}");
        word.store(2, Ordering::SeqCst);
        notifier.notify(&word);
        assert_eq!(waiter.wait(&word, 1, None), WaitOutcome::Woken); // value differs
        assert_eq!(waiter.wait(&word, 2, Some(1_000_000_000)), WaitOutcome::Woken); // event set
        assert_eq!(waiter.wait(&word, 2, Some(5_000_000)), WaitOutcome::TimedOut); // consumed
        // Woken from another thread.
        let (wait_end, wake_end) = pipe_pair().unwrap();
        let other = Waiter::pipe(wait_end);
        let shared = std::sync::Arc::new(AtomicU32::new(5));
        let thread_word = shared.clone();
        let waker = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            thread_word.store(6, Ordering::SeqCst);
            Notifier::pipe(wake_end).notify(&thread_word);
        });
        let start = Instant::now();
        while shared.load(Ordering::SeqCst) == 5 {
            other.wait(&shared, 5, Some(5_000_000_000));
        }
        assert!(start.elapsed() < Duration::from_secs(2));
        waker.join().unwrap();
        // The local notifier wakes the same waiter.
        let local = waiter.local_notifier().unwrap();
        word.store(3, Ordering::SeqCst);
        local.notify(&word);
        assert_eq!(waiter.wait(&word, 3, Some(1_000_000_000)), WaitOutcome::Woken);
        assert_eq!(waiter.wait(&word, 3, Some(5_000_000)), WaitOutcome::TimedOut);
    }
}
