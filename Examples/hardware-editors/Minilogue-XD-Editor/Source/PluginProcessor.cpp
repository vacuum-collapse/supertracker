#include "PluginProcessor.h"
#include "PluginEditor.h"
namespace {thread_local XDProcessor* feedback=nullptr;
 struct FeedbackGuard {XDProcessor* before;FeedbackGuard(XDProcessor* p):before(feedback){feedback=p;}~FeedbackGuard(){feedback=before;}};
 double now(){return juce::Time::getMillisecondCounterHiRes();}
 juce::MidiDeviceInfo match(const juce::Array<juce::MidiDeviceInfo>& list,const juce::String& name){for(auto& d:list)if(d.name==name)return d;for(auto& d:list)if(d.name.containsIgnoreCase(name))return d;return {};}
 juce::String luaString(const juce::String& text){juce::String r="\"";for(auto c:text){if(c=='"'||c=='\\')r+='\\';if(c>=32&&c<127)r+=juce::String::charToString(c);}return r+"\"";}
}
juce::AudioProcessorValueTreeState::ParameterLayout XDProcessor::makeLayout(){
 juce::AudioProcessorValueTreeState::ParameterLayout layout;auto init=xd::initialPatch();
 std::vector<const xd::Parameter*> ordered;
 for(const auto* id:{"cutoff","resonance","drive","keytrack","egIntensity","egTarget","lfoRate","lfoIntensity","vco1Level","vco2Level","multiLevel","ampAttack","ampDecay","ampSustain","ampRelease","voiceMode"})ordered.push_back(xd::find(id));
 for(auto& d:xd::parameters())if(std::find(ordered.begin(),ordered.end(),&d)==ordered.end())ordered.push_back(&d);
 for(auto* descriptor:ordered){auto& p=*descriptor;
  auto attr=juce::AudioParameterFloatAttributes().withStringFromValueFunction([id=p.id](float v,int){return juce::String(xd::find(id)->text((int)std::round(v)));});
  layout.add(std::make_unique<juce::AudioParameterFloat>(juce::ParameterID{p.id,1},juce::String(p.section+" "+p.name),juce::NormalisableRange<float>((float)p.minimum,(float)p.maximum,1.0f),(float)p.read(init),attr));
 }return layout;
}
XDProcessor::XDProcessor():AudioProcessor(BusesProperties().withOutput("Editor",juce::AudioChannelSet::stereo(),true)),state(*this,nullptr,"PARAMETERS",makeLayout()){
 inbox.ignore=[this]{return feedback==this;};inbox.attach(*this);baselineExtension.ready=[this]{return hasPatch();};baselineExtension.capture=[this]{return captureBasePatch();};baselineExtension.manual=[this](uint32_t id,double value){return setBaseParameter(id,value);};if(!editor::midiDisabled())startTimer(25);hostNoteWorker=std::make_unique<HostNoteWorker>(*this);if(!editor::midiDisabled())hostNoteWorker->startThread();
}
XDProcessor::~XDProcessor(){hostNotes=false;if(hostNoteWorker)hostNoteWorker->stopThread(2000);stopTimer();inbox.detach();closePorts();}
void XDProcessor::processBlock(juce::AudioBuffer<float>& buffer,juce::MidiBuffer& midi){
 ++hostBlocks;for(const auto event:midi)if(event.numBytes>0){const int type=event.data[0]&0xf0;if(type==0x80||type==0x90)++hostNotesReceived;else if(type==0xb0)++hostControllersReceived;}
 // Notes and automated parameter changes are timed from when this block is handed out (host time).
 const double base=editor::blockStartMs(getPlayHead());inbox.stamp(base);
 if(hostNotes.load(std::memory_order_relaxed)){
  const double rate=hostNoteRate.load(std::memory_order_relaxed);
  const int ch=hostNoteChannel.load(std::memory_order_relaxed);
  const auto generation=hostNoteGeneration.load(std::memory_order_relaxed);
  for(const auto event:midi){
   const auto* bytes=event.data;const int length=event.numBytes;
   if(length<2||length>3)continue;
   const int type=bytes[0]&0xf0;
   const bool allowed=type==0x80||type==0x90||type==0xa0||type==0xd0||type==0xe0
    ||type==0xb0;
   if(!allowed)continue;
   const auto write=hostNoteWrite.load(std::memory_order_relaxed);
   if(write-hostNoteRead.load(std::memory_order_acquire)>=hostNoteCapacity){++hostNoteGeneration;hostNotePanic=true;continue;}
   auto& note=hostNoteQueue[write%hostNoteCapacity];note.length=length;
   for(int i=0;i<length;++i)note.bytes[(size_t)i]=bytes[i];note.bytes[0]=(uint8_t)(type|(ch-1));
   note.generation=generation;
   // A parameter change of this block is due at `base`; its notes leave editor::noteLeadMs later, plus their offset.
   note.due=base+editor::noteLeadMs+1000.0*std::max(0,event.samplePosition)/rate;
   // Published by the release store below, so the worker holds this event until the first connection attempt.
   if(!active.load(std::memory_order_relaxed)){hostPortsPending.store(true,std::memory_order_relaxed);hostActivationRequested.store(true,std::memory_order_relaxed);}
   hostNoteWrite.store(write+1,std::memory_order_release);++hostEventsEnqueued;
  }
 }
 buffer.clear();midi.clear();
}
void XDProcessor::HostNoteWorker::run(){
 std::shared_ptr<juce::MidiOutput> previous;unsigned activeChannels=0;
 auto cleanup=[&]{if(previous)for(int ch=1;ch<=16;++ch)if(activeChannels&(1u<<(ch-1))){previous->sendMessageNow(juce::MidiMessage::controllerEvent(ch,64,0));previous->sendMessageNow(juce::MidiMessage::allNotesOff(ch));}activeChannels=0;};
 while(!threadShouldExit()){
  auto output=std::atomic_load(&owner.hostNoteOutput);
  if(output!=previous){cleanup();previous=output;}
  if(owner.hostNotePanic.exchange(false))cleanup();
  // The automated parameter changes due by now go out before the notes due by now (the same `t` for both): a
  // row's step lock or lane value is due before the row's note (processBlock), so it is sent before it.
  const double t=now();owner.sendDueHostEdits(t);
  auto read=owner.hostNoteRead.load(std::memory_order_relaxed);
  const auto write=owner.hostNoteWrite.load(std::memory_order_acquire);
  while(read!=write){
   const auto& note=owner.hostNoteQueue[read%hostNoteCapacity];
   const bool current=note.generation==owner.hostNoteGeneration.load();
   if(current&&owner.hostNotes.load()&&output&&note.due>t)break;
   if(current&&owner.hostNotes.load()&&!output&&owner.hostPortsPending.load())break;
   // The host's copy of a control the synth itself just sent is an echo: the synth already applied it.
   if(current&&owner.hostNotes.load()&&output&&editor::isEchoCandidate(note.bytes.data(),note.length)&&owner.controlEcho.consumeEcho(note.bytes.data(),note.length,now())){owner.hostNoteRead.store(++read,std::memory_order_release);continue;}
   if(current&&owner.hostNotes.load()&&output){juce::MidiMessage message(note.bytes.data(),note.length,0);output->sendMessageNow(message);++owner.hostEventsSent;
    if(message.isController()){
     ++owner.hostControllersSent;const int cc=message.getControllerNumber();
     bool patchControl=false;
     if(cc!=64&&cc!=120&&cc!=123){
      patchControl=cc==63||cc==99||cc==98||cc==6||xd::fromCC(cc,owner.snapshot());
     }
     if(patchControl){const juce::ScopedLock guard(owner.lock);if(owner.incoming.size()<4096)owner.incoming.push_back({message,false,true});}
    }
activeChannels|=1u<<(note.bytes[0]&15);}
   owner.hostNoteRead.store(++read,std::memory_order_release);
  }
  wait(1);
 }
 cleanup();
}
void XDProcessor::setHostNotesEnabled(bool enabled){
 if(hostNotes.exchange(enabled)&&!enabled){++hostNoteGeneration;hostNotePanic=true;}
 hostTraceDue=now()+1000;if(enabled)activate();updateHostDisplay(juce::AudioProcessor::ChangeDetails{}.withNonParameterStateChanged(true));
}
juce::AudioProcessorEditor* XDProcessor::createEditor(){activate();return new XDEditor(*this);}
void XDProcessor::activate(){if(!active.exchange(true)){initialReceive=true;nextDiscovery=0;}}
void XDProcessor::parameterChanged(const juce::String& id,float value){
 if(feedback==this)return;auto* p=xd::find(id.toStdString());if(!p)return;
 const juce::ScopedLock guard(lock);int v=(int)std::round(value);
 // No patch to edit yet: hold the edit and have the timer read the synth's edit buffer.
 if(!havePatch){held[p->id]=v;if(heldFetchAt.load()<=0)heldFetchAt=now()+100;return;}
 p->write(patch,v);transientFields.insert(p->id);pending[p->id]=v;localRevision[p->id]=++revision;lastLocalEdit=now();
 // Automation never writes MIDI from the host's audio thread.
}
void XDProcessor::editParameter(const std::string& id,int value){{const juce::ScopedLock guard(lock);if(auto* d=xd::find(id)){d->write(baseline,value);transientFields.insert(id);}}if(auto* p=state.getParameter(id)){p->beginChangeGesture();p->setValueNotifyingHost(p->convertTo0to1((float)value));p->endChangeGesture();}{const juce::ScopedLock guard(lock);transientFields.insert(id);}}
void XDProcessor::handleIncomingMidiMessage(juce::MidiInput* source,const juce::MidiMessage& msg){
 // The synth's own controls are remembered so their host copies are not sent back (echo).
 if(editor::isEchoCandidate(msg.getRawData(),msg.getRawDataSize())&&!source->getName().containsIgnoreCase("Electra"))controlEcho.heard(msg.getRawData(),msg.getRawDataSize(),now());
 // Performance controls are never patch edits: no parameter, no patch re-read.
 if(editor::isPerformanceMessage(msg.getRawData(),msg.getRawDataSize()))return;
 if(!msg.isSysEx()&&!msg.isController()&&!msg.isProgramChange())return;
 const juce::ScopedLock guard(lock);if(incoming.size()<4096)incoming.push_back({msg,source->getName().containsIgnoreCase("Electra Port 1")});
}
void XDProcessor::getStateInformation(juce::MemoryBlock& dest){
 drainHostEdits();
 const juce::ScopedLock guard(lock);juce::ValueTree root=preservedState.isValid()?preservedState.createCopy():juce::ValueTree("MINILOGUE_XD_EDITOR");root.setProperty("version",1,nullptr);
 root.setProperty("patch",(havePatch?juce::MemoryBlock(baseline.data(),baseline.size()).toBase64Encoding():juce::String{}),nullptr);root.setProperty("havePatch",havePatch,nullptr);
 root.setProperty("input",inName,nullptr);root.setProperty("output",outName,nullptr);root.setProperty("channel",midiChannel,nullptr);
 root.setProperty("hostNotes",hostNotes.load(),nullptr);root.setProperty("electra",useElectra,nullptr);root.setProperty("externalRouter",externalRouter,nullptr);root.setProperty("autoRestore",autoRestore,nullptr);root.setProperty("program",programNumber,nullptr);
 // Patch bytes are the sole source of truth; this prevents stale host parameter trees replacing received data.
 juce::MemoryOutputStream stream(dest,false);root.writeToStream(stream);
}
void XDProcessor::setStateInformation(const void* data,int size){
 auto root=juce::ValueTree::readFromData(data,(size_t)size);if(!root.hasType("MINILOGUE_XD_EDITOR")||(int)root["version"]!=1)return;
 juce::MemoryBlock raw;if(!raw.fromBase64Encoding(root["patch"].toString()))return;
 xd::Patch restored=xd::initialPatch();if(raw.getSize()){if(raw.getSize()!=restored.size())return;std::memcpy(restored.data(),raw.getData(),restored.size());}else if((bool)root.getProperty("havePatch",false))return;if(!xd::valid(restored))return;
 {const juce::ScopedLock guard(lock);preservedState=root.createCopy();inName=root.getProperty("input",XD_DEFAULT_MIDI_PORT);outName=root.getProperty("output",XD_DEFAULT_MIDI_PORT);midiChannel=juce::jlimit(1,16,(int)root.getProperty("channel",1));
 hostNotes=root.getProperty("hostNotes",false);hostNoteChannel=midiChannel;useElectra=root.getProperty("electra",true);externalRouter=root.getProperty("externalRouter",false);autoRestore=root.getProperty("autoRestore",true);programNumber=juce::jlimit(0,500,(int)root.getProperty("program",0));
 pending.clear();localRevision.clear();transientFields.clear();incoming.clear();held.clear();heldFetchAt=0;heldBackoff=firstHeldBackoff;restorePending=false;restoreProgramSelected=false;sendPending=false;reopenNeeded=true;bulkDirty=false;awaitingDump=false;awaitingAck=false;verifyPending=false;havePatch=root.getProperty("havePatch",false);patch=restored;baseline=restored;transientFields.clear();receiveAt=0;sendAt=now()+450;restoreAttempts=0;}
 {FeedbackGuard guard(this);for(auto& p:xd::parameters())if(auto* hp=state.getParameter(p.id))hp->setValueNotifyingHost(hp->convertTo0to1((float)p.read(restored)));}
 active=true;initialReceive=false;nextDiscovery=0;
 if(hasPatch()){active=true;initialReceive=false;restoreRequired=autoRestore;restorePending=autoRestore;nextDiscovery=0;setStatus(autoRestore?"Project patch ready - waiting to restore":"Project patch loaded - automatic restore is off");trace("Loaded project state: "+name());}
}
void XDProcessor::applyPatch(const xd::Patch& p,bool notify){
 {const juce::ScopedLock guard(lock);auto nextBase=p;for(const auto& id:transientFields)if(auto* d=xd::find(id))d->write(nextBase,d->read(baseline));baseline=nextBase;patch=p;havePatch=true;}
 FeedbackGuard guard(this);for(auto& d:xd::parameters())if(auto* hp=state.getParameter(d.id)){float v=hp->convertTo0to1((float)d.read(p));if(std::abs(hp->getValue()-v)>0.00001f){if(notify)hp->setValueNotifyingHost(v);else hp->setValue(v);}}
 updateHostDisplay(juce::AudioProcessor::ChangeDetails{}.withNonParameterStateChanged(true));
}
void XDProcessor::updateParameterFromMidi(const xd::Parameter& p,int v,bool transient){
 v=std::clamp(v,p.minimum,p.maximum);{const juce::ScopedLock guard(lock);if(transient)transientFields.insert(p.id);else if(!transientFields.count(p.id)){p.write(baseline,v);transientFields.erase(p.id);}p.write(patch,v);}
 FeedbackGuard guard(this);if(auto* hp=state.getParameter(p.id))hp->setValueNotifyingHost(hp->convertTo0to1((float)v));
}
void XDProcessor::closePorts(){
 if(hostNoteWorker)hostNoteWorker->stopThread(2000);
 ++hostNoteGeneration;std::atomic_store(&hostNoteOutput,std::shared_ptr<juce::MidiOutput>{});
 if(synthInput)synthInput->stop();if(electraInput)electraInput->stop();synthInput.reset();electraInput.reset();synthOutput.reset();electraOutput.reset();electraCtrl.reset();
 if(electraForwardLease){electraForwardLease->exit();electraForwardLease.reset();}
 if(leaseHeld&&portLease)portLease->exit();leaseHeld=false;portLease.reset();synthInID.clear();synthOutID.clear();electraInID.clear();electraOutID.clear();electraCtrlID.clear();
}
void XDProcessor::openPorts(){
 if(editor::midiDisabled())return;
 auto ins=juce::MidiInput::getAvailableDevices(),outs=juce::MidiOutput::getAvailableDevices();auto in=match(ins,inputPort()),out=match(outs,outputPort());
 if(synthInput&&in.identifier!=synthInID){synthInput->stop();synthInput.reset();}
 if(synthOutput&&out.identifier!=synthOutID){if(hostNoteWorker)hostNoteWorker->stopThread(2000);++hostNoteGeneration;std::atomic_store(&hostNoteOutput,std::shared_ptr<juce::MidiOutput>{});synthOutput.reset();if(hasPatch()&&autoRestoreEnabled()){restoreRequired=true;restorePending=true;restoreProgramSelected=false;sendAt=now()+300;}}
 if(out.identifier.isEmpty()&&leaseHeld){if(synthInput)synthInput->stop();synthInput.reset();portLease->exit();leaseHeld=false;portLease.reset();}
 if(!leaseHeld&&!out.identifier.isEmpty()){
  portLease=std::make_unique<juce::InterProcessLock>("StudioTools-MXD-"+outputPort()+"-"+juce::String(channel()));leaseHeld=portLease->enter(0);
  if(!leaseHeld){setStatus("Another editor is using this MIDI output. Close it, then reconnect.");return;}
 }
 if(!synthInput&&!in.identifier.isEmpty()&&leaseHeld){synthInput=juce::MidiInput::openDevice(in.identifier,this);synthInID=in.identifier;if(synthInput)synthInput->start();}
 if(!synthOutput&&!out.identifier.isEmpty()&&leaseHeld){synthOutput=juce::MidiOutput::openDevice(out.identifier);std::atomic_store(&hostNoteOutput,synthOutput);if(synthOutput&&hostNoteWorker&&!hostNoteWorker->isThreadRunning())if(!editor::midiDisabled())hostNoteWorker->startThread();synthOutID=out.identifier;trace("Opened "+in.name+" / "+out.name);if(initialReceive){receiveAt=now()+200;initialReceive=false;}{const juce::ScopedLock guard(lock);if(!held.empty()&&!havePatch){heldFetchAt=now()+300;heldBackoff=firstHeldBackoff;}}}
 if(!synthOutput||!synthInput){if(electraForwardLease){electraForwardLease->exit();electraForwardLease.reset();}setStatus("Offline - waiting for "+outputPort()+". The project patch is preserved.");return;}
 if(electraEnabled()&&!routerEnabled()&&!electraForwardLease){
  auto lease=std::make_unique<juce::InterProcessLock>("StudioTools-MXD-Electra-forward-"+outputPort()+"-"+juce::String(channel()));
  if(lease->enter(0))electraForwardLease=std::move(lease);
 }
 if(electraEnabled()){
  auto ein=match(ins,"Electra Port 1"),eout=match(outs,"Electra Port 1"),ctrl=match(outs,"Electra CTRL");
  if(electraInput&&electraInID!=ein.identifier){electraInput->stop();electraInput.reset();}
  if(electraOutput&&electraOutID!=eout.identifier)electraOutput.reset();if(electraCtrl&&electraCtrlID!=ctrl.identifier)electraCtrl.reset();
  if(!electraInput&&!ein.identifier.isEmpty()){electraInput=juce::MidiInput::openDevice(ein.identifier,this);electraInID=ein.identifier;if(electraInput)electraInput->start();}
  if(!electraOutput&&!eout.identifier.isEmpty()){electraOutput=juce::MidiOutput::openDevice(eout.identifier);electraOutID=eout.identifier;if(hasPatch())infoAt=now()+500;}
  if(!electraCtrl&&!ctrl.identifier.isEmpty()){electraCtrl=juce::MidiOutput::openDevice(ctrl.identifier);electraCtrlID=ctrl.identifier;}
 }
}
void XDProcessor::sendNow(const juce::MidiMessage& msg){if(editor::midiDisabled())return;if(synthOutput){synthOutput->sendMessageNow(msg);++txCount;}}
void XDProcessor::sendRequest(){
 if(!synthOutput)return;auto data=xd::request(channel());sendNow(juce::MidiMessage::createSysExMessage(data.data(),(int)data.size()));
 {const juce::ScopedLock guard(lock);requestRevision=revision;}
 awaitingDump=true;deadline=now()+3500;++requestAttempts;trace("Request current patch");
}
void XDProcessor::sendFullPatch(){
 if(!synthOutput||!hasPatch())return;auto data=xd::dump(snapshot(),channel());sendNow(juce::MidiMessage::createSysExMessage(data.data(),(int)data.size()));
 awaitingAck=true;awaitingDump=false;deadline=now()+2500;verifyPending=true;receiveAt=now()+900;bulkDirty=false;sendAt=0;sendElectraSnapshot();trace("Sent edit buffer: "+name());setStatus("Sending patch to the minilogue...");
}
void XDProcessor::sendElectra(const xd::Parameter& p,int value){
 if(!electraOutput||p.cc<0||!p.isSelected(snapshot()))return;
 if(p.maximum==1023){electraOutput->sendMessageNow(juce::MidiMessage::controllerEvent(1,63,value&7));++electraTxCount;}
 electraOutput->sendMessageNow(juce::MidiMessage::controllerEvent(1,p.cc,p.encodeCC(value)));++electraTxCount;if(p.id=="cutoff")infoAt=now()+60;
}
void XDProcessor::sendElectraSnapshot(){auto p=snapshot();for(auto& d:xd::parameters())if(d.cc>=0&&d.isSelected(p))sendElectra(d,d.read(p));infoAt=now()+50;}
void XDProcessor::sendElectraInfo(){
 if(!electraCtrl)return;auto p=snapshot();auto code="if electraPatchFeedback then electraPatchFeedback(\"minilogue\","+luaString(juce::String(xd::patchName(p)))+","+juce::String(program())+","+juce::String(xd::find("cutoff")->read(p))+") end";
 std::vector<uint8_t> data{0,0x21,0x45,8,13};auto text=code.toStdString();data.insert(data.end(),text.begin(),text.end());electraCtrl->sendMessageNow(juce::MidiMessage::createSysExMessage(data.data(),(int)data.size()));++electraTxCount;
}
void XDProcessor::ingest(const Incoming& in){
 auto& m=in.message;auto& decoder=in.host?hostDecoder:in.electra?electraDecoder:synthDecoder;
 if(m.isSysEx()){
  auto* d=m.getSysExData();int n=m.getSysExDataSize();
  if(n<6||d[0]!=0x42||d[1]!=(uint8_t)(0x30+channel()-1)||d[2]!=0||d[3]!=1||d[4]!=0x51)return;
  if(in.electra){if(!routerEnabled())sendNow(m);return;}
  ++rxCount;lastSeen=now();
  if(d[5]==0x23){awaitingAck=false;setStatus("Synth accepted the patch - checking readback...");return;}
  if(d[5]>=0x24&&d[5]<=0x2f){awaitingAck=false;verifyPending=false;setStatus("Synth rejected the transfer ("+juce::String::toHexString(d[5])+"). Press Receive to retry.");trace("Transfer NAK "+juce::String::toHexString(d[5]));return;}
  auto received=xd::parseDump(d,(size_t)n,channel());if(!received)return;
  if(restorePending||awaitingAck)return;
  auto full=*received;
  {const juce::ScopedLock guard(lock);if(awaitingDump){for(auto& p:xd::parameters())if(localRevision[p.id]>requestRevision)p.write(full,p.read(patch));}for(auto& e:pending)if(auto* p=xd::find(e.first))p->write(full,e.second);}
  auto intended=snapshot();bool matches=full==intended;
  if(verifyPending&&!matches){verifyPending=false;awaitingDump=false;restoreRequired=false;setStatus("Readback differs - project patch preserved. Receive accepts synth; Send retries.");trace("Readback mismatch; preserved project patch");return;}
  // Edits held while no patch was cached go on top of the patch just read: live in the patch and the host's parameters
  // and pending for the synth, while the base stays what the synth sent.
  std::map<std::string,int> heldNow;{const juce::ScopedLock guard(lock);heldNow.swap(held);for(auto it=heldNow.begin();it!=heldNow.end();){auto* p=xd::find(it->first);if(!p||p->read(full)==it->second)it=heldNow.erase(it);else{p->write(full,it->second);++it;}}}
  heldFetchAt=0;heldBackoff=firstHeldBackoff;
  applyPatch(full);
  if(!heldNow.empty()){const juce::ScopedLock guard(lock);for(auto& e:heldNow){auto* p=xd::find(e.first);p->write(baseline,p->read(*received));transientFields.insert(e.first);pending[e.first]=e.second;localRevision[e.first]=++revision;}lastLocalEdit=now();}
  awaitingDump=false;requestAttempts=0;lastDump=now();sendElectraSnapshot();
  if(verifyPending){verifyPending=false;restoreRequired=false;setStatus(matches?"Synced - project patch restored and verified":"Synced - received the synth's patch after transfer");trace(matches?"Readback verified byte-for-byte":"Readback received (synth normalized values)");}else setStatus(electraEnabled()?"Synced - minilogue + project / Electra feedback enabled":"Synced - minilogue + project");if(!heldNow.empty())setStatus("Synced - "+juce::String((int)heldNow.size())+(heldNow.size()==1?" held edit":" held edits")+" applied on top of the synth's patch");trace("Received "+name());return;
 }
 int expectedChannel=in.electra?1:channel();if(m.getChannel()!=expectedChannel)return;
 if(in.electra)++electraRxCount;else if(!in.host){++rxCount;lastSeen=now();}
 // The existing router forwards Electra's edits. The editor only observes them in that mode.
 if(in.electra&&!routerEnabled()){auto forwarded=m;forwarded.setChannel(channel());sendNow(forwarded);}
 if(restorePending||awaitingAck)return;
 if(m.isProgramChange()){
  int number=decoder.bank*100+m.getProgramChangeNumber()+1;if(number<=500){const juce::ScopedLock guard(lock);programNumber=number;held.clear();pending.clear();localRevision.clear();transientFields.clear();bulkDirty=false;awaitingDump=false;verifyPending=false;receiveAt=now()+500;requestAttempts=0;setStatus("Loading P"+juce::String(number)+" - waiting for patch...");}return;
 }
 if(!m.isController())return;int cc=m.getControllerNumber(),v=m.getControllerValue();
 // Hardware CC values are quantized, and some switch transmit encodings differ
 // from their receive encodings. Read the canonical edit buffer after the gesture.
 receiveAt=now()+650;requestAttempts=0;
 if(cc==32){decoder.bank=juce::jlimit(0,4,v);return;}
 if(cc==63){decoder.lower=v;decoder.lowerTime=now();return;}
 if(cc==99){decoder.nrpnMsb=v;return;}if(cc==98){decoder.nrpnLsb=v;return;}
 int low=now()-decoder.lowerTime<150?decoder.lower:0;decoder.lowerTime=0;decoder.lower=0;
 const xd::Parameter* param=nullptr;int raw=v;
 if(cc==6&&decoder.nrpnMsb==0){
  int nr=decoder.nrpnLsb;
  if(nr>=1&&nr<=12){auto p=snapshot();p[(size_t)nr+3]=(uint8_t)v;{const juce::ScopedLock guard(lock);patch=p;if(!in.host)baseline[(size_t)nr+3]=(uint8_t)v;}infoAt=now()+75;updateHostDisplay(juce::AudioProcessor::ChangeDetails{}.withNonParameterStateChanged(true));return;}
  param=xd::fromNRPN(nr);if(param){raw=param->nrpnBits>7?(v<<3)|(low&7):v;if(param->id=="microTuning"&&raw>=112&&raw<=123)raw+=16;if(param->id=="programLevel")raw+=12;}
 }else {param=xd::fromCC(cc,snapshot());if(param)raw=param->maximum==1023?(v<<3)|(low&7):param->decodeCC(v);}
 if(param){if(in.electra){const juce::ScopedLock guard(lock);transientFields.erase(param->id);}if(in.host){const juce::ScopedLock guard(lock);localRevision[param->id]=++revision;lastLocalEdit=now();}updateParameterFromMidi(*param,raw,in.host);if(in.electra){const juce::ScopedLock guard(lock);transientFields.insert(param->id);}if(!in.electra)sendElectra(*param,raw);if(param->id=="multiType"||param->id=="modType")sendElectraSnapshot();if(param->id=="cutoff")infoAt=now()+70;}
}
void XDProcessor::drainHostEdits(){inbox.drain([this](const juce::String& id,float v){parameterChanged(id,v);},now());}
// Note worker, every millisecond: automated parameter changes go out when due, from this thread, so
// stepped parameters stay in time with the notes. Edits that need a patch transfer or a mode switch
// stay pending for the timer, as do all edits while a transfer is in progress.
void XDProcessor::sendDueHostEdits(double t){
 auto output=std::atomic_load(&hostNoteOutput);
 if(!output||!active.load()||restorePending.load()||sendPending.load()||awaitingAck.load()||bulkDirty.load()||!inbox.hasDue(t))return;
 inbox.drain([this](const juce::String& id,float v){parameterChanged(id,v);},t);
 // Taking edits from pending and sending them is one step against the timer's own edit sends: otherwise the
 // timer could send a newer value of a parameter before this thread sent the older one it had already taken.
 const juce::ScopedLock sending(editSend);
 std::map<std::string,int> edits;
 {const juce::ScopedLock guard(lock);for(auto it=pending.begin();it!=pending.end();){if(it->first!="multiType" && it->first!="modType"){edits.insert(*it);it=pending.erase(it);}else ++it;}}
 if(edits.empty())return;
 const auto p=snapshot();const int ch=channel();
 for(auto& e:edits)if(auto* d=xd::find(e.first)){
  const auto messagesOut=xd::midiFor(*d,e.second,ch,p);
  // Back to the timer, unless a newer value arrived meanwhile (insert keeps it).
  if(messagesOut.empty()){const juce::ScopedLock guard(lock);pending.insert(e);continue;}
  for(auto cc:messagesOut)output->sendMessageNow(juce::MidiMessage::controllerEvent(ch,cc[0],cc[1]));
  const juce::ScopedLock guard(lock);electraPending[e.first]=e.second;
 }
}
void XDProcessor::timerCallback(){
 drainHostEdits();
 if(hostActivationRequested.exchange(false)&&hostNotes.load()&&!active){activate();trace("Host MIDI activated the hardware connection (no editor or project state had)");}
 if(!active)return;double t=now();
 const auto received=hostNotesReceived.load()+hostControllersReceived.load(),sent=hostEventsSent.load();const double due=hostTraceDue.load();
 if(t-hostLastTrace>=1000&&((due>0&&t>=due)||received!=hostLastReceived||sent!=hostLastSent)){
  hostLastTrace=t;hostLastReceived=received;hostLastSent=sent;if(due>0&&t>=due)hostTraceDue=0;
  trace("Host MIDI: enabled="+juce::String(hostNotes.load()?1:0)+" blocks="+juce::String((juce::int64)hostBlocks.load())+" receivedNotes="+juce::String((juce::int64)hostNotesReceived.load())+" receivedCC="+juce::String((juce::int64)hostControllersReceived.load())+" sentCC="+juce::String((juce::int64)hostControllersSent.load())+" enqueued="+juce::String((juce::int64)hostEventsEnqueued.load())+" sent="+juce::String((juce::int64)sent)+" worker="+juce::String(hostNoteWorker&&hostNoteWorker->isThreadRunning()?1:0)+" output="+juce::String(std::atomic_load(&hostNoteOutput)?1:0)+" channel="+juce::String(hostNoteChannel.load()));
 }

 if(reopenNeeded.exchange(false))closePorts();
 if(t>=nextDiscovery){nextDiscovery=t+1200;openPorts();}
 hostPortsPending=false;
 if(!synthOutput||!synthInput)return;
 std::deque<Incoming> messages;{const juce::ScopedLock guard(lock);messages.swap(incoming);}for(auto& m:messages)ingest(m);
 if(restorePending&&t>=sendAt){
  if(program()>0&&!restoreProgramSelected.exchange(true)){sendProgramSelection(program());sendAt=t+550;return;}
  restorePending=false;sendPending=false;{const juce::ScopedLock guard(lock);pending.clear();}++restoreAttempts;sendFullPatch();return;
 }
 if(sendPending&&t>=sendAt){sendPending=false;{const juce::ScopedLock guard(lock);pending.clear();}sendFullPatch();return;}
 // Held edits need a patch: read the synth's edit buffer for them. A read request only; nothing stored is sent.
 if(heldFetchAt>0&&t>=heldFetchAt){
  bool waiting;{const juce::ScopedLock guard(lock);waiting=!held.empty()&&!havePatch;}
  if(!waiting)heldFetchAt=0;
  else if(!sendPending&&!awaitingAck&&!awaitingDump&&!receivePending&&receiveAt<=0){heldFetchAt=0;receiveAt=t;requestAttempts=0;setStatus("Reading the synth's current patch");}
 }
 if(receivePending){receivePending=false;receiveAt=t+50;requestAttempts=0;}
 if(infoAt>0&&t>=infoAt){infoAt=0;sendElectraInfo();}
 if(awaitingAck){if(t>deadline){awaitingAck=false;setStatus("No transfer acknowledgement - requesting readback");}else return;}
 {std::map<std::string,int> sent;{const juce::ScopedLock guard(lock);sent.swap(electraPending);}for(auto& e:sent)if(auto* d=xd::find(e.first))sendElectra(*d,e.second);}
 {const juce::ScopedLock sending(editSend); // see sendDueHostEdits
 std::map<std::string,int> edits;{const juce::ScopedLock guard(lock);edits.swap(pending);}
 if(!edits.empty()){
  auto p=snapshot();bool dynamic=false;
  for(const auto* id:{"multiType","modType"}){auto found=edits.find(id);if(found!=edits.end()){auto* d=xd::find(id);for(auto cc:xd::midiFor(*d,found->second,channel(),p))sendNow(juce::MidiMessage::controllerEvent(channel(),cc[0],cc[1]));sendElectra(*d,found->second);dynamic=true;edits.erase(found);}}
  for(auto& e:edits)if(auto* d=xd::find(e.first)){
   auto messagesOut=xd::midiFor(*d,e.second,channel(),p);
   if(messagesOut.empty()){bulkDirty=true;bulkAt=t+350;}
   else {for(auto cc:messagesOut)sendNow(juce::MidiMessage::controllerEvent(channel(),cc[0],cc[1]));sendElectra(*d,e.second);}
   if(d->id=="multiType"||d->id=="modType")dynamic=true;
  }if(dynamic)sendElectraSnapshot();
 }}
 if(bulkDirty&&t>=bulkAt){sendFullPatch();return;}
 if(receiveAt>0&&t>=receiveAt){receiveAt=0;sendRequest();}
 if(awaitingDump&&t>deadline){awaitingDump=false;if(requestAttempts<3){receiveAt=t+400;}else {requestAttempts=0;verifyPending=false;setStatus("No patch reply - check synth MIDI channel and Rx/Tx settings");trace("Patch request timed out");{bool waiting;{const juce::ScopedLock guard(lock);waiting=!held.empty()&&!havePatch;}if(waiting){heldFetchAt=t+heldBackoff;heldBackoff=std::min(heldBackoff*2,lastHeldBackoff);}}if(restoreRequired){restorePending=true;restoreProgramSelected=false;sendAt=t+5000;setStatus("Waiting for the synth - saved project patch will restore when it responds");}}}
}
void XDProcessor::receivePatch(){activate();restoreRequired=false;restorePending=false;sendPending=false;bulkDirty=false;awaitingDump=false;awaitingAck=false;verifyPending=false;{const juce::ScopedLock guard(lock);pending.clear();localRevision.clear();transientFields.clear();}receivePending=true;setStatus("Receiving current synth patch...");}
void XDProcessor::sendPatch(){activate();if(hasPatch()){sendAt=now()+50;sendPending=true;setStatus("Project patch queued for the synth");}}
void XDProcessor::sendProgramSelection(int number){int zero=number-1;sendNow(juce::MidiMessage::controllerEvent(channel(),0,0));sendNow(juce::MidiMessage::controllerEvent(channel(),32,zero/100));sendNow(juce::MidiMessage::programChange(channel(),zero%100));
 if(electraOutput){electraOutput->sendMessageNow(juce::MidiMessage::controllerEvent(1,32,zero/100));electraOutput->sendMessageNow(juce::MidiMessage::programChange(1,zero%100));}
}
void XDProcessor::loadProgram(int number){activate();if(!synthOutput)return;number=juce::jlimit(1,500,number);restoreRequired=false;restorePending=false;sendPending=false;bulkDirty=false;sendProgramSelection(number);
 {const juce::ScopedLock guard(lock);programNumber=number;held.clear();pending.clear();localRevision.clear();transientFields.clear();}receiveAt=now()+550;requestAttempts=0;awaitingDump=false;verifyPending=false;setStatus("Loading P"+juce::String(number));
}
void XDProcessor::renamePatch(const juce::String& newName){auto p=snapshot();xd::setName(p,newName.toStdString());{const juce::ScopedLock guard(lock);xd::setName(baseline,newName.toStdString());patch=p;havePatch=true;held.clear();bulkDirty=true;bulkAt=now()+350;}updateHostDisplay(juce::AudioProcessor::ChangeDetails{}.withNonParameterStateChanged(true));infoAt=now()+100;}
bool XDProcessor::importPatch(const juce::File& file){juce::MemoryBlock bytes;if(!file.loadFileAsData(bytes))return false;auto* data=(const uint8_t*)bytes.getData();size_t size=bytes.getSize();std::optional<xd::Patch> p;if(size==1024){xd::Patch raw;std::memcpy(raw.data(),data,1024);if(xd::valid(raw))p=raw;}else if(size>2&&data[0]==0xf0&&data[size-1]==0xf7)p=xd::parseDump(data+1,size-2);if(!p)return false;{const juce::ScopedLock guard(lock);pending.clear();localRevision.clear();transientFields.clear();held.clear();programNumber=0;}applyPatch(*p);sendPatch();return true;}
bool XDProcessor::exportPatch(const juce::File& file){if(!hasPatch())return false;auto d=xd::dump(snapshot(),channel());d.insert(d.begin(),0xf0);d.push_back(0xf7);return file.replaceWithData(d.data(),d.size());}
void XDProcessor::reconnect(){hostTraceDue=now()+1000;closePorts();nextDiscovery=0;activate();if(hasPatch()&&autoRestoreEnabled()){restoreRequired=true;restorePending=true;restoreProgramSelected=false;sendAt=now()+300;}else receivePending=true;}
void XDProcessor::setConnection(const juce::String& in,const juce::String& out,int ch,bool electra,bool router){{const juce::ScopedLock guard(lock);inName=in;outName=out;midiChannel=juce::jlimit(1,16,ch);hostNoteChannel=midiChannel;useElectra=electra;externalRouter=router;}updateHostDisplay(juce::AudioProcessor::ChangeDetails{}.withNonParameterStateChanged(true));reconnect();}
void XDProcessor::setAutoRestore(bool value){{const juce::ScopedLock guard(lock);autoRestore=value;}updateHostDisplay(juce::AudioProcessor::ChangeDetails{}.withNonParameterStateChanged(true));}
juce::String XDProcessor::status()const{const juce::ScopedLock g(lock);if(held.empty())return statusText;
 const char* why=!active.load()?"the editor is offline (open it or play a note)":!synthOutput||!synthInput?"the synth is not connected":awaitingDump.load()||receiveAt.load()>0?"reading the synth's patch":"waiting to read the synth's patch";
 return statusText+" | "+juce::String((int)held.size())+(held.size()==1?" edit":" edits")+" held, not sent yet: no patch read; "+why;}
