//! Helpers shared by the integration tests. Every test spawns the real
//! `supertracker-plugin-container` binary through a real `Supervisor`.
#![allow(dead_code)]

use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub use stpc_client::*;

pub const CONTAINER: &str = env!("CARGO_BIN_EXE_supertracker-plugin-container");

/// `STPC_TEST_WAKE=pipe` runs the whole suite over the pipe wake-up (the portable path).
pub fn wake_preference() -> WakePreference {
    match std::env::var("STPC_TEST_WAKE").as_deref() {
        Ok("pipe") => WakePreference::Pipe,
        Ok("address") => WakePreference::Address,
        _ => WakePreference::Auto,
    }
}

pub fn base_config() -> SupervisorConfig {
    SupervisorConfig {
        container_path: Some(PathBuf::from(CONTAINER)),
        wake: wake_preference(),
        ..SupervisorConfig::default()
    }
}

/// A supervisor with its own socket base directory, plus the bookkeeping needed to prove
/// at the end that nothing was left behind.
pub struct TestEnv {
    pub sup: Option<Supervisor>,
    pub base: PathBuf,
    pub pids: Arc<Mutex<Vec<u32>>>,
    pub events: Arc<Mutex<Vec<HostEvent>>>,
}

static ENV_COUNTER: AtomicU32 = AtomicU32::new(0);

impl TestEnv {
    pub fn new(policy: GroupingPolicy) -> TestEnv {
        TestEnv::with(|config| config.policy = policy)
    }

    pub fn with(adjust: impl FnOnce(&mut SupervisorConfig)) -> TestEnv {
        let base = std::env::temp_dir().join(format!(
            "stpc-it-{}-{}",
            std::process::id(),
            ENV_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&base).unwrap();
        let mut config = base_config();
        config.socket_dir = Some(base.clone());
        adjust(&mut config);
        let sup = Supervisor::new(config).expect("supervisor");
        let pids = Arc::new(Mutex::new(Vec::new()));
        let events = Arc::new(Mutex::new(Vec::new()));
        let (pids_cb, events_cb) = (pids.clone(), events.clone());
        sup.set_event_callback(Some(Box::new(move |event| {
            if let HostEvent::ContainerStarted { pid, .. } = event {
                pids_cb.lock().unwrap().push(*pid);
                remember_process(*pid);
            }
            events_cb.lock().unwrap().push(event.clone());
        })));
        TestEnv { sup: Some(sup), base, pids, events }
    }

    pub fn sup(&self) -> &Supervisor {
        self.sup.as_ref().unwrap()
    }

    pub fn events(&self) -> Vec<HostEvent> {
        self.events.lock().unwrap().clone()
    }

    /// Waits until an event satisfies `pred` (also looking at events already received).
    pub fn wait_event(&self, what: &str, timeout: Duration, pred: impl Fn(&HostEvent) -> bool) -> HostEvent {
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(event) = self.events.lock().unwrap().iter().find(|e| pred(e)) {
                return event.clone();
            }
            assert!(Instant::now() < deadline, "no event \"{what}\" within {timeout:?}; got {:#?}", self.events());
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    pub fn clear_events(&self) {
        self.events.lock().unwrap().clear();
    }

    /// Process ids of running containers.
    pub fn live_pids(&self) -> Vec<u32> {
        self.sup().containers().iter().filter(|c| c.state == ContainerState::Running).map(|c| c.pid).collect()
    }

    /// Shuts the supervisor down and asserts that no process, zombie, socket, socket
    /// directory or named shared-memory object is left.
    pub fn finish(mut self) {
        drop(self.sup.take());
        assert_clean(&self.base, &self.pids.lock().unwrap());
        std::fs::remove_dir(&self.base).unwrap();
    }
}

impl Drop for TestEnv {
    fn drop(&mut self) {
        // A failing test must not leave container processes behind either.
        drop(self.sup.take());
        let _ = std::fs::remove_dir_all(&self.base);
    }
}

/// The process table as `ps` prints it, for systems without `/proc` (macOS): one
/// `(pid, parent, executable)` per process, zombies included.
#[cfg(unix)]
fn process_table() -> Vec<(u32, u32, String)> {
    let output = std::process::Command::new("ps").args(["-axo", "pid=,ppid=,comm="]).output().expect("run ps");
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let line = line.trim_start();
            let (pid, rest) = line.split_once(char::is_whitespace)?;
            let (parent, executable) = rest.trim_start().split_once(char::is_whitespace).unwrap_or((rest.trim(), ""));
            Some((pid.parse().ok()?, parent.parse().ok()?, executable.trim().to_string()))
        })
        .collect()
}

