#pragma once
#include <juce_audio_utils/juce_audio_utils.h>
#include "Protocol.h"
#include "../../Shared/EditorBaseline.h"
#include "../../Shared/PerformanceControls.h"
#include <deque>
#include <map>
#include <mutex>
class SummitProcessor final:public juce::AudioProcessor,private juce::AudioProcessorValueTreeState::Listener,private juce::MidiInputCallback,private juce::Timer,private juce::AsyncUpdater {
public:
 SummitProcessor();~SummitProcessor()override;
 juce::AudioProcessorValueTreeState state;
 const juce::String getName()const override{return "Summit Editor";}
 void prepareToPlay(double rate,int)override{sampleRate=rate;} void releaseResources()override{panic=true;}
 void processBlock(juce::AudioBuffer<float>&,juce::MidiBuffer&)override;
 bool isBusesLayoutSupported(const BusesLayout& l)const override{return l.getMainOutputChannelSet()==juce::AudioChannelSet::stereo();}
 bool acceptsMidi()const override{return true;} bool producesMidi()const override{return false;}bool isMidiEffect()const override{return false;}
 bool hasEditor()const override{return true;}juce::AudioProcessorEditor* createEditor()override;
 double getTailLengthSeconds()const override{return 0;}int getNumPrograms()override{return 1;}int getCurrentProgram()override{return 0;}
 void setCurrentProgram(int)override{}const juce::String getProgramName(int)override{return "Hardware patch";}void changeProgramName(int,const juce::String&)override{}
 void getStateInformation(juce::MemoryBlock&)override;void setStateInformation(const void*,int)override;
 juce::VST3ClientExtensions* getVST3ClientExtensions() override{return &baselineExtension;}
 void confirmHardwareMode(bool multi);
 int hardwareMode()const{const juce::ScopedLock g(mutex);return activeHardwareMode;}
 bool captureBasePatch();bool setBaseParameter(uint32_t,double);void editParameter(const std::string&,int);
 void activate();void receive(bool multi=false);void send();bool importPatch(const juce::File&);bool exportPatch(const juce::File&);
 summit::Patch snapshot();juce::String status()const;juce::String patchName();
 // Several editors can address one Summit: the whole synth (Single, or both Multi parts), or one Multi part each.
 enum Role{wholeSynth=0,partA=1,partB=2};int role()const{return partRole;}void setRole(int);bool owns(const summit::Parameter& p)const{const int r=partRole;return r==wholeSynth||p.part==r-1;}
 void setOptions(bool restore,bool notes,bool electra,int global,int a,int b);bool autoRestore=false,hostNotes=true,electraEnabled=true;int globalChannel=1,aChannel=2,bChannel=3;
private:
 friend struct BaselineTestAccess;
 friend struct SummitTestAccess;
 static juce::AudioProcessorValueTreeState::ParameterLayout layout();
 void handleAsyncUpdate()override;void syncHost(bool force);void drainHostEdits();void updateNoteChannel();bool multiLayout()const;bool canSend(const summit::Parameter&)const;void followHardwarePreset();
 void parameterChanged(const juce::String&,float)override;void handleIncomingMidiMessage(juce::MidiInput*,const juce::MidiMessage&)override;void timerCallback()override;
 void apply(const summit::Patch&);void sendNow(const juce::MidiMessage&);void sendParameter(const summit::Parameter&,int,bool feedbackOnly=false,bool suppressFeedback=false);void openPorts();void request();
 void ingest(const juce::MidiMessage&,bool electra);int channel(const summit::Parameter&)const;
 mutable juce::CriticalSection mutex;bool active=false,restorePending=false,verify=false;int attempts=0;
 // Automatic restore (opt-in, saved as autoRestore): the project's patch goes back to the synth after the project
 // loads and whenever the Summit's port (re)appears. A part editor restores only its own block and needs no mode
 // confirmation; until its turn it ignores dumps it did not ask for, so the other part's read cannot replace its patch.
 bool autoRestorePending=false,autoRestoring=false;double autoRestoreAt=0;void scheduleAutoRestore();
 juce::ValueTree preservedState;
 void sendDueHostEdits(double);void sendDueNotes(double);void dueTick();
 // Host edits that arrive while no usable patch is cached are held (never dropped silently) and applied to the patch
 // once one is read. A part editor, or a whole-synth editor in a confirmed mode, requests the edit buffer itself;
 // only that read request goes out, never a stored patch.
 std::map<std::string,int> held;double autoFetchAt=0,autoFetchBackoff=firstAutoFetchBackoff;static constexpr double firstAutoFetchBackoff=10000,lastAutoFetchBackoff=60000;
 bool usable(const summit::Parameter& p)const{return summit::valid(patch)&&(!p.part||patch.size()==1037);}int applyHeld();
 struct DueEditTimer final:juce::HighResolutionTimer{SummitProcessor& owner;explicit DueEditTimer(SummitProcessor& p):owner(p){}void hiResTimerCallback()override{owner.dueTick();}};
 editor::BaselineExtension baselineExtension;editor::ParameterInbox inbox;std::atomic<int> partRole{wholeSynth};bool splicePending=false;std::atomic<bool> hostDisplayDirty{false};std::set<std::string> transientFields;
 int expectedHardwareMode=2,activeHardwareMode=0; // Unknown until explicit Get Single/Get Multi; never inferred from saved state.
 summit::Patch baseline,patch,intended;juce::String statusText="Choose Get Single or Get Multi to match the synth";double discoverAt=0,requestAt=0,deadline=0;
 struct Event{juce::MidiMessage message;bool electra;};std::deque<Event> inputQueue;std::map<std::string,int> pending;
 struct Decoder{int msb=127,lsb=127;};std::array<Decoder,32> decoder{};
 bool receivingMulti=false;uint64_t revision=0,requestedRevision=0;std::map<std::string,uint64_t> editsSinceRequest;
 std::atomic<bool> noteEnabled{true},noteBlocked{true},panic{false},hostControlsDirty{false};
 // The host's notes on their way to the synth: written by the audio thread, sent by the due-edit thread when due
 // (after the parameter changes due by then). One writer, one reader, no lock.
 struct HostNote{std::array<uint8_t,3> bytes{};int length=0;double due=0;};static constexpr unsigned noteCapacity=2048;
 std::array<HostNote,noteCapacity> noteQueue{};std::atomic<unsigned> noteWrite{0},noteRead{0};std::atomic<bool> noteFlush{false};
 // Set by the audio thread when the host sends MIDI before any output is connected (no editor opened and no
 // project state activated this instance); the message-thread timer then connects. Never locked on the audio thread.
 std::atomic<bool> hostActivationRequested{false};std::atomic<int> noteChannel{1};std::atomic<double> sampleRate{44100};std::shared_ptr<juce::MidiOutput> scheduledOutput;
 editor::ControlEcho controlEcho; // the synth's own controls, to drop their host copies
 std::unique_ptr<juce::MidiInput> synthIn,electraIn;std::shared_ptr<juce::MidiOutput> synthOut;std::unique_ptr<juce::MidiOutput> electraOut;
 juce::String synthID;std::unique_ptr<juce::InterProcessLock> lease;int leaseRole=wholeSynth;
 JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(SummitProcessor)
 DueEditTimer dueEdits{*this}; // last member: stopped in the destructor before the rest goes
};
