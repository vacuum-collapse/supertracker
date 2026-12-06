#include "PluginProcessor.h"
#include <iostream>
#include <stdexcept>
#include <thread>
// Part editors, realtime-safe automation and hardware preset following. Uses an isolated virtual MIDI destination only.
struct SummitTestAccess {
 static void isolate(SummitProcessor& p){p.stopTimer();p.discoverAt=1.e20;p.electraEnabled=false;}
 static void apply(SummitProcessor& p,const summit::Patch& b){p.apply(b);}
 static void ingest(SummitProcessor& p,const juce::MidiMessage& m){p.ingest(m,false);}
 static void tick(SummitProcessor& p){p.timerCallback();}
 static void hold(SummitProcessor& p,int ms){const juce::ScopedLock g(p.mutex);juce::Thread::sleep(ms);}
 static bool followed(SummitProcessor& p){const juce::ScopedLock g(p.mutex);return p.transientFields.empty()&&p.editsSinceRequest.empty()&&p.requestAt>0;}
 static void expire(SummitProcessor& p){const juce::ScopedLock g(p.mutex);if(p.deadline>0)p.deadline=1;}
 static void postpone(SummitProcessor& p){const juce::ScopedLock g(p.mutex);if(p.autoFetchAt>0)p.autoFetchAt=1.e18;}
 static void fetchNow(SummitProcessor& p){const juce::ScopedLock g(p.mutex);if(p.autoFetchAt>0)p.autoFetchAt=1;}
 static bool backingOff(SummitProcessor& p){const juce::ScopedLock g(p.mutex);return p.autoFetchAt>juce::Time::getMillisecondCounterHiRes()+5000&&p.requestAt<=0&&p.deadline<=0;}
 static bool restoreWaiting(SummitProcessor& p){const juce::ScopedLock g(p.mutex);return p.autoRestorePending;}
 static void restoreNow(SummitProcessor& p){const juce::ScopedLock g(p.mutex);if(p.autoRestorePending)p.autoRestoreAt=1;}
 static int heldCount(SummitProcessor& p){const juce::ScopedLock g(p.mutex);return (int)p.held.size();}
 static void wire(SummitProcessor& p,const juce::String&,const char* source="Summit Multi Test Source"){for(auto d:juce::MidiOutput::getAvailableDevices())if(d.name=="Summit Multi Test Destination")p.synthOut=juce::MidiOutput::openDevice(d.identifier);if(!p.synthOut)throw std::runtime_error("Cannot open isolated destination");p.synthOut->startBackgroundThread();std::atomic_store(&p.scheduledOutput,p.synthOut);p.synthIn=juce::MidiInput::createNewDevice(source,&p);if(!p.synthIn)throw std::runtime_error("Cannot create isolated source");p.noteBlocked=false;p.activate();}
};
static void require(bool ok,const char* why){if(!ok)throw std::runtime_error(why);}
class Capture:private juce::MidiInputCallback {public:
 Capture(){in=juce::MidiInput::createNewDevice("Summit Multi Test Destination",this);require(bool(in),"Test MIDI endpoint");in->start();}
 ~Capture(){in->stop();}juce::String id(){return in->getIdentifier();}
 std::vector<juce::MidiMessage> take(){juce::Thread::sleep(80);const juce::ScopedLock g(lock);auto out=std::move(data);data.clear();return out;}
private:void handleIncomingMidiMessage(juce::MidiInput*,const juce::MidiMessage& m)override{const juce::ScopedLock g(lock);data.push_back(m);}
 juce::CriticalSection lock;std::vector<juce::MidiMessage> data;std::unique_ptr<juce::MidiInput> in;
};
static juce::MidiMessage dump(const summit::Patch& b){return juce::MidiMessage::createSysExMessage(b.data(),(int)b.size());}
int main(int argc,char** argv){juce::ScopedJuceInitialiser_GUI init;try{
 require(argc>1,"Usage: MultiTests synthetic-single.syx");juce::MemoryBlock file;require(juce::File(argv[1]).loadFileAsData(file),"Fixture");
 auto single=summit::parse((const uint8_t*)file.getData(),file.getSize());require((bool)single,"Single fixture");
 // A Multi is the Single header (format byte 2) followed by Part A's and Part B's 512-byte blocks.
 summit::Patch multi(single->begin(),single->begin()+13);multi[7]=2;for(int part=0;part<2;++part)multi.insert(multi.end(),single->begin()+13,single->end());require(summit::valid(multi),"Multi fixture");
 auto* aCutoff=summit::find("a_cc29");auto* bCutoff=summit::find("b_cc29");auto* bReso=summit::find("b_cc79");
 bCutoff->write(multi,40);aCutoff->write(multi,60);
 Capture capture;juce::MessageManager::getInstance()->runDispatchLoopUntil(350); // let CoreMIDI publish the virtual endpoint

 // Host automation must not wait for the editor's lock (it used to, while the lock covered MIDI port scans and host notifications).
 {SummitProcessor p;SummitTestAccess::isolate(p);SummitTestAccess::apply(p,multi);auto* param=p.state.getParameter("a_cc79");
  std::thread holder([&]{SummitTestAccess::hold(p,400);});juce::Thread::sleep(50);auto start=juce::Time::getMillisecondCounterHiRes();param->setValueNotifyingHost(param->convertTo0to1(77));auto took=juce::Time::getMillisecondCounterHiRes()-start;holder.join();
  require(took<50,"Automation blocked on the editor lock");require(summit::find("a_cc79")->read(p.snapshot())==77,"Automation reaches the patch after the lock is released");}

 // Part B: notes and edits go to Part B's channel; Part A's parameters are left to the Part A editor.
 SummitProcessor b;SummitTestAccess::isolate(b);b.setOptions(false,true,false,1,2,3);b.setRole(SummitProcessor::partB);SummitTestAccess::apply(b,multi);SummitTestAccess::wire(b,capture.id());b.prepareToPlay(48000,256);
 {juce::AudioBuffer<float> audio(2,256);juce::MidiBuffer midi;midi.addEvent(juce::MidiMessage::noteOn(1,60,(juce::uint8)90),0);b.processBlock(audio,midi);
  bool onB=false;for(auto& m:capture.take())if(m.isNoteOn())onB=m.getChannel()==3;require(onB,"Part B notes use Part B's channel");}
 {auto* pa=b.state.getParameter("a_cc29");pa->setValueNotifyingHost(pa->convertTo0to1(200));auto* pb=b.state.getParameter("b_cc79");pb->setValueNotifyingHost(pb->convertTo0to1(99));SummitTestAccess::tick(b);
  bool resoB=false,anyA=false;for(auto& m:capture.take())if(m.isController()){if(m.getChannel()==3&&m.getControllerNumber()==79&&m.getControllerValue()==99)resoB=true;if(m.getChannel()==2&&m.getControllerNumber()!=64&&m.getControllerNumber()!=123)anyA=true;}
  auto now=b.snapshot();require(resoB,"Part B edit sent on Part B's channel without a mode confirmation");require(!anyA,"Part B editor sends nothing on Part A");require(aCutoff->read(now)==60,"Part B editor keeps Part A bytes");}

 // (Placed before the first mode confirmation in this file: a confirmed mode is shared by all editors in a process.)
 // Automatic restore (opt-in, 2026-12-05): a part editor that loads a project state puts its own part back on the synth by
 // itself, without a mode confirmation, and keeps the other part and the Multi settings the synth holds. While it waits for
 // its turn, a dump that someone else asked for does not replace the project's patch.
 {auto isRequest=[](const juce::MidiMessage& m){return m.isSysEx()&&m.getSysExDataSize()==13&&m.getSysExData()[7]==66;};
  SummitProcessor src;SummitTestAccess::isolate(src);src.setOptions(true,true,false,1,2,3);src.setRole(SummitProcessor::partB);SummitTestAccess::apply(src,multi);juce::MemoryBlock saved;src.getStateInformation(saved);
  SummitProcessor r;SummitTestAccess::isolate(r);r.setStateInformation(saved.getData(),(int)saved.getSize());SummitTestAccess::wire(r,capture.id(),"Summit Auto Restore Test Source");SummitTestAccess::tick(r);
  require(r.autoRestore&&SummitTestAccess::restoreWaiting(r),"A loaded state with automatic restore on schedules a restore");
  auto hardware=multi;aCutoff->write(hardware,11);bCutoff->write(hardware,22);hardware[420]=hardware[420]^1;
  SummitTestAccess::ingest(r,dump(hardware));SummitTestAccess::tick(r);require(r.snapshot()==multi,"A dump someone else requested does not replace the patch that waits to be restored");
  for(auto& m:capture.take())require(!m.isSysEx(),"Nothing is sent before the restore is due");
  SummitTestAccess::restoreNow(r);SummitTestAccess::tick(r);int requests=0;for(auto& m:capture.take())if(isRequest(m))++requests;require(requests==1,"Automatic restore of a part first reads the synth's Multi");
  require(r.hardwareMode()==0,"No hardware mode was confirmed");
  SummitTestAccess::ingest(r,dump(hardware));SummitTestAccess::tick(r);auto out=capture.take();const juce::MidiMessage* sent=nullptr;for(auto& m:out)if(m.isSysEx()&&m.getSysExDataSize()==1037)sent=&m;require(sent,"Automatic restore sends the spliced Multi without a mode confirmation");
  summit::Patch got(sent->getSysExData(),sent->getSysExData()+1037);require(aCutoff->read(got)==11&&got[420]==hardware[420],"Automatic restore keeps the synth's Part A and Multi settings");require(bCutoff->read(got)==40,"Automatic restore puts this editor's Part B back");
  juce::Thread::sleep(650);SummitTestAccess::tick(r);requests=0;for(auto& m:capture.take())if(isRequest(m))++requests;require(requests==1,"The restore is read back");
  SummitTestAccess::ingest(r,dump(got));require(r.snapshot()==got&&r.status().contains("restored"),"Readback confirms the restore");require(!SummitTestAccess::restoreWaiting(r),"The restore is done once");
  // Switched off (as every state saved before this change): nothing is scheduled and nothing is sent.
  SummitProcessor off;SummitTestAccess::isolate(off);off.setOptions(false,true,false,1,2,3);off.setRole(SummitProcessor::partB);SummitTestAccess::apply(off,multi);juce::MemoryBlock savedOff;off.getStateInformation(savedOff);
  SummitProcessor n;SummitTestAccess::isolate(n);n.setStateInformation(savedOff.getData(),(int)savedOff.getSize());SummitTestAccess::wire(n,capture.id(),"Summit No Restore Test Source");SummitTestAccess::restoreNow(n);SummitTestAccess::tick(n);
  require(!SummitTestAccess::restoreWaiting(n),"Automatic restore off: nothing scheduled");for(auto& m:capture.take())require(!m.isSysEx(),"Automatic restore off: no patch and no read request go out");
  // The whole-synth editor still waits for a confirmed mode, then restores.
  SummitProcessor ws;SummitTestAccess::isolate(ws);ws.setOptions(true,true,false,1,2,3);SummitTestAccess::apply(ws,multi);juce::MemoryBlock savedWhole;ws.getStateInformation(savedWhole);
  SummitProcessor w;SummitTestAccess::isolate(w);w.setStateInformation(savedWhole.getData(),(int)savedWhole.getSize());SummitTestAccess::wire(w,capture.id(),"Summit Whole Restore Test Source");SummitTestAccess::restoreNow(w);SummitTestAccess::tick(w);
  for(auto& m:capture.take())require(!m.isSysEx(),"Whole-synth automatic restore sends nothing in an unconfirmed mode");require(w.status().contains("confirm the hardware mode"),"Whole-synth automatic restore says what it waits for");
  w.confirmHardwareMode(true);SummitTestAccess::tick(w);bool whole=false;for(auto& m:capture.take())if(m.isSysEx()&&m.getSysExDataSize()==1037)whole=true;require(whole,"Whole-synth automatic restore sends the Multi once the mode is confirmed");}

 // Restoring Part B reads the synth's current Multi and keeps its Part A (and Multi settings), replacing only Part B.
 {b.confirmHardwareMode(true);b.send();juce::Thread::sleep(70);SummitTestAccess::tick(b);bool requested=false;for(auto& m:capture.take())if(m.isSysEx()&&m.getSysExDataSize()==13&&m.getSysExData()[7]==66)requested=true;require(requested,"Splice restore requests the current Multi");
  auto hardware=multi;aCutoff->write(hardware,11);bCutoff->write(hardware,22);hardware[420]=hardware[420]^1;SummitTestAccess::ingest(b,dump(hardware));SummitTestAccess::tick(b);
  auto out=capture.take();const juce::MidiMessage* sent=nullptr;for(auto& m:out)if(m.isSysEx()&&m.getSysExDataSize()==1037)sent=&m;require(sent,"Spliced Multi sent");
  summit::Patch got(sent->getSysExData(),sent->getSysExData()+1037);
  require(aCutoff->read(got)==11&&got[420]==hardware[420],"Part A and Multi settings come from the synth");require(bCutoff->read(got)==40&&bReso->read(got)==99,"Part B comes from this editor");}

 // A preset picked on the synth becomes the new base instead of being overwritten by older edits.
 {SummitProcessor w;SummitTestAccess::isolate(w);SummitTestAccess::apply(w,multi);auto* pa=w.state.getParameter("a_cc29");pa->setValueNotifyingHost(pa->convertTo0to1(150));w.snapshot();
  SummitTestAccess::ingest(w,juce::MidiMessage::programChange(1,5));require(SummitTestAccess::followed(w),"Program change from the synth re-reads it without replaying edits");
  auto fresh=multi;aCutoff->write(fresh,7);SummitTestAccess::ingest(w,dump(fresh));juce::MemoryBlock saved;w.getStateInformation(saved);auto t=juce::ValueTree::readFromData(saved.getData(),saved.getSize());juce::MemoryBlock raw;raw.fromBase64Encoding(t["patch"].toString());
  require(raw.getSize()==1037&&aCutoff->read(summit::Patch((const uint8_t*)raw.getData(),(const uint8_t*)raw.getData()+1037))==7,"New hardware preset saved as the base");}

 // Fresh instance, no patch (SuperTracker hardware template, 2026-11-21): host edits used to vanish in parameterChanged.
 // They are held, the part editor reads the Multi itself, and the edits reach the synth once it arrives. Only the
 // read request and the edits go out: never a patch.
 {SummitProcessor f;SummitTestAccess::isolate(f);f.setOptions(false,true,false,1,2,3);f.setRole(SummitProcessor::partB);SummitTestAccess::wire(f,capture.id(),"Summit Held Edit Test Source");f.prepareToPlay(48000,256);SummitTestAccess::tick(f);capture.take(); // the role change's all-notes-off goes out first
  require(!summit::valid(f.snapshot()),"Fresh instance holds no patch");
  auto isRequest=[](const juce::MidiMessage& m){return m.isSysEx()&&m.getSysExDataSize()==13&&m.getSysExData()[7]==66;};
  auto* reso=f.state.getParameter("b_cc79");reso->setValueNotifyingHost(reso->convertTo0to1(101)); // untimed edit (message thread)
  auto* cutoff=f.state.getParameter("b_cc29");std::thread automation([&]{cutoff->setValueNotifyingHost(cutoff->convertTo0to1(201));});automation.join(); // automation (host thread), timed by the next block
  auto* foreign=f.state.getParameter("a_cc79");foreign->setValueNotifyingHost(foreign->convertTo0to1(55)); // Part A's: not this editor's
  {juce::AudioBuffer<float> audio(2,256);juce::MidiBuffer midi;f.processBlock(audio,midi);}juce::Thread::sleep(40);f.snapshot();SummitTestAccess::postpone(f);SummitTestAccess::tick(f);
  require(SummitTestAccess::heldCount(f)==2,"Edits without a patch are held, own part only");require(f.status().contains("2 edits held"),"Status says edits are held");
  for(auto& m:capture.take())require(!m.isController()&&!m.isSysEx(),"Nothing is sent before the read is due");
  // No answer: four requests, then a backed-off retry; the edits stay held and the status keeps saying so.
  int requests=0;SummitTestAccess::fetchNow(f);for(int i=0;i<5;++i){SummitTestAccess::tick(f);SummitTestAccess::expire(f);SummitTestAccess::tick(f);juce::Thread::sleep(520);}
  for(auto& m:capture.take()){require(!m.isController(),"No edit is sent without a patch");require(!m.isSysEx()||isRequest(m),"Only Multi read requests go out");if(isRequest(m))++requests;}
  require(requests==4,"A silent synth is asked four times, then left alone");require(SummitTestAccess::backingOff(f),"Further reads are backed off");
  require(SummitTestAccess::heldCount(f)==2&&f.status().contains("No patch reply")&&f.status().contains("2 edits held"),"Edits stay held and reported while the synth is silent");
  // The backed-off read goes out, the synth answers, and the held edits reach it on Part B's channel.
  SummitTestAccess::fetchNow(f);SummitTestAccess::tick(f);requests=0;for(auto& m:capture.take())if(isRequest(m))++requests;require(requests==1,"The editor reads the Multi again by itself");
  SummitTestAccess::ingest(f,dump(multi));SummitTestAccess::tick(f);
  bool resoSent=false,cutoffMsb=false,cutoffLsb=false,patchSent=false,elsewhere=false;
  for(auto& m:capture.take()){if(m.isSysEx()&&!isRequest(m))patchSent=true;if(!m.isController())continue;if(m.getChannel()!=3){elsewhere=true;continue;}
   if(m.getControllerNumber()==79&&m.getControllerValue()==101)resoSent=true;if(m.getControllerNumber()==29&&m.getControllerValue()==100)cutoffMsb=true;if(m.getControllerNumber()==61&&m.getControllerValue()==64)cutoffLsb=true;}
  require(resoSent,"Held untimed edit reaches the synth after the patch is read");require(cutoffMsb&&cutoffLsb,"Held automated value reaches the synth after the patch is read");
  require(!patchSent,"No patch is ever sent for held edits");require(!elsewhere,"Held edits go to this part's channel only");
  auto now=f.snapshot();require(bReso->read(now)==101&&bCutoff->read(now)==201,"Held edits are in the live patch");require(aCutoff->read(now)==60&&summit::find("a_cc79")->read(now)==summit::find("a_cc79")->read(multi),"The other part is untouched");
  require(SummitTestAccess::heldCount(f)==0&&f.status().contains("2 held edits applied"),"Nothing stays held");
  juce::MemoryBlock saved;f.getStateInformation(saved);auto t=juce::ValueTree::readFromData(saved.getData(),saved.getSize());juce::MemoryBlock raw;raw.fromBase64Encoding(t["patch"].toString());
  require(raw.getSize()==1037&&summit::Patch((const uint8_t*)raw.getData(),(const uint8_t*)raw.getData()+1037)==multi,"The base is the synth's patch; held edits stay live automation");
  // With the patch cached the next edit goes straight out, as before.
  reso->setValueNotifyingHost(reso->convertTo0to1(33));juce::Thread::sleep(40);SummitTestAccess::tick(f);bool direct=false;for(auto& m:capture.take())if(m.isController()&&m.getChannel()==3&&m.getControllerNumber()==79&&m.getControllerValue()==33)direct=true;require(direct,"Edits with a patch are sent at once");}

 // A Multi dump that another MIDI client requested is adopted by a part editor that holds no patch; the whole-synth editor still waits for Get.
 {SummitProcessor a;SummitTestAccess::isolate(a);a.setRole(SummitProcessor::partA);SummitTestAccess::ingest(a,dump(multi));require(a.snapshot()==multi,"Part editor adopts an unrequested Multi when it has none");
  SummitProcessor w;SummitTestAccess::isolate(w);SummitTestAccess::ingest(w,dump(multi));require(!summit::valid(w.snapshot()),"Whole-synth editor waits for an explicit Get");
  // A whole-synth editor in an unconfirmed mode holds the edit and says what it needs.
  auto* p=w.state.getParameter("a_cc79");p->setValueNotifyingHost(p->convertTo0to1(64));w.snapshot();require(SummitTestAccess::heldCount(w)==1&&w.status().contains("1 edit held"),"Whole-synth edit without a patch is held and reported");}

 // Role persists with the project.
 {juce::MemoryBlock saved;b.getStateInformation(saved);SummitProcessor r;SummitTestAccess::isolate(r);r.setStateInformation(saved.getData(),(int)saved.getSize());require(r.role()==SummitProcessor::partB,"Part role restored");}
 std::cout<<"PASS multi: lock-free automation, Part B routing and isolation, splice restore, hardware preset following, held edits on a fresh instance, automatic restore, role recall\n";return 0;
}catch(const std::exception& e){std::cerr<<"FAIL: "<<e.what()<<"\n";return 1;}}