/// The process table from a Toolhelp snapshot (Windows): one `(pid, parent, executable
/// file name)` per running process.
#[cfg(windows)]
fn process_table() -> Vec<(u32, u32, String)> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    let mut table = Vec::new();
    // SAFETY: a process snapshot, walked with a correctly sized entry and closed at the end.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return table;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snapshot, &mut entry) != 0;
        while more {
            let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
            table.push((entry.th32ProcessID, entry.th32ParentProcessID, String::from_utf16_lossy(&entry.szExeFile[..len])));
            more = Process32NextW(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
    }
    table
}

/// Windows: the creation time of the process with this id, and whether it still runs; None
/// if there is no process object with this id.
#[cfg(windows)]
fn process_identity(pid: u32) -> Option<(u64, bool)> {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: plain process queries with valid out-parameters; the handle is closed at once.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let zero = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
        let (mut created, mut exited, mut kernel, mut user) = (zero, zero, zero, zero);
        let ok = GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user);
        let mut code = 0u32;
        GetExitCodeProcess(handle, &mut code);
        CloseHandle(handle);
        let time = ((created.dwHighDateTime as u64) << 32) | created.dwLowDateTime as u64;
        Some((if ok != 0 { time } else { 0 }, code == STILL_ACTIVE as u32))
    }
}

/// Creation times of the containers the tests started (Windows reuses process ids at once, so
/// an id alone does not name a process for long).
#[cfg(windows)]
static STARTED: Mutex<Vec<(u32, u64)>> = Mutex::new(Vec::new());

/// Notes which process a container id names now (called when the container has started).
pub fn remember_process(pid: u32) {
    #[cfg(windows)]
    if let Some((created, _)) = process_identity(pid) {
        STARTED.lock().unwrap().push((pid, created));
    }
    #[cfg(unix)]
    let _ = pid;
}

/// Windows: whether that container still counts as existing for the clean-up checks: it
/// still runs, or it has ended and *this* process still holds a handle to it (a leak; the
/// counterpart of a zombie). Handles held elsewhere do not count: the system's multimedia
/// scheduler service keeps the "Pro Audio" threads of a container, and with them its process
/// object, for a while after the container has ended. A process that got the same id later is
/// another one.
#[cfg(windows)]
pub fn process_exists(pid: u32) -> bool {
    let Some((created, running)) = process_identity(pid) else { return false };
    let known: Vec<u64> = STARTED.lock().unwrap().iter().filter(|(p, _)| *p == pid).map(|(_, t)| *t).collect();
    if !known.is_empty() && !known.contains(&created) {
        return false;
    }
    running || handles_held_here(pid) != Some(0)
}

/// Windows: how many handles of this process refer to the process `pid` (None: the system did
/// not say). From the system handle table (`SystemExtendedHandleInformation`).
#[cfg(windows)]
pub fn handles_held_here(pid: u32) -> Option<usize> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Entry {
        object: usize,
        process: usize,
        handle: usize,
        access: u32,
        back_trace: u16,
        type_index: u16,
        attributes: u32,
        reserved: u32,
    }
    #[link(name = "ntdll")]
    extern "system" {
        fn NtQuerySystemInformation(class: u32, buffer: *mut std::ffi::c_void, length: u32, returned: *mut u32) -> i32;
    }
    const SYSTEM_EXTENDED_HANDLE_INFORMATION: u32 = 64;
    const STATUS_INFO_LENGTH_MISMATCH: i32 = 0xC000_0004_u32 as i32;
    let me = std::process::id() as usize;
    // SAFETY: a probe handle to find the process object's address, closed below; the table is
    // read from a buffer of the size passed (u64 elements for alignment).
    unsafe {
        let probe = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if probe.is_null() {
            return Some(0);
        }
        let mut buffer = vec![0u64; 1 << 20];
        let status = loop {
            let mut returned = 0u32;
            let status = NtQuerySystemInformation(
                SYSTEM_EXTENDED_HANDLE_INFORMATION,
                buffer.as_mut_ptr().cast(),
                (buffer.len() * 8) as u32,
                &mut returned,
            );
            if status == STATUS_INFO_LENGTH_MISMATCH && buffer.len() < (1 << 26) {
                buffer = vec![0u64; buffer.len() * 2];
                continue;
            }
            break status;
        };
        let result = (|| {
            if status < 0 {
                return None;
            }
            let count = buffer[0] as usize;
            let entries = std::slice::from_raw_parts(buffer.as_ptr().add(2) as *const Entry, count.min((buffer.len() - 2) * 8 / 40));
            let object = entries.iter().find(|e| e.process == me && e.handle == probe as usize)?.object;
            if object == 0 {
                return None; // addresses hidden from this process
            }
            Some(entries.iter().filter(|e| e.process == me && e.object == object && e.handle != probe as usize).count())
        })();
        CloseHandle(probe);
        result
    }
}

