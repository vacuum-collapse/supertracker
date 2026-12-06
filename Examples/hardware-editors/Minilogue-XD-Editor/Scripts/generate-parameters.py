from pathlib import Path
import json
project=Path(__file__).resolve().parent.parent
params=[]
def p(id,name,sec,off,hi=1023,lo=0,cc=-1,nrpn=-1,storage=None,choices=None,ccv=None,sel=None,shift=0,mask=255,disp=0,scale=1,bits=7):
 params.append(dict(id=id,name=name,section=sec,offset=off,minimum=lo,maximum=hi,cc=cc,nrpn=nrpn,nrpnBits=bits,storage=storage or ('Word' if hi==1023 else 'Byte'),choices=choices or [],ccValues=ccv or [],selector=sel[0] if sel else -1,selected=sel[1] if sel else -1,shift=shift,mask=mask,displayOffset=disp,displayScale=scale))
wave=['Square','Triangle','Saw'];octaves=["16′","8′","4′","2′"];offon=['Off','On'];three=[0,64,127];four=[0,42,84,127]
p('cutoff','Cutoff','FILTER',60,cc=43)
p('resonance','Resonance','FILTER',62,cc=44)
for n,off,cc in [(1,22,34),(2,28,35)]:
 sec=f'VCO {n}'
 p(f'vco{n}pitch','Pitch',sec,off+2,cc=cc)
 p(f'vco{n}shape','Shape',sec,off+4,cc=cc+2)
 p(f'vco{n}wave','Wave',sec,off,2,cc=cc+16,choices=wave,ccv=three)
 p(f'vco{n}octave','Octave',sec,off+1,3,cc=cc+14,choices=octaves,ccv=four)
p('crossmod','Cross Mod Depth','VCO 2',36,cc=41)
p('sync','Sync','VCO 2',34,1,cc=80,choices=['On','Off'],ccv=[0,127])
p('ring','Ring','VCO 2',35,1,cc=81,choices=['On','Off'],ccv=[0,127])
p('multiType','Type','MULTI ENGINE',38,2,cc=53,choices=['Noise','VPM','User'],ccv=three)
multichoices=[['High','Low','Peak','Decim'],['Sin 1','Sin 2','Sin 3','Sin 4','Saw 1','Saw 2','Square 1','Square 2','Fat 1','Fat 2','Air 1','Air 2','Decay 1','Decay 2','Creep','Throat'],[f'User {i}' for i in range(1,17)]]
for k,typ in enumerate(['noise','vpm','user']):
 p(typ+'Select','Select '+typ.upper(),'MULTI ENGINE',39+k,3 if k==0 else 15,nrpn=0x11+k,choices=multichoices[k],sel=(38,k))
 p(typ+'Shape','Shape '+typ.upper(),'MULTI ENGINE',42+k*2,nrpn=0x14+k,bits=10,sel=(38,k))
 p(typ+'ShiftShape','Shift Shape '+typ.upper(),'MULTI ENGINE',48+k*2,nrpn=0x17+k,bits=10,sel=(38,k))
