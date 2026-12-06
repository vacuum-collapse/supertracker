#include "PluginProcessor.h"
#include <iostream>
#include <stdexcept>
struct SummitTestAccess {
 static void isolate(SummitProcessor& p){p.stopTimer();p.discoverAt=1.e20;p.electraEnabled=false;}
 static void apply(SummitProcessor& p,const summit::Patch& b){p.apply(b);}
 static void ingest(SummitProcessor& p,const juce::MidiMessage& m,bool e=false){p.ingest(m,e);}
 static void expect(SummitProcessor& p,const summit::Patch& b){p.intended=b;p.verify=true;p.restorePending=false;}
 static void request(SummitProcessor& p){p.request();}
 static void tick(SummitProcessor& p){p.timerCallback();}
 static void wire(SummitProcessor& p,const juce::String& id){for(auto d:juce::MidiOutput::getAvailableDevices())if(d.name=="Summit Isolated Test Destination")p.synthOut=juce::MidiOutput::openDevice(d.identifier);if(!p.synthOut)throw std::runtime_error("Cannot open isolated destination");p.synthOut->startBackgroundThread();std::atomic_store(&p.scheduledOutput,p.synthOut);p.noteBlocked=false;}
};
void require(bool ok,const char* why){if(!ok)throw std::runtime_error(why);}
class Capture:private juce::MidiInputCallback {public:
 Capture(){in=juce::MidiInput::createNewDevice("Summit Isolated Test Destination",this);require(bool(in),"Test MIDI endpoint");in->start();}
 ~Capture(){in->stop();}juce::String id(){return in->getIdentifier();}
 std::vector<juce::MidiMessage> messages(){const juce::ScopedLock g(lock);return data;}
private:void handleIncomingMidiMessage(juce::MidiInput*,const juce::MidiMessage& m)override{const juce::ScopedLock g(lock);data.push_back(m);}
 juce::CriticalSection lock;std::unique_ptr<juce::MidiInput> in;std::vector<juce::MidiMessage> data;
};
int main(int argc,char** argv){juce::ScopedJuceInitialiser_GUI init;try{
 require(argc==2,"Provide saved Summit snapshot");juce::MemoryBlock bytes;require(juce::File(argv[1]).loadFileAsData(bytes),"Read fixture");auto raw=summit::parse((const uint8_t*)bytes.getData(),bytes.getSize());require(bool(raw),"Parse fixture");
 Capture capture;juce::MessageManager::getInstance()->runDispatchLoopUntil(350);SummitProcessor p;SummitTestAccess::isolate(p);SummitTestAccess::apply(p,*raw);SummitTestAccess::wire(p,capture.id());
 auto& all=summit::parameters();require(all[0].id=="a_cc29"&&all[8].id=="a_cc23"&&all[10].id=="a_cc25"&&all[15].id=="a_cc89","First two NKS pages");
 auto* cutoff=p.state.getParameter("a_cc29");cutoff->setValueNotifyingHost(cutoff->convertTo0to1(255));require(summit::find("a_cc29")->read(p.snapshot())==255,"Full cutoff range in state");
 // Saves hold the base patch; promote the live edits first so the roundtrip compares the whole edited patch.
 p.captureBasePatch();juce::MemoryBlock saved;p.getStateInformation(saved);auto expected=p.snapshot();SummitProcessor restored;SummitTestAccess::isolate(restored);restored.setStateInformation(saved.getData(),saved.getSize());require(restored.snapshot()==expected,"Byte-exact host state roundtrip");
 auto dump=[](const summit::Patch& b){return juce::MidiMessage::createSysExMessage(b.data(),b.size());};
 SummitTestAccess::expect(p,expected);SummitTestAccess::ingest(p,dump(*raw));require(p.snapshot()==expected,"Mismatching readback preserves saved project bytes");
 SummitTestAccess::expect(p,expected);SummitTestAccess::ingest(p,dump(expected));require(p.snapshot()==expected,"Matching readback accepted");
 SummitTestAccess::request(p);auto old=p.snapshot();cutoff->setValueNotifyingHost(cutoff->convertTo0to1(133));SummitTestAccess::ingest(p,dump(old));require(summit::find("a_cc29")->read(p.snapshot())==133,"Late dump cannot erase newer automation");
 SummitTestAccess::ingest(p,juce::MidiMessage::controllerEvent(1,29,65));SummitTestAccess::ingest(p,juce::MidiMessage::controllerEvent(1,61,64));require(summit::find("a_cc29")->read(p.snapshot())==131,"Split CC decoder");
 p.setOptions(true,true,false,1,2,3);p.prepareToPlay(48000,256);juce::AudioBuffer<float> audio(2,256);juce::MidiBuffer midi;midi.addEvent(juce::MidiMessage::noteOn(8,60,(juce::uint8)90),0);midi.addEvent(juce::MidiMessage::noteOff(8,60),120);p.processBlock(audio,midi);juce::Thread::sleep(50);int on=0,off=0;for(auto m:capture.messages()){if(m.isNoteOn()){++on;require(m.getChannel()==1,"Single note channel");}if(m.isNoteOff())++off;}require(on==1&&off==1,"Scheduled notes reach MIDI output once");
 auto multi=*raw;multi.resize(1037,0);multi[7]=2;std::copy(raw->begin()+13,raw->end(),multi.begin()+525);SummitTestAccess::apply(p,multi);auto* b=p.state.getParameter("b_cc29");b->setValueNotifyingHost(b->convertTo0to1(211));require(std::equal(multi.begin(),multi.begin()+525,p.snapshot().begin()),"Part B edit never alters Part A");require(summit::request(true)[7]==66&&summit::request(false)[7]==64,"Distinct Single and Multi requests");
 std::cout<<"PASS: NKS order, full-range state, project recall, mismatch protection, stale reply merge, CC decoding, scheduled notes, part isolation\n";
 }catch(const std::exception& e){std::cerr<<"FAIL: "<<e.what()<<'\n';return 1;}return 0;}