/// Ends a process the hard way (SIGKILL; `TerminateProcess` on Windows).
pub fn kill_process(pid: u32) {
    #[cfg(unix)]
    // SAFETY: a signal to a process this test started.
    unsafe {
        libc::kill(pid as i32, libc::SIGKILL);
    }
    #[cfg(windows)]
    // SAFETY: plain process open and termination of a process this test started.
    unsafe {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
        let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if !handle.is_null() {
            TerminateProcess(handle, 9);
            CloseHandle(handle);
        }
    }
}

/// A real shared library of the system that is no plug-in, if there is one in a file (macOS
/// keeps its libraries in a cache).
pub fn foreign_library() -> Option<PathBuf> {
    if cfg!(windows) {
        let root = std::env::var_os("SystemRoot").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("C:\\Windows"));
        return Some(root.join("System32").join("version.dll")).filter(|path| path.is_file());
    }
    ["/lib/x86_64-linux-gnu/libm.so.6", "/usr/lib/libm.so.6", "/lib64/libm.so.6"]
        .into_iter()
        .map(PathBuf::from)
        .find(|path| path.exists())
}

#[cfg(unix)]
pub fn process_exists(pid: u32) -> bool {
    // A zombie still has its entry, so "does not exist" also means "was reaped".
    if cfg!(target_os = "linux") {
        std::path::Path::new(&format!("/proc/{pid}")).exists()
    } else {
        process_table().iter().any(|(listed, _, _)| *listed == pid)
    }
}

/// The executable a process runs, if it can be told (not for a zombie).
#[cfg(windows)]
pub fn executable_of(pid: u32) -> Option<PathBuf> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: plain process query into a local buffer of the size passed; closed at once.
    let path = unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buffer = [0u16; 1024];
        let mut len = buffer.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        if ok == 0 {
            return None;
        }
        PathBuf::from(String::from_utf16_lossy(&buffer[..len as usize]))
    };
    // The system spells the path its own way (drive letter case, short names): the container's
    // path as the tests know it when it is that file.
    let same = |a: &std::path::Path, b: &std::path::Path| matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b);
    if same(&path, std::path::Path::new(CONTAINER)) {
        return Some(PathBuf::from(CONTAINER));
    }
    Some(path)
}

/// The executable a process runs, if it can be told (not for a zombie).
#[cfg(unix)]
pub fn executable_of(pid: u32) -> Option<PathBuf> {
    if cfg!(target_os = "linux") {
        std::fs::read_link(format!("/proc/{pid}/exe")).ok()
    } else {
        let table = process_table();
        let (_, _, executable) = table.iter().find(|(listed, _, _)| *listed == pid)?;
        executable.starts_with('/').then(|| PathBuf::from(executable))
    }
}

/// An executable that exits at once and is no container.
pub fn not_a_container() -> PathBuf {
    if cfg!(windows) {
        // Prints its usage to the inherited output and exits.
        let root = std::env::var_os("SystemRoot").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("C:\\Windows"));
        return root.join("System32").join("whoami.exe");
    }
    ["/bin/true", "/usr/bin/true"].into_iter().map(PathBuf::from).find(|path| path.is_file()).expect("a `true` executable")
}

