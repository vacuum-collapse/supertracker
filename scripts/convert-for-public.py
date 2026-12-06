#!/usr/bin/env python3
"""Rewrites a song so that it opens in the public build of SuperTracker.

    scripts/convert-for-public.py <in.supertracker> <out.supertracker> [--sample-rate 48000]

The public build has the six Basic effects (and the example Gain) and none of the effects of
the full catalogue. This script (private: it is left out of the export) rewrites every insert
of the full catalogue to the nearest Basic effect with translated parameters, keeps the slot,
bypass, owner and instanceID, moves the automation lanes, step locks and saved parameter pages
that point at the old parameters to their counterparts, and prints a report per insert.
An effect without a counterpart is removed, with a line in the report; nothing is dropped
silently. The input file is only read.

  Four-band EQ -> Basic EQ   Both are a low shelf, two peaking bands, a high shelf and an output
                             gain, built from the same cookbook sections, so a setting inside
                             the Basic EQ's (narrower) ranges translates exactly. Outside them
                             the Basic EQ's eleven values are fitted by least squares to the
                             magnitude response over 20 Hz..20 kHz. Max and RMS deviation are
                             reported either way.
  Saturator -> Basic Drive   An approximation: curve, drive, tone and output are fitted so that
                             the level and the harmonics of test tones (four pitches, five
                             levels) match. The level-dependent behaviour of the Tube and Tape
                             modes (charge, memory, programme compression) has no counterpart.

Only the standard library is used.
"""

import base64
import cmath
import json
import math
import os
import sys

PUBLIC_EFFECTS = {"gain", "basiceq", "basiccomp", "basiclimiter", "basicdelay", "basicreverb", "basicdrive"}
STATE_FORMAT = "SuperTracker.BuiltinFX"

# (id, name, minimum, maximum, default, flags); flags: "log", "int".
EQ = [
    ("lowfreq", "Low frequency", 20.0, 8000.0, 100.0, "log"),
    ("lowgain", "Low gain", -24.0, 24.0, 0.0, ""),
    ("lowmidfreq", "Low-mid frequency", 40.0, 16000.0, 500.0, "log"),
    ("lowmidgain", "Low-mid gain", -24.0, 24.0, 0.0, ""),
    ("highmidfreq", "High-mid frequency", 40.0, 16000.0, 2500.0, "log"),
    ("highmidgain", "High-mid gain", -24.0, 24.0, 0.0, ""),
    ("highfreq", "High frequency", 50.0, 20000.0, 8000.0, "log"),
    ("highgain", "High gain", -24.0, 24.0, 0.0, ""),
    ("lowmidwidth", "Low-mid width", 0.1, 6.0, 2.0, "log"),
    ("highmidwidth", "High-mid width", 0.1, 6.0, 2.0, "log"),
    ("gain", "Output gain", -24.0, 24.0, 0.0, ""),
]
BASIC_EQ = [
    ("low_freq", "Low Freq", 20.0, 500.0, 100.0, "log"),
    ("low_gain", "Low Gain", -18.0, 18.0, 0.0, ""),
    ("mid1_freq", "Mid 1 Freq", 80.0, 12000.0, 400.0, "log"),
    ("mid1_gain", "Mid 1 Gain", -18.0, 18.0, 0.0, ""),
    ("mid1_q", "Mid 1 Q", 0.3, 8.0, 1.0, "log"),
    ("mid2_freq", "Mid 2 Freq", 80.0, 12000.0, 2500.0, "log"),
    ("mid2_gain", "Mid 2 Gain", -18.0, 18.0, 0.0, ""),
    ("mid2_q", "Mid 2 Q", 0.3, 8.0, 1.0, "log"),
    ("high_freq", "High Freq", 1000.0, 18000.0, 8000.0, "log"),
    ("high_gain", "High Gain", -18.0, 18.0, 0.0, ""),
    ("output", "Output", -18.0, 18.0, 0.0, ""),
]
SATURATOR = [
    ("mode", "Mode", 0.0, 2.0, 0.0, "int"),
    ("input", "Input", -24.0, 24.0, 0.0, ""),
    ("contour", "Contour", 0.0, 100.0, 50.0, ""),
    ("drive", "Drive", 0.0, 100.0, 25.0, ""),
    ("charge", "Tube Drive", 0.0, 100.0, 25.0, ""),
    ("overload", "Tube Overload", 0.0, 18.0, 0.0, ""),
    ("mix", "Mix", 0.0, 100.0, 100.0, ""),
    ("output", "Output", -24.0, 12.0, 0.0, ""),
    ("bass", "Tube Bass", -18.0, 18.0, 0.0, ""),
    ("treble", "Tube Treble", -18.0, 18.0, 0.0, ""),
    ("eq_bypass", "Tube EQ Bypass", 0.0, 1.0, 0.0, "int"),
]
BASIC_DRIVE = [
    ("drive", "Drive", 0.0, 36.0, 0.0, ""),
    ("shape", "Shape", 0.0, 2.0, 0.0, "int"),
    ("tone", "Tone", 500.0, 20000.0, 20000.0, "log"),
    ("output", "Output", -24.0, 12.0, 0.0, ""),
    ("mix", "Mix", 0.0, 100.0, 100.0, ""),
]
SATURATOR_MODES = ["Classic", "Tape", "Tube"]
DRIVE_SHAPES = ["Soft", "Hard", "Asymmetric"]


