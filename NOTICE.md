# Third-party notices

Copyright (C) 2026 the SuperTracker authors

SuperTracker is licensed under the GNU General Public License, version 3 or later (see `LICENSE`).
It includes work derived from the following third-party code.

## Room reverb of the send effects

`crates/st-audio/src/graph/sends.rs` — the room reverb uses the classic Freeverb comb and all-pass
tunings (public domain, by Jezar at Dreampoint), with thanks.

## Plate reverb of the send effects

`crates/st-audio/src/graph/sends.rs` — the send reverb follows the structure and delay lengths of the
reverb in Mutable Instruments Clouds, as adapted for the Polyend Tracker ("Polyverb", in the Polyend
Tracker Community Edition sources). That code carries this notice:

    Copyright 2014 Emilie Gillet.
    Adapted for Polyverb by Wojciech Jakóbczyk.

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in
    all copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
    THE SOFTWARE.

## Hardware editor examples

The plug-ins under `Examples/hardware-editors/` link the JUCE framework, which is not included.
Binaries built from them fall under JUCE's licence (AGPLv3 or a commercial JUCE licence).

## Photo of the Polyend Tracker

The photo of the Polyend Tracker (`docs/images/polyend-tracker.jpg`) is "Polyend Tracker Standalone Audio Workstation" by Polyend, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0), from [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Polyend_Tracker_Standalone_Audio_Workstation.jpg); modified (cropped, screen replaced with the controller firmware's screen) and shared under that same licence, not the GPL.
