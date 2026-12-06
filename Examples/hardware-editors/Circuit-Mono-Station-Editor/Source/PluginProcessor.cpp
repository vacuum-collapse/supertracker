#include "PluginProcessor.h"
#include "PluginEditor.h"
namespace {thread_local CMSProcessor* feedback=nullptr;
 struct FeedbackGuard {CMSProcessor* before;FeedbackGuard(CMSProcessor* p):before(feedback){feedback=p;}~FeedbackGuard(){feedback=before;}};
 double now(){return juce::Time::getMillisecondCounterHiRes();}
 juce::MidiDeviceInfo match(const juce::Array<juce::MidiDeviceInfo>& list,const juce::String& name){for(auto& d:list)if(d.name==name)return d;for(auto& d:list)if(d.name.containsIgnoreCase(name))return d;return {};}
 juce::String luaString(const juce::String& text){juce::String r="\"";for(auto c:text){if(c=='"'||c=='\\')r+='\\';if(c>=32&&c<127)r+=juce::String::charToString(c);}return r+"\"";}
}
juce::AudioProcessorValueTreeState::ParameterLayout CMSProcessor::makeLayout(){
 juce::AudioProcessorValueTreeState::ParameterLayout layout;auto init=cms::initialPatch();
 std::vector<const cms::Parameter*> ordered;
 for(const auto* id:{"cutoff","resonance","filterShape","filterSlope","overdrive","keyTracking","distortion","distortionType","osc1Level","osc2Level","subLevel","noiseLevel","attack","decay","sustain","release"})ordered.push_back(cms::find(id));
 for(auto& d:cms::parameters())if(std::find(ordered.begin(),ordered.end(),&d)==ordered.end())ordered.push_back(&d);
 for(auto* descriptor:ordered){auto& p=*descriptor;
  if(p.id=="category")continue;
  auto attr=juce::AudioParameterFloatAttributes().withStringFromValueFunction([id=p.id](float v,int){return juce::String(cms::find(id)->text((int)std::round(v)));});
  layout.add(std::make_unique<juce::AudioParameterFloat>(juce::ParameterID{p.id,1},juce::String(p.section+" "+p.name),juce::NormalisableRange<float>((float)p.minimum,(float)p.maximum,1.0f),(float)p.read(init),attr));
 }return layout;
}
CMSProcessor::CMSProcessor():AudioProcessor(BusesProperties().withOutput("Editor",juce::AudioChannelSet::stereo(),true)),state(*this,nullptr,"PARAMETERS",makeLayout()){
 inbox.ignore=[this]{return feedback==this;};inbox.attach(*this);baselineExtension.ready=[this]{return hasPatch();};baselineExtension.capture=[this]{return captureBasePatch();};baselineExtension.manual=[this](uint32_t id,double value){return setBaseParameter(id,value);};if(!editor::midiDisabled())startTimer(25);hostNoteWorker=std::make_unique<HostNoteWorker>(*this);if(!editor::midiDisabled())hostNoteWorker->startThread();
}
CMSProcessor::~CMSProcessor(){hostNotes=false;if(hostNoteWorker)hostNoteWorker->stopThread(2000);stopTimer();inbox.detach();closePorts();}
void CMSProcessor::processBlock(juce::AudioBuffer<float>& buffer,juce::MidiBuffer& midi){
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
void CMSProcessor::HostNoteWorker::run(){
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
      auto patch=owner.snapshot();patchControl=cms::fromCC(cc,patch,0)||cms::fromCC(cc,patch,1);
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
void CMSProcessor::setHostNotesEnabled(bool enabled){
 if(hostNotes.exchange(enabled)&&!enabled){++hostNoteGeneration;hostNotePanic=true;}
 hostTraceDue=now()+1000;if(enabled)activate();updateHostDisplay(juce::AudioProcessor::ChangeDetails{}.withNonParameterStateChanged(true));
}
juce::AudioProcessorEditor* CMSProcessor::createEditor(){activate();return new CMSEditor(*this);}
void CMSProcessor::activate(){if(!active.exchange(true)){initialReceive=true;nextDiscovery=0;}}
void CMSProcessor::parameterChanged(const juce::String& id,float value){
 if(feedback==this)return;auto* p=cms::find(id.toStdString());if(!p)return;
 const juce::ScopedLock guard(lock);int v=(int)std::round(value);
 // No patch to edit yet: hold the edit and have the timer read the synth's edit buffer.
 if(!havePatch){held[p->id]=v;if(heldFetchAt.load()<=0)heldFetchAt=now()+100;return;}
 p->write(patch,v);transientFields.insert(p->id);pending[p->id]=v;localRevision[p->id]=++revision;lastLocalEdit=now();
 // Automation never writes MIDI from the host's audio thread.
}
void CMSProcessor::editParameter(const std::string& id,int value){{const juce::ScopedLock guard(lock);if(auto* d=cms::find(id)){d->write(baseline,value);transientFields.insert(id);}}if(auto* p=state.getParameter(id)){p->beginChangeGesture();p->setValueNotifyingHost(p->convertTo0to1((float)value));p->endChangeGesture();}{const juce::ScopedLock guard(lock);transientFields.insert(id);}}
void CMSProcessor::editCoarseCutoff(int value){
 value=juce::jlimit(0,127,value);int raw;
 {const juce::ScopedLock guard(lock);auto* p=cms::find("cutoff");raw=value*2;p->write(patch,raw);p->write(baseline,raw);transientFields.insert("cutoff");pending.erase("cutoff");pending["cutoffCC"]=value;localRevision["cutoff"]=++revision;lastLocalEdit=now();}
 FeedbackGuard guard(this);if(auto* p=state.getParameter("cutoff")){p->beginChangeGesture();p->setValueNotifyingHost(p->convertTo0to1((float)raw));p->endChangeGesture();}
}
void CMSProcessor::handleIncomingMidiMessage(juce::MidiInput* source,const juce::MidiMessage& msg){
 // The synth's own controls are remembered so their host copies are not sent back (echo).
 if(editor::isEchoCandidate(msg.getRawData(),msg.getRawDataSize())&&!source->getName().containsIgnoreCase("Electra"))controlEcho.heard(msg.getRawData(),msg.getRawDataSize(),now());
 // Performance controls are never patch edits: no parameter, no patch re-read.
 if(editor::isPerformanceMessage(msg.getRawData(),msg.getRawDataSize()))return;
 if(!msg.isSysEx()&&!msg.isController()&&!msg.isProgramChange())return;
 const juce::ScopedLock guard(lock);if(incoming.size()<4096)incoming.push_back({msg,source->getName().containsIgnoreCase("Electra Port 1")});
}
void CMSProcessor::getStateInformation(juce::MemoryBlock& dest){
 drainHostEdits();
 const juce::ScopedLock guard(lock);juce::ValueTree root=preservedState.isValid()?preservedState.createCopy():juce::ValueTree("CIRCUIT_MONO_STATION_EDITOR");root.setProperty("version",1,nullptr);
 root.setProperty("patch",(havePatch?juce::MemoryBlock(baseline.data(),baseline.size()).toBase64Encoding():juce::String{}),nullptr);root.setProperty("havePatch",havePatch,nullptr);
 root.setProperty("input",inName,nullptr);root.setProperty("output",outName,nullptr);root.setProperty("channel",midiChannel,nullptr);
 root.setProperty("hostNotes",hostNotes.load(),nullptr);root.setProperty("electra",useElectra,nullptr);root.setProperty("externalRouter",externalRouter,nullptr);root.setProperty("autoRestore",autoRestore,nullptr);root.setProperty("program",programNumber,nullptr);
 // Patch bytes are the sole source of truth; this prevents stale host parameter trees replacing received data.
 juce::MemoryOutputStream stream(dest,false);root.writeToStream(stream);
}
void CMSProcessor::setStateInformation(const void* data,int size){
 auto root=juce::ValueTree::readFromData(data,(size_t)size);if(!root.hasType("CIRCUIT_MONO_STATION_EDITOR")||(int)root["version"]!=1)return;
 juce::MemoryBlock raw;if(!raw.fromBase64Encoding(root["patch"].toString()))return;
 cms::Patch restored=cms::initialPatch();if(raw.getSize()){if(raw.getSize()!=restored.size())return;std::memcpy(restored.data(),raw.getData(),restored.size());}else if((bool)root.getProperty("havePatch",false))return;if(!cms::valid(restored))return;
 {const juce::ScopedLock guard(lock);preservedState=root.createCopy();inName=root.getProperty("input","Circuit Mono Station");outName=root.getProperty("output","Circuit Mono Station");midiChannel=juce::jlimit(1,16,(int)root.getProperty("channel",1));
 hostNotes=root.getProperty("hostNotes",false);hostNoteChannel=midiChannel;useElectra=root.getProperty("electra",true);externalRouter=root.getProperty("externalRouter",false);autoRestore=root.getProperty("autoRestore",true);programNumber=juce::jlimit(0,64,(int)root.getProperty("program",0));
 pending.clear();localRevision.clear();transientFields.clear();incoming.clear();held.clear();heldFetchAt=0;heldBackoff=firstHeldBackoff;restorePending=false;restoreProgramSelected=false;sendPending=false;reopenNeeded=true;bulkDirty=false;awaitingDump=false;awaitingAck=false;verifyPending=false;havePatch=root.getProperty("havePatch",false);patch=restored;baseline=restored;transientFields.clear();receiveAt=0;sendAt=now()+450;restoreAttempts=0;}
 {FeedbackGuard guard(this);for(auto& p:cms::parameters())if(auto* hp=state.getParameter(p.id))hp->setValueNotifyingHost(hp->convertTo0to1((float)p.read(restored)));}
 active=true;initialReceive=false;nextDiscovery=0;
 if(hasPatch()){active=true;initialReceive=false;restoreRequired=autoRestore;restorePending=autoRestore;nextDiscovery=0;setStatus(autoRestore?"Project patch ready - waiting to restore":"Project patch loaded - automatic restore is off");trace("Loaded project state: "+name());}
}
void CMSProcessor::applyPatch(const cms::Patch& p,bool notify){
 {const juce::ScopedLock guard(lock);auto nextBase=p;for(const auto& id:transientFields)if(auto* d=cms::find(id))d->write(nextBase,d->read(baseline));baseline=nextBase;patch=p;havePatch=true;}
 FeedbackGuard guard(this);for(auto& d:cms::parameters())if(auto* hp=state.getParameter(d.id)){float v=hp->convertTo0to1((float)d.read(p));if(std::abs(hp->getValue()-v)>0.00001f){if(notify)hp->setValueNotifyingHost(v);else hp->setValue(v);}}
 updateHostDisplay(juce::AudioProcessor::ChangeDetails{}.withNonParameterStateChanged(true));
}
void CMSProcessor::updateParameterFromMidi(const cms::Parameter& p,int v,bool transient){
 v=std::clamp(v,p.minimum,p.maximum);{const juce::ScopedLock guard(lock);if(transient)transientFields.insert(p.id);else if(!transientFields.count(p.id)){p.write(baseline,v);transientFields.erase(p.id);}p.write(patch,v);}
 FeedbackGuard guard(this);if(auto* hp=state.getParameter(p.id))hp->setValueNotifyingHost(hp->convertTo0to1((float)v));
}
void CMSProcessor::closePorts(){
 if(hostNoteWorker)hostNoteWorker->stopThread(2000);
 ++hostNoteGeneration;std::atomic_store(&hostNoteOutput,std::shared_ptr<juce::MidiOutput>{});
 if(synthInput)synthInput->stop();if(electraInput)electraInput->stop();synthInput.reset();electraInput.reset();synthOutput.reset();electraOutput.reset();electraCtrl.reset();
 if(electraForwardLease){electraForwardLease->exit();electraForwardLease.reset();}
 if(leaseHeld&&portLease)portLease->exit();leaseHeld=false;portLease.reset();synthInID.clear();synthOutID.clear();electraInID.clear();electraOutID.clear();electraCtrlID.clear();
}
void CMSProcessor::openPorts(){
 if(editor::midiDisabled())return;
 auto ins=juce::MidiInput::getAvailableDevices(),outs=juce::MidiOutput::getAvailableDevices();auto in=match(ins,inputPort()),out=match(outs,outputPort());
 if(synthInput&&in.identifier!=synthInID){synthInput->stop();synthInput.reset();}
 if(synthOutput&&out.identifier!=synthOutID){if(hostNoteWorker)hostNoteWorker->stopThread(2000);++hostNoteGeneration;std::atomic_store(&hostNoteOutput,std::shared_ptr<juce::MidiOutput>{});synthOutput.reset();if(hasPatch()&&autoRestoreEnabled()){restoreRequired=true;restorePending=true;restoreProgramSelected=false;sendAt=now()+300;}}
 if(out.identifier.isEmpty()&&leaseHeld){if(synthInput)synthInput->stop();synthInput.reset();portLease->exit();leaseHeld=false;portLease.reset();}
 if(!leaseHeld&&!out.identifier.isEmpty()){
  portLease=std::make_unique<juce::InterProcessLock>("StudioTools-CMS-"+outputPort()+"-"+juce::String(channel()));leaseHeld=portLease->enter(0);
  if(!leaseHeld){setStatus("Another editor is using this MIDI output. Close it, then reconnect.");return;}
 }
 if(!synthInput&&!in.identifier.isEmpty()&&leaseHeld){synthInput=juce::MidiInput::openDevice(in.identifier,this);synthInID=in.identifier;if(synthInput)synthInput->start();}
 if(!synthOutput&&!out.identifier.isEmpty()&&leaseHeld){synthOutput=juce::MidiOutput::openDevice(out.identifier);std::atomic_store(&hostNoteOutput,synthOutput);if(synthOutput&&hostNoteWorker&&!hostNoteWorker->isThreadRunning())if(!editor::midiDisabled())hostNoteWorker->startThread();synthOutID=out.identifier;trace("Opened "+in.name+" / "+out.name);if(initialReceive){receiveAt=now()+200;initialReceive=false;}{const juce::ScopedLock guard(lock);if(!held.empty()&&!havePatch){heldFetchAt=now()+300;heldBackoff=firstHeldBackoff;}}}
 if(!synthOutput||!synthInput){if(electraForwardLease){electraForwardLease->exit();electraForwardLease.reset();}setStatus("Offline - waiting for "+outputPort()+". The project patch is preserved.");return;}
 if(electraEnabled()&&!routerEnabled()&&!electraForwardLease){
  auto lease=std::make_unique<juce::InterProcessLock>("StudioTools-CMS-Electra-forward-"+outputPort()+"-"+juce::String(channel()));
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
void CMSProcessor::sendNow(const juce::MidiMessage& msg){if(editor::midiDisabled())return;if(synthOutput){synthOutput->sendMessageNow(msg);++txCount;}}
void CMSProcessor::sendRequest(){
 if(!synthOutput)return;auto data=cms::request(channel());sendNow(juce::MidiMessage::createSysExMessage(data.data(),(int)data.size()));
 {const juce::ScopedLock guard(lock);requestRevision=revision;}
 awaitingDump=true;deadline=now()+3500;++requestAttempts;trace("Request current patch");
}
void CMSProcessor::sendFullPatch(){
 if(!synthOutput||!hasPatch())return;auto data=cms::dump(snapshot(),channel());sendNow(juce::MidiMessage::createSysExMessage(data.data(),(int)data.size()));
 // Mono Station sends no acknowledgement. Verify with a fresh current-buffer dump.
 awaitingAck=false;awaitingDump=false;verifyPending=true;receiveAt=now()+500;bulkDirty=false;sendAt=0;sendElectraSnapshot();trace("Sent current patch: "+name());setStatus("Sending patch to Circuit Mono Station...");
}
void CMSProcessor::sendElectra(const cms::Parameter& p,int value){
 if(!electraOutput||p.cc<0)return;int ch=11+p.midiChannelOffset;
 auto messages=cms::midiFor(p,value,channel(),snapshot());
 for(auto cc:messages){electraOutput->sendMessageNow(juce::MidiMessage::controllerEvent(ch,cc[0],cc[1]));++electraTxCount;}
 if(p.id=="cutoff")infoAt=now()+60;
}
void CMSProcessor::sendElectraSnapshot(){
 // Electra already has the complete sound-patch parser, including controls with no CC.
 if(electraOutput){auto p=cms::dump(snapshot(),channel());electraOutput->sendMessageNow(juce::MidiMessage::createSysExMessage(p.data(),(int)p.size()));++electraTxCount;}
 infoAt=now()+50;
}
void CMSProcessor::sendElectraInfo(){
 if(!electraCtrl)return;auto p=snapshot();auto code="if electraPatchFeedback then electraPatchFeedback(\"circuit\","+luaString(juce::String(cms::patchName(p)))+","+juce::String(program())+",-1) end";
 std::vector<uint8_t> data{0,0x21,0x45,8,13};auto text=code.toStdString();data.insert(data.end(),text.begin(),text.end());electraCtrl->sendMessageNow(juce::MidiMessage::createSysExMessage(data.data(),(int)data.size()));++electraTxCount;
}
void CMSProcessor::ingest(const Incoming& in){
 auto& m=in.message;
 if(m.isSysEx()){
  auto* d=m.getSysExData();int n=m.getSysExDataSize();
  if(n<7||d[0]!=0||d[1]!=32||d[2]!=41||d[3]!=1||d[4]!=97)return;
  if(in.electra){if(!routerEnabled())sendNow(m);return;}
  auto received=cms::parseDump(d,(size_t)n,channel());if(!received)return;++rxCount;lastSeen=now();
  if(restorePending)return;auto full=*received;
  {const juce::ScopedLock guard(lock);if(awaitingDump){for(auto& p:cms::parameters())if(localRevision[p.id]>requestRevision)p.write(full,p.read(patch));}for(auto& e:pending)if(auto* p=cms::find(e.first))p->write(full,e.second);}
  auto intended=snapshot();bool matches=full==intended;
  if(verifyPending&&!matches){verifyPending=false;awaitingDump=false;restoreRequired=false;setStatus("Readback differs - project patch preserved. Receive accepts synth; Send retries.");trace("Readback mismatch; preserved project patch");return;}
  // Edits held while no patch was cached go on top of the patch just read: live in the patch and the host's parameters
  // and pending for the synth, while the base stays what the synth sent.
  std::map<std::string,int> heldNow;{const juce::ScopedLock guard(lock);heldNow.swap(held);for(auto it=heldNow.begin();it!=heldNow.end();){auto* p=cms::find(it->first);if(!p||p->read(full)==it->second)it=heldNow.erase(it);else{p->write(full,it->second);++it;}}}
  heldFetchAt=0;heldBackoff=firstHeldBackoff;
  applyPatch(full);
  if(!heldNow.empty()){const juce::ScopedLock guard(lock);for(auto& e:heldNow){auto* p=cms::find(e.first);p->write(baseline,p->read(*received));transientFields.insert(e.first);pending[e.first]=e.second;localRevision[e.first]=++revision;}lastLocalEdit=now();}
  awaitingDump=false;requestAttempts=0;lastDump=now();sendElectraSnapshot();
  if(verifyPending){verifyPending=false;restoreRequired=false;setStatus(matches?"Synced - project patch restored and verified":"Synced - received the synth's patch after transfer");trace(matches?"Readback verified byte-for-byte":"Readback received (synth normalized values)");}else setStatus(electraEnabled()?"Synced - Circuit + project / Electra feedback enabled":"Synced - Circuit + project");if(!heldNow.empty())setStatus("Synced - "+juce::String((int)heldNow.size())+(heldNow.size()==1?" held edit":" held edits")+" applied on top of the synth's patch");trace("Received "+name());return;
 }
 int offset=m.getChannel()-(in.electra?11:channel());if(offset<0||offset>1)return;if(in.electra&&offset==1&&m.isProgramChange())return;
 if(in.electra)++electraRxCount;else if(!in.host){++rxCount;lastSeen=now();}
 if(in.electra&&!routerEnabled()){auto forwarded=m;forwarded.setChannel(channel());sendNow(forwarded);}
 if(restorePending)return;
 if(m.isProgramChange()){
  if(offset!=0||m.getProgramChangeNumber()>=64)return;int number=m.getProgramChangeNumber()+1;
  {const juce::ScopedLock guard(lock);programNumber=number;held.clear();pending.clear();localRevision.clear();transientFields.clear();bulkDirty=false;awaitingDump=false;verifyPending=false;receiveAt=now()+500;requestAttempts=0;}
  setStatus("Loading P"+juce::String(number)+" - waiting for patch...");return;
 }
 if(!m.isController())return;int cc=m.getControllerNumber(),v=m.getControllerValue();
 receiveAt=now()+650;requestAttempts=0;
 const cms::Parameter* param=cms::fromCC(cc,snapshot(),offset);if(!param&&!in.electra&&offset==0)param=cms::fromCC(cc,snapshot(),1);int raw=v;
 if(param){raw=param->is14Bit?(cc==param->ccLsb?(param->read(snapshot())&~1)|(v>>6):(v<<1)):param->decodeCC(v);}
 else for(auto& p:cms::parameters())if(p.is14Bit&&p.ccLsb==cc&&p.midiChannelOffset==offset){param=&p;raw=(p.read(snapshot())&~1)|(v>>6);break;}
 if(param){if(in.electra){const juce::ScopedLock guard(lock);transientFields.erase(param->id);}if(in.host){const juce::ScopedLock guard(lock);localRevision[param->id]=++revision;lastLocalEdit=now();}updateParameterFromMidi(*param,raw,in.host);if(in.electra){const juce::ScopedLock guard(lock);transientFields.insert(param->id);}if(!in.electra)sendElectra(*param,raw);if(param->id=="cutoff")infoAt=now()+70;}
}
void CMSProcessor::drainHostEdits(){inbox.drain([this](const juce::String& id,float v){parameterChanged(id,v);},now());}
// Note worker, every millisecond: automated parameter changes go out when due, from this thread, so
// stepped parameters stay in time with the notes. Edits that need a patch transfer or a mode switch
// stay pending for the timer, as do all edits while a transfer is in progress.
void CMSProcessor::sendDueHostEdits(double t){
 auto output=std::atomic_load(&hostNoteOutput);
 if(!output||!active.load()||restorePending.load()||sendPending.load()||awaitingAck.load()||bulkDirty.load()||!inbox.hasDue(t))return;
 inbox.drain([this](const juce::String& id,float v){parameterChanged(id,v);},t);
 // Taking edits from pending and sending them is one step against the timer's own edit sends: otherwise the
 // timer could send a newer value of a parameter before this thread sent the older one it had already taken.
 const juce::ScopedLock sending(editSend);
 std::map<std::string,int> edits;
 {const juce::ScopedLock guard(lock);for(auto it=pending.begin();it!=pending.end();){if(it->first!="cutoffCC"){edits.insert(*it);it=pending.erase(it);}else ++it;}}
 if(edits.empty())return;
 const auto p=snapshot();const int ch=channel();
 for(auto& e:edits)if(auto* d=cms::find(e.first)){
  const auto messagesOut=cms::midiFor(*d,e.second,ch,p);
  // Back to the timer, unless a newer value arrived meanwhile (insert keeps it).
  if(messagesOut.empty()){const juce::ScopedLock guard(lock);pending.insert(e);continue;}
  for(auto cc:messagesOut)output->sendMessageNow(juce::MidiMessage::controllerEvent(ch,cc[0],cc[1]));
  const juce::ScopedLock guard(lock);electraPending[e.first]=e.second;
 }
}
void CMSProcessor::timerCallback(){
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
 {std::map<std::string,int> sent;{const juce::ScopedLock guard(lock);sent.swap(electraPending);}for(auto& e:sent)if(auto* d=cms::find(e.first))sendElectra(*d,e.second);}
 {const juce::ScopedLock sending(editSend); // see sendDueHostEdits
 std::map<std::string,int> edits;{const juce::ScopedLock guard(lock);edits.swap(pending);}
 if(!edits.empty()){
  auto p=snapshot();
  auto coarse=edits.find("cutoffCC");if(coarse!=edits.end()){sendNow(juce::MidiMessage::controllerEvent(channel(),16,coarse->second));if(electraOutput){electraOutput->sendMessageNow(juce::MidiMessage::controllerEvent(11,16,coarse->second));++electraTxCount;}sendElectraSnapshot();edits.erase(coarse);}
  for(auto& e:edits)if(auto* d=cms::find(e.first)){
   auto messagesOut=cms::midiFor(*d,e.second,channel(),p);
   if(messagesOut.empty()){bulkDirty=true;bulkAt=t+350;}
   else {for(auto cc:messagesOut)sendNow(juce::MidiMessage::controllerEvent(channel(),cc[0],cc[1]));sendElectra(*d,e.second);}
  }

 }}
 if(bulkDirty&&t>=bulkAt){sendFullPatch();return;}
 if(receiveAt>0&&t>=receiveAt){receiveAt=0;sendRequest();}
 if(awaitingDump&&t>deadline){awaitingDump=false;if(requestAttempts<3){receiveAt=t+400;}else {requestAttempts=0;verifyPending=false;setStatus("No patch reply - check synth MIDI channel and Rx/Tx settings");trace("Patch request timed out");{bool waiting;{const juce::ScopedLock guard(lock);waiting=!held.empty()&&!havePatch;}if(waiting){heldFetchAt=t+heldBackoff;heldBackoff=std::min(heldBackoff*2,lastHeldBackoff);}}if(restoreRequired){restorePending=true;restoreProgramSelected=false;sendAt=t+5000;setStatus("Waiting for the synth - saved project patch will restore when it responds");}}}
}
void CMSProcessor::receivePatch(){activate();restoreRequired=false;restorePending=false;sendPending=false;bulkDirty=false;awaitingDump=false;awaitingAck=false;verifyPending=false;{const juce::ScopedLock guard(lock);pending.clear();localRevision.clear();transientFields.clear();}receivePending=true;setStatus("Receiving current synth patch...");}
void CMSProcessor::sendPatch(){activate();if(hasPatch()){sendAt=now()+50;sendPending=true;setStatus("Project patch queued for the synth");}}
void CMSProcessor::sendProgramSelection(int number){sendNow(juce::MidiMessage::programChange(channel(),number-1));
 if(electraOutput)electraOutput->sendMessageNow(juce::MidiMessage::programChange(11,number-1));
}
void CMSProcessor::loadProgram(int number){activate();if(!synthOutput)return;number=juce::jlimit(1,64,number);restoreRequired=false;restorePending=false;sendPending=false;bulkDirty=false;sendProgramSelection(number);
 {const juce::ScopedLock guard(lock);programNumber=number;held.clear();pending.clear();localRevision.clear();transientFields.clear();}receiveAt=now()+550;requestAttempts=0;awaitingDump=false;verifyPending=false;setStatus("Loading P"+juce::String(number));
}
void CMSProcessor::renamePatch(const juce::String& newName){auto p=snapshot();cms::setName(p,newName.toStdString());{const juce::ScopedLock guard(lock);cms::setName(baseline,newName.toStdString());patch=p;havePatch=true;held.clear();bulkDirty=true;bulkAt=now()+350;}updateHostDisplay(juce::AudioProcessor::ChangeDetails{}.withNonParameterStateChanged(true));infoAt=now()+100;}
bool CMSProcessor::importPatch(const juce::File& file){juce::MemoryBlock bytes;if(!file.loadFileAsData(bytes))return false;auto* data=(const uint8_t*)bytes.getData();size_t size=bytes.getSize();std::optional<cms::Patch> p;if(size==cms::Patch{}.size()){cms::Patch raw;std::memcpy(raw.data(),data,cms::Patch{}.size());if(cms::valid(raw))p=raw;}else if(size>2&&data[0]==0xf0&&data[size-1]==0xf7)p=cms::parseDump(data+1,size-2);if(!p)return false;{const juce::ScopedLock guard(lock);pending.clear();localRevision.clear();transientFields.clear();held.clear();programNumber=0;}applyPatch(*p);sendPatch();return true;}
bool CMSProcessor::exportPatch(const juce::File& file){if(!hasPatch())return false;auto d=cms::dump(snapshot(),channel());d.insert(d.begin(),0xf0);d.push_back(0xf7);return file.replaceWithData(d.data(),d.size());}
void CMSProcessor::reconnect(){hostTraceDue=now()+1000;closePorts();nextDiscovery=0;activate();if(hasPatch()&&autoRestoreEnabled()){restoreRequired=true;restorePending=true;restoreProgramSelected=false;sendAt=now()+300;}else receivePending=true;}
void CMSProcessor::setConnection(const juce::String& in,const juce::String& out,int ch,bool electra,bool router){{const juce::ScopedLock guard(lock);inName=in;outName=out;midiChannel=juce::jlimit(1,16,ch);hostNoteChannel=midiChannel;useElectra=electra;externalRouter=router;}updateHostDisplay(juce::AudioProcessor::ChangeDetails{}.withNonParameterStateChanged(true));reconnect();}
void CMSProcessor::setAutoRestore(bool value){{const juce::ScopedLock guard(lock);autoRestore=value;}updateHostDisplay(juce::AudioProcessor::ChangeDetails{}.withNonParameterStateChanged(true));}
juce::String CMSProcessor::status()const{const juce::ScopedLock g(lock);if(held.empty())return statusText;
 const char* why=!active.load()?"the editor is offline (open it or play a note)":!synthOutput||!synthInput?"the synth is not connected":awaitingDump.load()||receiveAt.load()>0?"reading the synth's patch":"waiting to read the synth's patch";
 return statusText+" | "+juce::String((int)held.size())+(held.size()==1?" edit":" edits")+" held, not sent yet: no patch read; "+why;}
juce::String CMSProcessor::name()const{const juce::ScopedLock g(lock);return havePatch?juce::String(cms::patchName(patch)):"Receive a patch";}
juce::String CMSProcessor::inputPort()const{const juce::ScopedLock g(lock);return inName;}
juce::String CMSProcessor::outputPort()const{const juce::ScopedLock g(lock);return outName;}
int CMSProcessor::channel()const{const juce::ScopedLock g(lock);return midiChannel;}
int CMSProcessor::program()const{const juce::ScopedLock g(lock);return programNumber;}
bool CMSProcessor::electraEnabled()const{const juce::ScopedLock g(lock);return useElectra;}
bool CMSProcessor::routerEnabled()const{const juce::ScopedLock g(lock);return externalRouter;}
bool CMSProcessor::autoRestoreEnabled()const{const juce::ScopedLock g(lock);return autoRestore;}
bool CMSProcessor::hasPatch()const{const juce::ScopedLock g(lock);return havePatch;}
bool CMSProcessor::connected()const{return synthInput&&synthOutput&&lastSeen>0;}
cms::Patch CMSProcessor::snapshot()const{const_cast<CMSProcessor*>(this)->drainHostEdits();const juce::ScopedLock g(lock);return patch;}
int CMSProcessor::parameterValue(const std::string& id)const{if(auto* p=cms::find(id))return p->read(snapshot());return 0;}
void CMSProcessor::setStatus(const juce::String& s){const juce::ScopedLock g(lock);statusText=s;}
void CMSProcessor::trace(const juce::String& s){auto file=juce::File::getSpecialLocation(juce::File::userHomeDirectory).getChildFile("Library/Logs/Circuit Mono Station Editor.log");if(file.getSize()>300000)file.deleteFile();file.appendText(juce::Time::getCurrentTime().toISO8601(true)+" "+s+"\n");}
juce::String CMSProcessor::diagnosticJson()const{juce::DynamicObject::Ptr o=new juce::DynamicObject();o->setProperty("hostNotes",hostNotes.load());o->setProperty("hostControllersReceived",(juce::int64)hostControllersReceived.load());o->setProperty("hostControllersSent",(juce::int64)hostControllersSent.load());o->setProperty("hostBlocks",(juce::int64)hostBlocks.load());o->setProperty("hostNotesReceived",(juce::int64)hostNotesReceived.load());o->setProperty("hostEventsEnqueued",(juce::int64)hostEventsEnqueued.load());o->setProperty("hostEventsSent",(juce::int64)hostEventsSent.load());o->setProperty("hostWorkerRunning",hostNoteWorker&&hostNoteWorker->isThreadRunning());o->setProperty("hostOutputReady",(bool)std::atomic_load(&hostNoteOutput));o->setProperty("hostChannel",hostNoteChannel.load());o->setProperty("patch",name());o->setProperty("cutoff",parameterValue("cutoff"));o->setProperty("status",status());o->setProperty("rx",(juce::int64)rxCount);o->setProperty("tx",(juce::int64)txCount);o->setProperty("electraRx",(juce::int64)electraRxCount);o->setProperty("electraTx",(juce::int64)electraTxCount);o->setProperty("parameters",(int)cms::parameters().size());return juce::JSON::toString(juce::var(o.get()));}
juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter(){return new CMSProcessor();}

bool CMSProcessor::captureBasePatch(){drainHostEdits();{const juce::ScopedLock guard(lock);if(!havePatch)return false;baseline=patch;for(const auto& d:cms::parameters())transientFields.insert(d.id);}
 // Outside the lock: the host may synchronise with its audio thread while handling this.
 updateHostDisplay(juce::AudioProcessor::ChangeDetails{}.withNonParameterStateChanged(true));return true;}
bool CMSProcessor::setBaseParameter(uint32_t id,double value){const juce::ScopedLock guard(lock);if(!havePatch)return false;for(const auto& d:cms::parameters())if(juce::VST3ClientExtensions::convertJuceParameterId(d.id)==id){auto* p=state.getParameter(d.id);if(!p)return false;d.write(baseline,(int)std::round(p->convertFrom0to1((float)std::clamp(value,0.0,1.0))));transientFields.insert(d.id);return true;}return false;}