def clamp(value, low, high):
    return max(low, min(high, value))


def physical(info, normalized):
    _, _, low, high, _, flags = info
    n = clamp(normalized, 0.0, 1.0)
    value = low * (high / low) ** n if "log" in flags and low > 0 else low + (high - low) * n
    if "int" in flags:
        value = float(round(value))
    return clamp(value, low, high)


def normalized(info, value):
    _, _, low, high, _, flags = info
    value = clamp(value, low, high)
    if "int" in flags:
        value = float(round(value))
    if "log" in flags and low > 0:
        return clamp(math.log(value / low) / math.log(high / low), 0.0, 1.0)
    return clamp((value - low) / (high - low), 0.0, 1.0)


def index_of(table, name):
    return next(i for i, info in enumerate(table) if info[0] == name)


def decode_state(descriptor, effect_id, table):
    """The physical value of every parameter of `table`, from the insert's saved state."""
    saved = {}
    state = descriptor.get("state")
    if state:
        value = json.loads(base64.b64decode(state))
        if value.get("format") != STATE_FORMAT or value.get("id") != effect_id:
            raise ValueError(f"the saved state is not one of the effect {effect_id}")
        saved = value.get("parameters") or {}
    return [physical(info, saved[info[0]]) if info[0] in saved else info[4] for info in table]


def encode_state(effect_id, table, values):
    parameters = {info[0]: round(normalized(info, value), 12) for info, value in zip(table, values)}
    text = json.dumps({"format": STATE_FORMAT, "id": effect_id, "parameters": parameters, "version": 1}, separators=(",", ":"), sort_keys=True)
    return base64.b64encode(text.encode()).decode()


# ---------------------------------------------------------------------------------------------
# Equalizer
# ---------------------------------------------------------------------------------------------

def section(kind, hz, q, gain, sr):
    """Coefficients (b0, b1, b2, a1, a2) of a cookbook section; a gain of 0 dB is the identity."""
    if gain == 0.0:
        return (1.0, 0.0, 0.0, 0.0, 0.0)
    w = 2.0 * math.pi * clamp(hz, 5.0, sr * 0.45) / sr
    c, s = math.cos(w), math.sin(w)
    alpha = s / (2.0 * clamp(q, 0.1, 30.0))
    a = 10.0 ** (gain / 40.0)
    if kind == "peak":
        b0, b1, b2 = 1.0 + alpha * a, -2.0 * c, 1.0 - alpha * a
        a0, a1, a2 = 1.0 + alpha / a, -2.0 * c, 1.0 - alpha / a
    else:
        t = 2.0 * math.sqrt(a) * alpha
        sign = 1.0 if kind == "low" else -1.0
        b0 = a * ((a + 1.0) - sign * (a - 1.0) * c + t)
        b1 = sign * 2.0 * a * ((a - 1.0) - sign * (a + 1.0) * c)
        b2 = a * ((a + 1.0) - sign * (a - 1.0) * c - t)
        a0 = (a + 1.0) + sign * (a - 1.0) * c + t
        a1 = -sign * 2.0 * ((a - 1.0) + sign * (a + 1.0) * c)
        a2 = (a + 1.0) + sign * (a - 1.0) * c - t
    return (b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0)


def sections_db(sections, offset, grid):
    """The magnitude response in dB of `sections` in series plus `offset` dB at the grid points."""
    out = []
    for z1, z2 in grid:
        h = 1.0 + 0j
        for b0, b1, b2, a1, a2 in sections:
            h *= (b0 + b1 * z1 + b2 * z2) / (1.0 + a1 * z1 + a2 * z2)
        out.append(20.0 * math.log10(max(abs(h), 1e-12)) + offset)
    return out


def frequency_grid(sr, points=240):
    hz = [20.0 * (1000.0 ** (i / (points - 1))) for i in range(points)]
    hz = [f for f in hz if f < 0.499 * sr]
    grid = []
    for f in hz:
        z1 = cmath.exp(-2j * math.pi * f / sr)
        grid.append((z1, z1 * z1))
    return hz, grid


def width_q(octaves):
    return 1.0 / (2.0 * math.sinh(math.log(2.0) * octaves / 2.0))


def q_width(q):
    return 2.0 * math.asinh(1.0 / (2.0 * q)) / math.log(2.0)


def eq_response(p, sr, grid):
    sections = [
        section("low", p[0], math.sqrt(0.5), p[1], sr),
        section("peak", p[2], width_q(p[8]), p[3], sr),
        section("peak", p[4], width_q(p[9]), p[5], sr),
        section("high", p[6], math.sqrt(0.5), p[7], sr),
    ]
    return sections_db(sections, p[10], grid)


def basic_eq_response(p, sr, grid):
    sections = [
        section("low", p[0], math.sqrt(0.5), p[1], sr),
        section("peak", p[2], p[4], p[3], sr),
        section("peak", p[5], p[7], p[6], sr),
        section("high", p[8], math.sqrt(0.5), p[9], sr),
    ]
    return sections_db(sections, p[10], grid)