for id,name,off,cc in [('vco1Level','VCO 1',54,39),('vco2Level','VCO 2',56,40),('multiLevel','Multi',58,33)]:p(id,name,'MIXER',off,cc=cc)
for id,name,off,cc in [('drive','Drive',64,84),('keytrack','Keytrack',65,83)]:p(id,name,'FILTER',off,2,cc=cc,choices=['0%','50%','100%'],ccv=three)
for n,k in enumerate(['attack','decay','sustain','release']):p('amp'+k.title(),k.title(),'AMP EG',66+n*2,cc=16+n)
for id,name,off,cc in [('egAttack','Attack',74,20),('egDecay','Decay',76,21),('egIntensity','Intensity',78,22)]:p(id,name,'EG',off,cc=cc)
p('egTarget','Target','EG',80,2,cc=23,choices=['Cutoff','Pitch 2','Pitch'],ccv=three)
p('lfoWave','Wave','LFO',81,2,cc=57,choices=wave,ccv=three)
p('lfoMode','Mode','LFO',82,2,cc=58,choices=['1-Shot','Normal','BPM'],ccv=three)
p('lfoRate','Rate','LFO',83,cc=24)
p('lfoIntensity','Intensity','LFO',85,cc=26)
p('lfoTarget','Target','LFO',87,2,cc=56,choices=['Cutoff','Shape','Pitch'],ccv=three)
p('voiceMode','Voice Mode','VOICE',21,4,lo=1,nrpn=0x10,choices=['Arp','Chord','Unison','Poly'])
p('voiceDepth','Voice Mode Depth','VOICE',19,cc=27)
p('octave','Octave','VOICE',16,4,choices=['−2','−1','0','+1','+2'])
p('portamento','Portamento','VOICE',17,127,cc=5)
p('keyTrig','Key Trig','VOICE',18,1,choices=offon)
p('modOn','Modulation','EFFECTS',88,1,cc=92,choices=offon,ccv=[0,127])
p('modType','Mod Type','EFFECTS',89,5,lo=1,cc=88,choices=['Chorus','Ensemble','Phaser','Flanger','User'],ccv=[0,38,64,84,127])
fx=[['Stereo','Light','Deep','Triphase','Harmonic','Mono','Feedback','Vibrato'],['Stereo','Light','Mono'],['Stereo','Fast','Orange','Small','Small Reso','Black','Formant','Twinkle'],['Stereo','Light','Mono','High Sweep','Mid Sweep','Pan Sweep','Mono Sweep','Triphase'],[f'User {i}' for i in range(1,17)]]
for k,typ in enumerate(['chorus','ensemble','phaser','flanger','userFx']):p(typ,'Subtype '+['Chorus','Ensemble','Phaser','Flanger','User'][k],'EFFECTS',90+k,len(fx[k])-1,cc=96,sel=(89,k+1),choices=fx[k],ccv=[0,64,127] if k==1 else ([i*16 for i in range(7)]+[127] if k<4 else [i*8 for i in range(15)]+[127]))
p('modTime','Mod Time','EFFECTS',95,cc=28);p('modDepth','Mod Depth','EFFECTS',97,cc=29)
p('delayOn','Delay','EFFECTS',99,1,cc=93,choices=offon,ccv=[0,127])
p('delayType','Delay Type','EFFECTS',100,19,cc=89,choices=['Stereo','Mono','Ping Pong','Highpass','Tape','One Tap','Stereo BPM','Mono BPM','Ping BPM','Highpass BPM','Tape BPM','Doubling']+[f'User {i}' for i in range(1,9)],ccv=[0,7,13,20,26,32,39,45,52,58,64,71,77,84,90,96,103,109,116,127])
p('delayTime','Delay Time','EFFECTS',101,cc=105);p('delayDepth','Delay Depth','EFFECTS',103,cc=106);p('delayMix','Delay Dry / Wet','EFFECTS',151,cc=107)
p('reverbOn','Reverb','EFFECTS',105,1,cc=94,choices=offon,ccv=[0,127])
p('reverbType','Reverb Type','EFFECTS',106,17,cc=90,choices=['Hall','Smooth','Arena','Plate','Room','Early Ref','Space','Riser','Submarine','Horror']+[f'User {i}' for i in range(1,9)],ccv=[0,8,15,22,29,36,43,50,57,64,72,79,86,93,100,107,117,127])
p('reverbTime','Reverb Time','EFFECTS',107,cc=108);p('reverbDepth','Reverb Depth','EFFECTS',109,cc=109);p('reverbMix','Reverb Dry / Wet','EFFECTS',153,cc=110)
assign=['Gate Time','Portamento','Voice Depth','VCO 1 Pitch','VCO 1 Shape','VCO 2 Pitch','VCO 2 Shape','Cross Mod','Multi Shape','VCO 1 Level','VCO 2 Level','Multi Level','Cutoff','Resonance','Amp Attack','Amp Decay','Amp Sustain','Amp Release','EG Attack','EG Decay','EG Intensity','LFO Rate','LFO Intensity','Mod Speed','Mod Depth','Reverb Time','Reverb Depth','Delay Time','Delay Depth']
for id,name,off,hi,nr in [('bendUp','Bend +',111,12,0x20),('bendDown','Bend −',112,12,0x21),('joyUpAssign','Joystick + Assignment',113,28,0x22),('joyUpRange','Joystick + Range',114,200,0x23),('joyDownAssign','Joystick − Assignment',115,28,0x24),('joyDownRange','Joystick − Range',116,200,0x25),('cvMode','CV Input Mode',117,2,0x28),('cv1Assign','CV 1 Assignment',118,28,0x29),('cv1Range','CV 1 Range',119,200,0x2a),('cv2Assign','CV 2 Assignment',120,28,0x2b),('cv2Range','CV 2 Range',121,200,0x2c)]:
 p(id,name,'PERFORMANCE',off,hi,nrpn=nr,choices=assign if hi==28 else (['Modulation','CV/Gate +','CV/Gate −'] if id=='cvMode' else None),bits=8 if hi==200 else 7,disp=-100 if hi==200 else 0)
