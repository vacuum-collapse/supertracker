// A parameter change and a note that the host schedules for the same row (SuperTracker step locks and stepped
// automation, 2026-11-21): the parameter's controllers must leave before the row's note-on, never after it.
// The "host" below is a thread that does what the VST3 wrapper does on the audio thread: it applies the block's
// parameter change, then calls processBlock with the row's note at its sample offset.
// The editor sends to a private virtual destination. Nothing is transmitted to other MIDI clients: the synth's reply
// is put into the editor's input queue directly, and the editor's input is a virtual destination nobody sends to.
#include "PluginProcessor.h"
#include <algorithm>
#include <atomic>
#include <iostream>
#include <stdexcept>
#include <thread>
struct HostMidiTestAccess {
 static void isolate(CMSProcessor& p,const juce::String& in,const juce::String& out,int channel){const juce::ScopedLock g(p.lock);p.inName=in;p.outName=out;p.midiChannel=channel;p.hostNoteChannel=channel;p.useElectra=false;}
 static void input(CMSProcessor& p,const char* name){p.synthInput=juce::MidiInput::createNewDevice(name,&p);if(!p.synthInput)throw std::runtime_error("Create isolated input");}
 static void inject(CMSProcessor& p,const juce::MidiMessage& m){const juce::ScopedLock g(p.lock);p.incoming.push_back({m,false,false});}
 static bool connected(CMSProcessor& p){return p.synthOutput&&p.synthInput;}
};
namespace {
const char* destination="Timing Probe C";const char* noInput="Timing Probe C Absent";const char* editorInput="Timing Probe C In";
const char* parameter="cutoff";int valueOf(int row){return 40+3*row;}
void require(bool ok,const char* what){if(!ok)throw std::runtime_error(what);}
void pump(int ms){juce::MessageManager::getInstance()->runDispatchLoopUntil(ms);}
struct Arrival{juce::MidiMessage message;double at;};
class Capture final:private juce::MidiInputCallback {
public:
 Capture(){input=juce::MidiInput::createNewDevice(destination,this);require((bool)input,"Create isolated destination");input->start();}
 ~Capture(){input->stop();}
 std::vector<Arrival> take(){const juce::ScopedLock g(lock);auto out=std::move(messages);messages.clear();return out;}
private:
 void handleIncomingMidiMessage(juce::MidiInput*,const juce::MidiMessage& m)override{const double at=juce::Time::getMillisecondCounterHiRes();if(m.getRawDataSize()>0&&m.getRawData()[0]>=0xF8)return;const juce::ScopedLock g(lock);messages.push_back({m,at});}
 juce::CriticalSection lock;std::vector<Arrival> messages;std::unique_ptr<juce::MidiInput> input;
};
}
int main(int argc,char**){juce::ScopedJuceInitialiser_GUI init;
 try{
  Capture synth;pump(400);
  const int frames=512;const double rate=48000,blockMs=1000.0*frames/rate;
  CMSProcessor editor;HostMidiTestAccess::isolate(editor,noInput,destination,3);editor.prepareToPlay(rate,frames);
  editor.activate();pump(400);HostMidiTestAccess::input(editor,editorInput);require(HostMidiTestAccess::connected(editor),"Editor connected to the isolated destination");
  auto hardware=cms::initialPatch();cms::setName(hardware,"Timing");cms::find(parameter)->write(hardware,1);
  for(int i=0;i<20&&!editor.hasPatch();++i){auto bytes=cms::dump(hardware,3);HostMidiTestAccess::inject(editor,juce::MidiMessage::createSysExMessage(bytes.data(),(int)bytes.size()));pump(150);}
  require(editor.hasPatch(),"The synth's patch is adopted");pump(300);synth.take();
  auto* control=editor.state.getParameter(parameter);require(control,"Parameter");
  // Rows whose note sits at different offsets of its block, the first frame among them (where a note used to overtake its row's parameter).
  const int offsets[]={0,0,0,1,12,24,47,48,96,200,400,511};const int rows=60;std::atomic<bool> done{false};
  std::thread host([&]{juce::AudioBuffer<float> audio(2,frames);double next=juce::Time::getMillisecondCounterHiRes();
   auto block=[&](juce::MidiBuffer& midi){editor.processBlock(audio,midi);next+=blockMs;const double left=next-juce::Time::getMillisecondCounterHiRes();if(left>0)juce::Thread::sleep((int)left);};
   for(int row=0;row<rows;++row){
    control->setValueNotifyingHost(control->convertTo0to1((float)valueOf(row))); // the row's step lock, applied before the block is processed
    {juce::MidiBuffer midi;midi.addEvent(juce::MidiMessage::noteOn(1,36+row,(juce::uint8)100),offsets[row%12]);block(midi);}
    {juce::MidiBuffer midi;midi.addEvent(juce::MidiMessage::noteOff(1,36+row),100);block(midi);}
    {juce::MidiBuffer midi;block(midi);}}
   done=true;});
  while(!done)pump(20);host.join();pump(150);auto out=synth.take();const auto patch=editor.snapshot();
  std::vector<double> leads;int late=0,missing=0;
  for(int row=0;row<rows;++row){const auto expected=cms::midiFor(*cms::find(parameter),valueOf(row),3,patch);require(!expected.empty(),"The parameter is sent as controllers");
   double last=-1,note=-1;size_t next=0;
   for(auto& a:out){auto& m=a.message;if(m.getChannel()!=3)continue;
    if(next<expected.size()&&m.isController()&&m.getControllerNumber()==expected[next][0]&&m.getControllerValue()==expected[next][1]){if(++next==expected.size())last=a.at;}
    else if(m.isNoteOn()&&m.getNoteNumber()==36+row&&note<0)note=a.at;}
   if(last<0||note<0){++missing;continue;}
   const double lead=note-last;leads.push_back(lead);if(lead<=0)++late;
   if(argc>1)std::cout<<"row "<<row<<" offset "<<offsets[row%12]<<" ("<<juce::String(1000.0*offsets[row%12]/rate,2)<<" ms): parameter leaves "<<juce::String(lead,3)<<" ms before the note-on\n";}
  require(missing==0,"Every row's parameter and note reach the synth");
  std::sort(leads.begin(),leads.end());
  std::cout<<"parameter before note-on, ms: min "<<juce::String(leads.front(),3)<<", median "<<juce::String(leads[leads.size()/2],3)<<", max "<<juce::String(leads.back(),3)<<"; rows where the parameter left after its note: "<<late<<" of "<<rows<<"\n";
  require(late==0,"A row's parameter change leaves before the row's note-on");
  std::cout<<"PASS timing: a row's parameter change always leaves before the row's note-on\n";
 }catch(const std::exception& e){std::cerr<<"FAIL: "<<e.what()<<'\n';return 1;}
 return 0;}