juce::String XDProcessor::name()const{const juce::ScopedLock g(lock);return havePatch?juce::String(xd::patchName(patch)):"Receive a patch";}
juce::String XDProcessor::inputPort()const{const juce::ScopedLock g(lock);return inName;}
juce::String XDProcessor::outputPort()const{const juce::ScopedLock g(lock);return outName;}
int XDProcessor::channel()const{const juce::ScopedLock g(lock);return midiChannel;}
int XDProcessor::program()const{const juce::ScopedLock g(lock);return programNumber;}
bool XDProcessor::electraEnabled()const{const juce::ScopedLock g(lock);return useElectra;}
bool XDProcessor::routerEnabled()const{const juce::ScopedLock g(lock);return externalRouter;}
bool XDProcessor::autoRestoreEnabled()const{const juce::ScopedLock g(lock);return autoRestore;}
bool XDProcessor::hasPatch()const{const juce::ScopedLock g(lock);return havePatch;}
bool XDProcessor::connected()const{return synthInput&&synthOutput&&lastSeen>0;}
xd::Patch XDProcessor::snapshot()const{const_cast<XDProcessor*>(this)->drainHostEdits();const juce::ScopedLock g(lock);return patch;}
int XDProcessor::parameterValue(const std::string& id)const{if(auto* p=xd::find(id))return p->read(snapshot());return 0;}
void XDProcessor::setStatus(const juce::String& s){const juce::ScopedLock g(lock);statusText=s;}
void XDProcessor::trace(const juce::String& s){auto file=juce::File::getSpecialLocation(juce::File::userHomeDirectory).getChildFile("Library/Logs/Minilogue XD Editor.log");if(file.getSize()>300000)file.deleteFile();file.appendText(juce::Time::getCurrentTime().toISO8601(true)+" "+s+"\n");}
juce::String XDProcessor::diagnosticJson()const{juce::DynamicObject::Ptr o=new juce::DynamicObject();o->setProperty("hostNotes",hostNotes.load());o->setProperty("hostControllersReceived",(juce::int64)hostControllersReceived.load());o->setProperty("hostControllersSent",(juce::int64)hostControllersSent.load());o->setProperty("hostBlocks",(juce::int64)hostBlocks.load());o->setProperty("hostNotesReceived",(juce::int64)hostNotesReceived.load());o->setProperty("hostEventsEnqueued",(juce::int64)hostEventsEnqueued.load());o->setProperty("hostEventsSent",(juce::int64)hostEventsSent.load());o->setProperty("hostWorkerRunning",hostNoteWorker&&hostNoteWorker->isThreadRunning());o->setProperty("hostOutputReady",(bool)std::atomic_load(&hostNoteOutput));o->setProperty("hostChannel",hostNoteChannel.load());o->setProperty("patch",name());o->setProperty("cutoff",parameterValue("cutoff"));o->setProperty("status",status());o->setProperty("rx",(juce::int64)rxCount);o->setProperty("tx",(juce::int64)txCount);o->setProperty("electraRx",(juce::int64)electraRxCount);o->setProperty("electraTx",(juce::int64)electraTxCount);o->setProperty("parameters",(int)xd::parameters().size());return juce::JSON::toString(juce::var(o.get()));}
juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter(){return new XDProcessor();}

bool XDProcessor::captureBasePatch(){drainHostEdits();{const juce::ScopedLock guard(lock);if(!havePatch)return false;baseline=patch;for(const auto& d:xd::parameters())transientFields.insert(d.id);}
 // Outside the lock: the host may synchronise with its audio thread while handling this.
 updateHostDisplay(juce::AudioProcessor::ChangeDetails{}.withNonParameterStateChanged(true));return true;}
bool XDProcessor::setBaseParameter(uint32_t id,double value){const juce::ScopedLock guard(lock);if(!havePatch)return false;for(const auto& d:xd::parameters())if(juce::VST3ClientExtensions::convertJuceParameterId(d.id)==id){auto* p=state.getParameter(d.id);if(!p)return false;d.write(baseline,(int)std::round(p->convertFrom0to1((float)std::clamp(value,0.0,1.0))));transientFields.insert(d.id);return true;}return false;}
