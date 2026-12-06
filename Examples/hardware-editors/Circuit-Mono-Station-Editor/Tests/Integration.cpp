#include "PluginProcessor.h"
#include <iostream>
#include <stdexcept>
void require(bool v,const char* why){if(!v)throw std::runtime_error(why);}
void pump(int ms){juce::MessageManager::getInstance()->runDispatchLoopUntil(ms);}
int main(int argc,char** argv){juce::ScopedJuceInitialiser_GUI init;try{
 CMSProcessor p;juce::MemoryBlock empty;p.getStateInformation(empty);require(!p.hasPatch(),"Fresh scanner remainsinactive");
 if(argc<2||juce::String(argv[1])!="--live"){CMSProcessor second;second.setStateInformation(empty.getData(),(int)empty.getSize());require(!second.hasPatch(),"Empty hoststate remainsinactive");std::cout<<"PASS: inactive scanner and empty state\n";return 0;}
 p.activate();pump(2400);require(p.hasPatch(),"Livepatchreceive");auto baseline=p.snapshot();juce::MemoryBlock saved;p.getStateInformation(saved);
 try{
  int original=p.parameterValue("cutoff"),changed=original<245?original+6:original-6;
  p.editParameter("cutoff",changed);pump(400);p.receivePatch();pump(1400);require(p.parameterValue("cutoff")==changed,"Highres exacthardware readback");
  p.editCoarseCutoff(changed/2+1);pump(400);p.receivePatch();pump(1400);require(p.parameterValue("cutoff")==(changed/2+1)*2,"NormalCC quantizes finebit hardware");
  int fine=p.parameterValue("osc2Fine");p.editParameter("osc2Fine",fine<195?fine+3:fine-3);pump(400);p.receivePatch();pump(1400);require(p.parameterValue("osc2Fine")==(fine<195?fine+3:fine-3),"Osc2 channel verified");
  p.setStateInformation(saved.getData(),(int)saved.getSize());pump(2700);require(p.snapshot()==baseline,"Complete134byte livehostrecall withoutGUI");
  std::cout<<"PASS: liveCC14, single normalCC quantization, Osc2controlchannel, exact134bytehostrecall.\n"<<p.diagnosticJson()<<'\n';if(argc>2){p.getStateInformation(saved);juce::File(argv[2]).replaceWithData(saved.getData(),saved.getSize());}
 }catch(...){p.setStateInformation(saved.getData(),(int)saved.getSize());pump(2700);throw;}
 }catch(const std::exception& e){std::cerr<<"FAIL: "<<e.what()<<'\n';return 1;}return 0;}
