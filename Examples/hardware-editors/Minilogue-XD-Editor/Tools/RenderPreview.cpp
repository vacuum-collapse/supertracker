#include "PluginEditor.h"
int main(int argc,char** argv) {
 juce::ScopedJuceInitialiser_GUI gui;
 XDProcessor processor;
 if(argc>1){juce::MemoryBlock data;juce::File(argv[1]).loadFileAsData(data);if(data.getSize()!=1024)return 2;xd::Patch patch{};std::copy_n((const uint8_t*)data.getData(),1024,patch.begin());for(auto& d:xd::parameters())processor.editParameter(d.id,d.read(patch));processor.renamePatch(xd::patchName(patch));}
 XDEditor editor(processor);
 editor.setVisible(true);
 if(argc>3)for(int i=0;i<editor.getNumChildComponents();++i)if(auto* tabs=dynamic_cast<juce::TabbedComponent*>(editor.getChildComponent(i)))tabs->setCurrentTabIndex(juce::String(argv[3]).getIntValue());
 juce::Image image(juce::Image::ARGB,editor.getWidth(),editor.getHeight(),true);juce::Graphics graphics(image);editor.paintEntireComponent(graphics,true);
 juce::File output(argc>2?argv[2]:"Preview.png");output.deleteFile();juce::FileOutputStream stream(output);juce::PNGImageFormat png;return png.writeImageToStream(image,stream)?0:3;
}