def solve(matrix, vector):
    """Gaussian elimination with partial pivoting; None for a singular system."""
    n = len(vector)
    rows = [list(matrix[i]) + [vector[i]] for i in range(n)]
    for col in range(n):
        pivot = max(range(col, n), key=lambda r: abs(rows[r][col]))
        if abs(rows[pivot][col]) < 1e-300:
            return None
        rows[col], rows[pivot] = rows[pivot], rows[col]
        for r in range(col + 1, n):
            factor = rows[r][col] / rows[col][col]
            if factor:
                for k in range(col, n + 1):
                    rows[r][k] -= factor * rows[col][k]
    out = [0.0] * n
    for r in range(n - 1, -1, -1):
        out[r] = (rows[r][n] - sum(rows[r][k] * out[k] for k in range(r + 1, n))) / rows[r][r]
    return out


def least_squares(residual, start, iterations=80):
    """Levenberg-Marquardt over a vector kept inside 0..1 (normalized parameters)."""
    x = [clamp(v, 0.0, 1.0) for v in start]
    r = residual(x)
    cost = sum(v * v for v in r)
    damping = 1e-2
    n = len(x)
    for _ in range(iterations):
        columns = []
        for j in range(n):
            step = 1e-5 if x[j] < 0.5 else -1e-5
            moved = list(x)
            moved[j] += step
            rj = residual(moved)
            columns.append([(a - b) / step for a, b in zip(rj, r)])
        jtj = [[sum(a * b for a, b in zip(columns[i], columns[j])) for j in range(n)] for i in range(n)]
        jtr = [sum(a * b for a, b in zip(columns[i], r)) for i in range(n)]
        improved = False
        for _ in range(12):
            matrix = [[jtj[i][j] + (damping * (jtj[i][i] + 1e-9) if i == j else 0.0) for j in range(n)] for i in range(n)]
            delta = solve(matrix, [-v for v in jtr])
            if delta is None:
                damping *= 10.0
                continue
            candidate = [clamp(a + b, 0.0, 1.0) for a, b in zip(x, delta)]
            rc = residual(candidate)
            cc = sum(v * v for v in rc)
            if cc < cost:
                gain = cost - cc
                x, r, cost = candidate, rc, cc
                damping = max(damping / 5.0, 1e-9)
                improved = gain > 1e-12 * max(cost, 1e-12)
                break
            damping *= 5.0
        if not improved:
            break
    return x, cost


def deviation(a, b):
    diff = [x - y for x, y in zip(a, b)]
    return max(abs(d) for d in diff), math.sqrt(sum(d * d for d in diff) / len(diff))


def convert_eq(old, sr):
    """Basic EQ values for the Four-band EQ values `old`: (values, max dB, rms dB, method, notes)."""
    hz, grid = frequency_grid(sr)
    target = eq_response(old, sr, grid)
    # The same sections with the same meaning: frequency, gain, Q from the width.
    direct = [old[0], old[1], old[2], old[3], width_q(old[8]), old[4], old[5], width_q(old[9]), old[6], old[7], old[10]]
    notes = []
    for info, value in zip(BASIC_EQ, direct):
        gain_of = {"low_freq": 1, "mid1_freq": 3, "mid1_q": 3, "mid2_freq": 6, "mid2_q": 6, "high_freq": 9}.get(info[0])
        idle = gain_of is not None and direct[gain_of] == 0.0
        if not (info[2] - 1e-9 <= value <= info[3] + 1e-9) and not idle:
            notes.append(f"{info[1]} {value:.4g} is outside the Basic EQ's {info[2]:g}..{info[3]:g}")
    clamped = [clamp(value, info[2], info[3]) for info, value in zip(BASIC_EQ, direct)]
    best = clamped
    worst, rms = deviation(basic_eq_response(clamped, sr, grid), target)
    if worst < 0.005:
        return clamped, worst, rms, "exact translation", notes

    def residual(x):
        values = [physical(info, n) for info, n in zip(BASIC_EQ, x)]
        return [a - b for a, b in zip(basic_eq_response(values, sr, grid), target)]

    starts = [[normalized(info, value) for info, value in zip(BASIC_EQ, clamped)]]
    # A band that could not be placed may be taken over by a peaking band that is idle, and a
    # gain beyond the range by two bands sharing it: start from those arrangements as well.
    for (freq, gain, kind) in ((old[0], old[1], "low"), (old[6], old[7], "high"), (old[2], old[3], "peak"), (old[4], old[5], "peak")):
        if gain == 0.0:
            continue
        for mid in (2, 5):
            other = list(starts[0])
            other[mid] = normalized(BASIC_EQ[mid], freq)
            other[mid + 1] = normalized(BASIC_EQ[mid + 1], gain / 2.0)
            other[mid + 2] = normalized(BASIC_EQ[mid + 2], 0.7)
            starts.append(other)
    best_cost = float("inf")
    for start in starts:
        x, cost = least_squares(residual, start)
        if cost < best_cost:
            best_cost, best = cost, [physical(info, n) for info, n in zip(BASIC_EQ, x)]
    fit_worst, fit_rms = deviation(basic_eq_response(best, sr, grid), target)
    if fit_rms >= rms:
        return clamped, worst, rms, "nearest values inside the ranges (the fit did not improve on them)", notes
    return best, fit_worst, fit_rms, "least-squares fit of the response, 20 Hz..20 kHz", notes


