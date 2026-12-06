#pragma once
#include <juce_audio_utils/juce_audio_utils.h>
#include "Protocol.h"
#include "../../Shared/EditorBaseline.h"
#include "../../Shared/PerformanceControls.h"
#include <map>
#include <deque>
#include <atomic>
// The MIDI port a new instance selects (a part of the name is enough). The default is the synth's own USB
// port; build with -DXD_DEFAULT_MIDI_PORT=<name> for the port of an audio interface the synth is wired to.
#ifndef XD_DEFAULT_MIDI_PORT
#define XD_DEFAULT_MIDI_PORT "minilogue xd"
#endif
class XDProcessor final : public juce::AudioProcessor,
 private juce::AudioProcessorValueTreeState::Listener,
 private juce::MidiInputCallback, private juce::Timer {
public:
 XDProcessor(); ~XDProcessor() override;
 juce::AudioProcessorValueTreeState state;
 const juce::String getName() const override {return "Minilogue XD Editor";}
 void prepareToPlay(double rate,int) override {hostNoteRate.store(rate>0?rate:44100.0);}
 void releaseResources() override {++hostNoteGeneration;hostNotePanic.store(true);}
 void processBlock(juce::AudioBuffer<float>&,juce::MidiBuffer&) override;
 bool isBusesLayoutSupported(const BusesLayout& l) const override {return l.getMainOutputChannelSet()==juce::AudioChannelSet::stereo();}
 juce::AudioProcessorEditor* createEditor() override;
 bool hasEditor() const override {return true;}
 double getTailLengthSeconds() const override {return 0;}
 bool acceptsMidi() const override {return true;}
 bool producesMidi() const override {return false;}
 bool isMidiEffect() const override {return false;}
 int getNumPrograms() override {return 1;}
 int getCurrentProgram() override {return 0;}
 void setCurrentProgram(int) override {}
 const juce::String getProgramName(int) override {return "Hardware patch";}
 void changeProgramName(int,const juce::String&) override {}
 void getStateInformation(juce::MemoryBlock&) override;
 void setStateInformation(const void*,int) override;
 juce::VST3ClientExtensions* getVST3ClientExtensions() override {return &baselineExtension;}
 bool captureBasePatch();
 bool setBaseParameter(uint32_t,double);
 void activate();
 void receivePatch();
 void sendPatch();
 void loadProgram(int number);
 void renamePatch(const juce::String&);
 bool importPatch(const juce::File&);
 bool exportPatch(const juce::File&);
 void reconnect();
 bool hostNotesEnabled() const {return hostNotes.load();}
 void setHostNotesEnabled(bool);
 void setConnection(const juce::String& in,const juce::String& out,int channel,bool electra,bool router);
 juce::String status() const;
 juce::String name() const;
 juce::String inputPort() const;
 juce::String outputPort() const;
 int channel() const;
 int program() const;
 bool electraEnabled() const;
 bool routerEnabled() const;
 bool autoRestoreEnabled() const;
 void setAutoRestore(bool);
 bool hasPatch() const;
 bool connected() const;
 xd::Patch snapshot() const;
 int parameterValue(const std::string&) const;
 void editParameter(const std::string&,int value);
 juce::String diagnosticJson() const;
private:
 friend struct BaselineTestAccess;
 friend struct HostMidiTestAccess;
 struct Incoming {juce::MidiMessage message;bool electra=false,host=false;};
 struct Decoder {int lower=0, nrpnMsb=127,nrpnLsb=127,bank=0;double lowerTime=0;};
 static juce::AudioProcessorValueTreeState::ParameterLayout makeLayout();
 void parameterChanged(const juce::String&,float) override;
 void drainHostEdits();
 editor::ParameterInbox inbox;
 void handleIncomingMidiMessage(juce::MidiInput*,const juce::MidiMessage&) override;
 void timerCallback() override;
 void openPorts();
 void closePorts();
 void ingest(const Incoming&);
 void applyPatch(const xd::Patch&,bool notifyHost=true);
 void updateParameterFromMidi(const xd::Parameter&,int,bool transient=false);
 void sendNow(const juce::MidiMessage&);
 void sendRequest();
 void sendFullPatch();
 void sendProgramSelection(int number);
 void sendElectra(const xd::Parameter&,int);
 void sendElectraSnapshot();
 void sendElectraInfo();
 void trace(const juce::String&);
 void setStatus(const juce::String&);
 mutable juce::CriticalSection lock;
 juce::CriticalSection editSend; // taking parameter edits from pending and sending them; taken before lock, never under it
 juce::ValueTree preservedState;
 editor::BaselineExtension baselineExtension;
 std::set<std::string> transientFields;
 xd::Patch baseline=xd::initialPatch();
 xd::Patch patch=xd::initialPatch();
 juce::String inName=XD_DEFAULT_MIDI_PORT,outName=XD_DEFAULT_MIDI_PORT,statusText="Open the editor to receive the current patch";
 int midiChannel=1,programNumber=0;
 bool useElectra=true,externalRouter=false,autoRestore=false,havePatch=false;
 std::unique_ptr<juce::MidiInput> synthInput,electraInput;
 std::shared_ptr<juce::MidiOutput> synthOutput;
 std::unique_ptr<juce::MidiOutput> electraOutput,electraCtrl;
 // Single audio producer, dedicated worker consumer. No queue allocation in processBlock.
 struct HostNote {std::array<uint8_t,3> bytes{};int length=0;double due=0;unsigned generation=0;};
 static constexpr unsigned hostNoteCapacity=4096;
 std::array<HostNote,hostNoteCapacity> hostNoteQueue{};
 editor::ControlEcho controlEcho; // the synth's own controls, to drop their host copies
 std::atomic<unsigned> hostNoteWrite{0},hostNoteRead{0},hostNoteGeneration{0};
 std::atomic<uint64_t> hostBlocks{0},hostNotesReceived{0},hostEventsEnqueued{0},hostEventsSent{0},hostControllersReceived{0},hostControllersSent{0};
 std::atomic<double> hostTraceDue{0};
 double hostLastTrace=0;uint64_t hostLastReceived=0,hostLastSent=0;
 std::atomic<bool> hostNotes{true},hostNotePanic{false};
 // Host MIDI on an instance whose editor never opened (and whose host state did not activate it)
 // asks the message thread to connect; the audio thread only stores this flag. Until that first
 // connection attempt finishes the worker holds queued events instead of dropping them.
 std::atomic<bool> hostActivationRequested{false},hostPortsPending{false};
 std::atomic<int> hostNoteChannel{1};
 std::atomic<double> hostNoteRate{44100.0};
 std::shared_ptr<juce::MidiOutput> hostNoteOutput;
 void sendDueHostEdits(double);
 struct HostNoteWorker final:juce::Thread {
  XDProcessor& owner;
  explicit HostNoteWorker(XDProcessor& p):Thread("Editor host notes"),owner(p){}
  void run() override;
 };
 std::unique_ptr<HostNoteWorker> hostNoteWorker;
 juce::String synthInID,synthOutID,electraInID,electraOutID,electraCtrlID;
 std::unique_ptr<juce::InterProcessLock> portLease;
 std::unique_ptr<juce::InterProcessLock> electraForwardLease;
 bool leaseHeld=false;
 std::deque<Incoming> incoming;
 std::map<std::string,int> pending;
 // Host edits that arrive while no patch is held are kept (they used to be dropped without a word) and applied on top
 // of the patch once one is read; the editor requests the synth's edit buffer for them itself. Only that read request
 // goes out for held edits, never a stored patch.
 std::map<std::string,int> held;
 std::atomic<double> heldFetchAt{0};
 static constexpr double firstHeldBackoff=10000,lastHeldBackoff=60000;
 double heldBackoff=firstHeldBackoff; // message thread
 std::map<std::string,int> electraPending; // sent to the synth by the note worker; the timer echoes them to the Electra
 std::map<std::string,uint64_t> localRevision;
 uint64_t revision=0,requestRevision=0;
 Decoder synthDecoder,electraDecoder,hostDecoder;
 std::atomic<bool> active{false}, restorePending{false},sendPending{false},receivePending{false},restoreRequired{false},reopenNeeded{false};
 std::atomic<bool> initialReceive{false},awaitingDump{false},awaitingAck{false},bulkDirty{false},verifyPending{false};
 std::atomic<bool> restoreProgramSelected{false};
 std::atomic<double> nextDiscovery{0},receiveAt{0},bulkAt{0},sendAt{0},deadline{0},lastSeen{0},lastDump{0},lastLocalEdit{0},infoAt{0};
 int requestAttempts=0,restoreAttempts=0;
 uint64_t rxCount=0,txCount=0,electraRxCount=0,electraTxCount=0;
 JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(XDProcessor)
};