mt=['Equal Temperament','Pure Major','Pure Minor','Pythagorean','Werckmeister','Kirnberger','Slendro','Pelog','Ionian','Dorian','Aeolian','Major Pentatonic','Minor Pentatonic','Reverse']+[f'AFX {i:03}' for i in range(1,7)]+[f'DC {i:03}' for i in range(1,4)]+[f'Reserved {i}' for i in range(23,128)]+[f'User Scale {i}' for i in range(1,7)]+[f'User Octave {i}' for i in range(1,7)]
p('microTuning','Micro Tuning','PROGRAM',122,139,nrpn=0x30,choices=mt)
p('scaleKey','Scale Key','PROGRAM',123,24,nrpn=0x31,disp=-12)
p('programTune','Program Tuning (cents)','PROGRAM',124,100,nrpn=0x32,disp=-50)
for id,name,off,hi,nr,choices in [('lfoKeySync','LFO Key Sync',125,1,0x34,offon),('lfoVoiceSync','LFO Voice Sync',126,1,0x35,offon),('lfoOsc','LFO Oscillators',127,3,0x36,['All','VCO 1 + 2','VCO 2','Multi']),('filterVelocity','Filter Velocity',128,127,0x38,None),('ampVelocity','Amp Velocity',129,127,0x39,None),('multiOctave','Multi Octave',130,3,0x3a,octaves),('multiRouting','Multi Routing',131,1,0x3b,['Pre Filter','Post Filter']),('egLegato','EG Legato',132,1,0x3c,offon),('portamentoMode','Portamento Mode',133,1,0x3d,['Auto','On']),('portamentoBpm','Portamento BPM Sync',134,1,0x3e,offon)]:p(id,name,'PROGRAM',off,hi,nrpn=nr,choices=choices)
p('programLevel','Program Level (dB)','PROGRAM',135,132,lo=12,nrpn=0x3f,disp=-20.4,scale=.2)
for k,name in enumerate(['Feedback','Noise Depth','Shape Mod Intensity','Mod Attack','Mod Decay','Mod Keytrack']):p(f'vpmParam{k+1}',name,'VPM / USER',136+k,200,nrpn=0x40+k,bits=8,disp=-100)
for k in range(6):
 p(f'userParam{k+1}',f'User Parameter {k+1}','VPM / USER',142+k,200,nrpn=0x48+k,bits=8)
 p(f'userParamType{k+1}',f'User Parameter {k+1} Type','VPM / USER',149 if k<4 else 148,3,storage='Bits',shift=(k%4)*2,mask=3,choices=['Percent','Bipolar','Select','Reserved / Unused'])