# How a lane or lock value of an old parameter becomes one of the new effect: address -> (new
# address, function old normalized -> new normalized, exact?). Built per insert.

def eq_parameter_map(old, new, fitted):
    offset = new[10] - old[10]

    def through(old_index, new_index, convert=lambda v: v, shift=0.0):
        def apply(n):
            value = convert(physical(EQ[old_index], n)) + shift
            info = BASIC_EQ[new_index]
            return normalized(info, value), not (info[2] - 1e-9 <= value <= info[3] + 1e-9)
        return apply

    pairs = {0: (0, through(0, 0)), 1: (1, through(1, 1)), 2: (2, through(2, 2)), 3: (3, through(3, 3)), 8: (4, through(8, 4, width_q)),
             4: (5, through(4, 5)), 5: (6, through(5, 6)), 9: (7, through(9, 7, width_q)), 6: (8, through(6, 8)), 7: (9, through(7, 9)),
             10: (10, through(10, 10, shift=offset))}
    out = {}
    for old_index, (new_index, function) in pairs.items():
        note = ""
        if fitted and old_index != 10:
            note = "the insert's values were fitted, so this parameter no longer has exactly the old meaning"
        elif old_index in (8, 9):
            note = "width in octaves became Q: the points are converted, the curve between two points differs slightly"
        elif old_index == 10 and offset:
            note = f"shifted by {offset:+.2f} dB, the difference between the fitted and the old output gain"
        out[old_index] = (new_index, function, note)
    return out


# ---------------------------------------------------------------------------------------------
# Saturator -> Basic Drive
# ---------------------------------------------------------------------------------------------

TEST_PITCHES = [50.0, 110.0, 220.0, 880.0]
TEST_LEVELS = [-24.0, -18.0, -12.0, -6.0, 0.0]
HARMONICS = 5
WINDOW = 4800  # frames analysed at 48 kHz: 0.1 s, a whole number of cycles of every test pitch


def harmonics_of(signal, cycles):
    """Complex amplitudes of harmonics 1..HARMONICS of a signal holding `cycles` whole cycles."""
    n = len(signal)
    out = []
    for h in range(1, HARMONICS + 1):
        w = 2.0 * math.pi * cycles * h / n
        re = sum(v * math.cos(w * i) for i, v in enumerate(signal))
        im = sum(v * math.sin(w * i) for i, v in enumerate(signal))
        out.append(complex(im, re) * 2.0 / n)  # relative to a sine: a pure sine of amplitude A gives A + 0j
    return out


def simulate_saturator(p, hz, level_db, sr=48000.0):
    """The Saturator's steady output for a sine: harmonics 1..5 (complex). A model of the effect
    at the original rate (its x2 shaper stage only matters near the top of the band)."""
    mode = int(round(p[0]))
    gain_in = 10.0 ** (p[1] / 20.0)
    contour, drive, charge_amount = p[2] / 100.0, p[3] / 100.0, p[4] / 100.0
    overload, wet_mix, gain_out = 10.0 ** (p[5] / 20.0), p[6] / 100.0, 10.0 ** (p[7] / 20.0)
    bass, treble, eq_bypass = 10.0 ** (p[8] / 20.0), 10.0 ** (p[9] / 20.0), round(p[10])
    tape_tilt = 10.0 ** ((drive - 0.5) * 12.0 / 20.0)

    def one_pole(cutoff):
        return math.exp(-2.0 * math.pi * clamp(cutoff, 5.0, sr * 0.45) / sr)

    def time_pole(ms):
        return math.exp(-1.0 / (ms * 0.001 * sr))

    attack, release = time_pole(2.0), time_pole(100.0)
    bass_pole, treble_pole, dc_pole = one_pole(180.0), one_pole(3000.0), one_pole(12.0)
    memory_pole, charge_pole, tone_pole = time_pole(0.6), time_pole(60.0), one_pole(1000.0 * 20.0 ** contour)
    amplitude = 10.0 ** (level_db / 20.0)
    settle = int(sr * 0.6)
    total = settle + WINDOW
    envelope = low = high = tape_low = tape_tone = memory = tube_low = charge = 0.0
    dc_previous = dc_state = 0.0
    bias = math.tanh(0.18)
    out = []
    for i in range(total):
        dry = amplitude * math.sin(2.0 * math.pi * hz * i / sr)
        x = dry * gain_in
        if mode == 0:
            level = abs(x)
            envelope = level + (envelope - level) * (attack if level > envelope else release)
            compression = 1.0 / (1.0 + contour * max(0.0, envelope - 0.25) * 2.0)
            wet = math.tanh(x * (1.0 + 24.0 * drive * drive) * compression)
        elif mode == 1:
            tape_low = x + bass_pole * (tape_low - x)
            shaped = math.tanh(1.4 * (x + tape_low * (tape_tilt - 1.0) + memory * 0.12))
            limited = clamp(shaped, -1.0, 1.0)
            memory = limited + memory_pole * (memory - limited)
            blocked = shaped - dc_previous + dc_pole * dc_state
            dc_previous, dc_state = shaped, blocked
            tape_tone = blocked + tone_pole * (tape_tone - blocked)
            wet = tape_tone
        else:
            low = x + bass_pole * (low - x)
            high = x + treble_pole * (high - x)
            shaped_in = x + (low * (bass - 1.0) + (x - high) * (treble - 1.0)) * (1.0 - eq_bypass)
            driven = (shaped_in + low * (overload - 1.0)) * (1.0 + 32.0 * drive * drive) / (1.0 + 4.0 * charge_amount * charge)
            shaped = math.tanh(driven + 0.18) - bias
            blocked = shaped - dc_previous + dc_pole * dc_state
            dc_previous, dc_state = shaped, blocked
            tube_low = blocked + bass_pole * (tube_low - blocked)
            level = abs(tube_low)
            charge = level + (attack if level > charge else charge_pole) * (charge - level)
            wet = blocked
        if i >= settle:
            out.append(dry + (wet * gain_out - dry) * wet_mix)
    return harmonics_of(out, hz * WINDOW / sr)


