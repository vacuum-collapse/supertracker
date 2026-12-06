#!/usr/bin/env python3
"""Turn the hardware template the Swift application saved into descriptors for --install-hardware-template.

  tools/convert_hardware_template.py <old Template.supertracker> <output descriptors.json>

The editors' saved patches are kept byte for byte: each plug-in state is unwrapped from the Swift host's
property list and framed again as the plug-in container frames a VST3 state
(crates/plugin-host/crates/container/src/vst3/state.rs). Never loads plug-ins or sends MIDI.
"""
import base64, json, plistlib, struct, sys
from pathlib import Path

KEYS = {'ABCDEF019182FAEB537464744D786564': ['xd'], 'ABCDEF019182FAEB53746474436D7365': ['circuit'],
        'ABCDEF019182FAEB5374647453756D65': ['summit', 'summitB']}

def convert(state, cid):
    old = plistlib.loads(base64.b64decode(state))
    if old.get('format') != 'SuperTracker.VST3' or old.get('classID', '').upper() != cid:
        sys.exit('Not a VST3 state of ' + cid)
    data = bytes(old['data'])
    # The Swift host's framing: magic, version (u32), the class id as 32 ASCII hex digits, two lengths, the states.
    if data[:4] != b'STV3' or struct.unpack('<I', data[4:8])[0] != 1 or data[8:40].decode('ascii').upper() != cid:
        sys.exit('Unreadable state framing for ' + cid)
    component_len, controller_len = struct.unpack('<QQ', data[40:56])
    if 56 + component_len + controller_len != len(data):
        sys.exit('State lengths do not add up for ' + cid)
    blob = b'STV3' + struct.pack('<HH', 1, 1 if controller_len else 0) + bytes.fromhex(cid) + data[40:]
    return base64.b64encode(blob).decode('ascii')

source, output = Path(sys.argv[1]), Path(sys.argv[2])
project = json.loads(source.read_text())
if project.get('version') != 1:
    sys.exit('This is not a template of the Swift application (project version 1).')
tracks = {('track:' + track['routingID']): track for track in project['tracks']}
result, used = {'editorStates': {}}, {}
for plugin in sorted(project['audioPlugins'], key=lambda plugin: plugin.get('track', 0)):
    cid = plugin['component'].split(':', 1)[1].upper()
    if cid not in KEYS:
        continue
    key = KEYS[cid][used.get(cid, 0)]
    used[cid] = used.get(cid, 0) + 1
    result['editorStates'][key] = {'component': 'vst3:' + cid, 'bundlePath': plugin['bundlePath'], 'name': plugin['name'],
                                   'format': 'VST3', 'state': convert(plugin['state'], cid)}
    result.setdefault('inputDeviceUID', tracks[plugin['owner']]['audioInput']['deviceUID'])
states = result['editorStates']
if 'summitB' in states:  # two Summit tracks: Part A and Part B
    states['summitA'] = states.pop('summit')
output.parent.mkdir(parents=True, exist_ok=True)
output.write_text(json.dumps(result, indent=2) + '\n')
print('Converted', len(states), 'editor states (' + ', '.join(sorted(states)) + ') without hardware access:', output)
