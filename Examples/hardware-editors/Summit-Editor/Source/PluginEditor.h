#pragma once
#include "PluginProcessor.h"
class SummitEditor final:public juce::AudioProcessorEditor,private juce::Timer {
public:explicit SummitEditor(SummitProcessor&);~SummitEditor()override;void paint(juce::Graphics&)override;void resized()override;
private:void timerCallback()override;void rebuild();void choose(bool);
 SummitProcessor& p;juce::Label title,name,status;juce::TextButton receive{"Get Single"},receiveMulti{"Get Multi"},send{"Send"},importButton{"Import .syx"},exportButton{"Export .syx"};juce::ToggleButton notes{"Track MIDI to Summit"},electra{"Electra feedback"},restore{"Restore patch when project opens"};juce::ComboBox pages,hardwareMode,roleBox;juce::TextButton capture{"Update base"};juce::Viewport viewport;juce::Component content;juce::Slider global,a,b;juce::Label globalLabel,aLabel,bLabel;
 std::vector<int> pageStarts;
 std::vector<std::unique_ptr<juce::Slider>> sliders;std::vector<std::unique_ptr<juce::Label>> labels;std::vector<std::unique_ptr<editor::ManualSliderAttachment>> attachments;std::unique_ptr<juce::FileChooser> chooser;
};