CYCLE = 256
_SINE = [math.sin(2.0 * math.pi * i / CYCLE) for i in range(CYCLE)]
_BASIS = [[cmath.exp(-2j * math.pi * h * i / CYCLE) for i in range(CYCLE)] for h in range(1, HARMONICS + 1)]


def shaped_cycle_harmonics(shape, drive_gain, amplitude):
    """Harmonics 1..5 of the Basic Drive's curve driven by a sine (the curves have no memory)."""
    if shape == 0:
        cycle = [math.tanh(drive_gain * amplitude * s) for s in _SINE]
    elif shape == 1:
        cycle = [clamp(drive_gain * amplitude * s, -1.0, 1.0) for s in _SINE]
    else:
        bias = math.tanh(0.4)
        cycle = [(math.tanh(drive_gain * amplitude * s + 0.4) - bias) / (1.0 + bias) for s in _SINE]
    out = []
    for basis in _BASIS:
        total = sum(v * b for v, b in zip(cycle, basis)) * 2.0 / CYCLE
        out.append(complex(-total.imag, total.real))  # a sine of amplitude A gives A + 0j
    return out


def simulate_basic_drive(p, hz, level_db):
    """The Basic Drive's steady output for a sine: harmonics 1..5 (complex)."""
    drive_gain, shape, tone, gain_out, wet_mix = 10.0 ** (p[0] / 20.0), int(round(p[1])), p[2], 10.0 ** (p[3] / 20.0), p[4] / 100.0
    amplitude = 10.0 ** (level_db / 20.0)
    out = []
    for h, value in enumerate(shaped_cycle_harmonics(shape, drive_gain, amplitude), start=1):
        s = 1j * (h * hz) / tone
        wet = value / (s * s + math.sqrt(2.0) * s + 1.0) * gain_out  # the tone low-pass (Butterworth)
        dry = amplitude if h == 1 else 0.0
        out.append(dry + (wet - dry) * wet_mix)
    return out


def level_db(value, floor=-120.0):
    return max(20.0 * math.log10(max(abs(value), 1e-12)), floor)


def nelder_mead(function, start, step, iterations=220):
    n = len(start)
    simplex = [list(start)] + [[start[j] + (step[j] if j == i else 0.0) for j in range(n)] for i in range(n)]
    values = [function(point) for point in simplex]
    for _ in range(iterations):
        order = sorted(range(n + 1), key=lambda i: values[i])
        simplex, values = [simplex[i] for i in order], [values[i] for i in order]
        if abs(values[-1] - values[0]) < 1e-9:
            break
        centre = [sum(point[j] for point in simplex[:-1]) / n for j in range(n)]
        reflected = [centre[j] + (centre[j] - simplex[-1][j]) for j in range(n)]
        fr = function(reflected)
        if fr < values[0]:
            expanded = [centre[j] + 2.0 * (centre[j] - simplex[-1][j]) for j in range(n)]
            fe = function(expanded)
            simplex[-1], values[-1] = (expanded, fe) if fe < fr else (reflected, fr)
        elif fr < values[-2]:
            simplex[-1], values[-1] = reflected, fr
        else:
            contracted = [centre[j] + 0.5 * (simplex[-1][j] - centre[j]) for j in range(n)]
            fc = function(contracted)
            if fc < values[-1]:
                simplex[-1], values[-1] = contracted, fc
            else:
                simplex = [simplex[0]] + [[simplex[0][j] + 0.5 * (point[j] - simplex[0][j]) for j in range(n)] for point in simplex[1:]]
                values = [values[0]] + [function(point) for point in simplex[1:]]
    best = min(range(n + 1), key=lambda i: values[i])
    return simplex[best], values[best]


