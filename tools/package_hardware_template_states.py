#!/usr/bin/env python3
"""Package editor-exported JUCE component states for the hardware template; never loads plug-ins or sends MIDI.

  tools/package_hardware_template_states.py <components> <bundles> <output.json> --input-uid <audio interface UID>

<components> holds the editors' `ExportStates --fresh` output (minilogue-xd.component, circuit-mono-station.component,
summit.component, optionally summit-a.component and summit-b.component); <bundles> holds the installed .vst3 bundles.
The output is what `supertracker --install-hardware-template` reads (docs/HARDWARE_TEMPLATE.md).
"""
import argparse, base64, json, struct
from pathlib import Path
p=argparse.ArgumentParser()
p.add_argument('components',type=Path)
p.add_argument('bundles',type=Path)
p.add_argument('output',type=Path)
p.add_argument('--input-uid',required=True)
a=p.parse_args()
editors=[('xd','minilogue-xd','Minilogue XD Editor','ABCDEF019182FAEB537464744D786564'),('circuit','circuit-mono-station','Circuit Mono Station Editor','ABCDEF019182FAEB53746474436D7365'),('summit','summit','Summit Editor','ABCDEF019182FAEB5374647453756D65')]
# Optional per-part Summit editors (ExportStates --fresh writes them); the template then gives Summit Part A and Part B a track each.
summit_cid=editors[-1][3]
editors+=[(key,slug,'Summit Editor',summit_cid) for key,slug in (('summitA','summit-a'),('summitB','summit-b')) if (a.components/(slug+'.component')).exists()]
result={'inputDeviceUID':a.input_uid,'editorStates':{}}
for key,slug,name,cid in editors:
 data=(a.components/(slug+'.component')).read_bytes()
 bundle=(a.bundles/(name+'.vst3')).resolve()
 if not bundle.is_dir():p.error('Missing bundle: '+str(bundle))
 # The plug-in container's state framing (crates/plugin-host/crates/container/src/vst3/state.rs): magic, format
 # version 1, no controller state, the class id's 16 bytes, the two lengths, then the component state.
 blob=b'STV3'+struct.pack('<HH',1,0)+bytes.fromhex(cid)+struct.pack('<QQ',len(data),0)+data
 result['editorStates'][key]={'component':'vst3:'+cid,'bundlePath':str(bundle),'name':name,'format':'VST3','state':base64.b64encode(blob).decode('ascii')}
a.output.parent.mkdir(parents=True,exist_ok=True)
a.output.write_text(json.dumps(result,indent=2)+'\n')
print('Packaged',len(editors),'opaque editor states without hardware access:',a.output)