pub fn assert_clean(base: &std::path::Path, pids: &[u32]) {
    let deadline = Instant::now() + Duration::from_secs(5);
    for &pid in pids {
        while process_exists(pid) {
            #[cfg(windows)]
            let how = match process_identity(pid) {
                Some((_, true)) => "still running",
                Some((_, false)) => match handles_held_here(pid) {
                    Some(n) => if n > 0 { "ended, but this process holds a handle to it" } else { "ended" },
                    None => "ended; the handle table could not be read",
                },
                None => "gone",
            };
            #[cfg(unix)]
            let how = "running or zombie";
            assert!(Instant::now() < deadline, "container process {pid} still exists ({how})");
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    let left: Vec<_> = std::fs::read_dir(base).unwrap().flatten().map(|e| e.path()).collect();
    assert!(left.is_empty(), "socket directory not cleaned up: {left:?}");
    let prefix = format!("stpc-{:08x}-", std::process::id());
    if let Ok(dir) = std::fs::read_dir("/dev/shm") {
        let leaked: Vec<_> = dir.flatten().filter(|e| e.file_name().to_string_lossy().starts_with(&prefix)).collect();
        assert!(leaked.is_empty(), "leaked shared-memory objects: {leaked:?}");
    }
}

/// Children of this process that run the container binary (running or zombie).
pub fn container_children() -> Vec<u32> {
    let me = std::process::id();
    if cfg!(windows) {
        // Windows keeps no zombies: a child that ended and whose handles are closed is gone.
        let container = std::path::Path::new(CONTAINER).file_name().unwrap().to_string_lossy().to_lowercase();
        return process_table()
            .into_iter()
            .filter(|(pid, parent, exe)| *parent == me && *pid != me && exe.to_lowercase() == container)
            .map(|(pid, _, _)| pid)
            .collect();
    }
    if !cfg!(target_os = "linux") {
        return process_table().into_iter().filter(|(_, parent, _)| *parent == me).map(|(pid, _, _)| pid).collect();
    }
    let mut out = Vec::new();
    for entry in std::fs::read_dir("/proc").unwrap().flatten() {
        let Some(pid) = entry.file_name().to_str().and_then(|n| n.parse::<u32>().ok()) else { continue };
        let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else { continue };
        // pid (comm) state ppid ...
        let Some(after) = stat.rfind(')').map(|i| &stat[i + 1..]) else { continue };
        let mut fields = after.split_whitespace();
        let _state = fields.next();
        if fields.next().and_then(|p| p.parse::<u32>().ok()) == Some(me) {
            out.push(pid);
        }
    }
    out
}

/// A generous deadline: functional tests must not depend on the scheduler.
pub const LONG: Duration = Duration::from_secs(10);

pub fn effect(plugin: &str) -> InstanceConfig {
    InstanceConfig { deadline: Some(LONG), manufacturer: "Tests".into(), ..InstanceConfig::effect("test", plugin) }
}

pub fn instrument(plugin: &str) -> InstanceConfig {
    InstanceConfig { deadline: Some(LONG), manufacturer: "Tests".into(), ..InstanceConfig::instrument("test", plugin) }
}

pub fn active(sup: &Supervisor, config: InstanceConfig) -> Instance {
    let instance = sup.create_instance(config).expect("create instance");
    instance.activate().expect("activate");
    instance
}

/// Result of one block.
pub struct Block {
    pub outputs: Vec<Vec<f32>>,
    pub outcome: ProcessOutcome,
    pub out_events: Vec<Event>,
    pub elapsed: Duration,
}

/// Processes one block. Output buffers are 8 frames longer than the block and prefilled
/// with a sentinel, to catch writes past the block.
pub fn run(instance: &Instance, inputs: &[Vec<f32>], outputs: usize, frames: usize, events: &[Event]) -> Block {
    run_with(instance, inputs, outputs, frames, events, None)
}

pub const SENTINEL: f32 = 12345.678;

pub fn run_with(
    instance: &Instance,
    inputs: &[Vec<f32>],
    outputs: usize,
    frames: usize,
    events: &[Event],
    transport: Option<&Transport>,
) -> Block {
    let mut out: Vec<Vec<f32>> = (0..outputs).map(|_| vec![SENTINEL; frames + 8]).collect();
    let mut out_events = vec![Event::default(); 512];
    let input_refs: Vec<&[f32]> = inputs.iter().map(|c| c.as_slice()).collect();
    let started = Instant::now();
    let outcome = {
        let mut output_refs: Vec<&mut [f32]> = out.iter_mut().map(|c| c.as_mut_slice()).collect();
        instance.process(&mut ProcessBuffers {
            frames,
            inputs: &input_refs,
            outputs: &mut output_refs,
            events,
            out_events: &mut out_events,
            transport,
            deadline: None,
        })
    };
    let elapsed = started.elapsed();
    for channel in &mut out {
        assert!(channel[frames..].iter().all(|&s| s == SENTINEL), "process wrote past the block");
        channel.truncate(frames);
    }
    out_events.truncate(outcome.out_events);
    Block { outputs: out, outcome, out_events, elapsed }
}

/// Small deterministic generator (xorshift), so failures reproduce.
pub struct Rng(pub u64);

impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    pub fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
    /// Samples in [-1, 1).
    pub fn signal(&mut self, frames: usize) -> Vec<f32> {
        (0..frames).map(|_| (self.next() >> 40) as f32 / (1u64 << 23) as f32 - 1.0).collect()
    }
    /// Arbitrary bit patterns: NaNs, infinities and denormals included.
    pub fn raw_bits(&mut self, frames: usize) -> Vec<f32> {
        (0..frames).map(|_| f32::from_bits(self.next() as u32)).collect()
    }
}

pub fn bits(samples: &[f32]) -> Vec<u32> {
    samples.iter().map(|s| s.to_bits()).collect()
}

pub fn assert_bits_eq(actual: &[f32], expected: &[f32], what: &str) {
    assert_eq!(actual.len(), expected.len(), "{what}: length");
    if let Some(index) = (0..actual.len()).find(|&i| actual[i].to_bits() != expected[i].to_bits()) {
        panic!(
            "{what}: first difference at frame {index}: got {} ({:#x}), expected {} ({:#x})",
            actual[index],
            actual[index].to_bits(),
            expected[index],
            expected[index].to_bits()
        );
    }
}

// ---- plug-in files for the format backends and the scanner ---------------------------------

/// A directory under the temporary directory, removed when dropped.
pub struct Scratch {
    pub dir: PathBuf,
}

static SCRATCH_COUNTER: AtomicU32 = AtomicU32::new(0);

impl Scratch {
    pub fn new(tag: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!(
            "stpc-{tag}-{}-{}",
            std::process::id(),
            SCRATCH_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Scratch { dir }
    }

    pub fn path(&self, name: &str) -> PathBuf {
        self.dir.join(name)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// A test plug-in library cargo built next to this test executable (`stpc_clap_test_plugin`,
/// `stpc_vst3_test_plugin`).
pub fn test_library(crate_name: &str) -> PathBuf {
    if cfg!(windows) {
        return built_beside_this_test(&format!("{crate_name}.dll"));
    }
    let extension = if cfg!(target_os = "macos") { "dylib" } else { "so" };
    built_beside_this_test(&format!("lib{crate_name}.{extension}"))
}

/// A file cargo built for this test: next to the test executable, or (newer cargo keeps a test
/// executable in `<profile>/build/<package>/<hash>/out`) in a folder above it.
pub fn built_beside_this_test(name: &str) -> PathBuf {
    let executable = std::env::current_exe().unwrap();
    let found = executable.ancestors().skip(1).take(5).map(|folder| folder.join(name)).find(|path| path.is_file());
    // Newer cargo leaves a dependency's library in `<profile>/build/<package>/<hash>/out`
    // only: take the newest such copy.
    let found = found.or_else(|| {
        let build = executable.ancestors().skip(1).take(6).map(|folder| folder.join("build")).find(|dir| dir.is_dir())?;
        let mut copies: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(&build)
            .ok()?
            .flatten()
            .flat_map(|package| std::fs::read_dir(package.path()).into_iter().flatten().flatten())
            .map(|unit| unit.path().join("out").join(name))
            .filter_map(|path| Some((std::fs::metadata(&path).ok()?.modified().ok()?, path)))
            .collect();
        copies.sort();
        copies.pop().map(|(_, path)| path)
    });
    found.unwrap_or_else(|| panic!("{name} was not built near {}", executable.display()))
}

/// Packages the VST3 test plug-in as `<dir>/<name>.vst3`, the way an installed plug-in
/// looks on this platform. The library is copied, so each bundle is a module of its own
/// (and the test plug-in can tell by its file name how it is meant to misbehave).
pub fn vst3_bundle(dir: &std::path::Path, name: &str) -> PathBuf {
    let bundle = dir.join(format!("{name}.vst3"));
    let library = test_library("stpc_vst3_test_plugin");
    if cfg!(target_os = "macos") {
        let binaries = bundle.join("Contents").join("MacOS");
        std::fs::create_dir_all(&binaries).unwrap();
        std::fs::copy(&library, binaries.join(name)).unwrap();
        let plist = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<plist version=\"1.0\"><dict>\n\
             <key>CFBundleExecutable</key><string>{name}</string>\n\
             <key>CFBundleIdentifier</key><string>org.supertracker.tests.{name}</string>\n\
             <key>CFBundlePackageType</key><string>BNDL</string>\n\
             <key>CFBundleShortVersionString</key><string>1.2.3</string>\n</dict></plist>\n"
        );
        std::fs::write(bundle.join("Contents").join("Info.plist"), plist).unwrap();
    } else if cfg!(windows) {
        let binaries = bundle.join("Contents").join(format!("{}-win", std::env::consts::ARCH));
        std::fs::create_dir_all(&binaries).unwrap();
        std::fs::copy(&library, binaries.join(format!("{name}.vst3"))).unwrap();
    } else {
        let binaries = bundle.join("Contents").join(format!("{}-linux", std::env::consts::ARCH));
        std::fs::create_dir_all(&binaries).unwrap();
        std::fs::copy(&library, binaries.join(format!("{name}.so"))).unwrap();
    }
    bundle
}