AUDIBLE = -70.0  # harmonics below this level (dBFS) in both effects are not compared


def convert_saturator(old):
    """Basic Drive values for the Saturator values `old`: (values, report lines)."""
    points = [(hz, level) for hz in TEST_PITCHES for level in TEST_LEVELS]
    target = {point: simulate_saturator(old, *point) for point in points}

    def errors(values):
        fundamental, harmonic = [], []
        for point in points:
            got = simulate_basic_drive(values, *point)
            want = target[point]
            fundamental.append(level_db(got[0]) - level_db(want[0]))
            for h in range(1, HARMONICS):
                a, b = level_db(got[h], AUDIBLE), level_db(want[h], AUDIBLE)
                if a > AUDIBLE or b > AUDIBLE:
                    harmonic.append(a - b)
        return fundamental, harmonic

    def cost_for(shape):
        def cost(x):
            values = [clamp(x[0], 0.0, 36.0), shape, 500.0 * 40.0 ** clamp(x[2], 0.0, 1.0), clamp(x[1], -24.0, 12.0), old[6]]
            fundamental, harmonic = errors(values)
            outside = sum(abs(v - clamp(v, low, high)) for v, low, high in ((x[0], 0.0, 36.0), (x[1], -24.0, 12.0), (x[2], 0.0, 1.0)))
            return sum(v * v for v in fundamental) + 0.15 * sum(v * v for v in harmonic) + 100.0 * outside
        return cost

    best = None
    for shape in (0, 1, 2):
        cost = cost_for(shape)
        for start in ([6.0, -6.0, 1.0], [18.0, -12.0, 1.0], [12.0, -6.0, 0.6]):
            x, value = nelder_mead(cost, start, [4.0, 4.0, -0.2])
            if best is None or value < best[0]:
                best = (value, shape, x)
    _, shape, x = best
    values = [clamp(x[0], 0.0, 36.0), float(shape), 500.0 * 40.0 ** clamp(x[2], 0.0, 1.0), clamp(x[1], -24.0, 12.0), old[6]]
    # Values as the effect will hold them (rounded as the state stores them).
    fundamental, harmonic = errors(values)
    lines = [
        f"fitted on sines of {', '.join(f'{hz:g}' for hz in TEST_PITCHES)} Hz at {', '.join(f'{level:g}' for level in TEST_LEVELS)} dBFS peak (a model of both effects)",
        f"output level (fundamental): max {max(abs(v) for v in fundamental):.2f} dB, RMS {math.sqrt(sum(v * v for v in fundamental) / len(fundamental)):.2f} dB off over the test tones",
    ]
    if harmonic:
        lines.append(f"harmonics 2..5 (those above {AUDIBLE:g} dBFS): max {max(abs(v) for v in harmonic):.1f} dB, RMS {math.sqrt(sum(v * v for v in harmonic) / len(harmonic)):.1f} dB off")
    by_level = []
    for level in TEST_LEVELS:
        rows = [level_db(simulate_basic_drive(values, hz, level)[0]) - level_db(target[(hz, level)][0]) for hz in TEST_PITCHES]
        by_level.append(f"{level:g} dBFS {sum(rows) / len(rows):+.2f}")
    lines.append("mean level difference by input level: " + ", ".join(by_level) + " dB")
    mode = int(round(old[0]))
    if mode == 2:
        lines.append("not carried over: the Tube mode's charge (gain that sinks while the bass is loud), its bass/treble EQ and overload" + ("" if old[8] == 0 and old[9] == 0 and old[5] == 0 else " (the EQ and overload settings were part of the fitted tones only)"))
    elif mode == 1:
        lines.append("not carried over: the Tape mode's memory and its low-frequency tilt (part of the fitted tones only)")
    else:
        lines.append("not carried over: the Classic mode's programme compression (Contour); it is part of the fitted tones only")
    lines.append("the Basic Drive reports 31 frames of latency (compensated by the mixer); the Saturator had none")
    return values, lines


def saturator_parameter_map(old, new):
    offset = new[3] - old[7]

    def output(n):
        value = physical(SATURATOR[7], n) + offset
        return normalized(BASIC_DRIVE[3], value), not (-24.0 - 1e-9 <= value <= 12.0 + 1e-9)

    def mix(n):
        return clamp(n, 0.0, 1.0), False

    return {
        7: (3, output, f"shifted by {offset:+.2f} dB, the difference between the fitted and the old output" if offset else ""),
        6: (4, mix, ""),
    }


# ---------------------------------------------------------------------------------------------
# The project
# ---------------------------------------------------------------------------------------------

def builtin_id(descriptor):
    component = descriptor.get("component") or ""
    return component[5:] if component.startswith("stfx:") else None


def lanes_of(project):
    for pattern in project.get("patterns") or []:
        for lane in pattern.get("automation") or []:
            yield pattern, lane


def locks_of(project):
    """Every step effect that is a plug-in lock: (pattern, the dict)."""
    def walk(node):
        if isinstance(node, dict):
            if node.get("type") == "plugin" and "instanceID" in node:
                yield node
            for value in node.values():
                yield from walk(value)
        elif isinstance(node, list):
            for value in node:
                yield from walk(value)
    for pattern in project.get("patterns") or []:
        for lock in walk(pattern.get("steps")):
            yield pattern, lock


