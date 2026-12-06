#include "PluginProcessor.h"
#include <iostream>
#include <stdexcept>
#include <thread>

struct HostMidiTestAccess {
 static void mirror(XDProcessor& p,const juce::String& endpoint){for(auto& info:juce::MidiOutput::getAvailableDevices())if(info.name==endpoint)p.electraOutput=juce::MidiOutput::openDevice(info.identifier);if(!p.electraOutput)throw std::runtime_error("Open isolated test mirror");}
};
namespace {
void require(bool condition,const char* description) {if(!condition)throw std::runtime_error(description);}
void pump(int ms) {juce::MessageManager::getInstance()->runDispatchLoopUntil(ms);}
class Capture final:private juce::MidiInputCallback {
public:
 Capture(){input=juce::MidiInput::createNewDevice("MXD Isolated Mirror",this);require((bool)input,"Mirror endpoint");input->start();}
 ~Capture(){input->stop();}
 std::vector<std::array<int,3>> snapshot(){const juce::ScopedLock guard(lock);return messages;}
private:
 void handleIncomingMidiMessage(juce::MidiInput*,const juce::MidiMessage& m)override{if(m.isController()){const juce::ScopedLock guard(lock);messages.push_back({m.getChannel(),m.getControllerNumber(),m.getControllerValue()});}}
 juce::CriticalSection lock;std::vector<std::array<int,3>> messages;std::unique_ptr<juce::MidiInput> input;
};
class Synth final : private juce::MidiInputCallback {
public:
 Synth(juce::String destination="MXD Test Destination",juce::String source="MXD Test Source") {
  input=juce::MidiInput::createNewDevice(destination,this);
  output=juce::MidiOutput::createNewDevice(source);
  require(input&&output,"Create simulated MIDI endpoints");input->start();
 }
 ~Synth(){input->stop();}
 xd::Patch snapshot(){const juce::ScopedLock guard(lock);return patch;}
 void turnCutoff(int value){
  {const juce::ScopedLock guard(lock);xd::find("cutoff")->write(patch,value);}
  output->sendMessageNow(juce::MidiMessage::controllerEvent(3,43,value>>3));
 }
 void turnSyncOn(){
  {const juce::ScopedLock guard(lock);xd::find("sync")->write(patch,0);}
  // Emulate the transmit/receive switch encoding mismatch in Korg's table.
  output->sendMessageNow(juce::MidiMessage::controllerEvent(3,80,127));
 }
 std::vector<std::array<int,2>> controlPackets(){const juce::ScopedLock guard(lock);return packets;}
 std::atomic<bool> holdReplies{false};
 void delayedDump(const xd::Patch& data){auto bytes=xd::dump(data,3);output->sendMessageNow(juce::MidiMessage::createSysExMessage(bytes.data(),(int)bytes.size()));}
 std::atomic<int> noteOns{0},noteOffs{0},wrongChannel{0};
 std::atomic<int> ccReceived{0},selected{0};
private:
 void handleIncomingMidiMessage(juce::MidiInput*,const juce::MidiMessage& message)override {
  const juce::ScopedLock guard(lock);
  if(message.isNoteOn()||message.isNoteOff()){if(message.getChannel()!=3)++wrongChannel;if(message.isNoteOn())++noteOns;else ++noteOffs;return;}
  if(message.isSysEx()){
   auto* data=message.getSysExData();auto size=message.getSysExDataSize();
   if(size==6&&data[5]==0x10){if(holdReplies)return;auto dump=xd::dump(patch,3);output->sendMessageNow(juce::MidiMessage::createSysExMessage(dump.data(),(int)dump.size()));}
   else if(auto received=xd::parseDump(data,(size_t)size,3)){patch=*received;uint8_t ack[]{0x42,0x32,0,1,0x51,0x23};output->sendMessageNow(juce::MidiMessage::createSysExMessage(ack,6));}
  }else if(message.isController()){
   ++ccReceived;int cc=message.getControllerNumber(),value=message.getControllerValue();packets.push_back({cc,value});
   if(cc==32)bank=value;
   else if(cc==63)lower=value;
   else if(auto* parameter=xd::fromCC(cc,patch)){
    parameter->write(patch,parameter->maximum==1023?(value<<3)|(lower&7):parameter->decodeCC(value));lower=0;
   }
  }else if(message.isProgramChange()){
   selected=bank*100+message.getProgramChangeNumber()+1;patch=xd::initialPatch();xd::setName(patch,"Program "+std::to_string(selected.load()));
  }
 }
 juce::CriticalSection lock;
  std::vector<std::array<int,2>> packets;
xd::Patch patch=xd::initialPatch();
 int lower=0,bank=0;
 std::unique_ptr<juce::MidiInput> input;
 std::unique_ptr<juce::MidiOutput> output;
};
}
int main(){juce::ScopedJuceInitialiser_GUI init;
 try {
  Synth synth;pump(600);XDProcessor editor;
  editor.setConnection("MXD Test Source","MXD Test Destination",3,false,true);pump(1100);
  if(!editor.hasPatch()){std::cerr<<editor.diagnosticJson()<<'\n';for(auto& port:juce::MidiInput::getAvailableDevices())std::cerr<<"IN "<<port.name<<'\n';for(auto& port:juce::MidiOutput::getAvailableDevices())std::cerr<<"OUT "<<port.name<<'\n';}
  require(editor.hasPatch(),"Receive simulated patch");

 // The VST3 wrapper calls setValueNotifyingHost for host parameter automation.
 // Exercise that exact path on a non-message thread, without the editor UI helper.
 auto* automatedCutoff=editor.state.getParameter("cutoff");require(automatedCutoff,"Automatable cutoff parameter");
 for(int value:{0,1023,1,1023-1}){
  std::thread hostAudio([&]{automatedCutoff->setValueNotifyingHost(automatedCutoff->convertTo0to1((float)value));});hostAudio.join();pump(90);
  require(editor.parameterValue("cutoff")==value,"Host automation updates saved patch immediately");
  require(xd::find("cutoff")->read(synth.snapshot())==value,"Host automation reaches synth through MIDI without UI");
 }
  int count=synth.ccReceived;synth.turnCutoff(577);pump(1200);
  require(editor.parameterValue("cutoff")==577,"Idle readback recovers exact hardware value after 7-bit CC");
  require(synth.ccReceived==count,"Hardware edits do not echo CC back to the synth");
  synth.turnSyncOn();pump(1200);require(editor.parameterValue("sync")==0,"Readback corrects switch transmit encoding");
  editor.loadProgram(204);pump(1200);require(editor.program()==204&&synth.selected==204,"Banked patch browsing");
  editor.editParameter("cutoff",713);pump(500);auto expected=editor.snapshot();juce::MemoryBlock state;editor.getStateInformation(state);
  editor.loadProgram(17);pump(1100);require(synth.selected==17,"Select a different hardware slot");
  editor.setStateInformation(state.getData(),(int)state.getSize());pump(2500);
  require(synth.selected==204,"Host recall restores saved program number");
  require(synth.snapshot()==expected&&editor.snapshot()==expected,"Host recall restores exact edited patch without an editor window");
  editor.editParameter("seqSwing",35);editor.receivePatch();pump(1100);
  require(editor.snapshot()==expected&&synth.snapshot()==expected,"Receive cancels a queued bulk edit");
 
 // External host notes take one direct route; the host track's own MIDI output is None.
 require(!editor.hostNotesEnabled(),"Host forwarding defaults off");
 editor.prepareToPlay(48000,256);juce::AudioBuffer<float> audio(2,256);juce::MidiBuffer hostMidi;
 auto hostPair=[&]{hostMidi.addEvent(juce::MidiMessage::noteOn(9,60,(juce::uint8)90),0);hostMidi.addEvent(juce::MidiMessage::noteOff(9,60),120);editor.processBlock(audio,hostMidi);require(hostMidi.isEmpty(),"Host MIDI is consumed");};
 hostPair();pump(100);require(synth.noteOns==0&&synth.noteOffs==0,"Disabled forwarding emits no notes");
 editor.setHostNotesEnabled(true);hostPair();pump(100);
 require(synth.noteOns==1&&synth.noteOffs==1&&synth.wrongChannel==0,"Exactly one host pair remapped to configured channel");
 juce::MemoryBlock notesState;editor.getStateInformation(notesState);editor.setHostNotesEnabled(false);pump(100);
 editor.setStateInformation(notesState.getData(),(int)notesState.getSize());require(editor.hostNotesEnabled(),"Host-note option persists in project state");pump(2700);
 editor.setHostNotesEnabled(false);hostPair();pump(100);require(synth.noteOns==1&&synth.noteOffs==1,"Disabling forwarding restores silent host path");

 Synth second("MXD Second Destination","MXD Second Source");pump(350);
 editor.setHostNotesEnabled(true);editor.setConnection("MXD Second Source","MXD Second Destination",3,false,true);pump(1300);
 hostPair();pump(100);require(second.noteOns==1&&second.noteOffs==1&&second.wrongChannel==0,"Enabled host notes survive changing MIDI ports");
 require(synth.noteOns==1&&synth.noteOffs==1,"Old MIDI output receives no stale notes after handoff");
 editor.reconnect();pump(1300);hostPair();pump(100);
 require(second.noteOns==2&&second.noteOffs==2,"Enabled host notes survive reconnect");
 editor.setHostNotesEnabled(false);pump(100);

 Capture mirror;pump(350);HostMidiTestAccess::mirror(editor,"MXD Isolated Mirror");
 const std::vector<std::array<int,2>> ccCurve={{63,7},{43,122},{44,53},{124,57},{64,127}};
 auto sendCurve=[&]{int pos=0;for(auto cc:ccCurve)hostMidi.addEvent(juce::MidiMessage::controllerEvent(9,cc[0],cc[1]),pos++*24);editor.processBlock(audio,hostMidi);};
 auto packetsBefore=second.controlPackets();sendCurve();pump(100);
 require(second.controlPackets()==packetsBefore,"Disabled host MIDI emits no CC automation");
 auto stalePatch=second.snapshot();second.holdReplies=true;editor.receivePatch();pump(100);
 editor.setHostNotesEnabled(true);sendCurve();pump(120);
 auto packetsAfter=second.controlPackets();require(packetsAfter.size()==packetsBefore.size()+ccCurve.size(),"Host CC is sent exactly once including unrelated and performance CC");
 require(std::equal(ccCurve.begin(),ccCurve.end(),packetsAfter.begin()+(ptrdiff_t)packetsBefore.size()),"Host CC MSB/LSB packet order is preserved");
 require(xd::find("cutoff")->read(second.snapshot())==983&&editor.parameterValue("cutoff")==983,"Host CC pair updates synth and editor exact cutoff");
 require(xd::find("resonance")->read(second.snapshot())==424&&editor.parameterValue("resonance")==424,"Single host CC updates resonance");
 auto mirrored=mirror.snapshot();require(!mirrored.empty(),"Host patch CC mirrors to Electra destination");bool sawResonance=false;int mirrorHigh=0,mirrorLow=0,mirroredCutoff=-1;
 for(auto cc:mirrored){require(cc[0]==1,"Host mirror uses Electra channel");require(cc[1]==63||cc[1]==43||cc[1]==44,"Unrelated/performance CC is not mirrored into patch controls");if(cc[1]==63)mirrorLow=cc[2];if(cc[1]==43){mirrorHigh=cc[2];mirroredCutoff=(mirrorHigh<<3)|(mirrorLow&7);}if(cc[1]==44&&cc[2]==53)sawResonance=true;}
 require(sawResonance,"Exact resonance mirror reaches Electra");require(mirroredCutoff==983,"Exact cutoff mirror reaches Electra");
 second.delayedDump(stalePatch);pump(100);second.holdReplies=false;require(editor.parameterValue("cutoff")==983&&editor.parameterValue("resonance")==424,"Delayed SysEx cannot overwrite newer host CC automation");
 editor.setHostNotesEnabled(false);pump(100);
 std::cout<<"PASS: exact hardware readback, no CC echo, switch correction, banked browsing, saved slot + full patch recall, explicit receive cancellation.\n";
 }catch(const std::exception& error){std::cerr<<"FAIL: "<<error.what()<<'\n';return 1;}
}
