// Regression: host MIDI on an instance that neither an editor nor project state activated must connect
// the hardware from the message-thread timer (SuperTracker hardware template: editors only drove the synth
// after their window had been opened once). MIDI port access is disabled; nothing touches real ports.
#include "PluginProcessor.h"
#include <cstdlib>
#include <iostream>
#include <stdexcept>
struct SummitTestAccess {
 static void tick(SummitProcessor& p){p.timerCallback();}
 static bool active(SummitProcessor& p){const juce::ScopedLock g(p.mutex);return p.active;}
 static double discoverAt(SummitProcessor& p){const juce::ScopedLock g(p.mutex);return p.discoverAt;}
 static void parkDiscovery(SummitProcessor& p){const juce::ScopedLock g(p.mutex);p.discoverAt=1.e20;}
 static void hostNotes(SummitProcessor& p,bool on){p.setOptions(false,on,false,1,2,3);}
};
void require(bool ok,const char* why){if(!ok)throw std::runtime_error(why);}
int main(){
 // openPorts() and the constructor's timer honour this: the test drives timerCallback() itself.
 setenv("ST_HARDWARE_EDITOR_DISABLE_MIDI","1",1);
 juce::ScopedJuceInitialiser_GUI init;try{
 juce::AudioBuffer<float> audio(2,256);juce::MidiBuffer midi;
 auto play=[&](SummitProcessor& p){midi.addEvent(juce::MidiMessage::noteOn(1,60,(juce::uint8)100),0);midi.addEvent(juce::MidiMessage::noteOff(1,60),200);p.processBlock(audio,midi);require(midi.isEmpty(),"Host MIDI is consumed");};
 {SummitProcessor p;p.prepareToPlay(48000,256);
  for(int i=0;i<4;++i){p.processBlock(audio,midi);SummitTestAccess::tick(p);}
  require(!SummitTestAccess::active(p),"An instance that is only processed (scanner, idle track) stays offline");
  SummitTestAccess::hostNotes(p,false);play(p);SummitTestAccess::tick(p);
  require(!SummitTestAccess::active(p),"Host MIDI with forwarding off does not connect");}
 {SummitProcessor p;p.prepareToPlay(48000,256);SummitTestAccess::parkDiscovery(p);
  play(p);require(!SummitTestAccess::active(p),"The audio thread only flags the request");
  SummitTestAccess::tick(p);
  require(SummitTestAccess::active(p),"Host MIDI connects the hardware without an editor");
  require(SummitTestAccess::discoverAt(p)<1.e19,"Activation runs port discovery immediately");}
 std::cout<<"PASS host activation: offline while only processed, no connect with forwarding off, host MIDI activates without an editor.\n";
}catch(const std::exception& e){std::cerr<<"FAIL: "<<e.what()<<'\n';return 1;}return 0;}
