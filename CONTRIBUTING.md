# Contributing

SuperTracker is at an early stage. The app has been developed on macOS, so it is most likely to work well
there. Other setups have had less testing, and the interface can still be improved. Reports and changes are
welcome.

This is a spare-time project, so answers can take a while.

## Reporting a problem

Open an issue and say:

- what you did, what you expected and what happened,
- macOS or Linux version, and the audio interface if sound is involved,
- for plug-in problems, the plug-in's name, format (VST3, Audio Unit, CLAP) and version.

A small project file that shows the problem helps a lot.

What we would most like to hear about right now:

- Linux. The Linux build has had little testing so far. Does it start, show its window, make sound,
  host a plug-in?
- Audio interfaces and plug-ins: which ones work and which do not.
- First impressions: where the interface was confusing, what you could not find, which keys felt wrong.

## Changing the code

Build and test as the [README](README.md#build) describes:

```sh
./scripts/build.sh          # release build
./scripts/run.sh            # debug build, run from the repository
./scripts/test.sh           # Rust tests, interface tests, browser test
```

The browser test needs Playwright once: `npm install --no-save playwright@1.65.1 && npx playwright install chromium`.

[docs/TESTING.md](docs/TESTING.md) explains the test suites, [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
how the parts fit together, and [docs/HOST.md](docs/HOST.md) lists every host command.

- Keep a pull request to one change, and say what it does and how you checked it.
- Add or update a test where there is one for the area you touch.
- For interface changes, a screenshot before and after helps.
- By sending a pull request you agree that your change is licensed under the project's licence,
  GPL-3.0-or-later.

We review pull requests here and then apply them ourselves, so your change may show up as a separate commit
instead of through the pull request's merge button.

## The Polyend Tracker firmware

The controller firmware lives in its own repository,
[supertracker-polyend-firmware](https://github.com/vacuum-collapse/supertracker-polyend-firmware), under
Polyend's licence. You can report problems with the Tracker as controller in either place.
