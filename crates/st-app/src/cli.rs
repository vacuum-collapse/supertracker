//! The command line.

use std::ffi::OsString;
use std::path::PathBuf;

pub const USAGE: &str = concat!(
    "\
Usage: supertracker [options] [project.supertracker]

  --ui <folder>            Load the interface from this folder instead of the one next to the
                           executable (also: SUPERTRACKER_UI_DIR).
  --serve [port]           No window: serve the interface and the bridge on 127.0.0.1 (a free port
                           unless one is given) and print the URL to open, access token included.
                           Stop with `quit` on standard input.
  --dialog-answers <file>  Answer file choosers from a JSON array instead of showing them: each
                           chooser takes the next element, a path, or null for Cancel
                           (also: SUPERTRACKER_DIALOG_ANSWERS). For tests.
  --mcp                    No window: serve the Model Context Protocol on standard input and output
                           for an AI client, and pass its tool calls to the running application
                           through the local control socket.
  --ctl <method> [key=value ...]
                           Call one method of the running application through the control socket
                           and print the result, e.g. --ctl summary or --ctl readPattern pattern=0
                           (a JSON object works too). --ctl help lists the methods.
",
    "  --install-hardware-template <descriptors.json> [--make-default] [--support <folder>]
                           Optional, for the example hardware editor plug-ins. No window, no
                           audio, no plug-in, no MIDI: save the hardware-editor project template
                           from packaged editor states (docs/HARDWARE_TEMPLATE.md).
                           --make-default also makes it the default for new projects. Both paths
                           are absolute; --support writes to that folder instead of the support
                           folder.
  --register-file-type     Windows: open .supertracker files with this executable (double-click,
                           Open with), for this user only. --unregister-file-type undoes it.
  --help, --version

On Windows, use supertracker.com in cmd, PowerShell and scripts: it waits and passes on the output
and the exit code; supertracker.exe is the window. In cmd, type supertracker. In PowerShell, type
.\\supertracker in its folder, or supertracker when that folder is on PATH. Pipe into supertracker
for --mcp too (Get-Content init.json | .\\supertracker --mcp): shells do not wait for supertracker.exe,
so its answers would not reach them. MCP clients start supertracker.exe --mcp with pipes.
Settings and the recovery copy live in the support folder (SUPERTRACKER_SUPPORT_DIR overrides it);
so does the control socket (SUPERTRACKER_CONTROL_SOCKET overrides it).
SUPERTRACKER_TRACE=1 logs every bridge request and its outcome to standard error.
SUPERTRACKER_AUDIO_DEVICE=null renders to no audio device; SUPERTRACKER_MIDI=off opens no MIDI device."
);

/// What the command line asked for.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Options {
    pub ui: Option<PathBuf>,
    /// `Some(0)`: serve on a free port.
    pub serve: Option<u16>,
    pub dialog_answers: Option<PathBuf>,
    /// A project file to open at startup.
    pub open: Option<PathBuf>,
}

#[derive(Debug, PartialEq)]
pub enum Parsed {
    Run(Options),
    /// `--mcp`: the MCP server on standard input and output.
    Mcp,
    /// `--ctl <method> [json]`: the arguments after the flag.
    Control(Vec<String>),
    /// `--install-hardware-template <descriptors.json> [--make-default] [--support <folder>]`.
    InstallHardwareTemplate { descriptors: PathBuf, support: Option<PathBuf>, make_default: bool },
    /// `--register-file-type` (true) or `--unregister-file-type` (false).
    FileType(bool),
    Help,
    Version,
}

