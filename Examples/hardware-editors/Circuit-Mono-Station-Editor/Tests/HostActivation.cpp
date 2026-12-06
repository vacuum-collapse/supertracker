// Regression: an editor instance that the host plays (notes/CC on its MIDI input) must reach the
// hardware without its editor window ever opening, even when no project state activated it
// (SuperTracker hardware template: the Minilogue XD only responded after opening the editor once).
// Runs on private virtual MIDI endpoints; never touches real hardware ports.
#include "PluginProcessor.h"
#include <iostream>
#include <stdexcept>
struct HostMidiTestAccess {
 // Point an inactive instance at the test endpoints without activate() (setConnection would activate it).
 static void isolate(CMSProcessor& p,const juce::String& in,const juce::String& out,int channel){const juce::ScopedLock g(p.lock);p.inName=in;p.outName=out;p.midiChannel=channel;p.hostNoteChannel=channel;p.useElectra=false;}
 static bool active(CMSProcessor& p){return p.active.load();}
 static void hostNotes(CMSProcessor& p,bool on){p.hostNotes=on;}
};
namespace {
void require(bool ok,const char* what){if(!ok)throw std::runtime_error(what);}
void pump(int ms){juce::MessageManager::getInstance()->runDispatchLoopUntil(ms);}
class Synth final:private juce::MidiInputCallback {
public:
 Synth(const juce::String& destination,const juce::String& source){input=juce::MidiInput::createNewDevice(destination,this);output=juce::MidiOutput::createNewDevice(source);require(input&&output,"Create isolated MIDI endpoints");input->start();}
 ~Synth(){input->stop();}
 std::atomic<int> noteOns{0},noteOffs{0},wrongChannel{0},anything{0};
private:
 void handleIncomingMidiMessage(juce::MidiInput*,const juce::MidiMessage& m)override{if(m.getRawDataSize()>0&&m.getRawData()[0]>=0xF8)return; /* clock from a running host is not this instance */ ++anything;if(m.isNoteOn()||m.isNoteOff()){if(m.getChannel()!=5)++wrongChannel;if(m.isNoteOn())++noteOns;else ++noteOffs;}}
 std::unique_ptr<juce::MidiInput> input;std::unique_ptr<juce::MidiOutput> output;
};
}
int main(){juce::ScopedJuceInitialiser_GUI init;
 try{
  Synth synth("CMS Wake Destination","CMS Wake Source");pump(400);
  juce::AudioBuffer<float> audio(2,256);juce::MidiBuffer midi;
  auto play=[&](CMSProcessor& p){midi.addEvent(juce::MidiMessage::noteOn(1,60,(juce::uint8)100),0);midi.addEvent(juce::MidiMessage::noteOff(1,60),200);p.processBlock(audio,midi);require(midi.isEmpty(),"Host MIDI is consumed");};
  {
   CMSProcessor scanner;HostMidiTestAccess::isolate(scanner,"CMS Wake Source","CMS Wake Destination",5);scanner.prepareToPlay(48000,256);
   for(int i=0;i<8;++i){scanner.processBlock(audio,midi);pump(30);}
   require(!HostMidiTestAccess::active(scanner)&&synth.anything==0,"An instance that is only processed (scanner, idle track) stays offline");
   HostMidiTestAccess::hostNotes(scanner,false);play(scanner);pump(400);
   require(!HostMidiTestAccess::active(scanner)&&synth.anything==0,"Host MIDI with forwarding off does not connect");
  }
  pump(200);
  CMSProcessor fresh;HostMidiTestAccess::isolate(fresh,"CMS Wake Source","CMS Wake Destination",5);fresh.prepareToPlay(48000,256);
  play(fresh);pump(500);
  require(HostMidiTestAccess::active(fresh),"Host MIDI connects the hardware without an editor");
  require(synth.noteOns==1&&synth.noteOffs==1&&synth.wrongChannel==0,"The note that woke the instance reaches the synth once, on its channel");
  play(fresh);pump(200);
  require(synth.noteOns==2&&synth.noteOffs==2,"Later host notes keep flowing");
  std::cout<<"PASS host activation: offline while only processed, no connect with forwarding off, first host note wakes the hardware and is delivered, without an editor.\n";
 }catch(const std::exception& e){std::cerr<<"FAIL: "<<e.what()<<'\n';return 1;}
 return 0;
}
