#pragma once
#include "PluginProcessor.h"
class XDEditor final : public juce::AudioProcessorEditor,private juce::Timer {
public:
 explicit XDEditor(XDProcessor&);~XDEditor() override;
 void paint(juce::Graphics&) override;void resized() override;
private:
 void timerCallback() override;
 void chooseFile(bool import);
 XDProcessor& processor;
 std::unique_ptr<juce::LookAndFeel> skin;
 juce::TabbedComponent tabs{juce::TabbedButtonBar::TabsAtTop};
 juce::Label title,subtitle,statusLabel,selectorLabel;
 juce::TextEditor patchName;
 juce::Slider patchNumber;
 juce::TextButton capture{"UPDATE BASE"},receive{"RECEIVE"},send{"SEND"},load{"LOAD"},previous{"<"},next{">"},importButton{"IMPORT"},exportButton{"EXPORT"};
 juce::ToggleButton restore{"Restore patch when project opens"};
 std::unique_ptr<juce::FileChooser> chooser;
 int shownProgram=-1;
 juce::String shownName;
 JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(XDEditor)
};
