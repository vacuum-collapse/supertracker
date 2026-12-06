#pragma once
#include <juce_audio_utils/juce_audio_utils.h>
#include "STHardwarePatchBaseline.h"
#include <set>
#include <cmath>
#include <cstring>
#include <cstdlib>
namespace editor {
inline bool midiDisabled() { const auto* p=std::getenv("ST_HARDWARE_EDITOR_DISABLE_MIDI"); return p && std::strcmp(p,"1")==0; }
class BaselineExtension : public juce::VST3ClientExtensions, public StudioTools::IHardwarePatchBaseline {
public:
 std::function<bool()> ready,capture;
 std::function<bool(uint32_t,double)> manual;
 int32_t queryIAudioProcessor(const Steinberg::TUID id,void** object) override {return queryInterface(id,object);}
 Steinberg::tresult PLUGIN_API queryInterface(const Steinberg::TUID id,void** object) override {
  if(!object)return Steinberg::kInvalidArgument;*object=nullptr;
  if(std::memcmp(id,StudioTools::hardwarePatchBaselineIID,16)!=0)return Steinberg::kNoInterface;
  *object=static_cast<StudioTools::IHardwarePatchBaseline*>(this);addRef();return Steinberg::kResultOk;
 }
 // Borrowed processor member: the host retains the owning audio component.
 Steinberg::uint32 PLUGIN_API addRef() override {return ++references;}
 Steinberg::uint32 PLUGIN_API release() override {return --references;}
 Steinberg::uint32 PLUGIN_API protocolVersion() override{return 1;}
 Steinberg::uint32 PLUGIN_API baselineCapabilities() override{return StudioTools::stateIsBaseline|StudioTools::manualParameterEdits|((ready&&ready())?StudioTools::captureReady:0);}
 Steinberg::tresult PLUGIN_API captureBaseline() override{return capture&&capture()?Steinberg::kResultOk:Steinberg::kResultFalse;}
 Steinberg::tresult PLUGIN_API setBaselineParameter(uint32_t id,double value) override {return std::isfinite(value)&&manual&&manual(id,value)?Steinberg::kResultOk:Steinberg::kResultFalse;}
private:std::atomic<uint32_t> references{1};
};
// Host parameter changes arrive on the audio thread during automation. Taking the
// editor lock there let the host's audio thread wait on MIDI port scans and host
// notifications made under that lock (a host froze on automated parameters).
// The audio thread now only stores atomics; the editor drains them on its own
// threads, under its lock, with the same id/value semantics as the old listener.
// Timing: a change the host's automation makes during processing (off the message thread) is held
// until the editor's next processBlock stamps it with that block's host time (stamp) and is due
// then. Changes from the message thread are due at once; an unstamped change is released after
// unstampedLimitMs so a stopped audio engine never holds it back. Times are
// juce::Time::getMillisecondCounterHiRes milliseconds.
class ParameterInbox : private juce::AudioProcessorParameter::Listener {
public:
 static constexpr double awaitingStamp=1e300,unstampedLimitMs=20;
 std::function<bool()> ignore; // true while the editor itself notifies the host
 void attach(juce::AudioProcessor& p){params=&p.getParameters();count=params->size();values=std::make_unique<std::atomic<float>[]>((size_t)count);dirty=std::make_unique<std::atomic<bool>[]>((size_t)count);touched=std::make_unique<std::atomic<juce::uint32>[]>((size_t)count);due=std::make_unique<std::atomic<double>[]>((size_t)count);changedAt=std::make_unique<std::atomic<double>[]>((size_t)count);for(int i=0;i<count;++i){values[(size_t)i]=0;dirty[(size_t)i]=false;touched[(size_t)i]=0;due[(size_t)i]=0;changedAt[(size_t)i]=0;(*params)[i]->addListener(this);}}
 void detach(){if(params)for(auto* p:*params)p->removeListener(this);params=nullptr;}
 void clear(){any=false;for(int i=0;i<count;++i)dirty[(size_t)i]=false;}
 // Audio thread, at the start of processBlock: the changes applied for this block are due at its host time.
 void stamp(double at){if(!params||!awaiting.exchange(false,std::memory_order_acq_rel))return;for(int i=0;i<count;++i)if(dirty[(size_t)i].load(std::memory_order_acquire)&&due[(size_t)i].load(std::memory_order_relaxed)>=awaitingStamp)due[(size_t)i].store(at,std::memory_order_release);}
 bool hasDue(double now)const{if(!params||!any.load(std::memory_order_acquire))return false;for(int i=0;i<count;++i)if(dirty[(size_t)i].load(std::memory_order_acquire)&&isDue(i,now))return true;return false;}
 // fn(id, denormalised value), in parameter order, for the changes due at `now` (all of them by default); runs on the caller's thread.
 // One drain at a time: the note worker and the message thread both drain, and two drains could take two
 // successive values of one parameter and apply them in the wrong order (the older one last, so it stuck).
 // A drain that finds another one running returns at once; that one delivers, and later changes stay marked.
 template<class F> void drain(F&& fn,double now=awaitingStamp*2){if(!params||draining.exchange(true,std::memory_order_acquire))return;struct Done{std::atomic<bool>& flag;~Done(){flag.store(false,std::memory_order_release);}} done{draining};if(!any.exchange(false,std::memory_order_acq_rel))return;bool held=false;for(int i=0;i<count;++i){if(!dirty[(size_t)i].load(std::memory_order_acquire))continue;if(!isDue(i,now)){held=true;continue;}if(dirty[(size_t)i].exchange(false,std::memory_order_acq_rel))if(auto* p=dynamic_cast<juce::RangedAudioParameter*>((*params)[i]))fn(p->getParameterID(),p->convertFrom0to1(values[(size_t)i].load(std::memory_order_relaxed)));}if(held)any.store(true,std::memory_order_release);}
 bool recentlyTouched(int index,juce::uint32 ms)const{return index>=0&&index<count&&touched[(size_t)index]&&juce::Time::getMillisecondCounter()-touched[(size_t)index].load(std::memory_order_relaxed)<ms;}
private:
 bool isDue(int i,double now)const{const double at=due[(size_t)i].load(std::memory_order_acquire);return at<awaitingStamp?at<=now:now-changedAt[(size_t)i].load(std::memory_order_relaxed)>=unstampedLimitMs;}
 void parameterValueChanged(int i,float v)override{if((ignore&&ignore())||i<0||i>=count)return;const bool host=!juce::MessageManager::existsAndIsCurrentThread();values[(size_t)i].store(v,std::memory_order_relaxed);touched[(size_t)i].store(juce::jmax(1u,juce::Time::getMillisecondCounter()),std::memory_order_relaxed);changedAt[(size_t)i].store(juce::Time::getMillisecondCounterHiRes(),std::memory_order_relaxed);due[(size_t)i].store(host?awaitingStamp:0,std::memory_order_relaxed);if(host)awaiting.store(true,std::memory_order_release);dirty[(size_t)i].store(true,std::memory_order_release);any.store(true,std::memory_order_release);}
 void parameterGestureChanged(int,bool)override{}
 const juce::Array<juce::AudioProcessorParameter*>* params=nullptr;int count=0;std::atomic<bool> any{false},awaiting{false},draining{false};
 std::unique_ptr<std::atomic<float>[]> values;std::unique_ptr<std::atomic<bool>[]> dirty;std::unique_ptr<std::atomic<juce::uint32>[]> touched;std::unique_ptr<std::atomic<double>[]> due,changedAt;
};
// When a processBlock's first sample is handed out, in getMillisecondCounterHiRes milliseconds: the
// host's time for the block (exact when the host splits a block into sub-blocks), else now. A host
// whose system time is on another clock (more than a second away) is ignored.
inline double blockStartMs(juce::AudioPlayHead* head){const double now=juce::Time::getMillisecondCounterHiRes();if(head)if(auto position=head->getPosition())if(auto ns=position->getHostTimeNs()){const double at=double(*ns)/1e6;if(std::abs(at-now)<1000)return at;}return now;}
// How long after its block's host time a note of the host leaves, plus its offset in the block. An automated
// parameter change of the same block is due at the block's host time itself (ParameterInbox::stamp), and the
// thread that sends the notes sends the due parameter changes first: a step lock or lane value of a row is
// on the wire this much before the row's note at the least, and never after it.
constexpr double noteLeadMs=2.0;
// UI notifications are deliberate edits; automation feedback never fires onValueChange.
class ManualSliderAttachment {
 juce::Slider& slider;juce::ParameterAttachment attachment;
public:
 template<class Processor> ManualSliderAttachment(Processor& p,const std::string& id,juce::Slider& s)
 :slider(s),attachment(*p.state.getParameter(id),[&s](float value){s.setValue(value,juce::dontSendNotification);},nullptr){
  auto* param=p.state.getParameter(id);auto range=param->getNormalisableRange();s.setRange(range.start,range.end,range.interval);s.setSkewFactor(range.skew,range.symmetricSkew);
  s.onValueChange=[&p,id,&s]{p.editParameter(id,(int)std::round(s.getValue()));};attachment.sendInitialUpdate();
 }
 ~ManualSliderAttachment(){slider.onValueChange=nullptr;}
};
}
