#pragma once
#include <array>
#include <atomic>
#include <cstdint>

// Performance controls (pitch bend, aftertouch, mod wheel, joystick, breath, expression, pedals) move the
// sound only while they are held; they are never patch edits. An editor neither maps them to parameters nor
// re-reads the patch after one.
// A synth's own controls (performance controls, knobs and switches) also come back through the host, which
// forwards its MIDI input to the track. Sending them back is never right: the synth already applied them, and
// some switches use different values for transmit and receive, so an echo sets them wrong. ControlEcho
// recognises those copies (isEchoCandidate) so they are not sent again.
namespace editor {
inline bool isPerformanceController(int cc) { return cc == 1 || cc == 2 || cc == 4 || cc == 11 || cc == 64 || cc == 66 || cc == 67; }
inline bool isPerformanceMessage(const uint8_t* bytes, int length) {
    if (length < 2) return false;
    const int type = bytes[0] & 0xf0;
    return type == 0xe0 || type == 0xd0 || type == 0xa0 || (type == 0xb0 && isPerformanceController(bytes[1]));
}

inline bool isEchoCandidate(const uint8_t* bytes, int length) {
    if (length < 2) return false;
    const int type = bytes[0] & 0xf0;
    return type == 0xb0 || type == 0xe0 || type == 0xd0 || type == 0xa0;
}

// Lock-free: the MIDI input thread records, the host side (audio thread or a worker) checks and consumes.
class ControlEcho {
public:
    static constexpr double windowMs = 300;
    void heard(const uint8_t* bytes, int length, double nowMs) {
        const uint64_t entry = (uint64_t(key(bytes, length)) << 39) | (uint64_t(nowMs) & ((uint64_t(1) << 39) - 1));
        slots[next.fetch_add(1, std::memory_order_relaxed) % slots.size()].store(entry, std::memory_order_release);
    }
    // True (once) when the synth sent this same message within the window: the host's copy is an echo.
    bool consumeEcho(const uint8_t* bytes, int length, double nowMs) {
        const uint64_t wanted = key(bytes, length), mask = (uint64_t(1) << 39) - 1, now = uint64_t(nowMs) & mask;
        for (auto& slot : slots) {
            uint64_t entry = slot.load(std::memory_order_acquire);
            if (entry == 0 || (entry >> 39) != wanted) continue;
            const uint64_t at = entry & mask;
            if (now < at || double(now - at) > windowMs) continue;
            if (slot.compare_exchange_strong(entry, 0, std::memory_order_acq_rel)) return true;
        }
        return false;
    }
private:
    // Type and data bytes; the channel is ignored (the host may move it to the editor's channel).
    static uint32_t key(const uint8_t* bytes, int length) {
        return (uint32_t(bytes[0] & 0xf0) << 16) | (uint32_t(length > 1 ? bytes[1] : 0) << 8) | uint32_t(length > 2 ? bytes[2] : 0) | 0x1000000u;
    }
    std::array<std::atomic<uint64_t>, 32> slots{};
    std::atomic<uint32_t> next{0};
};
}
