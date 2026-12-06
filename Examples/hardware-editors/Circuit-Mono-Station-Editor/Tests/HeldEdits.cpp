// Regression (SuperTracker hardware template, 2026-11-21): an instance that holds no patch dropped every host parameter
// edit and automated value in parameterChanged, without any report. Such edits are now held; once the instance is
// connected it reads the synth's edit buffer by itself (again after a pause when the synth stays silent) and applies
// them when the patch arrives. Only read requests and the edits go out: never a patch.
// The editor sends to a private virtual destination. Nothing is transmitted to other MIDI clients: the synth's reply
// is put into the editor's input queue directly, and the editor's input is a virtual destination nobody sends to.
#include "PluginProcessor.h"
#include <iostream>
#include <stdexcept>
#include <thread>
struct HostMidiTestAccess {
 // Point an inactive instance at the test endpoints without activate() (setConnection would activate it).
 static void isolate(CMSProcessor& p,const juce::String& in,const juce::String& out,int channel){const juce::ScopedLock g(p.lock);p.inName=in;p.outName=out;p.midiChannel=channel;p.hostNoteChannel=channel;p.useElectra=false;}
 static void input(CMSProcessor& p,const char* name){p.synthInput=juce::MidiInput::createNewDevice(name,&p);if(!p.synthInput)throw std::runtime_error("Create isolated input");}
 static void inject(CMSProcessor& p,const juce::MidiMessage& m){const juce::ScopedLock g(p.lock);p.incoming.push_back({m,false,false});}
 static int held(CMSProcessor& p){const juce::ScopedLock g(p.lock);return (int)p.held.size();}
 static void fetchNow(CMSProcessor& p){if(p.heldFetchAt.load()>0)p.heldFetchAt=1;}
 static void expire(CMSProcessor& p){if(p.awaitingDump.load())p.deadline=1;}
 static bool backingOff(CMSProcessor& p){return p.heldFetchAt.load()>juce::Time::getMillisecondCounterHiRes()+5000&&!p.awaitingDump.load()&&p.receiveAt.load()<=0;}
 static bool connected(CMSProcessor& p){return p.synthOutput&&p.synthInput;}
};
namespace {
const char* destination="CMS Held Edit Destination";const char* noInput="CMS Held Edit Absent Input";const char* editorInput="CMS Held Edit Editor Input";
void require(bool ok,const char* what){if(!ok)throw std::runtime_error(what);}
void pump(int ms){juce::MessageManager::getInstance()->runDispatchLoopUntil(ms);}
class Capture final:private juce::MidiInputCallback {
public:
 Capture(){input=juce::MidiInput::createNewDevice(destination,this);require((bool)input,"Create isolated destination");input->start();}
 ~Capture(){input->stop();}
 std::vector<juce::MidiMessage> take(){const juce::ScopedLock g(lock);auto out=std::move(messages);messages.clear();return out;}
private:
 void handleIncomingMidiMessage(juce::MidiInput*,const juce::MidiMessage& m)override{if(m.getRawDataSize()>0&&m.getRawData()[0]>=0xF8)return;const juce::ScopedLock g(lock);messages.push_back(m);}
 juce::CriticalSection lock;std::vector<juce::MidiMessage> messages;std::unique_ptr<juce::MidiInput> input;
};
bool isRequest(const juce::MidiMessage& m){auto r=cms::request(3);return m.isSysEx()&&m.getSysExDataSize()==(int)r.size()&&std::equal(r.begin(),r.end(),m.getSysExData());}
// The controller messages an edit is sent as, in order, on the editor's channel.
bool sent(const std::vector<juce::MidiMessage>& out,const char* id,int value,const cms::Patch& patch){auto expected=cms::midiFor(*cms::find(id),value,3,patch);if(expected.empty())return false;size_t next=0;for(auto& m:out)if(next<expected.size()&&m.isController()&&m.getChannel()==3&&m.getControllerNumber()==expected[next][0]&&m.getControllerValue()==expected[next][1])++next;return next==expected.size();}
}
int main(){juce::ScopedJuceInitialiser_GUI init;
 try{
  Capture synth;pump(400);
  // A fresh instance, as a host creates it, pointed at the isolated destination (never at real ports). Not connected yet.
  CMSProcessor editor;HostMidiTestAccess::isolate(editor,noInput,destination,3);editor.prepareToPlay(48000,256);
  require(editor.outputPort()==destination&&editor.inputPort()==noInput&&editor.channel()==3&&!editor.electraEnabled(),"Instance points at the isolated endpoints");
  require(!editor.hasPatch(),"Fresh instance holds no patch");

  auto* cutoff=editor.state.getParameter("cutoff");auto* resonance=editor.state.getParameter("resonance");require(cutoff&&resonance,"Parameters");
  const int cutoffValue=201,resonanceValue=99;
  cutoff->setValueNotifyingHost(cutoff->convertTo0to1((float)cutoffValue)); // untimed edit (message thread)
  std::thread automation([&]{resonance->setValueNotifyingHost(resonance->convertTo0to1((float)resonanceValue));});automation.join(); // automation (host thread), timed by the next block
  {juce::AudioBuffer<float> audio(2,256);juce::MidiBuffer midi;editor.processBlock(audio,midi);}
  juce::Thread::sleep(40);pump(100);
  require(HostMidiTestAccess::held(editor)==2,"Edits without a patch are held");
  require(editor.status().contains("2 edits held")&&editor.status().contains("offline"),"Status says edits are held and why");require(synth.take().empty(),"Nothing is sent while offline without a patch");

  // The editor opens or the host plays: the instance connects and reads the patch itself, as it always did.
  // A silent synth is asked three times (the editor's usual tries), then again after a pause; the edits stay held and reported.
  editor.activate();pump(150);HostMidiTestAccess::input(editor,editorInput);
  require(HostMidiTestAccess::connected(editor),"Editor connected to the isolated destination");
  for(int i=0;i<3;++i){pump(120);HostMidiTestAccess::expire(editor);pump(80);pump(450);}
  int requests=0;for(auto& m:synth.take()){require(isRequest(m),"Only read requests go out while no patch is held");++requests;}
  require(requests==3,"A silent synth is asked three times");require(HostMidiTestAccess::backingOff(editor),"Further reads are backed off");
  require(HostMidiTestAccess::held(editor)==2&&editor.status().contains("No patch reply")&&editor.status().contains("2 edits held"),"Edits stay held and reported while the synth is silent");

  // The backed-off read goes out, the synth answers, and the held edits reach it.
  HostMidiTestAccess::fetchNow(editor);pump(120);requests=0;for(auto& m:synth.take()){require(isRequest(m),"Only a read request");++requests;}require(requests==1,"The editor reads the patch again by itself");
  auto hardware=cms::initialPatch();cms::setName(hardware,"Held Test");cms::find("cutoff")->write(hardware,50);cms::find("resonance")->write(hardware,10);
  {auto bytes=cms::dump(hardware,3);HostMidiTestAccess::inject(editor,juce::MidiMessage::createSysExMessage(bytes.data(),(int)bytes.size()));}pump(150);
  require(editor.hasPatch(),"The synth's patch is adopted");
  require(HostMidiTestAccess::held(editor)==0&&editor.status().contains("2 held edits applied"),"Nothing stays held");
  auto live=editor.snapshot();auto out=synth.take();
  for(auto& m:out){require(!m.isSysEx()||isRequest(m),"No patch is ever sent for held edits");require(m.isSysEx()||(m.isController()&&m.getChannel()==3),"Only edits on the editor's channel");}
  require(sent(out,"cutoff",cutoffValue,live),"Held untimed edit reaches the synth after the patch is read");
  require(sent(out,"resonance",resonanceValue,live),"Held automated value reaches the synth after the patch is read");
  require(editor.parameterValue("cutoff")==cutoffValue&&editor.parameterValue("resonance")==resonanceValue,"Held edits are in the live patch");
  require((int)std::round(cutoff->convertFrom0to1(cutoff->getValue()))==cutoffValue&&(int)std::round(resonance->convertFrom0to1(resonance->getValue()))==resonanceValue,"The host's parameters keep the held values");
  {auto expected=hardware;cms::find("cutoff")->write(expected,cutoffValue);cms::find("resonance")->write(expected,resonanceValue);require(live==expected,"Everything else is the synth's patch");}
  {juce::MemoryBlock saved;editor.getStateInformation(saved);auto tree=juce::ValueTree::readFromData(saved.getData(),saved.getSize());juce::MemoryBlock raw;raw.fromBase64Encoding(tree["patch"].toString());
   require(raw.getSize()==hardware.size()&&std::equal(hardware.begin(),hardware.end(),(const uint8_t*)raw.getData()),"The base is the synth's patch; held edits stay live automation");}

  // With the patch cached an edit goes straight out, as before.
  resonance->setValueNotifyingHost(resonance->convertTo0to1((float)33));juce::Thread::sleep(40);pump(60);
  require(sent(synth.take(),"resonance",33,editor.snapshot()),"Edits with a patch are sent at once");
  std::cout<<"PASS held edits: offline instance sends nothing, edits held and reported, read retried with backoff, edits applied and sent after the patch is read, base is the synth's patch.\n";
 }catch(const std::exception& e){std::cerr<<"FAIL: "<<e.what()<<'\n';return 1;}
 return 0;}
