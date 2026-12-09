//! Starting a container process and performing the handshake with it. Shared by the
//! [`crate::Supervisor`] (containers that host instances) and the [`crate::Scanner`]
//! (sacrificial containers that scan plug-in files).

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use stpc_transport::channel::{FrameKind, Listener, Stream};
use stpc_transport::messages::{Hello, Welcome};
use stpc_transport::wire::Wire;
use stpc_transport::{monotonic_ns, ARG_ENDPOINT, ARG_TOKEN, HELLO_MAGIC, PROTOCOL_VERSION};

use crate::{Error, Result, CONTAINER_BINARY_NAME, ENV_CONTAINER_PATH};

/// The container's place in a macOS application bundle, from the folder of the application's
/// executable (`Contents/MacOS`): a helper application with its own bundle identifier, so
/// that the system does not take the container for the application itself (a Quit event
/// addressed to the application's bundle identifier could otherwise reach a container).
const BUNDLED_HELPER: &str = "../Helpers/SuperTracker Plug-in Host.app/Contents/MacOS";

/// The container beside the executable in `dir`: in the application bundle's helper
/// application when there is one, else in `dir` itself (a development build, Linux).
fn beside(dir: &Path) -> PathBuf {
    let bundled = dir.join(BUNDLED_HELPER).join(CONTAINER_BINARY_NAME);
    if bundled.is_file() {
        // Without the `..` (the path is shown in process listings and crash reports).
        bundled.canonicalize().unwrap_or(bundled)
    } else {
        dir.join(CONTAINER_BINARY_NAME)
    }
}

/// The container executable: `explicit`, else `$STPC_CONTAINER_PATH`, else next to the
/// current executable (see [`beside`]).
pub(crate) fn resolve_container_path(explicit: Option<&PathBuf>) -> Result<PathBuf> {
    let path = match explicit {
        Some(path) => path.clone(),
        None => match std::env::var_os(ENV_CONTAINER_PATH) {
            Some(path) => PathBuf::from(path),
            None => std::env::current_exe()
                .map_err(Error::Io)?
                .parent()
                .map(beside)
                .ok_or_else(|| Error::Invalid("the current executable has no directory".into()))?,
        },
    };
    if !path.is_file() {
        return Err(Error::Spawn(format!("{} does not exist", path.display())));
    }
    Ok(path)
}

/// Creates this process's private socket directory (`stpc-<pid>-<random>`, mode 0700)
/// under `socket_dir`, `$XDG_RUNTIME_DIR` or the temporary directory, after removing the
/// directories of processes that no longer exist.
pub(crate) fn create_private_dir(socket_dir: Option<&PathBuf>) -> Result<PathBuf> {
    #[cfg(windows)]
    {
        create_private_dir_windows(socket_dir)
    }
    #[cfg(unix)]
    {
        let base = socket_dir
            .cloned()
            .or_else(|| std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from).filter(|p| p.is_dir()))
            .unwrap_or_else(std::env::temp_dir);
        sweep_stale_dirs(&base);
        let dir = base.join(format!("stpc-{}-{}", std::process::id(), random_hex(4)));
        crate::os::create_private_dir(&dir).map_err(Error::Io)?;
        // sockaddr_un holds about 104 bytes on macOS: fail early with a usable message.
        if dir.as_os_str().len() > crate::os::MAX_PRIVATE_DIR_LEN {
            let _ = std::fs::remove_dir(&dir);
            return Err(Error::Invalid(format!("socket directory path too long for a Unix socket: {}", dir.display())));
        }
        Ok(dir)
    }
}

/// Windows: the private directory in the first folder whose path suits an `AF_UNIX` socket
/// (short enough for `sockaddr_un`, plain ASCII so that no code page is involved):
/// `socket_dir`, its short (8.3) form, the temporary folder, its short form, then
/// `%ProgramData%\SuperTracker\sockets`. A long or non-ASCII user profile path therefore
/// does not stop the host.
#[cfg(windows)]
fn create_private_dir_windows(socket_dir: Option<&PathBuf>) -> Result<PathBuf> {
    let name = format!("stpc-{}-{}", std::process::id(), random_hex(4));
    let mut tried = Vec::new();
    for base in crate::os::socket_base_candidates(socket_dir) {
        let dir = base.join(&name);
        let fits = dir.to_str().is_some_and(|text| text.is_ascii()) && dir.as_os_str().len() <= crate::os::MAX_PRIVATE_DIR_LEN;
        if !fits || std::fs::create_dir_all(&base).is_err() {
            tried.push(dir.display().to_string());
            continue;
        }
        sweep_stale_dirs(&base);
        match crate::os::create_private_dir(&dir) {
            Ok(()) => return Ok(dir),
            Err(_) => tried.push(dir.display().to_string()),
        }
    }
    Err(Error::Invalid(format!("no folder suits the plug-in sockets (tried {})", tried.join(", "))))
}

