#include "PluginProcessor.h"
#include <iostream>
#include <stdexcept>
void require(bool ok,const char* msg){if(!ok)throw std::runtime_error(msg);}
void pump(int ms){juce::MessageManager::getInstance()->runDispatchLoopUntil(ms);}
int main(int argc,char** argv){juce::ScopedJuceInitialiser_GUI init;
 try{
  XDProcessor processor;juce::MemoryBlock empty;processor.getStateInformation(empty);require(empty.getSize()>1024,"Serialized state includes raw program");require(!processor.hasPatch(),"Fresh scanner instance must not restore an init patch");
  if(argc<2||juce::String(argv[1])!="--live"){XDProcessor second;second.setStateInformation(empty.getData(),(int)empty.getSize());require(!second.hasPatch(),"Empty-state scan remains inactive");std::cout<<"PASS: inactive fresh instance, serialized state, empty restore.\n";return 0;}
  processor.activate();pump(5000);require(processor.hasPatch(),"Receive hardware program");auto baseline=processor.snapshot();juce::MemoryBlock saved;processor.getStateInformation(saved);
  int original=processor.parameterValue("cutoff"),changed=original<1000?original+13:original-13;
  try{
   processor.editParameter("cutoff",changed);pump(1200);processor.receivePatch();pump(4300);require(processor.parameterValue("cutoff")==changed,"10-bit automation reaches synth and reads back exactly");
   processor.setStateInformation(saved.getData(),(int)saved.getSize());pump(4600);require(processor.snapshot()==baseline,"Host state restores all 1024 bytes without an editor window");
   auto outs=juce::MidiOutput::getAvailableDevices();std::unique_ptr<juce::MidiOutput> ctrl;for(auto& d:outs)if(d.name.contains("Electra CTRL"))ctrl=juce::MidiOutput::openDevice(d.identifier);
   std::cout<<"PASS: hardware 10-bit CC and complete host state restore verified byte-for-byte.\n"<<std::flush;bool electraTested=false;
   if(ctrl&&(argc<4||juce::String(argv[3])!="--skip-electra")){auto code=juce::String("midi.sendControlChange(PORT_1,1,63,")+juce::String(changed&7)+");midi.sendControlChange(PORT_1,1,43,"+juce::String(changed>>3)+");midi.flush()";std::vector<uint8_t> data{0,0x21,0x45,8,13};auto str=code.toStdString();data.insert(data.end(),str.begin(),str.end());ctrl->sendMessageNow(juce::MidiMessage::createSysExMessage(data.data(),(int)data.size()));pump(1300);require(processor.parameterValue("cutoff")==changed,"Electra edits update editor without synth echo");juce::MemoryBlock electraSaved;processor.getStateInformation(electraSaved);processor.receivePatch();pump(4000);require(processor.parameterValue("cutoff")==changed,"Electra router edit reaches actual synth");processor.setStateInformation(saved.getData(),(int)saved.getSize());pump(4600);require(processor.snapshot()==baseline,"Baseline restored after Electra test");electraTested=true;}
   if(argc>2){processor.getStateInformation(saved);juce::File(argv[2]).replaceWithData(saved.getData(),saved.getSize());}
   std::cout<<processor.diagnosticJson()<<'\n';std::cout<<(electraTested?"PASS: Electra-to-synth-to-project sync, original patch restored.\n":"Electra hardware test skipped; original synth patch restored.\n");
  }catch(...){processor.setStateInformation(saved.getData(),(int)saved.getSize());pump(4500);throw;}
 }catch(const std::exception& e){std::cerr<<"FAIL: "<<e.what()<<'\n';return 1;}return 0;}
