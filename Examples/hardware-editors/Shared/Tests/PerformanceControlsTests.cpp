// Performance controls are not patch edits, and the host's copy of a synth's own performance message is an echo.
#include "../PerformanceControls.h"
#include <cstdio>
#include <cstdlib>
static void require(bool ok, const char* what) { if (!ok) { std::printf("FAIL %s\n", what); std::exit(1); } }
int main() {
    const uint8_t bend[] = {0xE0, 0x00, 0x20}, mod[] = {0xB1, 1, 90}, joyDown[] = {0xB0, 2, 127}, cutoff[] = {0xB0, 43, 10}, note[] = {0x90, 60, 100};
    require(editor::isPerformanceMessage(bend, 3) && editor::isPerformanceMessage(mod, 3) && editor::isPerformanceMessage(joyDown, 3), "pitch bend, mod wheel and joystick are performance");
    require(!editor::isPerformanceMessage(cutoff, 3) && !editor::isPerformanceMessage(note, 3), "patch CCs and notes are not");
    editor::ControlEcho echo;
    echo.heard(bend, 3, 1000);
    const uint8_t hostBend[] = {0xE3, 0x00, 0x20}; // the host moved it to the editor's channel
    require(echo.consumeEcho(hostBend, 3, 1100), "the host's copy within 300 ms is an echo, whatever its channel");
    require(!echo.consumeEcho(hostBend, 3, 1150), "each heard message cancels one copy only");
    echo.heard(mod, 3, 2000);
    require(!echo.consumeEcho(mod, 3, 2400), "after the window it is the user's own controller again");
    const uint8_t otherValue[] = {0xB1, 1, 91};
    echo.heard(mod, 3, 3000);
    require(!echo.consumeEcho(otherValue, 3, 3010), "a different value is not an echo");
    const uint8_t ring[] = {0xB0, 81, 127}; // a switch the synth sent
    require(editor::isEchoCandidate(ring, 3) && !editor::isPerformanceMessage(ring, 3), "switches are echo candidates but not performance controls");
    echo.heard(ring, 3, 4000);
    require(echo.consumeEcho(ring, 3, 4020), "the host's copy of the synth's own switch is an echo");
    std::printf("PASS 8 performance control checks\n");
}