/// Reads the arguments after the program name. Environment variables fill what the flags left out.
pub fn parse(arguments: impl IntoIterator<Item = OsString>, environment: impl Fn(&str) -> Option<OsString>) -> Result<Parsed, String> {
    let mut options = Options::default();
    let mut arguments = arguments.into_iter().peekable();
    // The hardware template's: (descriptors, support folder, make it the default).
    let mut template: (Option<PathBuf>, Option<PathBuf>, bool) = (None, None, false);
    while let Some(argument) = arguments.next() {
        let Some(flag) = argument.to_str().filter(|text| text.starts_with("--")) else {
            if options.open.replace(PathBuf::from(&argument)).is_some() {
                return Err("Only one project file can be opened at startup.".to_string());
            }
            continue;
        };
        let mut value = |what: &str| arguments.next().map(PathBuf::from).ok_or_else(|| format!("{flag} needs {what}."));
        match flag {
            "--help" => return Ok(Parsed::Help),
            "--version" => return Ok(Parsed::Version),
            "--mcp" => return Ok(Parsed::Mcp),
            "--register-file-type" => return Ok(Parsed::FileType(true)),
            "--unregister-file-type" => return Ok(Parsed::FileType(false)),
            // Everything after --ctl belongs to the call (the JSON may start with anything).
            "--ctl" => return Ok(Parsed::Control(arguments.by_ref().map(|argument| argument.to_string_lossy().into_owned()).collect())),
            "--install-hardware-template" => template.0 = Some(value("a descriptors file")?),
            "--support" => template.1 = Some(value("a folder")?),
            "--make-default" => template.2 = true,
            "--ui" => options.ui = Some(value("a folder")?),
            "--dialog-answers" => options.dialog_answers = Some(value("a file")?),
            "--serve" => {
                let port = arguments.peek().and_then(|next| next.to_str()).and_then(|text| text.parse::<u16>().ok());
                if port.is_some() {
                    arguments.next();
                }
                options.serve = Some(port.unwrap_or(0));
            }
            // macOS passes a process serial number to applications started from Finder.
            _ if flag.starts_with("-psn_") => {}
            _ => return Err(format!("Unknown option {flag}.")),
        }
    }
    match template {
        (Some(descriptors), support, make_default) => return Ok(Parsed::InstallHardwareTemplate { descriptors, support, make_default }),
        (None, None, false) => {}
        (None, ..) => return Err("--support and --make-default belong to --install-hardware-template.".to_string()),
    }
    options.ui = options.ui.or_else(|| environment("SUPERTRACKER_UI_DIR").map(PathBuf::from));
    options.dialog_answers = options.dialog_answers.or_else(|| environment("SUPERTRACKER_DIALOG_ANSWERS").map(PathBuf::from));
    Ok(Parsed::Run(options))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(arguments: &[&str]) -> Result<Parsed, String> {
        parse(arguments.iter().map(OsString::from), |_| None)
    }

    #[test]
    fn flags_and_the_project_file_are_read() {
        assert_eq!(run(&[]), Ok(Parsed::Run(Options::default())));
        assert_eq!(
            run(&["--ui", "/ui", "--serve", "8123", "--dialog-answers", "/a.json", "/music/Song.supertracker"]),
            Ok(Parsed::Run(Options {
                ui: Some("/ui".into()),
                serve: Some(8123),
                dialog_answers: Some("/a.json".into()),
                open: Some("/music/Song.supertracker".into()),
            }))
        );
        // The port is optional; what follows --serve is then something else.
        assert_eq!(run(&["--serve", "Song.supertracker"]), Ok(Parsed::Run(Options { serve: Some(0), open: Some("Song.supertracker".into()), ..Options::default() })));
        assert_eq!(run(&["--serve"]), Ok(Parsed::Run(Options { serve: Some(0), ..Options::default() })));
        assert_eq!(run(&["--help", "--nonsense"]), Ok(Parsed::Help));
        assert_eq!(run(&["--version"]), Ok(Parsed::Version));
    }

    #[test]
    fn the_modes_without_a_window_are_recognized() {
        assert_eq!(run(&["--mcp"]), Ok(Parsed::Mcp));
        assert_eq!(run(&["--ctl", "summary"]), Ok(Parsed::Control(vec!["summary".to_string()])));
        assert_eq!(
            run(&["--ctl", "writeSteps", r#"{"steps":[{"track":0,"row":0,"note":"C-4"}]}"#]),
            Ok(Parsed::Control(vec!["writeSteps".to_string(), r#"{"steps":[{"track":0,"row":0,"note":"C-4"}]}"#.to_string()]))
        );
        // Without a method, the control client itself explains the usage.
        assert_eq!(run(&["--ctl"]), Ok(Parsed::Control(Vec::new())));
        assert_eq!(run(&["--register-file-type"]), Ok(Parsed::FileType(true)));
        assert_eq!(run(&["--unregister-file-type"]), Ok(Parsed::FileType(false)));
        assert_eq!(run(&["--ctl", "help", "--version"]), Ok(Parsed::Control(vec!["help".to_string(), "--version".to_string()])), "what follows --ctl is the call");
        assert_eq!(
            run(&["--install-hardware-template", "/d.json", "--support", "/private"]),
            Ok(Parsed::InstallHardwareTemplate { descriptors: "/d.json".into(), support: Some("/private".into()), make_default: false })
        );
        assert_eq!(run(&["--install-hardware-template", "/d.json"]), Ok(Parsed::InstallHardwareTemplate { descriptors: "/d.json".into(), support: None, make_default: false }));
        assert_eq!(
            run(&["--install-hardware-template", "/d.json", "--make-default"]),
            Ok(Parsed::InstallHardwareTemplate { descriptors: "/d.json".into(), support: None, make_default: true })
        );
        assert_eq!(run(&["--make-default"]), Err("--support and --make-default belong to --install-hardware-template.".to_string()));
        assert_eq!(run(&["--install-hardware-template"]), Err("--install-hardware-template needs a descriptors file.".to_string()));
        assert_eq!(run(&["--support", "/private"]), Err("--support and --make-default belong to --install-hardware-template.".to_string()));
    }

    #[test]
    fn mistakes_are_explained() {
        assert_eq!(run(&["--ui"]), Err("--ui needs a folder.".to_string()));
        assert_eq!(run(&["--frobnicate"]), Err("Unknown option --frobnicate.".to_string()));
        assert_eq!(run(&["a.supertracker", "b.supertracker"]), Err("Only one project file can be opened at startup.".to_string()));
    }

    #[test]
    fn the_environment_fills_in_what_flags_left_out() {
        let environment = |name: &str| match name {
            "SUPERTRACKER_UI_DIR" => Some(OsString::from("/env-ui")),
            "SUPERTRACKER_DIALOG_ANSWERS" => Some(OsString::from("/env-answers.json")),
            _ => None,
        };
        let Ok(Parsed::Run(options)) = parse([OsString::from("--ui"), OsString::from("/flag-ui")], environment) else { panic!() };
        assert_eq!(options.ui, Some("/flag-ui".into()));
        assert_eq!(options.dialog_answers, Some("/env-answers.json".into()));
    }
}
