#pragma once
#include "PluginProcessor.h"
class CMSEditor final : public juce::AudioProcessorEditor,private juce::Timer {
public:
 explicit CMSEditor(CMSProcessor&);~CMSEditor() override;
 void paint(juce::Graphics&) override;void resized() override;
private:
 void timerCallback() override;
 void chooseFile(bool import);
 CMSProcessor& processor;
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
 JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(CMSEditor)
};