def move_references(project, descriptor, old_table, new_table, parameter_map, report):
    """Moves (or, with `parameter_map` None, removes) what points at the insert's parameters."""
    owner, slot, instance = descriptor.get("owner"), descriptor.get("slot", 0), descriptor.get("instanceID")
    prefix = f"plugin:effect:{slot}:"
    groups = {}
    for pattern, lane in list(lanes_of(project)):
        target = lane.get("target") or ""
        if lane.get("owner") != owner or not target.startswith(prefix):
            continue
        address = target[len(prefix):]
        index = int(address) if address.isdigit() else -1
        key = ("lane", index)
        entry = groups.setdefault(key, {"count": 0, "clipped": 0, "patterns": []})
        entry["count"] += 1
        entry["patterns"].append(pattern.get("name") or str(pattern.get("id")))
        mapped = parameter_map.get(index) if parameter_map else None
        if mapped is None:
            pattern["automation"].remove(lane)
            continue
        new_index, function, _ = mapped
        for point in lane.get("points") or []:
            point["value"], clipped = function(point.get("value", 0.0))
            point["value"] = round(point["value"], 6)
            entry["clipped"] += clipped
        lane["target"] = f"{prefix}{new_index}"
        old_name = old_table[index][1] if 0 <= index < len(old_table) else None
        name = lane.get("name")
        if isinstance(name, str):
            if old_name and name.endswith("· " + old_name):
                lane["name"] = name[: -len(old_name)] + new_table[new_index][1]
            elif name.endswith(target):
                lane["name"] = name[: -len(target)] + lane["target"]
    for pattern, lock in list(locks_of(project)):
        if lock.get("instanceID") != instance:
            continue
        address = str(lock.get("address", ""))
        index = int(address) if address.isdigit() else -1
        entry = groups.setdefault(("lock", index), {"count": 0, "clipped": 0, "patterns": []})
        entry["count"] += 1
        entry["patterns"].append(pattern.get("name") or str(pattern.get("id")))
        mapped = parameter_map.get(index) if parameter_map else None
        if mapped is None:
            # The step keeps its note; the lock itself is emptied.
            for key in ("type", "value", "instanceID", "address", "name"):
                lock.pop(key, None)
            continue
        new_index, function, _ = mapped
        value, clipped = function(lock.get("value", 0.0))
        lock["value"] = round(value, 6)
        lock["address"] = str(new_index)
        lock["name"] = new_table[new_index][1]
        entry["clipped"] += clipped
    for (kind, index), entry in sorted(groups.items()):
        what = "automation lane" if kind == "lane" else "step lock"
        old_name = old_table[index][1] if 0 <= index < len(old_table) else f"parameter {index}"
        patterns = len(set(entry["patterns"]))
        mapped = parameter_map.get(index) if parameter_map else None
        if mapped is None:
            reason = "the effect was removed" if parameter_map is None else "no counterpart in the new effect"
            report(f"REMOVED {entry['count']} {what}(s) of \"{old_name}\" in {patterns} pattern(s): {reason}")
        else:
            new_index, _, note = mapped
            line = f"{entry['count']} {what}(s) of \"{old_name}\" in {patterns} pattern(s) -> \"{new_table[new_index][1]}\" (address {index} -> {new_index})"
            if note:
                line += f"; {note}"
            if entry["clipped"]:
                line += f"; {entry['clipped']} value(s) were beyond the new range and are held at its end"
            report(line)
    pages = (project.get("pluginPages") or {}).get(instance)
    if pages:
        if parameter_map is None:
            del project["pluginPages"][instance]
            report("REMOVED the saved parameter pages of the effect")
        else:
            dropped = moved = 0
            for page in pages.get("pages") or []:
                addresses = page.get("addresses") or []
                for i, address in enumerate(addresses):
                    if address is None:
                        continue
                    mapped = parameter_map.get(int(address)) if str(address).isdigit() else None
                    addresses[i] = str(mapped[0]) if mapped else None
                    moved += mapped is not None
                    dropped += mapped is None
            pages["name"] = descriptor.get("name")
            report(f"saved parameter pages: {moved} slot(s) moved to their counterparts" + (f", {dropped} slot(s) EMPTIED (no counterpart)" if dropped else ""))


def describe(table, values):
    parts = []
    for info, value in zip(table, values):
        unit = {"freq": " Hz", "gain": " dB", "output": " dB", "tone": " Hz", "drive": " dB", "mix": " %"}
        suffix = next((text for key, text in unit.items() if key in info[0]), "")
        parts.append(f"{info[1]} {value:.4g}{suffix}")
    return ", ".join(parts)


