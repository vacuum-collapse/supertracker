#include "PluginEditor.h"
int main(int argc,char** argv) {
 juce::ScopedJuceInitialiser_GUI gui;
 CMSProcessor processor;
 if(argc>1&&juce::String(argv[1]).isNotEmpty()){juce::MemoryBlock data;juce::File(argv[1]).loadFileAsData(data);auto parsed=cms::parseDump((const uint8_t*)data.getData(),data.getSize());if(!parsed)return 2;for(auto& d:cms::parameters())processor.editParameter(d.id,d.read(*parsed));processor.renamePatch(cms::patchName(*parsed));}
 CMSEditor editor(processor);editor.setVisible(true);
 if(argc>3)for(int i=0;i<editor.getNumChildComponents();++i)if(auto* tabs=dynamic_cast<juce::TabbedComponent*>(editor.getChildComponent(i)))tabs->setCurrentTabIndex(juce::String(argv[3]).getIntValue());
 juce::Image image(juce::Image::ARGB,editor.getWidth(),editor.getHeight(),true);juce::Graphics graphics(image);editor.paintEntireComponent(graphics,true);
 juce::File output(argc>2?argv[2]:"Preview.png");output.deleteFile();juce::FileOutputStream stream(output);juce::PNGImageFormat png;return png.writeImageToStream(image,stream)?0:3;
}
