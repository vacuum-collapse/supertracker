# Contributing

SuperTracker is at an early stage. It should work reasonably well: it is used daily to make music on one
setup (an Apple Silicon Mac with a Behringer UMC1820, hardware synths, third-party plug-ins and a Polyend
Tracker as controller). Elsewhere it has had little or no testing, and the interface design still has
room for improvement. Reports and changes are welcome.

It is maintained by one person in spare time, so answers can take a while.

## Reporting a problem

Open an issue and say:

- what you did, what you expected and what happened,
- macOS or Linux version, and the audio interface if sound is involved,
- for plug-in problems, the plug-in's name, format (VST3, Audio Unit, CLAP) and version.

A small project file that shows the problem helps a lot.

Especially useful right now:

- **Linux.** The Linux build compiles but nobody has run it. Does it start, show its window, make sound,
  host a plug-in?
- **Other audio interfaces and plug-ins** than the ones named above.
- **First impressions.** Where the interface was confusing, what you could not find, which keys felt
  wrong.

## Changing the code

Build and test as the [README](README.md#build) describes:

```sh
./scripts/build.sh          # release build
./scripts/run.sh            # debug build, run from the repository
./scripts/test.sh           # Rust tests, interface tests, browser test
```

[docs/TESTING.md](docs/TESTING.md) explains the test suites, [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
how the parts fit together, and [docs/HOST.md](docs/HOST.md) lists every host command.

- Keep a pull request to one change, and say what it does and how you checked it.
- Add or update a test where there is one for the area you touch.
- Interface changes: a screenshot before and after helps.
- By sending a pull request you agree that your change is licensed under the project's licence,
  GPL-3.0-or-later.

Pull requests are reviewed here and then applied by the maintainer, so a merged change may appear as a
commit of its own rather than through the pull request's merge button.

## The Polyend Tracker firmware

The controller firmware lives in its own repository,
[supertracker-polyend-firmware](https://github.com/vacuum-collapse/supertracker-polyend-firmware), under
Polyend's licence. Problems with the Tracker as controller can be reported in either place.