def convert(project, sr, out):
    """Converts `project` in place. Returns (converted, removed, problems)."""
    plugins = project.get("audioPlugins") or []
    names = {f"track:{track.get('routingID')}": track.get("name") for track in project.get("tracks") or []}
    names.update({f"bus:{bus.get('id')}": f"bus {bus.get('name')}" for bus in (project.get("routing") or {}).get("buses") or []})
    names["master"] = "master"
    converted = removed = 0
    kept = []
    for descriptor in plugins:
        effect = builtin_id(descriptor)
        if effect is None or effect in PUBLIC_EFFECTS:
            kept.append(descriptor)
            continue
        owner = descriptor.get("owner")
        where = f"{names.get(owner, owner)}, slot {descriptor.get('slot', 0)}"
        head = f"[{where}] {descriptor.get('name') or effect} (stfx:{effect}, {descriptor.get('instanceID')}{', bypassed' if descriptor.get('bypass') else ''})"

        def report(line):
            out(f"    {line}")

        if effect == "eq":
            old = decode_state(descriptor, "eq", EQ)
            new, worst, rms, method, notes = convert_eq(old, sr)
            out(f"{head} -> Basic EQ")
            report(f"{method}: max {worst:.3f} dB, RMS {rms:.3f} dB deviation of the magnitude response (20 Hz..20 kHz, {sr:g} Hz)")
            for note in notes:
                report(f"out of range: {note}")
            report(f"was: {describe(EQ, old)}")
            report(f"now: {describe(BASIC_EQ, new)}")
            descriptor.update({"component": "stfx:basiceq", "name": "Basic EQ", "state": encode_state("basiceq", BASIC_EQ, new)})
            move_references(project, descriptor, EQ, BASIC_EQ, eq_parameter_map(old, new, method.startswith("least")), report)
        elif effect == "saturator":
            old = decode_state(descriptor, "saturator", SATURATOR)
            new, lines = convert_saturator(old)
            out(f"{head} -> Basic Drive (approximation)")
            report(f"was: Mode {SATURATOR_MODES[int(round(old[0]))]}, {describe(SATURATOR[1:], old[1:])}")
            report(f"now: Shape {DRIVE_SHAPES[int(round(new[1]))]}, Drive {new[0]:.2f} dB, Tone {new[2]:.0f} Hz, Output {new[3]:.2f} dB, Mix {new[4]:.0f} %")
            for line in lines:
                report(line)
            descriptor.update({"component": "stfx:basicdrive", "name": "Basic Drive", "state": encode_state("basicdrive", BASIC_DRIVE, new)})
            # The mixer learns the latency when it creates the effect; a stale value is not kept.
            descriptor.pop("latency", None)
            move_references(project, descriptor, SATURATOR, BASIC_DRIVE, saturator_parameter_map(old, new), report)
        else:
            out(f"{head} -> REMOVED: the public build has no counterpart for this effect; its slot is left empty")
            move_references(project, descriptor, [], [], None, report)
            routing = project.get("routing") or {}
            before = len(routing.get("sidechains") or [])
            if before:
                routing["sidechains"] = [side for side in routing["sidechains"] if side.get("destination") != descriptor.get("instanceID")]
                if len(routing["sidechains"]) != before:
                    report(f"REMOVED {before - len(routing['sidechains'])} sidechain(s) into the effect")
            removed += 1
            continue
        converted += 1
        kept.append(descriptor)
    project["audioPlugins"] = kept
    problems = []

    def scan(node, path):
        if isinstance(node, dict):
            for key, value in node.items():
                scan(value, f"{path}/{key}")
        elif isinstance(node, list):
            for index, value in enumerate(node):
                scan(value, f"{path}/{index}")
        elif isinstance(node, str) and node.startswith("stfx:") and node[5:] not in PUBLIC_EFFECTS:
            problems.append(f"{path}: {node}")

    scan(project, "")
    return converted, removed, problems


def main(arguments):
    sr = 48000.0
    if "--sample-rate" in arguments:
        at = arguments.index("--sample-rate")
        sr = float(arguments[at + 1])
        del arguments[at:at + 2]
    if len(arguments) != 2:
        print(__doc__.strip().split("\n\n")[0] + "\n\n    scripts/convert-for-public.py <in.supertracker> <out.supertracker> [--sample-rate 48000]", file=sys.stderr)
        return 2
    source, destination = arguments
    if os.path.exists(destination) and os.path.samefile(source, destination):
        print("The output must be another file than the input.", file=sys.stderr)
        return 2
    with open(source, encoding="utf-8") as file:
        project = json.load(file)
    print(f"Converting {source}")
    converted, removed, problems = convert(project, sr, print)
    if os.path.dirname(os.path.abspath(source)) != os.path.dirname(os.path.abspath(destination)):
        print("NOTE: sample paths in a song are relative to its folder; the output is in another folder, so copy the song's .media folder next to it.")
    with open(destination, "w", encoding="utf-8") as file:
        json.dump(project, file, indent=2, ensure_ascii=False)
        file.write("\n")
    others = sum(1 for descriptor in project["audioPlugins"] if builtin_id(descriptor) is None)
    print(f"{converted} insert(s) converted, {removed} removed; {others} plug-in(s) of other makers are untouched.")
    print("Macros: a song has no macro assignments to built-in effect parameters (automation lanes, step locks and saved pages are the only references).")
    for problem in problems:
        print(f"PROBLEM: still names an effect the public build lacks: {problem}")
    print(f"Wrote {destination}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
