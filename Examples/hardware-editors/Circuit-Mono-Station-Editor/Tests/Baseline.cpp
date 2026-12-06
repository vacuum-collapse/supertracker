#include "PluginProcessor.h"
#include <iostream>
struct BaselineTestAccess{static void receive(CMSProcessor& p,const cms::Patch& raw){p.applyPatch(raw);} };
#include <stdexcept>
#define CHECK(x) do{if(!(x))throw std::runtime_error(#x);}while(false)
static juce::ValueTree saved(CMSProcessor& p){juce::MemoryBlock b;p.getStateInformation(b);return juce::ValueTree::readFromData(b.getData(),b.getSize());}
static void load(CMSProcessor& p,juce::ValueTree t){juce::MemoryOutputStream b;t.writeToStream(b);p.setStateInformation(b.getData(),(int)b.getDataSize());}
static std::vector<uint8_t> bytes(juce::ValueTree t){juce::MemoryBlock b;b.fromBase64Encoding(t["patch"].toString());return {(const uint8_t*)b.getData(),(const uint8_t*)b.getData()+b.getSize()};}
int main(int argc,char** argv){setenv("ST_HARDWARE_EDITOR_DISABLE_MIDI","1",1);juce::ScopedJuceInitialiser_GUI init;try{
 CMSProcessor p;auto fresh=saved(p);CHECK((bool)fresh["hostNotes"]);CHECK(!(bool)fresh["autoRestore"]);CHECK(bytes(fresh).empty());CHECK(!p.captureBasePatch());
 auto raw=cms::initialPatch();
 auto base=fresh;base.setProperty("unrelatedOpaque","keep me",nullptr);base.addChild(juce::ValueTree("UNRELATED_CHILD"),-1,nullptr);base.setProperty("patch",juce::MemoryBlock(raw.data(),raw.size()).toBase64Encoding(),nullptr);base.setProperty("havePatch",true,nullptr);load(p,base);CHECK(saved(p)["unrelatedOpaque"].toString()=="keep me");CHECK(saved(p).getChildWithName("UNRELATED_CHILD").isValid());auto exact=bytes(saved(p));CHECK(exact==std::vector<uint8_t>(raw.begin(),raw.end()));
 auto descriptor=*std::find_if(cms::parameters().begin(),cms::parameters().end(),[&](const auto& d){return p.state.getParameter(d.id)!=nullptr;});auto id=descriptor.id;auto* parameter=p.state.getParameter(id);CHECK(parameter);auto oldValue=parameter->getValue();auto changed=oldValue<0.5f?0.9f:0.1f;parameter->setValueNotifyingHost(changed);CHECK(bytes(saved(p))==exact);CHECK(p.snapshot()!=raw);
 // A later dump may contain automation echoes plus unknown bytes: protect only touched fields.
 auto echo=raw;echo.back()^=1;descriptor.write(echo,(int)std::round(parameter->convertFrom0to1(changed)));auto expected=echo;descriptor.write(expected,descriptor.read(raw));BaselineTestAccess::receive(p,echo);CHECK(bytes(saved(p))==std::vector<uint8_t>(expected.begin(),expected.end()));
 // Restore original base and repeat automation for roundtrip checks.
 load(p,base);parameter->setValueNotifyingHost(changed);
 // Full raw state stays exact through save/reload while automation is live.
 CMSProcessor reload;load(reload,saved(p));CHECK(reload.snapshot()==raw);CHECK(reload.getParameters().size()==p.getParameters().size());
 CHECK(p.setBaseParameter(juce::VST3ClientExtensions::convertJuceParameterId(id),changed));CHECK(bytes(saved(p))!=exact);auto manual=bytes(saved(p));BaselineTestAccess::receive(p,raw);CHECK(bytes(saved(p))==manual);parameter->setValueNotifyingHost(oldValue);CHECK(bytes(saved(p))==manual);parameter->setValueNotifyingHost(changed);CHECK(p.captureBasePatch());auto live=p.snapshot();CHECK(bytes(saved(p))==std::vector<uint8_t>(live.begin(),live.end()));auto captured=bytes(saved(p));BaselineTestAccess::receive(p,raw);CHECK(bytes(saved(p))==captured);
 p.editParameter(id,(int)std::round(parameter->convertFrom0to1(changed)));CHECK(bytes(saved(p))!=exact);
 void* iface=nullptr;CHECK(p.getVST3ClientExtensions()->queryIAudioProcessor(StudioTools::hardwarePatchBaselineIID,&iface)==Steinberg::kResultOk);auto* extension=static_cast<StudioTools::IHardwarePatchBaseline*>(iface);CHECK(extension->protocolVersion()==1);CHECK(extension->baselineCapabilities()==7);extension->release();
 
 std::cout<<"PASS baseline: uncaptured defaults, transient save/reload, manual field, capture, ABI and stable parameter count\n";return 0;
 }catch(const std::exception& e){std::cerr<<e.what()<<"\n";return 1;}}