p('transpose','Transpose','PROGRAM',150,25,lo=1,nrpn=0x50,disp=-13)
p('aftertouch','Aftertouch Assignment','PERFORMANCE',155,28,choices=assign)
p('tempo','Tempo','SEQUENCER',164,3000,lo=100,storage='Word',scale=.1)
p('seqLength','Step Length','SEQUENCER',166,16,lo=1)
p('seqResolution','Resolution','SEQUENCER',167,4,choices=['1/16','1/8','1/4','1/2','1/1'])
p('seqSwing','Swing','SEQUENCER',168,75,lo=-75,storage='Signed')
p('seqGate','Default Gate','SEQUENCER',169,72,scale=100/72)
p('arpGate','Arp Gate','SEQUENCER',1022,72,scale=100/72)
p('arpRate','Arp Rate','SEQUENCER',1023,10,choices=['1/64','1/48','1/32','1/24','1/16','Dotted 1/16','1/12','1/8','Dotted 1/8','1/6','1/4'])
# Sparse motion assignment names; preserve unrecognized IDs, but label them explicitly.
motions={0:'None',15:'Portamento',16:'Voice Depth',17:'Voice Mode',18:'VCO 1 Wave',19:'VCO 1 Octave',20:'VCO 1 Pitch',21:'VCO 1 Shape',22:'VCO 2 Wave',23:'VCO 2 Octave',24:'VCO 2 Pitch',25:'VCO 2 Shape',26:'Sync',27:'Ring',28:'Cross Mod',29:'Multi Type',30:'Noise Select',31:'VPM Select',33:'Noise Shape',34:'VPM Shape',35:'User Shape',36:'Noise Shift Shape',37:'VPM Shift Shape',38:'User Shift Shape',39:'VCO 1 Level',40:'VCO 2 Level',41:'Multi Level',42:'Cutoff',43:'Resonance',45:'Keytrack',46:'Amp Attack',47:'Amp Decay',48:'Amp Sustain',49:'Amp Release',50:'EG Attack',51:'EG Decay',52:'EG Intensity',53:'EG Target',54:'LFO Wave',55:'LFO Mode',56:'LFO Rate',57:'LFO Intensity',58:'LFO Target',59:'Mod On',66:'Mod Time',67:'Mod Depth',68:'Delay On',70:'Delay Time',71:'Delay Depth',72:'Reverb On',74:'Reverb Time',75:'Reverb Depth',126:'Pitch Bend',129:'Gate Time'}
for slot in range(4):
 p(f'motion{slot+1}Param',f'Motion {slot+1} Assignment','MOTION',175+slot*2,129,choices=[motions.get(i,f'Reserved {i}') for i in range(130)])
 for k,name in enumerate(['On','Smooth']):p(f'motion{slot+1}{name}',f'Motion {slot+1} {name}','MOTION',174+slot*2,1,storage='Bits',shift=k,mask=1,choices=offon)
for s in range(16):
 sec=f'STEP {s+1}';id=f'step{s+1}_';base=190+52*s
 for pre,name,off in [('active','Active',162),('on','Notes On',170),('motion','Motion On',172)]:p(id+pre,name,sec,off+s//8,1,storage='Bits',shift=s%8,mask=1,choices=offon)
 for slot in range(4):p(id+f'motion{slot+1}On',f'Motion {slot+1} On',sec,182+slot*2+s//8,1,storage='Bits',shift=s%8,mask=1,choices=offon)
 for n in range(8):
  p(id+f'note{n+1}',f'Note {n+1} Pitch',sec,base+n,127)
  p(id+f'velocity{n+1}',f'Note {n+1} Velocity',sec,base+8+n,127)
  p(id+f'gate{n+1}',f'Note {n+1} Gate / Tie',sec,base+16+n,127,storage='Bits',shift=0,mask=127)
  p(id+f'trigger{n+1}',f'Note {n+1} Trigger',sec,base+16+n,1,storage='Bits',shift=7,mask=1,choices=offon)
 for slot in range(4):
  for point in range(5):p(id+f'motion{slot+1}Point{point+1}',f'Motion {slot+1} Point {point+1}',sec,base+24+7*slot,1023,storage='Motion',shift=point)
# User parameter types 5 / 6 use low pairs, not shifts for indices 4 / 5 (k%4 works).
f=project/'Source/Parameters.inc'
lines=['// Generated from Korg minilogue xd MIDI Implementation revision 1.01.']
for v in params:
 q=lambda x:json.dumps(x,ensure_ascii=False)
 lines.append('{ auto& p = add('+','.join(q(v[x]) for x in ['id','name','section'])+f', {v["offset"]}, {v["minimum"]}, {v["maximum"]});')
 for key in ['cc','nrpn','nrpnBits','shift','mask','selector','selected']:
  if v[key]!=dict(cc=-1,nrpn=-1,nrpnBits=7,shift=0,mask=255,selector=-1,selected=-1)[key]:lines.append(f' p.{key} = {v[key]};')
 if v['storage']!='Byte':lines.append(' p.storage = Storage::'+v['storage']+';')
 for key in ['choices','ccValues']:
  if v[key]:lines.append(' p.'+key+' = {'+','.join(q(x) for x in v[key])+'};')
 for key in ['displayOffset','displayScale']:
  if v[key] != (0 if key=='displayOffset' else 1):lines.append(' p.'+key+' = '+str(float(v[key]))+'f;')
 lines.append('}')
f.write_text('\n'.join(lines)+'\n')
(project/'parameter-map.json').write_text(json.dumps(params,indent=2,ensure_ascii=False)+'\n')
print(len(params),'parameters')
