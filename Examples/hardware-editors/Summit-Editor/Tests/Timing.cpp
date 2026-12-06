// A parameter change and a note that the host schedules for the same row (SuperTracker step locks and stepped
// automation, 2026-11-21): the parameter's controllers must leave before the row's note-on, never after it.
// The "host" below is a thread that does what the VST3 wrapper does on the audio thread: it applies the block's
// parameter change, then calls processBlock with the row's note at its sample offset.
// The editor sends to a private virtual destination; nothing is transmitted to other MIDI clients.
#include "PluginProcessor.h"
#include <algorithm>
#include <iostream>
#include <stdexcept>
#include <thread>
struct SummitTestAccess {
 static void isolate(SummitProcessor& p){p.stopTimer();p.discoverAt=1.e20;p.electraEnabled=false;}
 static void apply(SummitProcessor& p,const summit::Patch& b){p.apply(b);}
 static void wire(SummitProcessor& p,const char* destination,const char* source){for(auto d:juce::MidiOutput::getAvailableDevices())if(d.name==destination)p.synthOut=juce::MidiOutput::openDevice(d.identifier);if(!p.synthOut)throw std::runtime_error("Cannot open isolated destination");p.synthOut->startBackgroundThread();std::atomic_store(&p.scheduledOutput,p.synthOut);p.synthIn=juce::MidiInput::createNewDevice(source,&p);if(!p.synthIn)throw std::runtime_error("Cannot create isolated source");p.noteBlocked=false;p.activate();}
};
static void require(bool ok,const char* why){if(!ok)throw std::runtime_error(why);}
static const char* destination="Timing Probe S";
struct Arrival{juce::MidiMessage message;double at;};
class Capture:private juce::MidiInputCallback {public:
 Capture(){in=juce::MidiInput::createNewDevice(destination,this);require(bool(in),"Test MIDI endpoint");in->start();}
 ~Capture(){in->stop();}
 std::vector<Arrival> take(){const juce::ScopedLock g(lock);auto out=std::move(data);data.clear();return out;}
private:void handleIncomingMidiMessage(juce::MidiInput*,const juce::MidiMessage& m)override{const double at=juce::Time::getMillisecondCounterHiRes();if(m.getRawDataSize()>0&&m.getRawData()[0]>=0xF8)return;const juce::ScopedLock g(lock);data.push_back({m,at});}
 juce::CriticalSection lock;std::vector<Arrival> data;std::unique_ptr<juce::MidiInput> in;
};
int main(int argc,char** argv){juce::ScopedJuceInitialiser_GUI init;try{
 require(argc>1,"Usage: TimingTests synthetic-single.syx");juce::MemoryBlock file;require(juce::File(argv[1]).loadFileAsData(file),"Fixture");
 auto single=summit::parse((const uint8_t*)file.getData(),file.getSize());require((bool)single,"Single fixture");
 summit::Patch multi(single->begin(),single->begin()+13);multi[7]=2;for(int part=0;part<2;++part)multi.insert(multi.end(),single->begin()+13,single->end());require(summit::valid(multi),"Multi fixture");
 summit::find("b_cc29")->write(multi,2);
 Capture capture;juce::MessageManager::getInstance()->runDispatchLoopUntil(350); // let CoreMIDI publish the virtual endpoint
 const int frames=512;const double rate=48000,blockMs=1000.0*frames/rate;
 SummitProcessor b;SummitTestAccess::isolate(b);b.setOptions(false,true,false,1,2,3);b.setRole(SummitProcessor::partB);SummitTestAccess::apply(b,multi);SummitTestAccess::wire(b,destination,"Timing Probe S In");b.prepareToPlay(rate,frames);
 auto* cutoff=b.state.getParameter("b_cc29");require(cutoff,"Parameter");
 // Rows whose note sits at different offsets of its block, the first frame among them (where a note used to overtake its row's parameter).
 const int offsets[]={0,0,0,1,12,24,47,48,96,200,400,511};const int rows=60;
 std::thread host([&]{juce::AudioBuffer<float> audio(2,frames);double next=juce::Time::getMillisecondCounterHiRes();
  auto block=[&](juce::MidiBuffer& midi){b.processBlock(audio,midi);next+=blockMs;const double left=next-juce::Time::getMillisecondCounterHiRes();if(left>0)juce::Thread::sleep((int)left);};
  for(int row=0;row<rows;++row){const int value=2*(20+row)+(row&1);
   cutoff->setValueNotifyingHost(cutoff->convertTo0to1((float)value)); // the row's step lock, applied before the block is processed
   {juce::MidiBuffer midi;midi.addEvent(juce::MidiMessage::noteOn(1,36+row,(juce::uint8)100),offsets[row%12]);block(midi);}
   {juce::MidiBuffer midi;midi.addEvent(juce::MidiMessage::noteOff(1,36+row),100);block(midi);}
   {juce::MidiBuffer midi;block(midi);}}});
 host.join();juce::Thread::sleep(150);auto out=capture.take();
 std::vector<double> leads;int late=0,missing=0;double worst=1e9;
 for(int row=0;row<rows;++row){double msb=-1,lsb=-1,note=-1;
  for(auto& a:out){auto& m=a.message;if(m.getChannel()!=3)continue;
   if(m.isController()&&m.getControllerNumber()==29&&m.getControllerValue()==20+row&&msb<0)msb=a.at;
   else if(m.isController()&&m.getControllerNumber()==61&&msb>=0&&lsb<0&&m.getControllerValue()==((row&1)<<6))lsb=a.at;
   else if(m.isNoteOn()&&m.getNoteNumber()==36+row&&note<0)note=a.at;}
  if(msb<0||lsb<0||note<0){++missing;continue;}
  const double lead=note-lsb;leads.push_back(lead);worst=std::min(worst,lead);if(lead<=0)++late;
  if(argc>2)std::cout<<"row "<<row<<" offset "<<offsets[row%12]<<" ("<<juce::String(1000.0*offsets[row%12]/rate,2)<<" ms): parameter leaves "<<juce::String(lead,3)<<" ms before the note-on\n";}
 require(missing==0,"Every row's parameter and note reach the synth");
 std::sort(leads.begin(),leads.end());
 std::cout<<"parameter before note-on, ms: min "<<juce::String(leads.front(),3)<<", median "<<juce::String(leads[leads.size()/2],3)<<", max "<<juce::String(leads.back(),3)<<"; rows where the parameter left after its note: "<<late<<" of "<<rows<<"\n";
 require(late==0,"A row's parameter change leaves before the row's note-on");
 std::cout<<"PASS timing: a row's parameter change always leaves before the row's note-on\n";return 0;
}catch(const std::exception& e){std::cerr<<"FAIL: "<<e.what()<<"\n";return 1;}}