pub(crate) fn random_hex(bytes: usize) -> String {
    let mut raw = vec![0u8; bytes];
    let ok = crate::os::random_bytes(&mut raw);
    if !ok {
        let seed = monotonic_ns() ^ ((std::process::id() as u64) << 32);
        for (i, byte) in raw.iter_mut().enumerate() {
            *byte = (seed.rotate_left(i as u32 * 7) ^ (i as u64 * 0x9E)) as u8;
        }
    }
    raw.iter().map(|b| format!("{b:02x}")).collect()
}

/// Removes socket directories left behind by processes that no longer exist.
fn sweep_stale_dirs(base: &Path) {
    let Ok(entries) = std::fs::read_dir(base) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(rest) = name.to_str().and_then(|n| n.strip_prefix("stpc-")) else { continue };
        let Some(pid) = rest.split('-').next().and_then(|p| p.parse::<u32>().ok()) else { continue };
        if pid == 0 || pid == std::process::id() {
            continue;
        }
        if !crate::os::process_exists(pid) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

pub(crate) struct Launch<'a> {
    pub container_path: &'a Path,
    pub args: &'a [OsString],
    pub env: &'a [(OsString, OsString)],
    /// The private socket directory.
    pub dir: &'a Path,
    /// File name of the socket inside `dir`; unique per launch.
    pub socket: &'a str,
    pub timeout: Duration,
}

/// Starts a container and completes the handshake: binds a fresh socket, spawns the
/// process with the endpoint and a random token, accepts its one connection (the socket
/// path is removed at once), checks its `Hello` and answers. On any failure the process
/// is killed and reaped.
pub(crate) fn launch(launch: &Launch<'_>) -> Result<(Child, Stream, Hello)> {
    let listener = Listener::bind(launch.dir, launch.socket).map_err(|e| Error::Spawn(format!("socket: {e}")))?;
    let token = random_hex(16);
    let mut command = Command::new(launch.container_path);
    command
        .args(launch.args)
        .arg(ARG_ENDPOINT)
        .arg(listener.endpoint())
        .arg(ARG_TOKEN)
        .arg(&token)
        .envs(launch.env.iter().map(|(k, v)| (k.as_os_str(), v.as_os_str())))
        .stdin(Stdio::null());
    crate::os::configure_container_command(&mut command);
    let mut child = command.spawn().map_err(|e| Error::Spawn(format!("{}: {e}", launch.container_path.display())))?;
    crate::os::adopt_container(&child);
    let reject = |child: &mut Child, error: Error| -> Error {
        let _ = child.kill();
        let _ = child.wait();
        error
    };
    let stream = match listener.accept(launch.timeout, || matches!(child.try_wait(), Ok(None))) {
        Ok(stream) => stream,
        Err(err) => return Err(reject(&mut child, Error::Spawn(err.to_string()))),
    };
    drop(listener); // removes the socket path: nobody else can connect
    if let Err(err) = stream.set_peer_process(&child) {
        return Err(reject(&mut child, Error::Spawn(format!("container process: {err}"))));
    }
    let hello = stream
        .set_read_timeout(Some(launch.timeout))
        .and_then(|_| stream.recv())
        .map_err(|e| Error::Spawn(format!("handshake: {e}")))
        .and_then(|frame| {
            if frame.kind != FrameKind::Handshake {
                return Err(Error::Protocol("expected a handshake frame".into()));
            }
            Hello::decode(&frame.payload).map_err(|e| Error::Protocol(e.to_string()))
        });
    let hello = match hello {
        Ok(hello) => hello,
        Err(err) => return Err(reject(&mut child, err)),
    };
    let refusal = if hello.magic != HELLO_MAGIC {
        Some("not a plug-in container".to_string())
    } else if hello.protocol_version != PROTOCOL_VERSION {
        Some(format!(
            "protocol version mismatch: the container speaks {}, this host {}",
            hello.protocol_version, PROTOCOL_VERSION
        ))
    } else if hello.token != token {
        Some("wrong connection token".to_string())
    } else {
        None
    };
    let welcome = Welcome {
        accepted: refusal.is_none(),
        protocol_version: PROTOCOL_VERSION,
        reason: refusal.clone().unwrap_or_default(),
    };
    let sent = stream.send(FrameKind::Handshake, 0, &welcome.encode(), &[]);
    if let Some(reason) = refusal {
        return Err(reject(&mut child, Error::Rejected(reason)));
    }
    if let Err(err) = sent.and_then(|_| stream.set_read_timeout(None)) {
        return Err(reject(&mut child, Error::Io(err)));
    }
    Ok((child, stream, hello))
}

