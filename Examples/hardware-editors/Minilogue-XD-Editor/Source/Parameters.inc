// Generated from Korg minilogue xd MIDI Implementation revision 1.01.
{ auto& p = add("cutoff","Cutoff","FILTER", 60, 0, 1023);
 p.cc = 43;
 p.storage = Storage::Word;
}
{ auto& p = add("resonance","Resonance","FILTER", 62, 0, 1023);
 p.cc = 44;
 p.storage = Storage::Word;
}
{ auto& p = add("vco1pitch","Pitch","VCO 1", 24, 0, 1023);
 p.cc = 34;
 p.storage = Storage::Word;
}
{ auto& p = add("vco1shape","Shape","VCO 1", 26, 0, 1023);
 p.cc = 36;
 p.storage = Storage::Word;
}
{ auto& p = add("vco1wave","Wave","VCO 1", 22, 0, 2);
 p.cc = 50;
 p.choices = {"Square","Triangle","Saw"};
 p.ccValues = {0,64,127};
}
{ auto& p = add("vco1octave","Octave","VCO 1", 23, 0, 3);
 p.cc = 48;
 p.choices = {"16′","8′","4′","2′"};
 p.ccValues = {0,42,84,127};
}
{ auto& p = add("vco2pitch","Pitch","VCO 2", 30, 0, 1023);
 p.cc = 35;
 p.storage = Storage::Word;
}
{ auto& p = add("vco2shape","Shape","VCO 2", 32, 0, 1023);
 p.cc = 37;
 p.storage = Storage::Word;
}
{ auto& p = add("vco2wave","Wave","VCO 2", 28, 0, 2);
 p.cc = 51;
 p.choices = {"Square","Triangle","Saw"};
 p.ccValues = {0,64,127};
}
{ auto& p = add("vco2octave","Octave","VCO 2", 29, 0, 3);
 p.cc = 49;
 p.choices = {"16′","8′","4′","2′"};
 p.ccValues = {0,42,84,127};
}
{ auto& p = add("crossmod","Cross Mod Depth","VCO 2", 36, 0, 1023);
 p.cc = 41;
 p.storage = Storage::Word;
}
{ auto& p = add("sync","Sync","VCO 2", 34, 0, 1);
 p.cc = 80;
 p.choices = {"On","Off"};
 p.ccValues = {0,127};
}
{ auto& p = add("ring","Ring","VCO 2", 35, 0, 1);
 p.cc = 81;
 p.choices = {"On","Off"};
 p.ccValues = {0,127};
}
{ auto& p = add("multiType","Type","MULTI ENGINE", 38, 0, 2);
 p.cc = 53;
 p.choices = {"Noise","VPM","User"};
 p.ccValues = {0,64,127};
}
{ auto& p = add("noiseSelect","Select NOISE","MULTI ENGINE", 39, 0, 3);
 p.nrpn = 17;
 p.selector = 38;
 p.selected = 0;
 p.choices = {"High","Low","Peak","Decim"};
}
{ auto& p = add("noiseShape","Shape NOISE","MULTI ENGINE", 42, 0, 1023);
 p.nrpn = 20;
 p.nrpnBits = 10;
 p.selector = 38;
 p.selected = 0;
 p.storage = Storage::Word;
}
{ auto& p = add("noiseShiftShape","Shift Shape NOISE","MULTI ENGINE", 48, 0, 1023);
 p.nrpn = 23;
 p.nrpnBits = 10;
 p.selector = 38;
 p.selected = 0;
 p.storage = Storage::Word;
}
{ auto& p = add("vpmSelect","Select VPM","MULTI ENGINE", 40, 0, 15);
 p.nrpn = 18;
 p.selector = 38;
 p.selected = 1;
 p.choices = {"Sin 1","Sin 2","Sin 3","Sin 4","Saw 1","Saw 2","Square 1","Square 2","Fat 1","Fat 2","Air 1","Air 2","Decay 1","Decay 2","Creep","Throat"};
}
{ auto& p = add("vpmShape","Shape VPM","MULTI ENGINE", 44, 0, 1023);
 p.nrpn = 21;
 p.nrpnBits = 10;
 p.selector = 38;
 p.selected = 1;
 p.storage = Storage::Word;
}
{ auto& p = add("vpmShiftShape","Shift Shape VPM","MULTI ENGINE", 50, 0, 1023);
 p.nrpn = 24;
 p.nrpnBits = 10;
 p.selector = 38;
 p.selected = 1;
 p.storage = Storage::Word;
}
{ auto& p = add("userSelect","Select USER","MULTI ENGINE", 41, 0, 15);
 p.nrpn = 19;
 p.selector = 38;
 p.selected = 2;
 p.choices = {"User 1","User 2","User 3","User 4","User 5","User 6","User 7","User 8","User 9","User 10","User 11","User 12","User 13","User 14","User 15","User 16"};
}
{ auto& p = add("userShape","Shape USER","MULTI ENGINE", 46, 0, 1023);
 p.nrpn = 22;
 p.nrpnBits = 10;
 p.selector = 38;
 p.selected = 2;
 p.storage = Storage::Word;
}
{ auto& p = add("userShiftShape","Shift Shape USER","MULTI ENGINE", 52, 0, 1023);
 p.nrpn = 25;
 p.nrpnBits = 10;
 p.selector = 38;
 p.selected = 2;
 p.storage = Storage::Word;
}
{ auto& p = add("vco1Level","VCO 1","MIXER", 54, 0, 1023);
 p.cc = 39;
 p.storage = Storage::Word;
}
{ auto& p = add("vco2Level","VCO 2","MIXER", 56, 0, 1023);
 p.cc = 40;
 p.storage = Storage::Word;
}
{ auto& p = add("multiLevel","Multi","MIXER", 58, 0, 1023);
 p.cc = 33;
 p.storage = Storage::Word;
}
{ auto& p = add("drive","Drive","FILTER", 64, 0, 2);
 p.cc = 84;
 p.choices = {"0%","50%","100%"};
 p.ccValues = {0,64,127};
}
{ auto& p = add("keytrack","Keytrack","FILTER", 65, 0, 2);
 p.cc = 83;
 p.choices = {"0%","50%","100%"};
 p.ccValues = {0,64,127};
}
{ auto& p = add("ampAttack","Attack","AMP EG", 66, 0, 1023);
 p.cc = 16;
 p.storage = Storage::Word;
}
{ auto& p = add("ampDecay","Decay","AMP EG", 68, 0, 1023);
 p.cc = 17;
 p.storage = Storage::Word;
}
{ auto& p = add("ampSustain","Sustain","AMP EG", 70, 0, 1023);
 p.cc = 18;
 p.storage = Storage::Word;
}
{ auto& p = add("ampRelease","Release","AMP EG", 72, 0, 1023);
 p.cc = 19;
 p.storage = Storage::Word;
}
{ auto& p = add("egAttack","Attack","EG", 74, 0, 1023);
 p.cc = 20;
 p.storage = Storage::Word;
}
{ auto& p = add("egDecay","Decay","EG", 76, 0, 1023);
 p.cc = 21;
 p.storage = Storage::Word;
}
{ auto& p = add("egIntensity","Intensity","EG", 78, 0, 1023);
 p.cc = 22;
 p.storage = Storage::Word;
}
{ auto& p = add("egTarget","Target","EG", 80, 0, 2);
 p.cc = 23;
 p.choices = {"Cutoff","Pitch 2","Pitch"};
 p.ccValues = {0,64,127};
}
{ auto& p = add("lfoWave","Wave","LFO", 81, 0, 2);
 p.cc = 57;
 p.choices = {"Square","Triangle","Saw"};
 p.ccValues = {0,64,127};
}
{ auto& p = add("lfoMode","Mode","LFO", 82, 0, 2);
 p.cc = 58;
 p.choices = {"1-Shot","Normal","BPM"};
 p.ccValues = {0,64,127};
}
{ auto& p = add("lfoRate","Rate","LFO", 83, 0, 1023);
 p.cc = 24;
 p.storage = Storage::Word;
}
{ auto& p = add("lfoIntensity","Intensity","LFO", 85, 0, 1023);
 p.cc = 26;
 p.storage = Storage::Word;
}
{ auto& p = add("lfoTarget","Target","LFO", 87, 0, 2);
 p.cc = 56;
 p.choices = {"Cutoff","Shape","Pitch"};
 p.ccValues = {0,64,127};
}
{ auto& p = add("voiceMode","Voice Mode","VOICE", 21, 1, 4);
 p.nrpn = 16;
 p.choices = {"Arp","Chord","Unison","Poly"};
}
{ auto& p = add("voiceDepth","Voice Mode Depth","VOICE", 19, 0, 1023);
 p.cc = 27;
 p.storage = Storage::Word;
}
{ auto& p = add("octave","Octave","VOICE", 16, 0, 4);
 p.choices = {"−2","−1","0","+1","+2"};
}
{ auto& p = add("portamento","Portamento","VOICE", 17, 0, 127);
 p.cc = 5;
}
{ auto& p = add("keyTrig","Key Trig","VOICE", 18, 0, 1);
 p.choices = {"Off","On"};
}
{ auto& p = add("modOn","Modulation","EFFECTS", 88, 0, 1);
 p.cc = 92;
 p.choices = {"Off","On"};
 p.ccValues = {0,127};
}
{ auto& p = add("modType","Mod Type","EFFECTS", 89, 1, 5);
 p.cc = 88;
 p.choices = {"Chorus","Ensemble","Phaser","Flanger","User"};
 p.ccValues = {0,38,64,84,127};
}
{ auto& p = add("chorus","Subtype Chorus","EFFECTS", 90, 0, 7);
 p.cc = 96;
 p.selector = 89;
 p.selected = 1;
 p.choices = {"Stereo","Light","Deep","Triphase","Harmonic","Mono","Feedback","Vibrato"};
 p.ccValues = {0,16,32,48,64,80,96,127};
}
{ auto& p = add("ensemble","Subtype Ensemble","EFFECTS", 91, 0, 2);
 p.cc = 96;
 p.selector = 89;
 p.selected = 2;
 p.choices = {"Stereo","Light","Mono"};
 p.ccValues = {0,64,127};
}
{ auto& p = add("phaser","Subtype Phaser","EFFECTS", 92, 0, 7);
 p.cc = 96;
 p.selector = 89;
 p.selected = 3;
 p.choices = {"Stereo","Fast","Orange","Small","Small Reso","Black","Formant","Twinkle"};
 p.ccValues = {0,16,32,48,64,80,96,127};
}
{ auto& p = add("flanger","Subtype Flanger","EFFECTS", 93, 0, 7);
 p.cc = 96;
 p.selector = 89;
 p.selected = 4;
 p.choices = {"Stereo","Light","Mono","High Sweep","Mid Sweep","Pan Sweep","Mono Sweep","Triphase"};
 p.ccValues = {0,16,32,48,64,80,96,127};
}
{ auto& p = add("userFx","Subtype User","EFFECTS", 94, 0, 15);
 p.cc = 96;
 p.selector = 89;
 p.selected = 5;
 p.choices = {"User 1","User 2","User 3","User 4","User 5","User 6","User 7","User 8","User 9","User 10","User 11","User 12","User 13","User 14","User 15","User 16"};
 p.ccValues = {0,8,16,24,32,40,48,56,64,72,80,88,96,104,112,127};
}
{ auto& p = add("modTime","Mod Time","EFFECTS", 95, 0, 1023);
 p.cc = 28;
 p.storage = Storage::Word;
}
{ auto& p = add("modDepth","Mod Depth","EFFECTS", 97, 0, 1023);
 p.cc = 29;
 p.storage = Storage::Word;
}
{ auto& p = add("delayOn","Delay","EFFECTS", 99, 0, 1);
 p.cc = 93;
 p.choices = {"Off","On"};
 p.ccValues = {0,127};
}
{ auto& p = add("delayType","Delay Type","EFFECTS", 100, 0, 19);
 p.cc = 89;
 p.choices = {"Stereo","Mono","Ping Pong","Highpass","Tape","One Tap","Stereo BPM","Mono BPM","Ping BPM","Highpass BPM","Tape BPM","Doubling","User 1","User 2","User 3","User 4","User 5","User 6","User 7","User 8"};
 p.ccValues = {0,7,13,20,26,32,39,45,52,58,64,71,77,84,90,96,103,109,116,127};
}
{ auto& p = add("delayTime","Delay Time","EFFECTS", 101, 0, 1023);
 p.cc = 105;
 p.storage = Storage::Word;
}
{ auto& p = add("delayDepth","Delay Depth","EFFECTS", 103, 0, 1023);
 p.cc = 106;
 p.storage = Storage::Word;
}
{ auto& p = add("delayMix","Delay Dry / Wet","EFFECTS", 151, 0, 1023);
 p.cc = 107;
 p.storage = Storage::Word;
}
{ auto& p = add("reverbOn","Reverb","EFFECTS", 105, 0, 1);
 p.cc = 94;
 p.choices = {"Off","On"};
 p.ccValues = {0,127};
}
{ auto& p = add("reverbType","Reverb Type","EFFECTS", 106, 0, 17);
 p.cc = 90;
 p.choices = {"Hall","Smooth","Arena","Plate","Room","Early Ref","Space","Riser","Submarine","Horror","User 1","User 2","User 3","User 4","User 5","User 6","User 7","User 8"};
 p.ccValues = {0,8,15,22,29,36,43,50,57,64,72,79,86,93,100,107,117,127};
}
{ auto& p = add("reverbTime","Reverb Time","EFFECTS", 107, 0, 1023);
 p.cc = 108;
 p.storage = Storage::Word;
}
{ auto& p = add("reverbDepth","Reverb Depth","EFFECTS", 109, 0, 1023);
 p.cc = 109;
 p.storage = Storage::Word;
}
{ auto& p = add("reverbMix","Reverb Dry / Wet","EFFECTS", 153, 0, 1023);
 p.cc = 110;
 p.storage = Storage::Word;
}
{ auto& p = add("bendUp","Bend +","PERFORMANCE", 111, 0, 12);
 p.nrpn = 32;
}
{ auto& p = add("bendDown","Bend −","PERFORMANCE", 112, 0, 12);
 p.nrpn = 33;
}
{ auto& p = add("joyUpAssign","Joystick + Assignment","PERFORMANCE", 113, 0, 28);
 p.nrpn = 34;
 p.choices = {"Gate Time","Portamento","Voice Depth","VCO 1 Pitch","VCO 1 Shape","VCO 2 Pitch","VCO 2 Shape","Cross Mod","Multi Shape","VCO 1 Level","VCO 2 Level","Multi Level","Cutoff","Resonance","Amp Attack","Amp Decay","Amp Sustain","Amp Release","EG Attack","EG Decay","EG Intensity","LFO Rate","LFO Intensity","Mod Speed","Mod Depth","Reverb Time","Reverb Depth","Delay Time","Delay Depth"};
}
{ auto& p = add("joyUpRange","Joystick + Range","PERFORMANCE", 114, 0, 200);
 p.nrpn = 35;
 p.nrpnBits = 8;
 p.displayOffset = -100.0f;
}
{ auto& p = add("joyDownAssign","Joystick − Assignment","PERFORMANCE", 115, 0, 28);
 p.nrpn = 36;
 p.choices = {"Gate Time","Portamento","Voice Depth","VCO 1 Pitch","VCO 1 Shape","VCO 2 Pitch","VCO 2 Shape","Cross Mod","Multi Shape","VCO 1 Level","VCO 2 Level","Multi Level","Cutoff","Resonance","Amp Attack","Amp Decay","Amp Sustain","Amp Release","EG Attack","EG Decay","EG Intensity","LFO Rate","LFO Intensity","Mod Speed","Mod Depth","Reverb Time","Reverb Depth","Delay Time","Delay Depth"};
}
{ auto& p = add("joyDownRange","Joystick − Range","PERFORMANCE", 116, 0, 200);
 p.nrpn = 37;
 p.nrpnBits = 8;
 p.displayOffset = -100.0f;
}
{ auto& p = add("cvMode","CV Input Mode","PERFORMANCE", 117, 0, 2);
 p.nrpn = 40;
 p.choices = {"Modulation","CV/Gate +","CV/Gate −"};
}
{ auto& p = add("cv1Assign","CV 1 Assignment","PERFORMANCE", 118, 0, 28);
 p.nrpn = 41;
 p.choices = {"Gate Time","Portamento","Voice Depth","VCO 1 Pitch","VCO 1 Shape","VCO 2 Pitch","VCO 2 Shape","Cross Mod","Multi Shape","VCO 1 Level","VCO 2 Level","Multi Level","Cutoff","Resonance","Amp Attack","Amp Decay","Amp Sustain","Amp Release","EG Attack","EG Decay","EG Intensity","LFO Rate","LFO Intensity","Mod Speed","Mod Depth","Reverb Time","Reverb Depth","Delay Time","Delay Depth"};
}
{ auto& p = add("cv1Range","CV 1 Range","PERFORMANCE", 119, 0, 200);
 p.nrpn = 42;
 p.nrpnBits = 8;
 p.displayOffset = -100.0f;
}
{ auto& p = add("cv2Assign","CV 2 Assignment","PERFORMANCE", 120, 0, 28);
 p.nrpn = 43;
 p.choices = {"Gate Time","Portamento","Voice Depth","VCO 1 Pitch","VCO 1 Shape","VCO 2 Pitch","VCO 2 Shape","Cross Mod","Multi Shape","VCO 1 Level","VCO 2 Level","Multi Level","Cutoff","Resonance","Amp Attack","Amp Decay","Amp Sustain","Amp Release","EG Attack","EG Decay","EG Intensity","LFO Rate","LFO Intensity","Mod Speed","Mod Depth","Reverb Time","Reverb Depth","Delay Time","Delay Depth"};
}
{ auto& p = add("cv2Range","CV 2 Range","PERFORMANCE", 121, 0, 200);
 p.nrpn = 44;
 p.nrpnBits = 8;
 p.displayOffset = -100.0f;
}
{ auto& p = add("microTuning","Micro Tuning","PROGRAM", 122, 0, 139);
 p.nrpn = 48;
 p.choices = {"Equal Temperament","Pure Major","Pure Minor","Pythagorean","Werckmeister","Kirnberger","Slendro","Pelog","Ionian","Dorian","Aeolian","Major Pentatonic","Minor Pentatonic","Reverse","AFX 001","AFX 002","AFX 003","AFX 004","AFX 005","AFX 006","DC 001","DC 002","DC 003","Reserved 23","Reserved 24","Reserved 25","Reserved 26","Reserved 27","Reserved 28","Reserved 29","Reserved 30","Reserved 31","Reserved 32","Reserved 33","Reserved 34","Reserved 35","Reserved 36","Reserved 37","Reserved 38","Reserved 39","Reserved 40","Reserved 41","Reserved 42","Reserved 43","Reserved 44","Reserved 45","Reserved 46","Reserved 47","Reserved 48","Reserved 49","Reserved 50","Reserved 51","Reserved 52","Reserved 53","Reserved 54","Reserved 55","Reserved 56","Reserved 57","Reserved 58","Reserved 59","Reserved 60","Reserved 61","Reserved 62","Reserved 63","Reserved 64","Reserved 65","Reserved 66","Reserved 67","Reserved 68","Reserved 69","Reserved 70","Reserved 71","Reserved 72","Reserved 73","Reserved 74","Reserved 75","Reserved 76","Reserved 77","Reserved 78","Reserved 79","Reserved 80","Reserved 81","Reserved 82","Reserved 83","Reserved 84","Reserved 85","Reserved 86","Reserved 87","Reserved 88","Reserved 89","Reserved 90","Reserved 91","Reserved 92","Reserved 93","Reserved 94","Reserved 95","Reserved 96","Reserved 97","Reserved 98","Reserved 99","Reserved 100","Reserved 101","Reserved 102","Reserved 103","Reserved 104","Reserved 105","Reserved 106","Reserved 107","Reserved 108","Reserved 109","Reserved 110","Reserved 111","Reserved 112","Reserved 113","Reserved 114","Reserved 115","Reserved 116","Reserved 117","Reserved 118","Reserved 119","Reserved 120","Reserved 121","Reserved 122","Reserved 123","Reserved 124","Reserved 125","Reserved 126","Reserved 127","User Scale 1","User Scale 2","User Scale 3","User Scale 4","User Scale 5","User Scale 6","User Octave 1","User Octave 2","User Octave 3","User Octave 4","User Octave 5","User Octave 6"};
}
{ auto& p = add("scaleKey","Scale Key","PROGRAM", 123, 0, 24);
 p.nrpn = 49;
 p.displayOffset = -12.0f;
}
{ auto& p = add("programTune","Program Tuning (cents)","PROGRAM", 124, 0, 100);
 p.nrpn = 50;
 p.displayOffset = -50.0f;
}
{ auto& p = add("lfoKeySync","LFO Key Sync","PROGRAM", 125, 0, 1);
 p.nrpn = 52;
 p.choices = {"Off","On"};
}
{ auto& p = add("lfoVoiceSync","LFO Voice Sync","PROGRAM", 126, 0, 1);
 p.nrpn = 53;
 p.choices = {"Off","On"};
}
{ auto& p = add("lfoOsc","LFO Oscillators","PROGRAM", 127, 0, 3);
 p.nrpn = 54;
 p.choices = {"All","VCO 1 + 2","VCO 2","Multi"};
}
{ auto& p = add("filterVelocity","Filter Velocity","PROGRAM", 128, 0, 127);
 p.nrpn = 56;
}
{ auto& p = add("ampVelocity","Amp Velocity","PROGRAM", 129, 0, 127);
 p.nrpn = 57;
}
{ auto& p = add("multiOctave","Multi Octave","PROGRAM", 130, 0, 3);
 p.nrpn = 58;
 p.choices = {"16′","8′","4′","2′"};
}
{ auto& p = add("multiRouting","Multi Routing","PROGRAM", 131, 0, 1);
 p.nrpn = 59;
 p.choices = {"Pre Filter","Post Filter"};
}
{ auto& p = add("egLegato","EG Legato","PROGRAM", 132, 0, 1);
 p.nrpn = 60;
 p.choices = {"Off","On"};
}
{ auto& p = add("portamentoMode","Portamento Mode","PROGRAM", 133, 0, 1);
 p.nrpn = 61;
 p.choices = {"Auto","On"};
}
{ auto& p = add("portamentoBpm","Portamento BPM Sync","PROGRAM", 134, 0, 1);
 p.nrpn = 62;
 p.choices = {"Off","On"};
}
{ auto& p = add("programLevel","Program Level (dB)","PROGRAM", 135, 12, 132);
 p.nrpn = 63;
 p.displayOffset = -20.4f;
 p.displayScale = 0.2f;
}
{ auto& p = add("vpmParam1","Feedback","VPM / USER", 136, 0, 200);
 p.nrpn = 64;
 p.nrpnBits = 8;
 p.displayOffset = -100.0f;
}
{ auto& p = add("vpmParam2","Noise Depth","VPM / USER", 137, 0, 200);
 p.nrpn = 65;
 p.nrpnBits = 8;
 p.displayOffset = -100.0f;
}
{ auto& p = add("vpmParam3","Shape Mod Intensity","VPM / USER", 138, 0, 200);
 p.nrpn = 66;
 p.nrpnBits = 8;
 p.displayOffset = -100.0f;
}
{ auto& p = add("vpmParam4","Mod Attack","VPM / USER", 139, 0, 200);
 p.nrpn = 67;
 p.nrpnBits = 8;
 p.displayOffset = -100.0f;
}
{ auto& p = add("vpmParam5","Mod Decay","VPM / USER", 140, 0, 200);
 p.nrpn = 68;
 p.nrpnBits = 8;
 p.displayOffset = -100.0f;
}
{ auto& p = add("vpmParam6","Mod Keytrack","VPM / USER", 141, 0, 200);
 p.nrpn = 69;
 p.nrpnBits = 8;
 p.displayOffset = -100.0f;
}
{ auto& p = add("userParam1","User Parameter 1","VPM / USER", 142, 0, 200);
 p.nrpn = 72;
 p.nrpnBits = 8;
}
{ auto& p = add("userParamType1","User Parameter 1 Type","VPM / USER", 149, 0, 3);
 p.mask = 3;
 p.storage = Storage::Bits;
 p.choices = {"Percent","Bipolar","Select","Reserved / Unused"};
}
{ auto& p = add("userParam2","User Parameter 2","VPM / USER", 143, 0, 200);
 p.nrpn = 73;
 p.nrpnBits = 8;
}
{ auto& p = add("userParamType2","User Parameter 2 Type","VPM / USER", 149, 0, 3);
 p.shift = 2;
 p.mask = 3;
 p.storage = Storage::Bits;
 p.choices = {"Percent","Bipolar","Select","Reserved / Unused"};
}
{ auto& p = add("userParam3","User Parameter 3","VPM / USER", 144, 0, 200);
 p.nrpn = 74;
 p.nrpnBits = 8;
}
{ auto& p = add("userParamType3","User Parameter 3 Type","VPM / USER", 149, 0, 3);
 p.shift = 4;
 p.mask = 3;
 p.storage = Storage::Bits;
 p.choices = {"Percent","Bipolar","Select","Reserved / Unused"};
}
{ auto& p = add("userParam4","User Parameter 4","VPM / USER", 145, 0, 200);
 p.nrpn = 75;
 p.nrpnBits = 8;
}
{ auto& p = add("userParamType4","User Parameter 4 Type","VPM / USER", 149, 0, 3);
 p.shift = 6;
 p.mask = 3;
 p.storage = Storage::Bits;
 p.choices = {"Percent","Bipolar","Select","Reserved / Unused"};
}
{ auto& p = add("userParam5","User Parameter 5","VPM / USER", 146, 0, 200);
 p.nrpn = 76;
 p.nrpnBits = 8;
}
{ auto& p = add("userParamType5","User Parameter 5 Type","VPM / USER", 148, 0, 3);
 p.mask = 3;
 p.storage = Storage::Bits;
 p.choices = {"Percent","Bipolar","Select","Reserved / Unused"};
}
{ auto& p = add("userParam6","User Parameter 6","VPM / USER", 147, 0, 200);
 p.nrpn = 77;
 p.nrpnBits = 8;
}
{ auto& p = add("userParamType6","User Parameter 6 Type","VPM / USER", 148, 0, 3);
 p.shift = 2;
 p.mask = 3;
 p.storage = Storage::Bits;
 p.choices = {"Percent","Bipolar","Select","Reserved / Unused"};
}
{ auto& p = add("transpose","Transpose","PROGRAM", 150, 1, 25);
 p.nrpn = 80;
 p.displayOffset = -13.0f;
}
{ auto& p = add("aftertouch","Aftertouch Assignment","PERFORMANCE", 155, 0, 28);
 p.choices = {"Gate Time","Portamento","Voice Depth","VCO 1 Pitch","VCO 1 Shape","VCO 2 Pitch","VCO 2 Shape","Cross Mod","Multi Shape","VCO 1 Level","VCO 2 Level","Multi Level","Cutoff","Resonance","Amp Attack","Amp Decay","Amp Sustain","Amp Release","EG Attack","EG Decay","EG Intensity","LFO Rate","LFO Intensity","Mod Speed","Mod Depth","Reverb Time","Reverb Depth","Delay Time","Delay Depth"};
}
{ auto& p = add("tempo","Tempo","SEQUENCER", 164, 100, 3000);
 p.storage = Storage::Word;
 p.displayScale = 0.1f;
}
{ auto& p = add("seqLength","Step Length","SEQUENCER", 166, 1, 16);
}
{ auto& p = add("seqResolution","Resolution","SEQUENCER", 167, 0, 4);
 p.choices = {"1/16","1/8","1/4","1/2","1/1"};
}
{ auto& p = add("seqSwing","Swing","SEQUENCER", 168, -75, 75);
 p.storage = Storage::Signed;
}
{ auto& p = add("seqGate","Default Gate","SEQUENCER", 169, 0, 72);
 p.displayScale = 1.3888888888888888f;
}
{ auto& p = add("arpGate","Arp Gate","SEQUENCER", 1022, 0, 72);
 p.displayScale = 1.3888888888888888f;
}
{ auto& p = add("arpRate","Arp Rate","SEQUENCER", 1023, 0, 10);
 p.choices = {"1/64","1/48","1/32","1/24","1/16","Dotted 1/16","1/12","1/8","Dotted 1/8","1/6","1/4"};
}
{ auto& p = add("motion1Param","Motion 1 Assignment","MOTION", 175, 0, 129);
 p.choices = {"None","Reserved 1","Reserved 2","Reserved 3","Reserved 4","Reserved 5","Reserved 6","Reserved 7","Reserved 8","Reserved 9","Reserved 10","Reserved 11","Reserved 12","Reserved 13","Reserved 14","Portamento","Voice Depth","Voice Mode","VCO 1 Wave","VCO 1 Octave","VCO 1 Pitch","VCO 1 Shape","VCO 2 Wave","VCO 2 Octave","VCO 2 Pitch","VCO 2 Shape","Sync","Ring","Cross Mod","Multi Type","Noise Select","VPM Select","Reserved 32","Noise Shape","VPM Shape","User Shape","Noise Shift Shape","VPM Shift Shape","User Shift Shape","VCO 1 Level","VCO 2 Level","Multi Level","Cutoff","Resonance","Reserved 44","Keytrack","Amp Attack","Amp Decay","Amp Sustain","Amp Release","EG Attack","EG Decay","EG Intensity","EG Target","LFO Wave","LFO Mode","LFO Rate","LFO Intensity","LFO Target","Mod On","Reserved 60","Reserved 61","Reserved 62","Reserved 63","Reserved 64","Reserved 65","Mod Time","Mod Depth","Delay On","Reserved 69","Delay Time","Delay Depth","Reverb On","Reserved 73","Reverb Time","Reverb Depth","Reserved 76","Reserved 77","Reserved 78","Reserved 79","Reserved 80","Reserved 81","Reserved 82","Reserved 83","Reserved 84","Reserved 85","Reserved 86","Reserved 87","Reserved 88","Reserved 89","Reserved 90","Reserved 91","Reserved 92","Reserved 93","Reserved 94","Reserved 95","Reserved 96","Reserved 97","Reserved 98","Reserved 99","Reserved 100","Reserved 101","Reserved 102","Reserved 103","Reserved 104","Reserved 105","Reserved 106","Reserved 107","Reserved 108","Reserved 109","Reserved 110","Reserved 111","Reserved 112","Reserved 113","Reserved 114","Reserved 115","Reserved 116","Reserved 117","Reserved 118","Reserved 119","Reserved 120","Reserved 121","Reserved 122","Reserved 123","Reserved 124","Reserved 125","Pitch Bend","Reserved 127","Reserved 128","Gate Time"};
}
{ auto& p = add("motion1On","Motion 1 On","MOTION", 174, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("motion1Smooth","Motion 1 Smooth","MOTION", 174, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("motion2Param","Motion 2 Assignment","MOTION", 177, 0, 129);
 p.choices = {"None","Reserved 1","Reserved 2","Reserved 3","Reserved 4","Reserved 5","Reserved 6","Reserved 7","Reserved 8","Reserved 9","Reserved 10","Reserved 11","Reserved 12","Reserved 13","Reserved 14","Portamento","Voice Depth","Voice Mode","VCO 1 Wave","VCO 1 Octave","VCO 1 Pitch","VCO 1 Shape","VCO 2 Wave","VCO 2 Octave","VCO 2 Pitch","VCO 2 Shape","Sync","Ring","Cross Mod","Multi Type","Noise Select","VPM Select","Reserved 32","Noise Shape","VPM Shape","User Shape","Noise Shift Shape","VPM Shift Shape","User Shift Shape","VCO 1 Level","VCO 2 Level","Multi Level","Cutoff","Resonance","Reserved 44","Keytrack","Amp Attack","Amp Decay","Amp Sustain","Amp Release","EG Attack","EG Decay","EG Intensity","EG Target","LFO Wave","LFO Mode","LFO Rate","LFO Intensity","LFO Target","Mod On","Reserved 60","Reserved 61","Reserved 62","Reserved 63","Reserved 64","Reserved 65","Mod Time","Mod Depth","Delay On","Reserved 69","Delay Time","Delay Depth","Reverb On","Reserved 73","Reverb Time","Reverb Depth","Reserved 76","Reserved 77","Reserved 78","Reserved 79","Reserved 80","Reserved 81","Reserved 82","Reserved 83","Reserved 84","Reserved 85","Reserved 86","Reserved 87","Reserved 88","Reserved 89","Reserved 90","Reserved 91","Reserved 92","Reserved 93","Reserved 94","Reserved 95","Reserved 96","Reserved 97","Reserved 98","Reserved 99","Reserved 100","Reserved 101","Reserved 102","Reserved 103","Reserved 104","Reserved 105","Reserved 106","Reserved 107","Reserved 108","Reserved 109","Reserved 110","Reserved 111","Reserved 112","Reserved 113","Reserved 114","Reserved 115","Reserved 116","Reserved 117","Reserved 118","Reserved 119","Reserved 120","Reserved 121","Reserved 122","Reserved 123","Reserved 124","Reserved 125","Pitch Bend","Reserved 127","Reserved 128","Gate Time"};
}
{ auto& p = add("motion2On","Motion 2 On","MOTION", 176, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("motion2Smooth","Motion 2 Smooth","MOTION", 176, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("motion3Param","Motion 3 Assignment","MOTION", 179, 0, 129);
 p.choices = {"None","Reserved 1","Reserved 2","Reserved 3","Reserved 4","Reserved 5","Reserved 6","Reserved 7","Reserved 8","Reserved 9","Reserved 10","Reserved 11","Reserved 12","Reserved 13","Reserved 14","Portamento","Voice Depth","Voice Mode","VCO 1 Wave","VCO 1 Octave","VCO 1 Pitch","VCO 1 Shape","VCO 2 Wave","VCO 2 Octave","VCO 2 Pitch","VCO 2 Shape","Sync","Ring","Cross Mod","Multi Type","Noise Select","VPM Select","Reserved 32","Noise Shape","VPM Shape","User Shape","Noise Shift Shape","VPM Shift Shape","User Shift Shape","VCO 1 Level","VCO 2 Level","Multi Level","Cutoff","Resonance","Reserved 44","Keytrack","Amp Attack","Amp Decay","Amp Sustain","Amp Release","EG Attack","EG Decay","EG Intensity","EG Target","LFO Wave","LFO Mode","LFO Rate","LFO Intensity","LFO Target","Mod On","Reserved 60","Reserved 61","Reserved 62","Reserved 63","Reserved 64","Reserved 65","Mod Time","Mod Depth","Delay On","Reserved 69","Delay Time","Delay Depth","Reverb On","Reserved 73","Reverb Time","Reverb Depth","Reserved 76","Reserved 77","Reserved 78","Reserved 79","Reserved 80","Reserved 81","Reserved 82","Reserved 83","Reserved 84","Reserved 85","Reserved 86","Reserved 87","Reserved 88","Reserved 89","Reserved 90","Reserved 91","Reserved 92","Reserved 93","Reserved 94","Reserved 95","Reserved 96","Reserved 97","Reserved 98","Reserved 99","Reserved 100","Reserved 101","Reserved 102","Reserved 103","Reserved 104","Reserved 105","Reserved 106","Reserved 107","Reserved 108","Reserved 109","Reserved 110","Reserved 111","Reserved 112","Reserved 113","Reserved 114","Reserved 115","Reserved 116","Reserved 117","Reserved 118","Reserved 119","Reserved 120","Reserved 121","Reserved 122","Reserved 123","Reserved 124","Reserved 125","Pitch Bend","Reserved 127","Reserved 128","Gate Time"};
}
{ auto& p = add("motion3On","Motion 3 On","MOTION", 178, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("motion3Smooth","Motion 3 Smooth","MOTION", 178, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("motion4Param","Motion 4 Assignment","MOTION", 181, 0, 129);
 p.choices = {"None","Reserved 1","Reserved 2","Reserved 3","Reserved 4","Reserved 5","Reserved 6","Reserved 7","Reserved 8","Reserved 9","Reserved 10","Reserved 11","Reserved 12","Reserved 13","Reserved 14","Portamento","Voice Depth","Voice Mode","VCO 1 Wave","VCO 1 Octave","VCO 1 Pitch","VCO 1 Shape","VCO 2 Wave","VCO 2 Octave","VCO 2 Pitch","VCO 2 Shape","Sync","Ring","Cross Mod","Multi Type","Noise Select","VPM Select","Reserved 32","Noise Shape","VPM Shape","User Shape","Noise Shift Shape","VPM Shift Shape","User Shift Shape","VCO 1 Level","VCO 2 Level","Multi Level","Cutoff","Resonance","Reserved 44","Keytrack","Amp Attack","Amp Decay","Amp Sustain","Amp Release","EG Attack","EG Decay","EG Intensity","EG Target","LFO Wave","LFO Mode","LFO Rate","LFO Intensity","LFO Target","Mod On","Reserved 60","Reserved 61","Reserved 62","Reserved 63","Reserved 64","Reserved 65","Mod Time","Mod Depth","Delay On","Reserved 69","Delay Time","Delay Depth","Reverb On","Reserved 73","Reverb Time","Reverb Depth","Reserved 76","Reserved 77","Reserved 78","Reserved 79","Reserved 80","Reserved 81","Reserved 82","Reserved 83","Reserved 84","Reserved 85","Reserved 86","Reserved 87","Reserved 88","Reserved 89","Reserved 90","Reserved 91","Reserved 92","Reserved 93","Reserved 94","Reserved 95","Reserved 96","Reserved 97","Reserved 98","Reserved 99","Reserved 100","Reserved 101","Reserved 102","Reserved 103","Reserved 104","Reserved 105","Reserved 106","Reserved 107","Reserved 108","Reserved 109","Reserved 110","Reserved 111","Reserved 112","Reserved 113","Reserved 114","Reserved 115","Reserved 116","Reserved 117","Reserved 118","Reserved 119","Reserved 120","Reserved 121","Reserved 122","Reserved 123","Reserved 124","Reserved 125","Pitch Bend","Reserved 127","Reserved 128","Gate Time"};
}
{ auto& p = add("motion4On","Motion 4 On","MOTION", 180, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("motion4Smooth","Motion 4 Smooth","MOTION", 180, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step1_active","Active","STEP 1", 162, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step1_on","Notes On","STEP 1", 170, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step1_motion","Motion On","STEP 1", 172, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step1_motion1On","Motion 1 On","STEP 1", 182, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step1_motion2On","Motion 2 On","STEP 1", 184, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step1_motion3On","Motion 3 On","STEP 1", 186, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step1_motion4On","Motion 4 On","STEP 1", 188, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step1_note1","Note 1 Pitch","STEP 1", 190, 0, 127);
}
{ auto& p = add("step1_velocity1","Note 1 Velocity","STEP 1", 198, 0, 127);
}
{ auto& p = add("step1_gate1","Note 1 Gate / Tie","STEP 1", 206, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step1_trigger1","Note 1 Trigger","STEP 1", 206, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step1_note2","Note 2 Pitch","STEP 1", 191, 0, 127);
}
{ auto& p = add("step1_velocity2","Note 2 Velocity","STEP 1", 199, 0, 127);
}
{ auto& p = add("step1_gate2","Note 2 Gate / Tie","STEP 1", 207, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step1_trigger2","Note 2 Trigger","STEP 1", 207, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step1_note3","Note 3 Pitch","STEP 1", 192, 0, 127);
}
{ auto& p = add("step1_velocity3","Note 3 Velocity","STEP 1", 200, 0, 127);
}
{ auto& p = add("step1_gate3","Note 3 Gate / Tie","STEP 1", 208, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step1_trigger3","Note 3 Trigger","STEP 1", 208, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step1_note4","Note 4 Pitch","STEP 1", 193, 0, 127);
}
{ auto& p = add("step1_velocity4","Note 4 Velocity","STEP 1", 201, 0, 127);
}
{ auto& p = add("step1_gate4","Note 4 Gate / Tie","STEP 1", 209, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step1_trigger4","Note 4 Trigger","STEP 1", 209, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step1_note5","Note 5 Pitch","STEP 1", 194, 0, 127);
}
{ auto& p = add("step1_velocity5","Note 5 Velocity","STEP 1", 202, 0, 127);
}
{ auto& p = add("step1_gate5","Note 5 Gate / Tie","STEP 1", 210, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step1_trigger5","Note 5 Trigger","STEP 1", 210, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step1_note6","Note 6 Pitch","STEP 1", 195, 0, 127);
}
{ auto& p = add("step1_velocity6","Note 6 Velocity","STEP 1", 203, 0, 127);
}
{ auto& p = add("step1_gate6","Note 6 Gate / Tie","STEP 1", 211, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step1_trigger6","Note 6 Trigger","STEP 1", 211, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step1_note7","Note 7 Pitch","STEP 1", 196, 0, 127);
}
{ auto& p = add("step1_velocity7","Note 7 Velocity","STEP 1", 204, 0, 127);
}
{ auto& p = add("step1_gate7","Note 7 Gate / Tie","STEP 1", 212, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step1_trigger7","Note 7 Trigger","STEP 1", 212, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step1_note8","Note 8 Pitch","STEP 1", 197, 0, 127);
}
{ auto& p = add("step1_velocity8","Note 8 Velocity","STEP 1", 205, 0, 127);
}
{ auto& p = add("step1_gate8","Note 8 Gate / Tie","STEP 1", 213, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step1_trigger8","Note 8 Trigger","STEP 1", 213, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step1_motion1Point1","Motion 1 Point 1","STEP 1", 214, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion1Point2","Motion 1 Point 2","STEP 1", 214, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion1Point3","Motion 1 Point 3","STEP 1", 214, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion1Point4","Motion 1 Point 4","STEP 1", 214, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion1Point5","Motion 1 Point 5","STEP 1", 214, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion2Point1","Motion 2 Point 1","STEP 1", 221, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion2Point2","Motion 2 Point 2","STEP 1", 221, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion2Point3","Motion 2 Point 3","STEP 1", 221, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion2Point4","Motion 2 Point 4","STEP 1", 221, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion2Point5","Motion 2 Point 5","STEP 1", 221, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion3Point1","Motion 3 Point 1","STEP 1", 228, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion3Point2","Motion 3 Point 2","STEP 1", 228, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion3Point3","Motion 3 Point 3","STEP 1", 228, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion3Point4","Motion 3 Point 4","STEP 1", 228, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion3Point5","Motion 3 Point 5","STEP 1", 228, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion4Point1","Motion 4 Point 1","STEP 1", 235, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion4Point2","Motion 4 Point 2","STEP 1", 235, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion4Point3","Motion 4 Point 3","STEP 1", 235, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion4Point4","Motion 4 Point 4","STEP 1", 235, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step1_motion4Point5","Motion 4 Point 5","STEP 1", 235, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_active","Active","STEP 2", 162, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step2_on","Notes On","STEP 2", 170, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step2_motion","Motion On","STEP 2", 172, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step2_motion1On","Motion 1 On","STEP 2", 182, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step2_motion2On","Motion 2 On","STEP 2", 184, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step2_motion3On","Motion 3 On","STEP 2", 186, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step2_motion4On","Motion 4 On","STEP 2", 188, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step2_note1","Note 1 Pitch","STEP 2", 242, 0, 127);
}
{ auto& p = add("step2_velocity1","Note 1 Velocity","STEP 2", 250, 0, 127);
}
{ auto& p = add("step2_gate1","Note 1 Gate / Tie","STEP 2", 258, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step2_trigger1","Note 1 Trigger","STEP 2", 258, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step2_note2","Note 2 Pitch","STEP 2", 243, 0, 127);
}
{ auto& p = add("step2_velocity2","Note 2 Velocity","STEP 2", 251, 0, 127);
}
{ auto& p = add("step2_gate2","Note 2 Gate / Tie","STEP 2", 259, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step2_trigger2","Note 2 Trigger","STEP 2", 259, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step2_note3","Note 3 Pitch","STEP 2", 244, 0, 127);
}
{ auto& p = add("step2_velocity3","Note 3 Velocity","STEP 2", 252, 0, 127);
}
{ auto& p = add("step2_gate3","Note 3 Gate / Tie","STEP 2", 260, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step2_trigger3","Note 3 Trigger","STEP 2", 260, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step2_note4","Note 4 Pitch","STEP 2", 245, 0, 127);
}
{ auto& p = add("step2_velocity4","Note 4 Velocity","STEP 2", 253, 0, 127);
}
{ auto& p = add("step2_gate4","Note 4 Gate / Tie","STEP 2", 261, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step2_trigger4","Note 4 Trigger","STEP 2", 261, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step2_note5","Note 5 Pitch","STEP 2", 246, 0, 127);
}
{ auto& p = add("step2_velocity5","Note 5 Velocity","STEP 2", 254, 0, 127);
}
{ auto& p = add("step2_gate5","Note 5 Gate / Tie","STEP 2", 262, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step2_trigger5","Note 5 Trigger","STEP 2", 262, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step2_note6","Note 6 Pitch","STEP 2", 247, 0, 127);
}
{ auto& p = add("step2_velocity6","Note 6 Velocity","STEP 2", 255, 0, 127);
}
{ auto& p = add("step2_gate6","Note 6 Gate / Tie","STEP 2", 263, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step2_trigger6","Note 6 Trigger","STEP 2", 263, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step2_note7","Note 7 Pitch","STEP 2", 248, 0, 127);
}
{ auto& p = add("step2_velocity7","Note 7 Velocity","STEP 2", 256, 0, 127);
}
{ auto& p = add("step2_gate7","Note 7 Gate / Tie","STEP 2", 264, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step2_trigger7","Note 7 Trigger","STEP 2", 264, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step2_note8","Note 8 Pitch","STEP 2", 249, 0, 127);
}
{ auto& p = add("step2_velocity8","Note 8 Velocity","STEP 2", 257, 0, 127);
}
{ auto& p = add("step2_gate8","Note 8 Gate / Tie","STEP 2", 265, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step2_trigger8","Note 8 Trigger","STEP 2", 265, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step2_motion1Point1","Motion 1 Point 1","STEP 2", 266, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion1Point2","Motion 1 Point 2","STEP 2", 266, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion1Point3","Motion 1 Point 3","STEP 2", 266, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion1Point4","Motion 1 Point 4","STEP 2", 266, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion1Point5","Motion 1 Point 5","STEP 2", 266, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion2Point1","Motion 2 Point 1","STEP 2", 273, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion2Point2","Motion 2 Point 2","STEP 2", 273, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion2Point3","Motion 2 Point 3","STEP 2", 273, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion2Point4","Motion 2 Point 4","STEP 2", 273, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion2Point5","Motion 2 Point 5","STEP 2", 273, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion3Point1","Motion 3 Point 1","STEP 2", 280, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion3Point2","Motion 3 Point 2","STEP 2", 280, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion3Point3","Motion 3 Point 3","STEP 2", 280, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion3Point4","Motion 3 Point 4","STEP 2", 280, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion3Point5","Motion 3 Point 5","STEP 2", 280, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion4Point1","Motion 4 Point 1","STEP 2", 287, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion4Point2","Motion 4 Point 2","STEP 2", 287, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion4Point3","Motion 4 Point 3","STEP 2", 287, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion4Point4","Motion 4 Point 4","STEP 2", 287, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step2_motion4Point5","Motion 4 Point 5","STEP 2", 287, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_active","Active","STEP 3", 162, 0, 1);
 p.shift = 2;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step3_on","Notes On","STEP 3", 170, 0, 1);
 p.shift = 2;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step3_motion","Motion On","STEP 3", 172, 0, 1);
 p.shift = 2;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step3_motion1On","Motion 1 On","STEP 3", 182, 0, 1);
 p.shift = 2;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step3_motion2On","Motion 2 On","STEP 3", 184, 0, 1);
 p.shift = 2;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step3_motion3On","Motion 3 On","STEP 3", 186, 0, 1);
 p.shift = 2;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step3_motion4On","Motion 4 On","STEP 3", 188, 0, 1);
 p.shift = 2;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step3_note1","Note 1 Pitch","STEP 3", 294, 0, 127);
}
{ auto& p = add("step3_velocity1","Note 1 Velocity","STEP 3", 302, 0, 127);
}
{ auto& p = add("step3_gate1","Note 1 Gate / Tie","STEP 3", 310, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step3_trigger1","Note 1 Trigger","STEP 3", 310, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step3_note2","Note 2 Pitch","STEP 3", 295, 0, 127);
}
{ auto& p = add("step3_velocity2","Note 2 Velocity","STEP 3", 303, 0, 127);
}
{ auto& p = add("step3_gate2","Note 2 Gate / Tie","STEP 3", 311, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step3_trigger2","Note 2 Trigger","STEP 3", 311, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step3_note3","Note 3 Pitch","STEP 3", 296, 0, 127);
}
{ auto& p = add("step3_velocity3","Note 3 Velocity","STEP 3", 304, 0, 127);
}
{ auto& p = add("step3_gate3","Note 3 Gate / Tie","STEP 3", 312, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step3_trigger3","Note 3 Trigger","STEP 3", 312, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step3_note4","Note 4 Pitch","STEP 3", 297, 0, 127);
}
{ auto& p = add("step3_velocity4","Note 4 Velocity","STEP 3", 305, 0, 127);
}
{ auto& p = add("step3_gate4","Note 4 Gate / Tie","STEP 3", 313, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step3_trigger4","Note 4 Trigger","STEP 3", 313, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step3_note5","Note 5 Pitch","STEP 3", 298, 0, 127);
}
{ auto& p = add("step3_velocity5","Note 5 Velocity","STEP 3", 306, 0, 127);
}
{ auto& p = add("step3_gate5","Note 5 Gate / Tie","STEP 3", 314, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step3_trigger5","Note 5 Trigger","STEP 3", 314, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step3_note6","Note 6 Pitch","STEP 3", 299, 0, 127);
}
{ auto& p = add("step3_velocity6","Note 6 Velocity","STEP 3", 307, 0, 127);
}
{ auto& p = add("step3_gate6","Note 6 Gate / Tie","STEP 3", 315, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step3_trigger6","Note 6 Trigger","STEP 3", 315, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step3_note7","Note 7 Pitch","STEP 3", 300, 0, 127);
}
{ auto& p = add("step3_velocity7","Note 7 Velocity","STEP 3", 308, 0, 127);
}
{ auto& p = add("step3_gate7","Note 7 Gate / Tie","STEP 3", 316, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step3_trigger7","Note 7 Trigger","STEP 3", 316, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step3_note8","Note 8 Pitch","STEP 3", 301, 0, 127);
}
{ auto& p = add("step3_velocity8","Note 8 Velocity","STEP 3", 309, 0, 127);
}
{ auto& p = add("step3_gate8","Note 8 Gate / Tie","STEP 3", 317, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step3_trigger8","Note 8 Trigger","STEP 3", 317, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step3_motion1Point1","Motion 1 Point 1","STEP 3", 318, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion1Point2","Motion 1 Point 2","STEP 3", 318, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion1Point3","Motion 1 Point 3","STEP 3", 318, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion1Point4","Motion 1 Point 4","STEP 3", 318, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion1Point5","Motion 1 Point 5","STEP 3", 318, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion2Point1","Motion 2 Point 1","STEP 3", 325, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion2Point2","Motion 2 Point 2","STEP 3", 325, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion2Point3","Motion 2 Point 3","STEP 3", 325, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion2Point4","Motion 2 Point 4","STEP 3", 325, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion2Point5","Motion 2 Point 5","STEP 3", 325, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion3Point1","Motion 3 Point 1","STEP 3", 332, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion3Point2","Motion 3 Point 2","STEP 3", 332, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion3Point3","Motion 3 Point 3","STEP 3", 332, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion3Point4","Motion 3 Point 4","STEP 3", 332, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion3Point5","Motion 3 Point 5","STEP 3", 332, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion4Point1","Motion 4 Point 1","STEP 3", 339, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion4Point2","Motion 4 Point 2","STEP 3", 339, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion4Point3","Motion 4 Point 3","STEP 3", 339, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion4Point4","Motion 4 Point 4","STEP 3", 339, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step3_motion4Point5","Motion 4 Point 5","STEP 3", 339, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_active","Active","STEP 4", 162, 0, 1);
 p.shift = 3;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step4_on","Notes On","STEP 4", 170, 0, 1);
 p.shift = 3;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step4_motion","Motion On","STEP 4", 172, 0, 1);
 p.shift = 3;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step4_motion1On","Motion 1 On","STEP 4", 182, 0, 1);
 p.shift = 3;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step4_motion2On","Motion 2 On","STEP 4", 184, 0, 1);
 p.shift = 3;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step4_motion3On","Motion 3 On","STEP 4", 186, 0, 1);
 p.shift = 3;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step4_motion4On","Motion 4 On","STEP 4", 188, 0, 1);
 p.shift = 3;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step4_note1","Note 1 Pitch","STEP 4", 346, 0, 127);
}
{ auto& p = add("step4_velocity1","Note 1 Velocity","STEP 4", 354, 0, 127);
}
{ auto& p = add("step4_gate1","Note 1 Gate / Tie","STEP 4", 362, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step4_trigger1","Note 1 Trigger","STEP 4", 362, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step4_note2","Note 2 Pitch","STEP 4", 347, 0, 127);
}
{ auto& p = add("step4_velocity2","Note 2 Velocity","STEP 4", 355, 0, 127);
}
{ auto& p = add("step4_gate2","Note 2 Gate / Tie","STEP 4", 363, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step4_trigger2","Note 2 Trigger","STEP 4", 363, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step4_note3","Note 3 Pitch","STEP 4", 348, 0, 127);
}
{ auto& p = add("step4_velocity3","Note 3 Velocity","STEP 4", 356, 0, 127);
}
{ auto& p = add("step4_gate3","Note 3 Gate / Tie","STEP 4", 364, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step4_trigger3","Note 3 Trigger","STEP 4", 364, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step4_note4","Note 4 Pitch","STEP 4", 349, 0, 127);
}
{ auto& p = add("step4_velocity4","Note 4 Velocity","STEP 4", 357, 0, 127);
}
{ auto& p = add("step4_gate4","Note 4 Gate / Tie","STEP 4", 365, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step4_trigger4","Note 4 Trigger","STEP 4", 365, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step4_note5","Note 5 Pitch","STEP 4", 350, 0, 127);
}
{ auto& p = add("step4_velocity5","Note 5 Velocity","STEP 4", 358, 0, 127);
}
{ auto& p = add("step4_gate5","Note 5 Gate / Tie","STEP 4", 366, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step4_trigger5","Note 5 Trigger","STEP 4", 366, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step4_note6","Note 6 Pitch","STEP 4", 351, 0, 127);
}
{ auto& p = add("step4_velocity6","Note 6 Velocity","STEP 4", 359, 0, 127);
}
{ auto& p = add("step4_gate6","Note 6 Gate / Tie","STEP 4", 367, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step4_trigger6","Note 6 Trigger","STEP 4", 367, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step4_note7","Note 7 Pitch","STEP 4", 352, 0, 127);
}
{ auto& p = add("step4_velocity7","Note 7 Velocity","STEP 4", 360, 0, 127);
}
{ auto& p = add("step4_gate7","Note 7 Gate / Tie","STEP 4", 368, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step4_trigger7","Note 7 Trigger","STEP 4", 368, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step4_note8","Note 8 Pitch","STEP 4", 353, 0, 127);
}
{ auto& p = add("step4_velocity8","Note 8 Velocity","STEP 4", 361, 0, 127);
}
{ auto& p = add("step4_gate8","Note 8 Gate / Tie","STEP 4", 369, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step4_trigger8","Note 8 Trigger","STEP 4", 369, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step4_motion1Point1","Motion 1 Point 1","STEP 4", 370, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion1Point2","Motion 1 Point 2","STEP 4", 370, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion1Point3","Motion 1 Point 3","STEP 4", 370, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion1Point4","Motion 1 Point 4","STEP 4", 370, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion1Point5","Motion 1 Point 5","STEP 4", 370, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion2Point1","Motion 2 Point 1","STEP 4", 377, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion2Point2","Motion 2 Point 2","STEP 4", 377, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion2Point3","Motion 2 Point 3","STEP 4", 377, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion2Point4","Motion 2 Point 4","STEP 4", 377, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion2Point5","Motion 2 Point 5","STEP 4", 377, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion3Point1","Motion 3 Point 1","STEP 4", 384, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion3Point2","Motion 3 Point 2","STEP 4", 384, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion3Point3","Motion 3 Point 3","STEP 4", 384, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion3Point4","Motion 3 Point 4","STEP 4", 384, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion3Point5","Motion 3 Point 5","STEP 4", 384, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion4Point1","Motion 4 Point 1","STEP 4", 391, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion4Point2","Motion 4 Point 2","STEP 4", 391, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion4Point3","Motion 4 Point 3","STEP 4", 391, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion4Point4","Motion 4 Point 4","STEP 4", 391, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step4_motion4Point5","Motion 4 Point 5","STEP 4", 391, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_active","Active","STEP 5", 162, 0, 1);
 p.shift = 4;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step5_on","Notes On","STEP 5", 170, 0, 1);
 p.shift = 4;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step5_motion","Motion On","STEP 5", 172, 0, 1);
 p.shift = 4;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step5_motion1On","Motion 1 On","STEP 5", 182, 0, 1);
 p.shift = 4;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step5_motion2On","Motion 2 On","STEP 5", 184, 0, 1);
 p.shift = 4;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step5_motion3On","Motion 3 On","STEP 5", 186, 0, 1);
 p.shift = 4;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step5_motion4On","Motion 4 On","STEP 5", 188, 0, 1);
 p.shift = 4;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step5_note1","Note 1 Pitch","STEP 5", 398, 0, 127);
}
{ auto& p = add("step5_velocity1","Note 1 Velocity","STEP 5", 406, 0, 127);
}
{ auto& p = add("step5_gate1","Note 1 Gate / Tie","STEP 5", 414, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step5_trigger1","Note 1 Trigger","STEP 5", 414, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step5_note2","Note 2 Pitch","STEP 5", 399, 0, 127);
}
{ auto& p = add("step5_velocity2","Note 2 Velocity","STEP 5", 407, 0, 127);
}
{ auto& p = add("step5_gate2","Note 2 Gate / Tie","STEP 5", 415, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step5_trigger2","Note 2 Trigger","STEP 5", 415, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step5_note3","Note 3 Pitch","STEP 5", 400, 0, 127);
}
{ auto& p = add("step5_velocity3","Note 3 Velocity","STEP 5", 408, 0, 127);
}
{ auto& p = add("step5_gate3","Note 3 Gate / Tie","STEP 5", 416, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step5_trigger3","Note 3 Trigger","STEP 5", 416, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step5_note4","Note 4 Pitch","STEP 5", 401, 0, 127);
}
{ auto& p = add("step5_velocity4","Note 4 Velocity","STEP 5", 409, 0, 127);
}
{ auto& p = add("step5_gate4","Note 4 Gate / Tie","STEP 5", 417, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step5_trigger4","Note 4 Trigger","STEP 5", 417, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step5_note5","Note 5 Pitch","STEP 5", 402, 0, 127);
}
{ auto& p = add("step5_velocity5","Note 5 Velocity","STEP 5", 410, 0, 127);
}
{ auto& p = add("step5_gate5","Note 5 Gate / Tie","STEP 5", 418, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step5_trigger5","Note 5 Trigger","STEP 5", 418, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step5_note6","Note 6 Pitch","STEP 5", 403, 0, 127);
}
{ auto& p = add("step5_velocity6","Note 6 Velocity","STEP 5", 411, 0, 127);
}
{ auto& p = add("step5_gate6","Note 6 Gate / Tie","STEP 5", 419, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step5_trigger6","Note 6 Trigger","STEP 5", 419, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step5_note7","Note 7 Pitch","STEP 5", 404, 0, 127);
}
{ auto& p = add("step5_velocity7","Note 7 Velocity","STEP 5", 412, 0, 127);
}
{ auto& p = add("step5_gate7","Note 7 Gate / Tie","STEP 5", 420, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step5_trigger7","Note 7 Trigger","STEP 5", 420, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step5_note8","Note 8 Pitch","STEP 5", 405, 0, 127);
}
{ auto& p = add("step5_velocity8","Note 8 Velocity","STEP 5", 413, 0, 127);
}
{ auto& p = add("step5_gate8","Note 8 Gate / Tie","STEP 5", 421, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step5_trigger8","Note 8 Trigger","STEP 5", 421, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step5_motion1Point1","Motion 1 Point 1","STEP 5", 422, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion1Point2","Motion 1 Point 2","STEP 5", 422, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion1Point3","Motion 1 Point 3","STEP 5", 422, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion1Point4","Motion 1 Point 4","STEP 5", 422, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion1Point5","Motion 1 Point 5","STEP 5", 422, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion2Point1","Motion 2 Point 1","STEP 5", 429, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion2Point2","Motion 2 Point 2","STEP 5", 429, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion2Point3","Motion 2 Point 3","STEP 5", 429, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion2Point4","Motion 2 Point 4","STEP 5", 429, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion2Point5","Motion 2 Point 5","STEP 5", 429, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion3Point1","Motion 3 Point 1","STEP 5", 436, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion3Point2","Motion 3 Point 2","STEP 5", 436, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion3Point3","Motion 3 Point 3","STEP 5", 436, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion3Point4","Motion 3 Point 4","STEP 5", 436, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion3Point5","Motion 3 Point 5","STEP 5", 436, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion4Point1","Motion 4 Point 1","STEP 5", 443, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion4Point2","Motion 4 Point 2","STEP 5", 443, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion4Point3","Motion 4 Point 3","STEP 5", 443, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion4Point4","Motion 4 Point 4","STEP 5", 443, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step5_motion4Point5","Motion 4 Point 5","STEP 5", 443, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_active","Active","STEP 6", 162, 0, 1);
 p.shift = 5;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step6_on","Notes On","STEP 6", 170, 0, 1);
 p.shift = 5;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step6_motion","Motion On","STEP 6", 172, 0, 1);
 p.shift = 5;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step6_motion1On","Motion 1 On","STEP 6", 182, 0, 1);
 p.shift = 5;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step6_motion2On","Motion 2 On","STEP 6", 184, 0, 1);
 p.shift = 5;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step6_motion3On","Motion 3 On","STEP 6", 186, 0, 1);
 p.shift = 5;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step6_motion4On","Motion 4 On","STEP 6", 188, 0, 1);
 p.shift = 5;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step6_note1","Note 1 Pitch","STEP 6", 450, 0, 127);
}
{ auto& p = add("step6_velocity1","Note 1 Velocity","STEP 6", 458, 0, 127);
}
{ auto& p = add("step6_gate1","Note 1 Gate / Tie","STEP 6", 466, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step6_trigger1","Note 1 Trigger","STEP 6", 466, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step6_note2","Note 2 Pitch","STEP 6", 451, 0, 127);
}
{ auto& p = add("step6_velocity2","Note 2 Velocity","STEP 6", 459, 0, 127);
}
{ auto& p = add("step6_gate2","Note 2 Gate / Tie","STEP 6", 467, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step6_trigger2","Note 2 Trigger","STEP 6", 467, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step6_note3","Note 3 Pitch","STEP 6", 452, 0, 127);
}
{ auto& p = add("step6_velocity3","Note 3 Velocity","STEP 6", 460, 0, 127);
}
{ auto& p = add("step6_gate3","Note 3 Gate / Tie","STEP 6", 468, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step6_trigger3","Note 3 Trigger","STEP 6", 468, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step6_note4","Note 4 Pitch","STEP 6", 453, 0, 127);
}
{ auto& p = add("step6_velocity4","Note 4 Velocity","STEP 6", 461, 0, 127);
}
{ auto& p = add("step6_gate4","Note 4 Gate / Tie","STEP 6", 469, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step6_trigger4","Note 4 Trigger","STEP 6", 469, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step6_note5","Note 5 Pitch","STEP 6", 454, 0, 127);
}
{ auto& p = add("step6_velocity5","Note 5 Velocity","STEP 6", 462, 0, 127);
}
{ auto& p = add("step6_gate5","Note 5 Gate / Tie","STEP 6", 470, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step6_trigger5","Note 5 Trigger","STEP 6", 470, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step6_note6","Note 6 Pitch","STEP 6", 455, 0, 127);
}
{ auto& p = add("step6_velocity6","Note 6 Velocity","STEP 6", 463, 0, 127);
}
{ auto& p = add("step6_gate6","Note 6 Gate / Tie","STEP 6", 471, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step6_trigger6","Note 6 Trigger","STEP 6", 471, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step6_note7","Note 7 Pitch","STEP 6", 456, 0, 127);
}
{ auto& p = add("step6_velocity7","Note 7 Velocity","STEP 6", 464, 0, 127);
}
{ auto& p = add("step6_gate7","Note 7 Gate / Tie","STEP 6", 472, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step6_trigger7","Note 7 Trigger","STEP 6", 472, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step6_note8","Note 8 Pitch","STEP 6", 457, 0, 127);
}
{ auto& p = add("step6_velocity8","Note 8 Velocity","STEP 6", 465, 0, 127);
}
{ auto& p = add("step6_gate8","Note 8 Gate / Tie","STEP 6", 473, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step6_trigger8","Note 8 Trigger","STEP 6", 473, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step6_motion1Point1","Motion 1 Point 1","STEP 6", 474, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion1Point2","Motion 1 Point 2","STEP 6", 474, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion1Point3","Motion 1 Point 3","STEP 6", 474, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion1Point4","Motion 1 Point 4","STEP 6", 474, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion1Point5","Motion 1 Point 5","STEP 6", 474, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion2Point1","Motion 2 Point 1","STEP 6", 481, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion2Point2","Motion 2 Point 2","STEP 6", 481, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion2Point3","Motion 2 Point 3","STEP 6", 481, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion2Point4","Motion 2 Point 4","STEP 6", 481, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion2Point5","Motion 2 Point 5","STEP 6", 481, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion3Point1","Motion 3 Point 1","STEP 6", 488, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion3Point2","Motion 3 Point 2","STEP 6", 488, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion3Point3","Motion 3 Point 3","STEP 6", 488, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion3Point4","Motion 3 Point 4","STEP 6", 488, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion3Point5","Motion 3 Point 5","STEP 6", 488, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion4Point1","Motion 4 Point 1","STEP 6", 495, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion4Point2","Motion 4 Point 2","STEP 6", 495, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion4Point3","Motion 4 Point 3","STEP 6", 495, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion4Point4","Motion 4 Point 4","STEP 6", 495, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step6_motion4Point5","Motion 4 Point 5","STEP 6", 495, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_active","Active","STEP 7", 162, 0, 1);
 p.shift = 6;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step7_on","Notes On","STEP 7", 170, 0, 1);
 p.shift = 6;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step7_motion","Motion On","STEP 7", 172, 0, 1);
 p.shift = 6;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step7_motion1On","Motion 1 On","STEP 7", 182, 0, 1);
 p.shift = 6;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step7_motion2On","Motion 2 On","STEP 7", 184, 0, 1);
 p.shift = 6;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step7_motion3On","Motion 3 On","STEP 7", 186, 0, 1);
 p.shift = 6;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step7_motion4On","Motion 4 On","STEP 7", 188, 0, 1);
 p.shift = 6;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step7_note1","Note 1 Pitch","STEP 7", 502, 0, 127);
}
{ auto& p = add("step7_velocity1","Note 1 Velocity","STEP 7", 510, 0, 127);
}
{ auto& p = add("step7_gate1","Note 1 Gate / Tie","STEP 7", 518, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step7_trigger1","Note 1 Trigger","STEP 7", 518, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step7_note2","Note 2 Pitch","STEP 7", 503, 0, 127);
}
{ auto& p = add("step7_velocity2","Note 2 Velocity","STEP 7", 511, 0, 127);
}
{ auto& p = add("step7_gate2","Note 2 Gate / Tie","STEP 7", 519, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step7_trigger2","Note 2 Trigger","STEP 7", 519, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step7_note3","Note 3 Pitch","STEP 7", 504, 0, 127);
}
{ auto& p = add("step7_velocity3","Note 3 Velocity","STEP 7", 512, 0, 127);
}
{ auto& p = add("step7_gate3","Note 3 Gate / Tie","STEP 7", 520, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step7_trigger3","Note 3 Trigger","STEP 7", 520, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step7_note4","Note 4 Pitch","STEP 7", 505, 0, 127);
}
{ auto& p = add("step7_velocity4","Note 4 Velocity","STEP 7", 513, 0, 127);
}
{ auto& p = add("step7_gate4","Note 4 Gate / Tie","STEP 7", 521, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step7_trigger4","Note 4 Trigger","STEP 7", 521, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step7_note5","Note 5 Pitch","STEP 7", 506, 0, 127);
}
{ auto& p = add("step7_velocity5","Note 5 Velocity","STEP 7", 514, 0, 127);
}
{ auto& p = add("step7_gate5","Note 5 Gate / Tie","STEP 7", 522, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step7_trigger5","Note 5 Trigger","STEP 7", 522, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step7_note6","Note 6 Pitch","STEP 7", 507, 0, 127);
}
{ auto& p = add("step7_velocity6","Note 6 Velocity","STEP 7", 515, 0, 127);
}
{ auto& p = add("step7_gate6","Note 6 Gate / Tie","STEP 7", 523, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step7_trigger6","Note 6 Trigger","STEP 7", 523, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step7_note7","Note 7 Pitch","STEP 7", 508, 0, 127);
}
{ auto& p = add("step7_velocity7","Note 7 Velocity","STEP 7", 516, 0, 127);
}
{ auto& p = add("step7_gate7","Note 7 Gate / Tie","STEP 7", 524, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step7_trigger7","Note 7 Trigger","STEP 7", 524, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step7_note8","Note 8 Pitch","STEP 7", 509, 0, 127);
}
{ auto& p = add("step7_velocity8","Note 8 Velocity","STEP 7", 517, 0, 127);
}
{ auto& p = add("step7_gate8","Note 8 Gate / Tie","STEP 7", 525, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step7_trigger8","Note 8 Trigger","STEP 7", 525, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step7_motion1Point1","Motion 1 Point 1","STEP 7", 526, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion1Point2","Motion 1 Point 2","STEP 7", 526, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion1Point3","Motion 1 Point 3","STEP 7", 526, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion1Point4","Motion 1 Point 4","STEP 7", 526, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion1Point5","Motion 1 Point 5","STEP 7", 526, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion2Point1","Motion 2 Point 1","STEP 7", 533, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion2Point2","Motion 2 Point 2","STEP 7", 533, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion2Point3","Motion 2 Point 3","STEP 7", 533, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion2Point4","Motion 2 Point 4","STEP 7", 533, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion2Point5","Motion 2 Point 5","STEP 7", 533, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion3Point1","Motion 3 Point 1","STEP 7", 540, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion3Point2","Motion 3 Point 2","STEP 7", 540, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion3Point3","Motion 3 Point 3","STEP 7", 540, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion3Point4","Motion 3 Point 4","STEP 7", 540, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion3Point5","Motion 3 Point 5","STEP 7", 540, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion4Point1","Motion 4 Point 1","STEP 7", 547, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion4Point2","Motion 4 Point 2","STEP 7", 547, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion4Point3","Motion 4 Point 3","STEP 7", 547, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion4Point4","Motion 4 Point 4","STEP 7", 547, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step7_motion4Point5","Motion 4 Point 5","STEP 7", 547, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_active","Active","STEP 8", 162, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step8_on","Notes On","STEP 8", 170, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step8_motion","Motion On","STEP 8", 172, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step8_motion1On","Motion 1 On","STEP 8", 182, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step8_motion2On","Motion 2 On","STEP 8", 184, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step8_motion3On","Motion 3 On","STEP 8", 186, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step8_motion4On","Motion 4 On","STEP 8", 188, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step8_note1","Note 1 Pitch","STEP 8", 554, 0, 127);
}
{ auto& p = add("step8_velocity1","Note 1 Velocity","STEP 8", 562, 0, 127);
}
{ auto& p = add("step8_gate1","Note 1 Gate / Tie","STEP 8", 570, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step8_trigger1","Note 1 Trigger","STEP 8", 570, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step8_note2","Note 2 Pitch","STEP 8", 555, 0, 127);
}
{ auto& p = add("step8_velocity2","Note 2 Velocity","STEP 8", 563, 0, 127);
}
{ auto& p = add("step8_gate2","Note 2 Gate / Tie","STEP 8", 571, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step8_trigger2","Note 2 Trigger","STEP 8", 571, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step8_note3","Note 3 Pitch","STEP 8", 556, 0, 127);
}
{ auto& p = add("step8_velocity3","Note 3 Velocity","STEP 8", 564, 0, 127);
}
{ auto& p = add("step8_gate3","Note 3 Gate / Tie","STEP 8", 572, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step8_trigger3","Note 3 Trigger","STEP 8", 572, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step8_note4","Note 4 Pitch","STEP 8", 557, 0, 127);
}
{ auto& p = add("step8_velocity4","Note 4 Velocity","STEP 8", 565, 0, 127);
}
{ auto& p = add("step8_gate4","Note 4 Gate / Tie","STEP 8", 573, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step8_trigger4","Note 4 Trigger","STEP 8", 573, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step8_note5","Note 5 Pitch","STEP 8", 558, 0, 127);
}
{ auto& p = add("step8_velocity5","Note 5 Velocity","STEP 8", 566, 0, 127);
}
{ auto& p = add("step8_gate5","Note 5 Gate / Tie","STEP 8", 574, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step8_trigger5","Note 5 Trigger","STEP 8", 574, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step8_note6","Note 6 Pitch","STEP 8", 559, 0, 127);
}
{ auto& p = add("step8_velocity6","Note 6 Velocity","STEP 8", 567, 0, 127);
}
{ auto& p = add("step8_gate6","Note 6 Gate / Tie","STEP 8", 575, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step8_trigger6","Note 6 Trigger","STEP 8", 575, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step8_note7","Note 7 Pitch","STEP 8", 560, 0, 127);
}
{ auto& p = add("step8_velocity7","Note 7 Velocity","STEP 8", 568, 0, 127);
}
{ auto& p = add("step8_gate7","Note 7 Gate / Tie","STEP 8", 576, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step8_trigger7","Note 7 Trigger","STEP 8", 576, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step8_note8","Note 8 Pitch","STEP 8", 561, 0, 127);
}
{ auto& p = add("step8_velocity8","Note 8 Velocity","STEP 8", 569, 0, 127);
}
{ auto& p = add("step8_gate8","Note 8 Gate / Tie","STEP 8", 577, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step8_trigger8","Note 8 Trigger","STEP 8", 577, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step8_motion1Point1","Motion 1 Point 1","STEP 8", 578, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion1Point2","Motion 1 Point 2","STEP 8", 578, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion1Point3","Motion 1 Point 3","STEP 8", 578, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion1Point4","Motion 1 Point 4","STEP 8", 578, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion1Point5","Motion 1 Point 5","STEP 8", 578, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion2Point1","Motion 2 Point 1","STEP 8", 585, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion2Point2","Motion 2 Point 2","STEP 8", 585, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion2Point3","Motion 2 Point 3","STEP 8", 585, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion2Point4","Motion 2 Point 4","STEP 8", 585, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion2Point5","Motion 2 Point 5","STEP 8", 585, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion3Point1","Motion 3 Point 1","STEP 8", 592, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion3Point2","Motion 3 Point 2","STEP 8", 592, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion3Point3","Motion 3 Point 3","STEP 8", 592, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion3Point4","Motion 3 Point 4","STEP 8", 592, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion3Point5","Motion 3 Point 5","STEP 8", 592, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion4Point1","Motion 4 Point 1","STEP 8", 599, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion4Point2","Motion 4 Point 2","STEP 8", 599, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion4Point3","Motion 4 Point 3","STEP 8", 599, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion4Point4","Motion 4 Point 4","STEP 8", 599, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step8_motion4Point5","Motion 4 Point 5","STEP 8", 599, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_active","Active","STEP 9", 163, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step9_on","Notes On","STEP 9", 171, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step9_motion","Motion On","STEP 9", 173, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step9_motion1On","Motion 1 On","STEP 9", 183, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step9_motion2On","Motion 2 On","STEP 9", 185, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step9_motion3On","Motion 3 On","STEP 9", 187, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step9_motion4On","Motion 4 On","STEP 9", 189, 0, 1);
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step9_note1","Note 1 Pitch","STEP 9", 606, 0, 127);
}
{ auto& p = add("step9_velocity1","Note 1 Velocity","STEP 9", 614, 0, 127);
}
{ auto& p = add("step9_gate1","Note 1 Gate / Tie","STEP 9", 622, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step9_trigger1","Note 1 Trigger","STEP 9", 622, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step9_note2","Note 2 Pitch","STEP 9", 607, 0, 127);
}
{ auto& p = add("step9_velocity2","Note 2 Velocity","STEP 9", 615, 0, 127);
}
{ auto& p = add("step9_gate2","Note 2 Gate / Tie","STEP 9", 623, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step9_trigger2","Note 2 Trigger","STEP 9", 623, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step9_note3","Note 3 Pitch","STEP 9", 608, 0, 127);
}
{ auto& p = add("step9_velocity3","Note 3 Velocity","STEP 9", 616, 0, 127);
}
{ auto& p = add("step9_gate3","Note 3 Gate / Tie","STEP 9", 624, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step9_trigger3","Note 3 Trigger","STEP 9", 624, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step9_note4","Note 4 Pitch","STEP 9", 609, 0, 127);
}
{ auto& p = add("step9_velocity4","Note 4 Velocity","STEP 9", 617, 0, 127);
}
{ auto& p = add("step9_gate4","Note 4 Gate / Tie","STEP 9", 625, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step9_trigger4","Note 4 Trigger","STEP 9", 625, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step9_note5","Note 5 Pitch","STEP 9", 610, 0, 127);
}
{ auto& p = add("step9_velocity5","Note 5 Velocity","STEP 9", 618, 0, 127);
}
{ auto& p = add("step9_gate5","Note 5 Gate / Tie","STEP 9", 626, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step9_trigger5","Note 5 Trigger","STEP 9", 626, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step9_note6","Note 6 Pitch","STEP 9", 611, 0, 127);
}
{ auto& p = add("step9_velocity6","Note 6 Velocity","STEP 9", 619, 0, 127);
}
{ auto& p = add("step9_gate6","Note 6 Gate / Tie","STEP 9", 627, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step9_trigger6","Note 6 Trigger","STEP 9", 627, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step9_note7","Note 7 Pitch","STEP 9", 612, 0, 127);
}
{ auto& p = add("step9_velocity7","Note 7 Velocity","STEP 9", 620, 0, 127);
}
{ auto& p = add("step9_gate7","Note 7 Gate / Tie","STEP 9", 628, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step9_trigger7","Note 7 Trigger","STEP 9", 628, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step9_note8","Note 8 Pitch","STEP 9", 613, 0, 127);
}
{ auto& p = add("step9_velocity8","Note 8 Velocity","STEP 9", 621, 0, 127);
}
{ auto& p = add("step9_gate8","Note 8 Gate / Tie","STEP 9", 629, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step9_trigger8","Note 8 Trigger","STEP 9", 629, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step9_motion1Point1","Motion 1 Point 1","STEP 9", 630, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion1Point2","Motion 1 Point 2","STEP 9", 630, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion1Point3","Motion 1 Point 3","STEP 9", 630, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion1Point4","Motion 1 Point 4","STEP 9", 630, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion1Point5","Motion 1 Point 5","STEP 9", 630, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion2Point1","Motion 2 Point 1","STEP 9", 637, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion2Point2","Motion 2 Point 2","STEP 9", 637, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion2Point3","Motion 2 Point 3","STEP 9", 637, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion2Point4","Motion 2 Point 4","STEP 9", 637, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion2Point5","Motion 2 Point 5","STEP 9", 637, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion3Point1","Motion 3 Point 1","STEP 9", 644, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion3Point2","Motion 3 Point 2","STEP 9", 644, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion3Point3","Motion 3 Point 3","STEP 9", 644, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion3Point4","Motion 3 Point 4","STEP 9", 644, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion3Point5","Motion 3 Point 5","STEP 9", 644, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion4Point1","Motion 4 Point 1","STEP 9", 651, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion4Point2","Motion 4 Point 2","STEP 9", 651, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion4Point3","Motion 4 Point 3","STEP 9", 651, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion4Point4","Motion 4 Point 4","STEP 9", 651, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step9_motion4Point5","Motion 4 Point 5","STEP 9", 651, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_active","Active","STEP 10", 163, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step10_on","Notes On","STEP 10", 171, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step10_motion","Motion On","STEP 10", 173, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step10_motion1On","Motion 1 On","STEP 10", 183, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step10_motion2On","Motion 2 On","STEP 10", 185, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step10_motion3On","Motion 3 On","STEP 10", 187, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step10_motion4On","Motion 4 On","STEP 10", 189, 0, 1);
 p.shift = 1;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step10_note1","Note 1 Pitch","STEP 10", 658, 0, 127);
}
{ auto& p = add("step10_velocity1","Note 1 Velocity","STEP 10", 666, 0, 127);
}
{ auto& p = add("step10_gate1","Note 1 Gate / Tie","STEP 10", 674, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step10_trigger1","Note 1 Trigger","STEP 10", 674, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step10_note2","Note 2 Pitch","STEP 10", 659, 0, 127);
}
{ auto& p = add("step10_velocity2","Note 2 Velocity","STEP 10", 667, 0, 127);
}
{ auto& p = add("step10_gate2","Note 2 Gate / Tie","STEP 10", 675, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step10_trigger2","Note 2 Trigger","STEP 10", 675, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step10_note3","Note 3 Pitch","STEP 10", 660, 0, 127);
}
{ auto& p = add("step10_velocity3","Note 3 Velocity","STEP 10", 668, 0, 127);
}
{ auto& p = add("step10_gate3","Note 3 Gate / Tie","STEP 10", 676, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step10_trigger3","Note 3 Trigger","STEP 10", 676, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step10_note4","Note 4 Pitch","STEP 10", 661, 0, 127);
}
{ auto& p = add("step10_velocity4","Note 4 Velocity","STEP 10", 669, 0, 127);
}
{ auto& p = add("step10_gate4","Note 4 Gate / Tie","STEP 10", 677, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step10_trigger4","Note 4 Trigger","STEP 10", 677, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step10_note5","Note 5 Pitch","STEP 10", 662, 0, 127);
}
{ auto& p = add("step10_velocity5","Note 5 Velocity","STEP 10", 670, 0, 127);
}
{ auto& p = add("step10_gate5","Note 5 Gate / Tie","STEP 10", 678, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step10_trigger5","Note 5 Trigger","STEP 10", 678, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step10_note6","Note 6 Pitch","STEP 10", 663, 0, 127);
}
{ auto& p = add("step10_velocity6","Note 6 Velocity","STEP 10", 671, 0, 127);
}
{ auto& p = add("step10_gate6","Note 6 Gate / Tie","STEP 10", 679, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step10_trigger6","Note 6 Trigger","STEP 10", 679, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step10_note7","Note 7 Pitch","STEP 10", 664, 0, 127);
}
{ auto& p = add("step10_velocity7","Note 7 Velocity","STEP 10", 672, 0, 127);
}
{ auto& p = add("step10_gate7","Note 7 Gate / Tie","STEP 10", 680, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step10_trigger7","Note 7 Trigger","STEP 10", 680, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step10_note8","Note 8 Pitch","STEP 10", 665, 0, 127);
}
{ auto& p = add("step10_velocity8","Note 8 Velocity","STEP 10", 673, 0, 127);
}
{ auto& p = add("step10_gate8","Note 8 Gate / Tie","STEP 10", 681, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step10_trigger8","Note 8 Trigger","STEP 10", 681, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step10_motion1Point1","Motion 1 Point 1","STEP 10", 682, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion1Point2","Motion 1 Point 2","STEP 10", 682, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion1Point3","Motion 1 Point 3","STEP 10", 682, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion1Point4","Motion 1 Point 4","STEP 10", 682, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion1Point5","Motion 1 Point 5","STEP 10", 682, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion2Point1","Motion 2 Point 1","STEP 10", 689, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion2Point2","Motion 2 Point 2","STEP 10", 689, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion2Point3","Motion 2 Point 3","STEP 10", 689, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion2Point4","Motion 2 Point 4","STEP 10", 689, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion2Point5","Motion 2 Point 5","STEP 10", 689, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion3Point1","Motion 3 Point 1","STEP 10", 696, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion3Point2","Motion 3 Point 2","STEP 10", 696, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion3Point3","Motion 3 Point 3","STEP 10", 696, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion3Point4","Motion 3 Point 4","STEP 10", 696, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion3Point5","Motion 3 Point 5","STEP 10", 696, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion4Point1","Motion 4 Point 1","STEP 10", 703, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion4Point2","Motion 4 Point 2","STEP 10", 703, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion4Point3","Motion 4 Point 3","STEP 10", 703, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion4Point4","Motion 4 Point 4","STEP 10", 703, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step10_motion4Point5","Motion 4 Point 5","STEP 10", 703, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_active","Active","STEP 11", 163, 0, 1);
 p.shift = 2;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step11_on","Notes On","STEP 11", 171, 0, 1);
 p.shift = 2;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step11_motion","Motion On","STEP 11", 173, 0, 1);
 p.shift = 2;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step11_motion1On","Motion 1 On","STEP 11", 183, 0, 1);
 p.shift = 2;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step11_motion2On","Motion 2 On","STEP 11", 185, 0, 1);
 p.shift = 2;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step11_motion3On","Motion 3 On","STEP 11", 187, 0, 1);
 p.shift = 2;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step11_motion4On","Motion 4 On","STEP 11", 189, 0, 1);
 p.shift = 2;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step11_note1","Note 1 Pitch","STEP 11", 710, 0, 127);
}
{ auto& p = add("step11_velocity1","Note 1 Velocity","STEP 11", 718, 0, 127);
}
{ auto& p = add("step11_gate1","Note 1 Gate / Tie","STEP 11", 726, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step11_trigger1","Note 1 Trigger","STEP 11", 726, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step11_note2","Note 2 Pitch","STEP 11", 711, 0, 127);
}
{ auto& p = add("step11_velocity2","Note 2 Velocity","STEP 11", 719, 0, 127);
}
{ auto& p = add("step11_gate2","Note 2 Gate / Tie","STEP 11", 727, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step11_trigger2","Note 2 Trigger","STEP 11", 727, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step11_note3","Note 3 Pitch","STEP 11", 712, 0, 127);
}
{ auto& p = add("step11_velocity3","Note 3 Velocity","STEP 11", 720, 0, 127);
}
{ auto& p = add("step11_gate3","Note 3 Gate / Tie","STEP 11", 728, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step11_trigger3","Note 3 Trigger","STEP 11", 728, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step11_note4","Note 4 Pitch","STEP 11", 713, 0, 127);
}
{ auto& p = add("step11_velocity4","Note 4 Velocity","STEP 11", 721, 0, 127);
}
{ auto& p = add("step11_gate4","Note 4 Gate / Tie","STEP 11", 729, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step11_trigger4","Note 4 Trigger","STEP 11", 729, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step11_note5","Note 5 Pitch","STEP 11", 714, 0, 127);
}
{ auto& p = add("step11_velocity5","Note 5 Velocity","STEP 11", 722, 0, 127);
}
{ auto& p = add("step11_gate5","Note 5 Gate / Tie","STEP 11", 730, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step11_trigger5","Note 5 Trigger","STEP 11", 730, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step11_note6","Note 6 Pitch","STEP 11", 715, 0, 127);
}
{ auto& p = add("step11_velocity6","Note 6 Velocity","STEP 11", 723, 0, 127);
}
{ auto& p = add("step11_gate6","Note 6 Gate / Tie","STEP 11", 731, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step11_trigger6","Note 6 Trigger","STEP 11", 731, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step11_note7","Note 7 Pitch","STEP 11", 716, 0, 127);
}
{ auto& p = add("step11_velocity7","Note 7 Velocity","STEP 11", 724, 0, 127);
}
{ auto& p = add("step11_gate7","Note 7 Gate / Tie","STEP 11", 732, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step11_trigger7","Note 7 Trigger","STEP 11", 732, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step11_note8","Note 8 Pitch","STEP 11", 717, 0, 127);
}
{ auto& p = add("step11_velocity8","Note 8 Velocity","STEP 11", 725, 0, 127);
}
{ auto& p = add("step11_gate8","Note 8 Gate / Tie","STEP 11", 733, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step11_trigger8","Note 8 Trigger","STEP 11", 733, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step11_motion1Point1","Motion 1 Point 1","STEP 11", 734, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion1Point2","Motion 1 Point 2","STEP 11", 734, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion1Point3","Motion 1 Point 3","STEP 11", 734, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion1Point4","Motion 1 Point 4","STEP 11", 734, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion1Point5","Motion 1 Point 5","STEP 11", 734, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion2Point1","Motion 2 Point 1","STEP 11", 741, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion2Point2","Motion 2 Point 2","STEP 11", 741, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion2Point3","Motion 2 Point 3","STEP 11", 741, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion2Point4","Motion 2 Point 4","STEP 11", 741, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion2Point5","Motion 2 Point 5","STEP 11", 741, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion3Point1","Motion 3 Point 1","STEP 11", 748, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion3Point2","Motion 3 Point 2","STEP 11", 748, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion3Point3","Motion 3 Point 3","STEP 11", 748, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion3Point4","Motion 3 Point 4","STEP 11", 748, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion3Point5","Motion 3 Point 5","STEP 11", 748, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion4Point1","Motion 4 Point 1","STEP 11", 755, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion4Point2","Motion 4 Point 2","STEP 11", 755, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion4Point3","Motion 4 Point 3","STEP 11", 755, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion4Point4","Motion 4 Point 4","STEP 11", 755, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step11_motion4Point5","Motion 4 Point 5","STEP 11", 755, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_active","Active","STEP 12", 163, 0, 1);
 p.shift = 3;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step12_on","Notes On","STEP 12", 171, 0, 1);
 p.shift = 3;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step12_motion","Motion On","STEP 12", 173, 0, 1);
 p.shift = 3;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step12_motion1On","Motion 1 On","STEP 12", 183, 0, 1);
 p.shift = 3;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step12_motion2On","Motion 2 On","STEP 12", 185, 0, 1);
 p.shift = 3;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step12_motion3On","Motion 3 On","STEP 12", 187, 0, 1);
 p.shift = 3;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step12_motion4On","Motion 4 On","STEP 12", 189, 0, 1);
 p.shift = 3;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step12_note1","Note 1 Pitch","STEP 12", 762, 0, 127);
}
{ auto& p = add("step12_velocity1","Note 1 Velocity","STEP 12", 770, 0, 127);
}
{ auto& p = add("step12_gate1","Note 1 Gate / Tie","STEP 12", 778, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step12_trigger1","Note 1 Trigger","STEP 12", 778, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step12_note2","Note 2 Pitch","STEP 12", 763, 0, 127);
}
{ auto& p = add("step12_velocity2","Note 2 Velocity","STEP 12", 771, 0, 127);
}
{ auto& p = add("step12_gate2","Note 2 Gate / Tie","STEP 12", 779, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step12_trigger2","Note 2 Trigger","STEP 12", 779, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step12_note3","Note 3 Pitch","STEP 12", 764, 0, 127);
}
{ auto& p = add("step12_velocity3","Note 3 Velocity","STEP 12", 772, 0, 127);
}
{ auto& p = add("step12_gate3","Note 3 Gate / Tie","STEP 12", 780, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step12_trigger3","Note 3 Trigger","STEP 12", 780, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step12_note4","Note 4 Pitch","STEP 12", 765, 0, 127);
}
{ auto& p = add("step12_velocity4","Note 4 Velocity","STEP 12", 773, 0, 127);
}
{ auto& p = add("step12_gate4","Note 4 Gate / Tie","STEP 12", 781, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step12_trigger4","Note 4 Trigger","STEP 12", 781, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step12_note5","Note 5 Pitch","STEP 12", 766, 0, 127);
}
{ auto& p = add("step12_velocity5","Note 5 Velocity","STEP 12", 774, 0, 127);
}
{ auto& p = add("step12_gate5","Note 5 Gate / Tie","STEP 12", 782, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step12_trigger5","Note 5 Trigger","STEP 12", 782, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step12_note6","Note 6 Pitch","STEP 12", 767, 0, 127);
}
{ auto& p = add("step12_velocity6","Note 6 Velocity","STEP 12", 775, 0, 127);
}
{ auto& p = add("step12_gate6","Note 6 Gate / Tie","STEP 12", 783, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step12_trigger6","Note 6 Trigger","STEP 12", 783, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step12_note7","Note 7 Pitch","STEP 12", 768, 0, 127);
}
{ auto& p = add("step12_velocity7","Note 7 Velocity","STEP 12", 776, 0, 127);
}
{ auto& p = add("step12_gate7","Note 7 Gate / Tie","STEP 12", 784, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step12_trigger7","Note 7 Trigger","STEP 12", 784, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step12_note8","Note 8 Pitch","STEP 12", 769, 0, 127);
}
{ auto& p = add("step12_velocity8","Note 8 Velocity","STEP 12", 777, 0, 127);
}
{ auto& p = add("step12_gate8","Note 8 Gate / Tie","STEP 12", 785, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step12_trigger8","Note 8 Trigger","STEP 12", 785, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step12_motion1Point1","Motion 1 Point 1","STEP 12", 786, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion1Point2","Motion 1 Point 2","STEP 12", 786, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion1Point3","Motion 1 Point 3","STEP 12", 786, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion1Point4","Motion 1 Point 4","STEP 12", 786, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion1Point5","Motion 1 Point 5","STEP 12", 786, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion2Point1","Motion 2 Point 1","STEP 12", 793, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion2Point2","Motion 2 Point 2","STEP 12", 793, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion2Point3","Motion 2 Point 3","STEP 12", 793, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion2Point4","Motion 2 Point 4","STEP 12", 793, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion2Point5","Motion 2 Point 5","STEP 12", 793, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion3Point1","Motion 3 Point 1","STEP 12", 800, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion3Point2","Motion 3 Point 2","STEP 12", 800, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion3Point3","Motion 3 Point 3","STEP 12", 800, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion3Point4","Motion 3 Point 4","STEP 12", 800, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion3Point5","Motion 3 Point 5","STEP 12", 800, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion4Point1","Motion 4 Point 1","STEP 12", 807, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion4Point2","Motion 4 Point 2","STEP 12", 807, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion4Point3","Motion 4 Point 3","STEP 12", 807, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion4Point4","Motion 4 Point 4","STEP 12", 807, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step12_motion4Point5","Motion 4 Point 5","STEP 12", 807, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_active","Active","STEP 13", 163, 0, 1);
 p.shift = 4;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step13_on","Notes On","STEP 13", 171, 0, 1);
 p.shift = 4;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step13_motion","Motion On","STEP 13", 173, 0, 1);
 p.shift = 4;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step13_motion1On","Motion 1 On","STEP 13", 183, 0, 1);
 p.shift = 4;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step13_motion2On","Motion 2 On","STEP 13", 185, 0, 1);
 p.shift = 4;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step13_motion3On","Motion 3 On","STEP 13", 187, 0, 1);
 p.shift = 4;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step13_motion4On","Motion 4 On","STEP 13", 189, 0, 1);
 p.shift = 4;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step13_note1","Note 1 Pitch","STEP 13", 814, 0, 127);
}
{ auto& p = add("step13_velocity1","Note 1 Velocity","STEP 13", 822, 0, 127);
}
{ auto& p = add("step13_gate1","Note 1 Gate / Tie","STEP 13", 830, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step13_trigger1","Note 1 Trigger","STEP 13", 830, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step13_note2","Note 2 Pitch","STEP 13", 815, 0, 127);
}
{ auto& p = add("step13_velocity2","Note 2 Velocity","STEP 13", 823, 0, 127);
}
{ auto& p = add("step13_gate2","Note 2 Gate / Tie","STEP 13", 831, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step13_trigger2","Note 2 Trigger","STEP 13", 831, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step13_note3","Note 3 Pitch","STEP 13", 816, 0, 127);
}
{ auto& p = add("step13_velocity3","Note 3 Velocity","STEP 13", 824, 0, 127);
}
{ auto& p = add("step13_gate3","Note 3 Gate / Tie","STEP 13", 832, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step13_trigger3","Note 3 Trigger","STEP 13", 832, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step13_note4","Note 4 Pitch","STEP 13", 817, 0, 127);
}
{ auto& p = add("step13_velocity4","Note 4 Velocity","STEP 13", 825, 0, 127);
}
{ auto& p = add("step13_gate4","Note 4 Gate / Tie","STEP 13", 833, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step13_trigger4","Note 4 Trigger","STEP 13", 833, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step13_note5","Note 5 Pitch","STEP 13", 818, 0, 127);
}
{ auto& p = add("step13_velocity5","Note 5 Velocity","STEP 13", 826, 0, 127);
}
{ auto& p = add("step13_gate5","Note 5 Gate / Tie","STEP 13", 834, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step13_trigger5","Note 5 Trigger","STEP 13", 834, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step13_note6","Note 6 Pitch","STEP 13", 819, 0, 127);
}
{ auto& p = add("step13_velocity6","Note 6 Velocity","STEP 13", 827, 0, 127);
}
{ auto& p = add("step13_gate6","Note 6 Gate / Tie","STEP 13", 835, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step13_trigger6","Note 6 Trigger","STEP 13", 835, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step13_note7","Note 7 Pitch","STEP 13", 820, 0, 127);
}
{ auto& p = add("step13_velocity7","Note 7 Velocity","STEP 13", 828, 0, 127);
}
{ auto& p = add("step13_gate7","Note 7 Gate / Tie","STEP 13", 836, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step13_trigger7","Note 7 Trigger","STEP 13", 836, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step13_note8","Note 8 Pitch","STEP 13", 821, 0, 127);
}
{ auto& p = add("step13_velocity8","Note 8 Velocity","STEP 13", 829, 0, 127);
}
{ auto& p = add("step13_gate8","Note 8 Gate / Tie","STEP 13", 837, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step13_trigger8","Note 8 Trigger","STEP 13", 837, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step13_motion1Point1","Motion 1 Point 1","STEP 13", 838, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion1Point2","Motion 1 Point 2","STEP 13", 838, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion1Point3","Motion 1 Point 3","STEP 13", 838, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion1Point4","Motion 1 Point 4","STEP 13", 838, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion1Point5","Motion 1 Point 5","STEP 13", 838, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion2Point1","Motion 2 Point 1","STEP 13", 845, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion2Point2","Motion 2 Point 2","STEP 13", 845, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion2Point3","Motion 2 Point 3","STEP 13", 845, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion2Point4","Motion 2 Point 4","STEP 13", 845, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion2Point5","Motion 2 Point 5","STEP 13", 845, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion3Point1","Motion 3 Point 1","STEP 13", 852, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion3Point2","Motion 3 Point 2","STEP 13", 852, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion3Point3","Motion 3 Point 3","STEP 13", 852, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion3Point4","Motion 3 Point 4","STEP 13", 852, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion3Point5","Motion 3 Point 5","STEP 13", 852, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion4Point1","Motion 4 Point 1","STEP 13", 859, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion4Point2","Motion 4 Point 2","STEP 13", 859, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion4Point3","Motion 4 Point 3","STEP 13", 859, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion4Point4","Motion 4 Point 4","STEP 13", 859, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step13_motion4Point5","Motion 4 Point 5","STEP 13", 859, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_active","Active","STEP 14", 163, 0, 1);
 p.shift = 5;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step14_on","Notes On","STEP 14", 171, 0, 1);
 p.shift = 5;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step14_motion","Motion On","STEP 14", 173, 0, 1);
 p.shift = 5;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step14_motion1On","Motion 1 On","STEP 14", 183, 0, 1);
 p.shift = 5;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step14_motion2On","Motion 2 On","STEP 14", 185, 0, 1);
 p.shift = 5;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step14_motion3On","Motion 3 On","STEP 14", 187, 0, 1);
 p.shift = 5;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step14_motion4On","Motion 4 On","STEP 14", 189, 0, 1);
 p.shift = 5;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step14_note1","Note 1 Pitch","STEP 14", 866, 0, 127);
}
{ auto& p = add("step14_velocity1","Note 1 Velocity","STEP 14", 874, 0, 127);
}
{ auto& p = add("step14_gate1","Note 1 Gate / Tie","STEP 14", 882, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step14_trigger1","Note 1 Trigger","STEP 14", 882, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step14_note2","Note 2 Pitch","STEP 14", 867, 0, 127);
}
{ auto& p = add("step14_velocity2","Note 2 Velocity","STEP 14", 875, 0, 127);
}
{ auto& p = add("step14_gate2","Note 2 Gate / Tie","STEP 14", 883, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step14_trigger2","Note 2 Trigger","STEP 14", 883, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step14_note3","Note 3 Pitch","STEP 14", 868, 0, 127);
}
{ auto& p = add("step14_velocity3","Note 3 Velocity","STEP 14", 876, 0, 127);
}
{ auto& p = add("step14_gate3","Note 3 Gate / Tie","STEP 14", 884, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step14_trigger3","Note 3 Trigger","STEP 14", 884, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step14_note4","Note 4 Pitch","STEP 14", 869, 0, 127);
}
{ auto& p = add("step14_velocity4","Note 4 Velocity","STEP 14", 877, 0, 127);
}
{ auto& p = add("step14_gate4","Note 4 Gate / Tie","STEP 14", 885, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step14_trigger4","Note 4 Trigger","STEP 14", 885, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step14_note5","Note 5 Pitch","STEP 14", 870, 0, 127);
}
{ auto& p = add("step14_velocity5","Note 5 Velocity","STEP 14", 878, 0, 127);
}
{ auto& p = add("step14_gate5","Note 5 Gate / Tie","STEP 14", 886, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step14_trigger5","Note 5 Trigger","STEP 14", 886, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step14_note6","Note 6 Pitch","STEP 14", 871, 0, 127);
}
{ auto& p = add("step14_velocity6","Note 6 Velocity","STEP 14", 879, 0, 127);
}
{ auto& p = add("step14_gate6","Note 6 Gate / Tie","STEP 14", 887, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step14_trigger6","Note 6 Trigger","STEP 14", 887, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step14_note7","Note 7 Pitch","STEP 14", 872, 0, 127);
}
{ auto& p = add("step14_velocity7","Note 7 Velocity","STEP 14", 880, 0, 127);
}
{ auto& p = add("step14_gate7","Note 7 Gate / Tie","STEP 14", 888, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step14_trigger7","Note 7 Trigger","STEP 14", 888, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step14_note8","Note 8 Pitch","STEP 14", 873, 0, 127);
}
{ auto& p = add("step14_velocity8","Note 8 Velocity","STEP 14", 881, 0, 127);
}
{ auto& p = add("step14_gate8","Note 8 Gate / Tie","STEP 14", 889, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step14_trigger8","Note 8 Trigger","STEP 14", 889, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step14_motion1Point1","Motion 1 Point 1","STEP 14", 890, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion1Point2","Motion 1 Point 2","STEP 14", 890, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion1Point3","Motion 1 Point 3","STEP 14", 890, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion1Point4","Motion 1 Point 4","STEP 14", 890, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion1Point5","Motion 1 Point 5","STEP 14", 890, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion2Point1","Motion 2 Point 1","STEP 14", 897, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion2Point2","Motion 2 Point 2","STEP 14", 897, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion2Point3","Motion 2 Point 3","STEP 14", 897, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion2Point4","Motion 2 Point 4","STEP 14", 897, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion2Point5","Motion 2 Point 5","STEP 14", 897, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion3Point1","Motion 3 Point 1","STEP 14", 904, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion3Point2","Motion 3 Point 2","STEP 14", 904, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion3Point3","Motion 3 Point 3","STEP 14", 904, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion3Point4","Motion 3 Point 4","STEP 14", 904, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion3Point5","Motion 3 Point 5","STEP 14", 904, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion4Point1","Motion 4 Point 1","STEP 14", 911, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion4Point2","Motion 4 Point 2","STEP 14", 911, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion4Point3","Motion 4 Point 3","STEP 14", 911, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion4Point4","Motion 4 Point 4","STEP 14", 911, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step14_motion4Point5","Motion 4 Point 5","STEP 14", 911, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_active","Active","STEP 15", 163, 0, 1);
 p.shift = 6;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step15_on","Notes On","STEP 15", 171, 0, 1);
 p.shift = 6;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step15_motion","Motion On","STEP 15", 173, 0, 1);
 p.shift = 6;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step15_motion1On","Motion 1 On","STEP 15", 183, 0, 1);
 p.shift = 6;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step15_motion2On","Motion 2 On","STEP 15", 185, 0, 1);
 p.shift = 6;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step15_motion3On","Motion 3 On","STEP 15", 187, 0, 1);
 p.shift = 6;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step15_motion4On","Motion 4 On","STEP 15", 189, 0, 1);
 p.shift = 6;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step15_note1","Note 1 Pitch","STEP 15", 918, 0, 127);
}
{ auto& p = add("step15_velocity1","Note 1 Velocity","STEP 15", 926, 0, 127);
}
{ auto& p = add("step15_gate1","Note 1 Gate / Tie","STEP 15", 934, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step15_trigger1","Note 1 Trigger","STEP 15", 934, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step15_note2","Note 2 Pitch","STEP 15", 919, 0, 127);
}
{ auto& p = add("step15_velocity2","Note 2 Velocity","STEP 15", 927, 0, 127);
}
{ auto& p = add("step15_gate2","Note 2 Gate / Tie","STEP 15", 935, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step15_trigger2","Note 2 Trigger","STEP 15", 935, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step15_note3","Note 3 Pitch","STEP 15", 920, 0, 127);
}
{ auto& p = add("step15_velocity3","Note 3 Velocity","STEP 15", 928, 0, 127);
}
{ auto& p = add("step15_gate3","Note 3 Gate / Tie","STEP 15", 936, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step15_trigger3","Note 3 Trigger","STEP 15", 936, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step15_note4","Note 4 Pitch","STEP 15", 921, 0, 127);
}
{ auto& p = add("step15_velocity4","Note 4 Velocity","STEP 15", 929, 0, 127);
}
{ auto& p = add("step15_gate4","Note 4 Gate / Tie","STEP 15", 937, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step15_trigger4","Note 4 Trigger","STEP 15", 937, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step15_note5","Note 5 Pitch","STEP 15", 922, 0, 127);
}
{ auto& p = add("step15_velocity5","Note 5 Velocity","STEP 15", 930, 0, 127);
}
{ auto& p = add("step15_gate5","Note 5 Gate / Tie","STEP 15", 938, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step15_trigger5","Note 5 Trigger","STEP 15", 938, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step15_note6","Note 6 Pitch","STEP 15", 923, 0, 127);
}
{ auto& p = add("step15_velocity6","Note 6 Velocity","STEP 15", 931, 0, 127);
}
{ auto& p = add("step15_gate6","Note 6 Gate / Tie","STEP 15", 939, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step15_trigger6","Note 6 Trigger","STEP 15", 939, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step15_note7","Note 7 Pitch","STEP 15", 924, 0, 127);
}
{ auto& p = add("step15_velocity7","Note 7 Velocity","STEP 15", 932, 0, 127);
}
{ auto& p = add("step15_gate7","Note 7 Gate / Tie","STEP 15", 940, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step15_trigger7","Note 7 Trigger","STEP 15", 940, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step15_note8","Note 8 Pitch","STEP 15", 925, 0, 127);
}
{ auto& p = add("step15_velocity8","Note 8 Velocity","STEP 15", 933, 0, 127);
}
{ auto& p = add("step15_gate8","Note 8 Gate / Tie","STEP 15", 941, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step15_trigger8","Note 8 Trigger","STEP 15", 941, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step15_motion1Point1","Motion 1 Point 1","STEP 15", 942, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion1Point2","Motion 1 Point 2","STEP 15", 942, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion1Point3","Motion 1 Point 3","STEP 15", 942, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion1Point4","Motion 1 Point 4","STEP 15", 942, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion1Point5","Motion 1 Point 5","STEP 15", 942, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion2Point1","Motion 2 Point 1","STEP 15", 949, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion2Point2","Motion 2 Point 2","STEP 15", 949, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion2Point3","Motion 2 Point 3","STEP 15", 949, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion2Point4","Motion 2 Point 4","STEP 15", 949, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion2Point5","Motion 2 Point 5","STEP 15", 949, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion3Point1","Motion 3 Point 1","STEP 15", 956, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion3Point2","Motion 3 Point 2","STEP 15", 956, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion3Point3","Motion 3 Point 3","STEP 15", 956, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion3Point4","Motion 3 Point 4","STEP 15", 956, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion3Point5","Motion 3 Point 5","STEP 15", 956, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion4Point1","Motion 4 Point 1","STEP 15", 963, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion4Point2","Motion 4 Point 2","STEP 15", 963, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion4Point3","Motion 4 Point 3","STEP 15", 963, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion4Point4","Motion 4 Point 4","STEP 15", 963, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step15_motion4Point5","Motion 4 Point 5","STEP 15", 963, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_active","Active","STEP 16", 163, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step16_on","Notes On","STEP 16", 171, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step16_motion","Motion On","STEP 16", 173, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step16_motion1On","Motion 1 On","STEP 16", 183, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step16_motion2On","Motion 2 On","STEP 16", 185, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step16_motion3On","Motion 3 On","STEP 16", 187, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step16_motion4On","Motion 4 On","STEP 16", 189, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step16_note1","Note 1 Pitch","STEP 16", 970, 0, 127);
}
{ auto& p = add("step16_velocity1","Note 1 Velocity","STEP 16", 978, 0, 127);
}
{ auto& p = add("step16_gate1","Note 1 Gate / Tie","STEP 16", 986, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step16_trigger1","Note 1 Trigger","STEP 16", 986, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step16_note2","Note 2 Pitch","STEP 16", 971, 0, 127);
}
{ auto& p = add("step16_velocity2","Note 2 Velocity","STEP 16", 979, 0, 127);
}
{ auto& p = add("step16_gate2","Note 2 Gate / Tie","STEP 16", 987, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step16_trigger2","Note 2 Trigger","STEP 16", 987, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step16_note3","Note 3 Pitch","STEP 16", 972, 0, 127);
}
{ auto& p = add("step16_velocity3","Note 3 Velocity","STEP 16", 980, 0, 127);
}
{ auto& p = add("step16_gate3","Note 3 Gate / Tie","STEP 16", 988, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step16_trigger3","Note 3 Trigger","STEP 16", 988, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step16_note4","Note 4 Pitch","STEP 16", 973, 0, 127);
}
{ auto& p = add("step16_velocity4","Note 4 Velocity","STEP 16", 981, 0, 127);
}
{ auto& p = add("step16_gate4","Note 4 Gate / Tie","STEP 16", 989, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step16_trigger4","Note 4 Trigger","STEP 16", 989, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step16_note5","Note 5 Pitch","STEP 16", 974, 0, 127);
}
{ auto& p = add("step16_velocity5","Note 5 Velocity","STEP 16", 982, 0, 127);
}
{ auto& p = add("step16_gate5","Note 5 Gate / Tie","STEP 16", 990, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step16_trigger5","Note 5 Trigger","STEP 16", 990, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step16_note6","Note 6 Pitch","STEP 16", 975, 0, 127);
}
{ auto& p = add("step16_velocity6","Note 6 Velocity","STEP 16", 983, 0, 127);
}
{ auto& p = add("step16_gate6","Note 6 Gate / Tie","STEP 16", 991, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step16_trigger6","Note 6 Trigger","STEP 16", 991, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step16_note7","Note 7 Pitch","STEP 16", 976, 0, 127);
}
{ auto& p = add("step16_velocity7","Note 7 Velocity","STEP 16", 984, 0, 127);
}
{ auto& p = add("step16_gate7","Note 7 Gate / Tie","STEP 16", 992, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step16_trigger7","Note 7 Trigger","STEP 16", 992, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step16_note8","Note 8 Pitch","STEP 16", 977, 0, 127);
}
{ auto& p = add("step16_velocity8","Note 8 Velocity","STEP 16", 985, 0, 127);
}
{ auto& p = add("step16_gate8","Note 8 Gate / Tie","STEP 16", 993, 0, 127);
 p.mask = 127;
 p.storage = Storage::Bits;
}
{ auto& p = add("step16_trigger8","Note 8 Trigger","STEP 16", 993, 0, 1);
 p.shift = 7;
 p.mask = 1;
 p.storage = Storage::Bits;
 p.choices = {"Off","On"};
}
{ auto& p = add("step16_motion1Point1","Motion 1 Point 1","STEP 16", 994, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion1Point2","Motion 1 Point 2","STEP 16", 994, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion1Point3","Motion 1 Point 3","STEP 16", 994, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion1Point4","Motion 1 Point 4","STEP 16", 994, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion1Point5","Motion 1 Point 5","STEP 16", 994, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion2Point1","Motion 2 Point 1","STEP 16", 1001, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion2Point2","Motion 2 Point 2","STEP 16", 1001, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion2Point3","Motion 2 Point 3","STEP 16", 1001, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion2Point4","Motion 2 Point 4","STEP 16", 1001, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion2Point5","Motion 2 Point 5","STEP 16", 1001, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion3Point1","Motion 3 Point 1","STEP 16", 1008, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion3Point2","Motion 3 Point 2","STEP 16", 1008, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion3Point3","Motion 3 Point 3","STEP 16", 1008, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion3Point4","Motion 3 Point 4","STEP 16", 1008, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion3Point5","Motion 3 Point 5","STEP 16", 1008, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion4Point1","Motion 4 Point 1","STEP 16", 1015, 0, 1023);
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion4Point2","Motion 4 Point 2","STEP 16", 1015, 0, 1023);
 p.shift = 1;
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion4Point3","Motion 4 Point 3","STEP 16", 1015, 0, 1023);
 p.shift = 2;
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion4Point4","Motion 4 Point 4","STEP 16", 1015, 0, 1023);
 p.shift = 3;
 p.storage = Storage::Motion;
}
{ auto& p = add("step16_motion4Point5","Motion 4 Point 5","STEP 16", 1015, 0, 1023);
 p.shift = 4;
 p.storage = Storage::Motion;
}
