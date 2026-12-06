#include "PluginProcessor.h"
#include <iostream>
#include <stdexcept>
#include <thread>
struct HostMidiTestAccess {
 static void mirror(CMSProcessor& p,const juce::String& endpoint){for(auto& info:juce::MidiOutput::getAvailableDevices())if(info.name==endpoint)p.electraOutput=juce::MidiOutput::openDevice(info.identifier);if(!p.electraOutput)throw std::runtime_error("Open isolated test mirror");}
};
namespace {
void require(bool v,const char* why){if(!v)throw std::runtime_error(why);}
void pump(int ms){juce::MessageManager::getInstance()->runDispatchLoopUntil(ms);}
class Capture final:private juce::MidiInputCallback {
public:
 Capture(){input=juce::MidiInput::createNewDevice("CMS Isolated Mirror",this);require((bool)input,"Mirror endpoint");input->start();}
 ~Capture(){input->stop();}
 std::vector<std::array<int,3>> snapshot(){const juce::ScopedLock guard(lock);return messages;}
private:
 void handleIncomingMidiMessage(juce::MidiInput*,const juce::MidiMessage& m)override{if(m.isController()){const juce::ScopedLock guard(lock);messages.push_back({m.getChannel(),m.getControllerNumber(),m.getControllerValue()});}}
 juce::CriticalSection lock;std::vector<std::array<int,3>> messages;std::unique_ptr<juce::MidiInput> input;
};
class Synth final:private juce::MidiInputCallback {
public:
 Synth(juce::String destination="CMS Test Destination",juce::String source="CMS Test Source"){input=juce::MidiInput::createNewDevice(destination,this);output=juce::MidiOutput::createNewDevice(source);require(input&&output,"Virtual endpoints");input->start();}
 ~Synth(){input->stop();}
 cms::Patch snapshot(){const juce::ScopedLock g(lock);return patch;}
 void turnCutoff(int v){const juce::ScopedLock g(lock);cms::find("cutoff")->write(patch,v);output->sendMessageNow(juce::MidiMessage::controllerEvent(3,16,v/2));output->sendMessageNow(juce::MidiMessage::controllerEvent(3,48,(v&1)*64));}
 std::vector<std::array<int,2>> controlPackets(){const juce::ScopedLock guard(lock);return packets;}
 std::atomic<bool> holdReplies{false};
 void delayedDump(const cms::Patch& data){auto bytes=cms::dump(data,3);output->sendMessageNow(juce::MidiMessage::createSysExMessage(bytes.data(),(int)bytes.size()));}
 std::atomic<int> noteOns{0},noteOffs{0},wrongChannel{0};
 std::atomic<int> controls{0},selected{0};
private:
 void handleIncomingMidiMessage(juce::MidiInput*,const juce::MidiMessage& m)override{
  const juce::ScopedLock g(lock);
  if(m.isNoteOn()||m.isNoteOff()){if(m.getChannel()!=3)++wrongChannel;if(m.isNoteOn())++noteOns;else ++noteOffs;return;}
  if(m.isSysEx()){
   if(m.getSysExDataSize()==7){if(holdReplies)return;auto d=cms::dump(patch,3);output->sendMessageNow(juce::MidiMessage::createSysExMessage(d.data(),(int)d.size()));}
   else if(auto d=cms::parseDump(m.getSysExData(),m.getSysExDataSize()))patch=*d;
  }else if(m.isProgramChange()&&m.getChannel()==3){selected=m.getProgramChangeNumber()+1;patch=cms::initialPatch();cms::setName(patch,"Program "+std::to_string(selected.load()));}
  else if(m.isController()){
   ++controls;int cc=m.getControllerNumber(),v=m.getControllerValue();packets.push_back({cc,v});auto* p=cms::fromCC(cc,patch,m.getChannel()-3);if(!p&&m.getChannel()==3)p=cms::fromCC(cc,patch,1);if(p){
    int raw=p->is14Bit?(cc==p->ccLsb?(p->read(patch)&~1)|(v>>6):(v<<1)):p->decodeCC(v);p->write(patch,raw);
   }
  }
 }
 juce::CriticalSection lock; std::vector<std::array<int,2>> packets;
cms::Patch patch=cms::initialPatch();std::unique_ptr<juce::MidiInput> input;std::unique_ptr<juce::MidiOutput> output;
};
}
int main(){juce::ScopedJuceInitialiser_GUI init;try{
 Synth synth;pump(350);CMSProcessor editor;editor.setConnection("CMS Test Source","CMS Test Destination",3,false,true);pump(1150);require(editor.hasPatch(),"Initial patch request");

 // The VST3 wrapper calls setValueNotifyingHost for host parameter automation.
 // Exercise that exact path on a non-message thread, without the editor UI helper.
 auto* automatedCutoff=editor.state.getParameter("cutoff");require(automatedCutoff,"Automatable cutoff parameter");
 for(int value:{0,255,1,255-1}){
  std::thread hostAudio([&]{automatedCutoff->setValueNotifyingHost(automatedCutoff->convertTo0to1((float)value));});hostAudio.join();pump(90);
  require(editor.parameterValue("cutoff")==value,"Host automation updates saved patch immediately");
  require(cms::find("cutoff")->read(synth.snapshot())==value,"Host automation reaches synth through MIDI without UI");
 }
 auto n=synth.controls.load();synth.turnCutoff(125);pump(1100);require(editor.parameterValue("cutoff")==125,"Full pair feedback");require(synth.controls==n,"Feedback never echoes to synth");
 editor.editParameter("cutoff",131);pump(400);require(cms::find("cutoff")->read(synth.snapshot())==131,"High resolution pair writes raw8-bit value");
 n=synth.controls;editor.editCoarseCutoff(72);pump(400);require(synth.controls==n+1,"Normal cutoff emits one CC only");require(cms::find("cutoff")->read(synth.snapshot())==144,"Normal CC quantizes to 128 steps");
 editor.editParameter("osc2Fine",111);pump(400);require(cms::find("osc2Fine")->read(synth.snapshot())==111,"Oscillator2 uses synth sound-control channel");
 editor.loadProgram(54);pump(1250);require(synth.selected==54&&editor.program()==54,"64-slot patch browsing");
 editor.editParameter("cutoff",129);editor.editParameter("category",9);pump(1400);auto expected=editor.snapshot();require(synth.snapshot()==expected,"Whole current patch transfer preserves exact bytes");juce::MemoryBlock saved;editor.getStateInformation(saved);
 editor.loadProgram(3);pump(1200);editor.setStateInformation(saved.getData(),(int)saved.getSize());pump(2450);require(synth.selected==54,"Project recall selects saved slot");require(synth.snapshot()==expected&&editor.snapshot()==expected,"Project recall exact whole sound without GUI");
 editor.editParameter("envTrigger",1);editor.receivePatch();pump(1100);require(synth.snapshot()==expected&&editor.snapshot()==expected,"Receive cancels queued whole-patch edit");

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

 Synth second("CMS Second Destination","CMS Second Source");pump(350);
 editor.setHostNotesEnabled(true);editor.setConnection("CMS Second Source","CMS Second Destination",3,false,true);pump(1300);
 hostPair();pump(100);require(second.noteOns==1&&second.noteOffs==1&&second.wrongChannel==0,"Enabled host notes survive changing MIDI ports");
 require(synth.noteOns==1&&synth.noteOffs==1,"Old MIDI output receives no stale notes after handoff");
 editor.reconnect();pump(1300);hostPair();pump(100);
 require(second.noteOns==2&&second.noteOffs==2,"Enabled host notes survive reconnect");
 editor.setHostNotesEnabled(false);pump(100);

 Capture mirror;pump(350);HostMidiTestAccess::mirror(editor,"CMS Isolated Mirror");
 const std::vector<std::array<int,2>> ccCurve={{16,125},{48,64},{71,52},{124,57},{64,127}};
 auto sendCurve=[&]{int pos=0;for(auto cc:ccCurve)hostMidi.addEvent(juce::MidiMessage::controllerEvent(9,cc[0],cc[1]),pos++*24);editor.processBlock(audio,hostMidi);};
 auto packetsBefore=second.controlPackets();sendCurve();pump(100);
 require(second.controlPackets()==packetsBefore,"Disabled host MIDI emits no CC automation");
 auto stalePatch=second.snapshot();second.holdReplies=true;editor.receivePatch();pump(100);
 editor.setHostNotesEnabled(true);sendCurve();pump(120);
 auto packetsAfter=second.controlPackets();require(packetsAfter.size()==packetsBefore.size()+ccCurve.size(),"Host CC is sent exactly once including unrelated and performance CC");
 require(std::equal(ccCurve.begin(),ccCurve.end(),packetsAfter.begin()+(ptrdiff_t)packetsBefore.size()),"Host CC MSB/LSB packet order is preserved");
 require(cms::find("cutoff")->read(second.snapshot())==251&&editor.parameterValue("cutoff")==251,"Host CC pair updates synth and editor exact cutoff");
 require(cms::find("resonance")->read(second.snapshot())==52&&editor.parameterValue("resonance")==52,"Single host CC updates resonance");
 auto mirrored=mirror.snapshot();require(!mirrored.empty(),"Host patch CC mirrors to Electra destination");bool sawResonance=false;int mirrorHigh=0,mirrorLow=0,mirroredCutoff=-1;
 for(auto cc:mirrored){require(cc[0]==11,"Host mirror uses Electra channel");require(cc[1]==16||cc[1]==48||cc[1]==71,"Unrelated/performance CC is not mirrored into patch controls");if(cc[1]==16)mirrorHigh=cc[2];if(cc[1]==48){mirrorLow=cc[2];mirroredCutoff=(mirrorHigh*128+mirrorLow)/64;}if(cc[1]==71&&cc[2]==52)sawResonance=true;}
 require(sawResonance,"Exact resonance mirror reaches Electra");require(mirroredCutoff==251,"Exact cutoff mirror reaches Electra");
 second.delayedDump(stalePatch);pump(100);second.holdReplies=false;require(editor.parameterValue("cutoff")==251&&editor.parameterValue("resonance")==52,"Delayed SysEx cannot overwrite newer host CC automation");
 editor.setHostNotesEnabled(false);pump(100);
 std::cout<<"PASS: receive, exact CC14, single normalCC using128steps, osc2controlchannel, noecho,64patchbrowsing, completeprojectrecall withoutGUI, receivecancelsqueuededit.\n";
 }catch(const std::exception& e){std::cerr<<"FAIL: "<<e.what()<<'\n';return 1;}return 0;}