#[cfg(test)]
mod bundle_tests {
    use super::*;

    /// The container is found in the application bundle's helper application when the bundle
    /// has one, and next to the executable otherwise.
    #[test]
    fn the_container_is_found_in_the_helper_application_of_a_bundle_or_next_to_the_executable() {
        let root = std::env::temp_dir().join(format!("stpc-beside-{}-{}", std::process::id(), random_hex(4)));
        let macos = root.join("SuperTracker.app/Contents/MacOS");
        std::fs::create_dir_all(&macos).unwrap();
        // A development build: both executables in one folder.
        assert_eq!(beside(&macos), macos.join(CONTAINER_BINARY_NAME));
        std::fs::write(macos.join(CONTAINER_BINARY_NAME), b"old").unwrap();
        assert_eq!(beside(&macos), macos.join(CONTAINER_BINARY_NAME));
        // The application bundle: the helper application wins, also over a leftover copy.
        let helper = root.join("SuperTracker.app/Contents/Helpers/SuperTracker Plug-in Host.app/Contents/MacOS");
        std::fs::create_dir_all(&helper).unwrap();
        std::fs::write(helper.join(CONTAINER_BINARY_NAME), b"new").unwrap();
        let found = beside(&macos);
        assert_eq!(std::fs::read(&found).unwrap(), b"new");
        assert!(!found.components().any(|part| part == std::path::Component::ParentDir));
        assert!(found.ends_with(format!("Helpers/SuperTracker Plug-in Host.app/Contents/MacOS/{CONTAINER_BINARY_NAME}")));
        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(all(test, windows))]
mod socket_dir_tests {
    use super::*;

    /// A socket folder that is too long and not ASCII (a long user name with accents, a deep
    /// support folder) does not stop the host: another folder is taken, and a socket works
    /// there.
    #[test]
    fn an_unsuitable_socket_folder_falls_back_to_one_that_works() {
        let base = std::env::temp_dir().join(format!(
            "stpc-sökning-{}-{}",
            std::process::id(),
            "a-very-long-folder-name-for-application-support-data-".repeat(3)
        ));
        std::fs::create_dir_all(&base).unwrap();
        let dir = create_private_dir(Some(&base)).expect("a usable folder");
        assert!(dir.to_str().is_some_and(|text| text.is_ascii()), "{}", dir.display());
        assert!(dir.as_os_str().len() <= crate::os::MAX_PRIVATE_DIR_LEN, "{}", dir.display());
        let listener = Listener::bind(&dir, "c1-1.sock").unwrap();
        let endpoint = listener.endpoint();
        let client = std::thread::spawn(move || Stream::connect(&endpoint).unwrap().send(FrameKind::Handshake, 0, b"ok", &[]).unwrap());
        let stream = listener.accept(Duration::from_secs(5), || true).unwrap();
        assert_eq!(stream.recv().unwrap().payload, b"ok");
        client.join().unwrap();
        drop(listener);
        std::fs::remove_dir(&dir).unwrap();
        std::fs::remove_dir_all(&base).unwrap();
        // A suitable folder is used as given.
        let short = std::env::temp_dir().join(format!("stpc-ok-{}", std::process::id()));
        std::fs::create_dir_all(&short).unwrap();
        let dir = create_private_dir(Some(&short)).unwrap();
        if short.to_str().is_some_and(|t| t.is_ascii()) && short.as_os_str().len() < 60 {
            assert_eq!(dir.parent(), Some(short.as_path()));
        }
        std::fs::remove_dir(&dir).unwrap();
        std::fs::remove_dir(&short).unwrap();
    }
}
