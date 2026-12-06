#include "PluginEditor.h"
namespace {
const juce::Colour ink{0xffe4e1d8},dim{0xffa7a7a1},panel{0xff202429},accent{0xff75d6ea},blue{0xffa6d9ef};
class Skin : public juce::LookAndFeel_V4 {
public:
 Skin(){setColour(juce::ScrollBar::thumbColourId,juce::Colour(0xff737a7c));setColour(juce::Label::textColourId,ink);setColour(juce::Slider::textBoxTextColourId,ink);setColour(juce::Slider::textBoxBackgroundColourId,juce::Colours::transparentBlack);setColour(juce::Slider::textBoxOutlineColourId,juce::Colours::transparentBlack);setColour(juce::Slider::thumbColourId,accent);setColour(juce::Slider::trackColourId,accent);setColour(juce::ComboBox::backgroundColourId,juce::Colour(0xff151a1c));setColour(juce::ComboBox::outlineColourId,juce::Colour(0xff485153));setColour(juce::ComboBox::textColourId,ink);setColour(juce::PopupMenu::backgroundColourId,panel);setColour(juce::PopupMenu::textColourId,ink);setColour(juce::TextButton::buttonColourId,juce::Colour(0xff333b3c));setColour(juce::TextButton::textColourOffId,ink);setColour(juce::TextEditor::backgroundColourId,juce::Colour(0xff0d1618));setColour(juce::TextEditor::textColourId,blue);setColour(juce::TextEditor::outlineColourId,juce::Colour(0xff527071));}
 juce::Font getTextButtonFont(juce::TextButton&,int h)override{return juce::Font(juce::FontOptions("Avenir Next",juce::jmin(14.f,h*.56f),juce::Font::bold));}
 juce::Label* createSliderTextBox(juce::Slider& slider)override{auto* label=juce::LookAndFeel_V4::createSliderTextBox(slider);label->setFont(juce::FontOptions("Menlo",14,juce::Font::plain));return label;}
 void drawRotarySlider(juce::Graphics& g,int x,int y,int w,int h,float position,float start,float end,juce::Slider& slider)override{
  auto r=juce::Rectangle<float>((float)x,(float)y,(float)w,(float)h).reduced(9);float radius=std::min(r.getWidth(),r.getHeight())*.5f;auto c=r.getCentre();float angle=start+position*(end-start);
  for(int i=0;i<=10;++i){float a=start+(end-start)*i/10.f;g.setColour(ink.withAlpha(i==0||i==10?.65f:.26f));g.drawLine(c.x+std::sin(a)*(radius+3),c.y-std::cos(a)*(radius+3),c.x+std::sin(a)*(radius+5),c.y-std::cos(a)*(radius+5),1.f);}
  g.setColour(juce::Colours::black.withAlpha(.6f));g.fillEllipse(c.x-radius-2,c.y-radius+3,2*radius+4,2*radius+4);
  g.setGradientFill(juce::ColourGradient(juce::Colour(0xff424545),c.x-radius,c.y-radius,juce::Colour(0xff101212),c.x+radius,c.y+radius,false));g.fillEllipse(c.x-radius,c.y-radius,2*radius,2*radius);
  g.setColour(juce::Colour(0xff080a0a));g.drawEllipse(c.x-radius,c.y-radius,2*radius,2*radius,1.f);
  for(int i=0;i<36;++i){float a=i*juce::MathConstants<float>::twoPi/36;g.setColour(juce::Colours::black.withAlpha(.27f));g.drawLine(c.x+std::sin(a)*(radius-3),c.y-std::cos(a)*(radius-3),c.x+std::sin(a)*(radius-1),c.y-std::cos(a)*(radius-1),1);}
  g.setGradientFill(juce::ColourGradient(juce::Colour(0xffeef0ed),c.x-radius*.6f,c.y-radius*.7f,juce::Colour(0xff747c80),c.x+radius*.6f,c.y+radius*.7f,false));g.fillEllipse(c.x-radius*.72f,c.y-radius*.72f,1.44f*radius,1.44f*radius);g.setColour(slider.findColour(juce::Slider::thumbColourId));g.fillRoundedRectangle(c.x-6,c.y+radius+5,12,3,1);
  g.setColour(juce::Colour(0xff30373b));g.drawLine(c.x+std::sin(angle)*radius*.15f,c.y-std::cos(angle)*radius*.45f,c.x+std::sin(angle)*radius*.88f,c.y-std::cos(angle)*radius*.88f,2.2f);
 }
 void drawLinearSlider(juce::Graphics& g,int x,int y,int w,int h,float value,float,float,juce::Slider::SliderStyle style,juce::Slider& slider)override{
 if(style==juce::Slider::LinearVertical){float cx=x+w*.5f;g.setColour(juce::Colour(0xff0a0d10));g.fillRoundedRectangle(cx-5,(float)y,10,(float)h,2);for(int i=0;i<9;++i){float yy=y+h*i/8.f;g.setColour(ink.withAlpha(.35f));g.drawLine(cx-17,yy,cx-8,yy,1);g.drawLine(cx+8,yy,cx+17,yy,1);}g.setColour(juce::Colours::black.withAlpha(.6f));g.fillRoundedRectangle(cx-18,value-7,36,16,2);g.setGradientFill(juce::ColourGradient(juce::Colour(0xff828b8e),cx,value-6,juce::Colour(0xff242a2d),cx,value+6,false));g.fillRoundedRectangle(cx-17,value-6,34,12,2);g.setColour(ink);g.drawLine(cx-15,value,cx+15,value,1);return;}
 float cy=y+h*.5f;g.setColour(juce::Colour(0xff0b0e12));g.fillRoundedRectangle((float)x,cy-2,(float)w,4,2);g.setColour(slider.findColour(juce::Slider::thumbColourId).withAlpha(.7f));g.fillRoundedRectangle((float)x,cy-1,std::max(0.f,value-x),2,1);g.setColour(juce::Colour(0xffd1d4d0));g.fillRoundedRectangle(value-3,cy-6,6,12,1);
 }
 void drawButtonBackground(juce::Graphics& g,juce::Button& b,const juce::Colour&,bool hover,bool down)override{auto r=b.getLocalBounds().toFloat().reduced(.5f);g.setColour(juce::Colours::black.withAlpha(.45f));g.fillRoundedRectangle(r.translated(0,1),2);g.setGradientFill(juce::ColourGradient(juce::Colour(down?0xff242626:hover?0xff444747:0xff373a3a),r.getTopLeft(),juce::Colour(0xff191b1c),r.getBottomLeft(),false));g.fillRoundedRectangle(r,2);g.setColour(juce::Colour(0xff555959).withAlpha(.6f));g.drawLine(r.getX()+2,r.getY()+1,r.getRight()-2,r.getY()+1);if(b.getToggleState()){g.setColour(accent);g.fillRoundedRectangle(r.getX()+5,r.getBottom()-3,r.getWidth()-10,2,1);}}
 void drawComboBox(juce::Graphics& g,int w,int h,bool,int,int,int,int,juce::ComboBox& box)override{
  auto r=juce::Rectangle<float>(0,0,(float)w,(float)h);g.setColour(juce::Colour(0xff1c1e1e));g.fillRoundedRectangle(r,2);
  g.setColour(juce::Colour(0xff535c61));g.drawRoundedRectangle(r.reduced(.5f),2,1);
  juce::Path arrow;arrow.startNewSubPath((float)w-13,h*.45f);arrow.lineTo((float)w-9,h*.6f);arrow.lineTo((float)w-5,h*.45f);g.setColour(dim);g.strokePath(arrow,juce::PathStrokeType(1));
 }
 void positionComboBoxText(juce::ComboBox& b,juce::Label& l)override{l.setBounds(7,0,b.getWidth()-24,b.getHeight());l.setFont(juce::FontOptions("Avenir Next",13.5f,juce::Font::plain));}
 void drawTabButton(juce::TabBarButton& b,juce::Graphics& g,bool hover,bool)override{auto r=b.getLocalBounds();g.setColour(b.isFrontTab()?ink:dim.withAlpha(hover?1.f:.7f));g.setFont(juce::FontOptions("Avenir Next",11.f,juce::Font::bold));g.drawText(b.getButtonText(),r.reduced(10,0),juce::Justification::centred);if(b.isFrontTab()){g.setColour(ink);g.fillRect(10,r.getBottom()-2,r.getWidth()-20,2);}}
 void drawTabbedButtonBarBackground(juce::TabbedButtonBar&,juce::Graphics&)override{}
 void drawTabAreaBehindFrontButton(juce::TabbedButtonBar&,juce::Graphics&,int,int)override{}
 void drawToggleButton(juce::Graphics& g,juce::ToggleButton& b,bool hover,bool)override{auto r=b.getLocalBounds();g.setColour(juce::Colour(0xff101212));g.fillRoundedRectangle(1,7,25,12,6);g.setColour(b.getToggleState()?accent:dim.darker(.4f));g.fillEllipse(b.getToggleState()?15.f:3.f,9,8,8);g.setColour(hover?ink:dim);g.setFont(juce::FontOptions("Avenir Next",13.5f,juce::Font::plain));g.drawText(b.getButtonText(),r.withTrimmedLeft(34),juce::Justification::centredLeft);}

};
class Control final : public juce::Component, private juce::Timer {
public:
 Control(CMSProcessor& proc,const std::string& id,bool rotary=true,const juce::String& label={},bool small=false):p(proc),d(*cms::find(id)),isRotary(rotary),compact(small){
  title.setText(label.isEmpty()?juce::String(d.name):label,juce::dontSendNotification);title.setJustificationType(rotary?juce::Justification::centred:juce::Justification::centredLeft);title.setFont(juce::FontOptions("Avenir Next",rotary?12.5f:14,juce::Font::plain));addAndMakeVisible(title);
  if(d.choices.empty()){
   slider.setSliderStyle(rotary?(d.section=="Envelope"?juce::Slider::LinearVertical:juce::Slider::RotaryHorizontalVerticalDrag):juce::Slider::LinearHorizontal);slider.setColour(juce::Slider::thumbColourId,(d.section=="Oscillator 1"||d.id=="osc1Level")?juce::Colour(0xffdc70dc):(d.section=="Oscillator 2"||d.id=="osc2Level")?juce::Colour(0xff71e5d6):d.section=="Envelope"?juce::Colour(0xffed947d):accent);slider.setTextBoxStyle(rotary||compact?juce::Slider::TextBoxBelow:juce::Slider::TextBoxRight,false,compact?60:rotary?72:100,18);slider.setRotaryParameters(juce::MathConstants<float>::pi*1.2f,juce::MathConstants<float>::pi*2.8f,true);slider.setMouseDragSensitivity(160);slider.setScrollWheelEnabled(true);
   slider.textFromValueFunction=[this](double v){if(d.name.find("Pitch")!=std::string::npos&&d.section.find("STEP")==0)return juce::MidiMessage::getMidiNoteName((int)v,true,true,3)+" ("+juce::String((int)v)+")";return juce::String(d.text((int)v));};
   slider.valueFromTextFunction=[this](const juce::String& text){return (text.getDoubleValue()-d.displayOffset)/d.displayScale;};
   if(d.displayOffset<0){slider.setDoubleClickReturnValue(true,-d.displayOffset/d.displayScale);}
   addAndMakeVisible(slider);sliderAttachment=std::make_unique<editor::ManualSliderAttachment>(p,d.id,slider);
  }else {
   for(size_t n=0;n<d.choices.size();++n){auto choice=juce::String(d.choices[n]);if(!choice.startsWith("Reserved"))combo.addItem(choice,(int)n+1);}
   combo.getProperties().set("panelSwitch",d.choices.size()<=5 && d.section.find("STEP")!=0 && d.id!="egTarget");addAndMakeVisible(combo);combo.onChange=[this]{if(combo.getSelectedId()>0)p.editParameter(d.id,combo.getSelectedId()-1+d.minimum);};startTimerHz(12);timerCallback();
  }
  setTooltip(" ");
 }
 void resized()override{auto r=getLocalBounds();if(compact){title.setBounds(0,0,0,0);if(d.choices.empty())slider.setBounds(r);else combo.setBounds(r.reduced(2,7));return;}if(isRotary){title.setBounds(r.removeFromTop(19));if(d.choices.empty())slider.setBounds(r);else combo.setBounds(r.removeFromTop(30).reduced(3,0));}else{title.setBounds(r.removeFromTop(d.choices.empty()?19:juce::jmin(18,getHeight()-20)));if(d.choices.empty())slider.setBounds(r.removeFromTop(32));else combo.setBounds(r.removeFromTop(30));}}
 void timerCallback() override {int id=p.parameterValue(d.id)-d.minimum+1;if(combo.getSelectedId()!=id){combo.setSelectedId(id,juce::dontSendNotification);if(combo.getSelectedId()==0)combo.setText(juce::String(d.text(p.parameterValue(d.id))),juce::dontSendNotification);repaint();}}
 void setTooltip(const juce::String&){}
 CMSProcessor& p;const cms::Parameter& d;bool isRotary,compact=false;juce::Label title;juce::Slider slider;juce::ComboBox combo;
 std::unique_ptr<editor::ManualSliderAttachment> sliderAttachment;
 std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> comboAttachment;
};
class Envelope : public juce::Component,private juce::Timer {
public:
 Envelope(CMSProcessor& proc):p(proc){startTimerHz(12);setTooltipText();}
 void setTooltipText(){}
 void paint(juce::Graphics& g)override{
  auto r=getLocalBounds().toFloat().reduced(8,2);g.setColour(juce::Colour(0xff111b1c));g.fillRoundedRectangle(r,3);g.setColour(accent.withAlpha(.07f));for(int i=1;i<5;++i)g.drawHorizontalLine((int)(r.getY()+i*r.getHeight()/5),r.getX(),r.getRight());
  float a=p.parameterValue("attack")/127.f,d=p.parameterValue("decay")/127.f,s=p.parameterValue("sustain")/127.f,rel=p.parameterValue("release")/127.f;
  auto c=r.reduced(8,6);float w=c.getWidth();float x1=c.getX()+w*(.08f+.2f*a),x2=x1+w*(.08f+.2f*d),x3=c.getX()+w*.72f,x4=x3+w*(.07f+.2f*rel);float sy=c.getBottom()-c.getHeight()*s;
  points={juce::Point<float>(x1,c.getY()),{x2,sy},{x3,sy},{x4,c.getBottom()}};
  juce::Path path;path.startNewSubPath(c.getX(),c.getBottom());for(auto point:points)path.lineTo(point);g.setColour(accent);g.strokePath(path,juce::PathStrokeType(1.6f));for(auto pt:points)g.fillEllipse(pt.x-2.5f,pt.y-2.5f,5,5);
 }
 void mouseDown(const juce::MouseEvent& e)override{handle=0;float best=1e9;for(int i=0;i<4;++i){float distance=points[(size_t)i].getDistanceFrom(e.position);if(distance<best){best=distance;handle=i;}}mouseDrag(e);}
 void mouseDrag(const juce::MouseEvent& e)override{auto c=getLocalBounds().toFloat().reduced(16,11);float w=c.getWidth();const char* id="attack";float value=0;if(handle==0)value=(e.position.x-c.getX()-w*.08f)/(w*.2f);if(handle==1){id="decay";value=(e.position.x-points[0].x-w*.08f)/(w*.2f);}if(handle==2){id="sustain";value=(c.getBottom()-e.position.y)/c.getHeight();}if(handle==3){id="release";value=(e.position.x-c.getX()-w*.79f)/(w*.2f);}p.editParameter(id,juce::jlimit(0,127,(int)(value*127)));}
 void timerCallback()override{repaint();}
 CMSProcessor& p;int handle=0;std::array<juce::Point<float>,4> points{};
};
class Panel : public juce::Component,private juce::Timer {
public:
 Panel(CMSProcessor& processor):p(processor),envelope(processor){
  section("LFO",18,12,220,246);section("ENVELOPE",254,12,360,246);section("MODULATION MATRIX",634,12,714,246);
  section("OSCILLATORS",18,280,440,240);section("MIXER",478,280,270,240);section("FILTER",768,280,420,240);section("DISTORTION",1208,280,140,240);
  add("lfoRate",25,44,100,117);add("lfoWave",132,59,95,52,false,"WAVE");add("lfoClockSync",132,118,95,52,false,"SYNC");add("lfoSyncRate",25,164,105,86,true,"CLOCK DIVISION");add("lfoKeySync",132,190,95,52,false,"KEY SYNC");
  for(int i=0;i<4;++i)add(std::array<const char*,4>{"attack","decay","sustain","release"}[i],268+i*83,47,75,137,true);
  addAndMakeVisible(envelope);envelope.setBounds(267,190,328,58);
  for(int osc=1;osc<=2;++osc){int y=osc==1?315:419;std::string pre="osc"+std::to_string(osc);add(pre+"Wave",30,y+2,99,49,false,"OSC "+juce::String(osc)+" / WAVE");add(pre+"Range",139,y+2,82,49,false,"RANGE");add(pre+"Coarse",226,y,70,96,true,"COARSE");add(pre+"Fine",303,y,70,96,true,"FINE");add(pre+"PW",380,y,70,96,true,"PULSE WIDTH");}
  for(int i=0;i<6;++i)add(std::array<const char*,6>{"osc1Level","osc2Level","subLevel","noiseLevel","ringLevel","inputLevel"}[i],483+(i%3)*86,315+(i/3)*102,82,97,true);
  add("cutoff",785,315,127,144,true,"FREQUENCY / HI RES");add("resonance",917,315,80,107);add("overdrive",1002,315,80,107);
  addAndMakeVisible(coarseLabel);coarseLabel.setText("CUTOFF / CC16",juce::dontSendNotification);coarseLabel.setFont(juce::FontOptions("Avenir Next",11,juce::Font::plain));coarseLabel.setJustificationType(juce::Justification::centred);coarseLabel.setBounds(1087,315,93,19);addAndMakeVisible(coarse);coarse.setRange(0,127,1);coarse.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);coarse.setTextBoxStyle(juce::Slider::TextBoxBelow,false,70,18);coarse.setRotaryParameters(juce::MathConstants<float>::pi*1.2f,juce::MathConstants<float>::pi*2.8f,true);coarse.setBounds(1087,334,93,88);coarse.setValue(p.coarseCutoffValue(),juce::dontSendNotification);coarse.onValueChange=[this]{p.editCoarseCutoff((int)coarse.getValue());};startTimerHz(12);
  add("filterShape",785,469,100,47,false,"SHAPE");add("filterSlope",896,469,100,47,false,"SLOPE");add("filterBypass",1007,469,161,47,false,"BYPASS");
  add("distortion",1220,324,116,132,true,"LEVEL");add("distortionType",1220,469,116,47,false,"TYPE");
  for(int row=0;row<4;++row)for(int col=0;col<8;++col){std::string id=std::array<const char*,4>{"env","lfo","seq","velocity"}[row]+std::string(std::array<const char*,8>{"Osc1Pitch","Osc2Pitch","Osc1PW","Osc2PW","Amp","Cutoff","Distortion","AuxCV"}[col]);if(!cms::find(id))continue;auto c=std::make_unique<Control>(p,id,false,juce::String(),true);addAndMakeVisible(*c);c->slider.setColour(juce::Slider::thumbColourId,std::array<juce::Colour,4>{juce::Colour(0xffe99986),accent,juce::Colour(0xffb897dc),juce::Colour(0xffebc982)}[row]);c->setBounds(726+col*77,75+row*42,70,38);matrix.push_back(std::move(c));}

 }
 void timerCallback()override{if(!coarse.isMouseButtonDown())coarse.setValue(p.coarseCutoffValue(),juce::dontSendNotification);}
 void section(juce::String name,int x,int y,int w,int h){sections.push_back({name,{x,y,w,h}});}
 void add(std::string id,int x,int y,int w,int h,bool rotary=true,juce::String label={}){if(!cms::find(id))return;auto c=std::make_unique<Control>(p,id,rotary,label);addAndMakeVisible(*c);c->setBounds(x,y,w,h);controls.push_back(std::move(c));}
 void paint(juce::Graphics& g)override{g.fillAll(panel);for(auto& sec:sections){auto r=sec.second;g.setColour(accent);g.fillRect(r.getX(),r.getY(),r.getWidth(),3);g.setColour(ink);g.setFont(juce::FontOptions("Avenir Next",13,juce::Font::bold));g.drawText(sec.first,r.getX(),r.getY()+6,r.getWidth(),18,juce::Justification::left);g.setColour(ink.withAlpha(.12f));g.drawVerticalLine(r.getRight()+8,(float)r.getY()+5,(float)r.getBottom());}g.setColour(dim);g.setFont(juce::FontOptions("Avenir Next",11,juce::Font::plain));for(int col=0;col<8;++col){g.setFont(juce::FontOptions("Avenir Next",11,juce::Font::plain));g.drawText(std::array<const char*,8>{"OSC 1 PITCH","OSC 2 PITCH","OSC 1 PWM","OSC 2 PWM","AMP","FILTER","DISTORTION","AUX CV"}[col],720+col*77,42,76,26,juce::Justification::centred);}for(int row=0;row<4;++row){g.setFont(juce::FontOptions("Avenir Next",12,juce::Font::bold));g.setColour(std::array<juce::Colour,4>{juce::Colour(0xffe99986),accent,juce::Colour(0xffb897dc),juce::Colour(0xffebc982)}[row]);g.drawText(std::array<const char*,4>{"ENVELOPE","LFO","MOD SEQ","VELOCITY"}[row],645,75+row*42,74,38,juce::Justification::centredLeft);}g.setColour(dim);g.drawText("PARAPHONIC ANALOGUE SYNTHESIZER  /  LIVE PATCH CONTROL",19,543,900,20,juce::Justification::left);}
 CMSProcessor& p;Envelope envelope;juce::Slider coarse;juce::Label coarseLabel;std::vector<std::pair<juce::String,juce::Rectangle<int>>> sections;std::vector<std::unique_ptr<Control>> controls,matrix;
};
class ParameterGrid : public juce::Component {
public:
 ParameterGrid(CMSProcessor& p,const std::vector<std::string>& sections,int columns=5):cols(columns){int n=0;for(auto& d:cms::parameters())if(d.id!="category"&&std::find(sections.begin(),sections.end(),d.section)!=sections.end()){auto c=std::make_unique<Control>(p,d.id,false,juce::String(d.section+" / "+d.name));addAndMakeVisible(*c);c->setBounds(16+(n%cols)*264,16+(n/cols)*78,250,64);controls.push_back(std::move(c));++n;}setSize(cols*264+20,((n+cols-1)/cols)*78+25);}
 void paint(juce::Graphics& g)override{g.fillAll(panel);}
 int cols;std::vector<std::unique_ptr<Control>> controls;
};
class Connections : public juce::Component {
public:
 Connections(CMSProcessor& proc):p(proc){
  for(auto* l:{&inputLabel,&outputLabel,&channelLabel}){addAndMakeVisible(*l);l->setFont(juce::FontOptions("Avenir Next",16.0f,juce::Font::plain));}
  inputLabel.setText("Synth MIDI input",juce::dontSendNotification);outputLabel.setText("Synth MIDI output",juce::dontSendNotification);channelLabel.setText("Synth MIDI channel (OSC 1)",juce::dontSendNotification);
  for(auto& d:juce::MidiInput::getAvailableDevices())input.addItem(d.name,input.getNumItems()+1);for(auto& d:juce::MidiOutput::getAvailableDevices())output.addItem(d.name,output.getNumItems()+1);
  input.setEditableText(true);output.setEditableText(true);input.setText(p.inputPort(),juce::dontSendNotification);output.setText(p.outputPort(),juce::dontSendNotification);addAndMakeVisible(input);addAndMakeVisible(output);
  ch.setRange(1,16,1);ch.setSliderStyle(juce::Slider::LinearHorizontal);ch.setTextBoxStyle(juce::Slider::TextBoxRight,false,60,25);ch.setValue(p.channel());addAndMakeVisible(ch);
  electra.setButtonText("Sync with Electra One (Port 1, Circuit channel 11)");router.setButtonText("Electra router is already running");electra.setToggleState(p.electraEnabled(),juce::dontSendNotification);router.setToggleState(p.routerEnabled(),juce::dontSendNotification);addAndMakeVisible(electra);addAndMakeVisible(router);
  hostNotes.setButtonText("Send MIDI from this track to the synth");hostNotes.setToggleState(p.hostNotesEnabled(),juce::dontSendNotification);hostNotes.onClick=[this]{p.setHostNotesEnabled(hostNotes.getToggleState());};addAndMakeVisible(hostNotes);
  hostNotesHelp.setText("Sends notes and MIDI CC automation. Set the host Sound MIDI output to None to avoid duplicates.",juce::dontSendNotification);hostNotesHelp.setFont(juce::FontOptions("Avenir Next",13,juce::Font::plain));hostNotesHelp.setColour(juce::Label::textColourId,dim);hostNotesHelp.setJustificationType(juce::Justification::topLeft);addAndMakeVisible(hostNotesHelp);
  apply.setButtonText("APPLY & RECONNECT");apply.onClick=[this]{p.setConnection(input.getText(),output.getText(),(int)ch.getValue(),electra.getToggleState(),router.getToggleState());};addAndMakeVisible(apply);
  help.setText("Setup: Circuit Mono Station USB MIDI, channel 1 by default; monitor the synth's audio return on an input track of the host.\n\nThe track with this editor plays the synth over MIDI. The complete sound patch is saved in your project.\n\nElectra controls for Circuit use channel 11. The editor follows hardware and Electra changes and keeps the project sound in sync.\n\nReceive captures the current sound. Send recalls the project patch into the temporary sound buffer. Load selects one of 64 hardware patches. Import and export use Circuit Mono Station SysEx files.\n\nSound patches contain synthesis and modulation settings. Sequencer sessions and patterns remain on the hardware. No saved hardware slots are overwritten by Send.",juce::dontSendNotification);help.setJustificationType(juce::Justification::topLeft);help.setFont(juce::FontOptions("Avenir Next",16.0f,juce::Font::plain));addAndMakeVisible(help);
 }
 void resized()override{inputLabel.setBounds(28,25,190,30);input.setBounds(225,25,390,30);outputLabel.setBounds(28,70,190,30);output.setBounds(225,70,390,30);channelLabel.setBounds(28,115,190,30);ch.setBounds(225,115,390,30);electra.setBounds(28,170,560,30);router.setBounds(28,205,560,30);apply.setBounds(28,255,260,35);hostNotes.setBounds(28,312,560,30);hostNotesHelp.setBounds(61,345,527,40);help.setBounds(670,30,getWidth()-700,getHeight()-60);}
 void paint(juce::Graphics& g)override{g.fillAll(panel);}
 CMSProcessor& p;juce::Label inputLabel,outputLabel,channelLabel,help,hostNotesHelp;juce::ComboBox input,output;juce::Slider ch;juce::ToggleButton electra,router,hostNotes;juce::TextButton apply;
};
}
CMSEditor::CMSEditor(CMSProcessor& proc):AudioProcessorEditor(proc),processor(proc),skin(std::make_unique<Skin>()){
 setLookAndFeel(skin.get());setSize(1400,770);setResizable(false,false);
 title.setText("circuit mono station",juce::dontSendNotification);title.setFont(juce::FontOptions("Helvetica Neue","Light",26));subtitle.setText("NOVATION / PARAPHONIC ANALOGUE SYNTHESIZER",juce::dontSendNotification);subtitle.setFont(juce::FontOptions("Avenir Next",12.0f,juce::Font::plain));subtitle.setColour(juce::Label::textColourId,dim);
 for(auto* component:std::vector<juce::Component*>{&title,&subtitle,&patchName,&patchNumber,&capture,&receive,&send,&load,&previous,&next,&importButton,&exportButton,&restore,&statusLabel,&selectorLabel,&tabs})addAndMakeVisible(*component);
 patchName.setFont(juce::FontOptions("Menlo",19,juce::Font::plain));patchName.setColour(juce::TextEditor::outlineColourId,juce::Colours::transparentBlack);patchName.setColour(juce::TextEditor::focusedOutlineColourId,juce::Colours::transparentBlack);patchName.setColour(juce::TextEditor::backgroundColourId,juce::Colours::transparentBlack);patchName.setInputRestrictions(16);patchName.onReturnKey=[this]{processor.renamePatch(patchName.getText());patchName.giveAwayKeyboardFocus();};patchName.onFocusLost=[this]{if(processor.hasPatch()&&patchName.getText()!=processor.name())processor.renamePatch(patchName.getText());};
 patchNumber.setRange(1,64,1);patchNumber.setSliderStyle(juce::Slider::IncDecButtons);patchNumber.setTextBoxStyle(juce::Slider::TextBoxLeft,false,72,30);patchNumber.textFromValueFunction=[](double v){return "P"+juce::String((int)v).paddedLeft('0',3);};patchNumber.valueFromTextFunction=[](const juce::String& s){return s.retainCharacters("0123456789").getDoubleValue();};patchNumber.setValue(1);patchNumber.updateText();
 capture.onClick=[this]{processor.captureBasePatch();};receive.onClick=[this]{processor.receivePatch();};send.onClick=[this]{processor.sendPatch();};load.onClick=[this]{processor.loadProgram((int)patchNumber.getValue());};previous.onClick=[this]{patchNumber.setValue(std::max(1,(int)patchNumber.getValue()-1));processor.loadProgram((int)patchNumber.getValue());};next.onClick=[this]{patchNumber.setValue(std::min(64,(int)patchNumber.getValue()+1));processor.loadProgram((int)patchNumber.getValue());};
 importButton.onClick=[this]{chooseFile(true);};exportButton.onClick=[this]{chooseFile(false);};selectorLabel.setText("PROGRAM / select then load",juce::dontSendNotification);selectorLabel.setFont(juce::FontOptions("Avenir Next",13.0f,juce::Font::plain));selectorLabel.setColour(juce::Label::textColourId,dim);restore.setToggleState(processor.autoRestoreEnabled(),juce::dontSendNotification);restore.onClick=[this]{processor.setAutoRestore(restore.getToggleState());};
 tabs.addTab("SYNTH PANEL",panel,new Panel(proc),true);
 auto* scroll=new juce::Viewport();scroll->setScrollBarsShown(true,false);std::vector<std::string> groups;for(auto& d:cms::parameters())if(std::find(groups.begin(),groups.end(),d.section)==groups.end())groups.push_back(d.section);scroll->setViewedComponent(new ParameterGrid(proc,groups),true);tabs.addTab("ALL PATCH PARAMETERS",panel,scroll,true);
 tabs.addTab("CONNECTION",panel,new Connections(proc),true);tabs.setOutline(0);tabs.setTabBarDepth(36);startTimerHz(12);timerCallback();
}
CMSEditor::~CMSEditor(){stopTimer();setLookAndFeel(nullptr);}
void CMSEditor::paint(juce::Graphics& g){
 g.fillAll(juce::Colour(0xff1d1f1f));g.setColour(juce::Colour(0xff272929));g.fillRect(10,10,getWidth()-20,103);g.setColour(juce::Colour(0xff121718));g.fillRoundedRectangle(282,18,247,68,4);g.setColour(juce::Colour(0xff465253));g.drawRoundedRectangle(282,18,247,68,4,1);g.setColour(dim);g.setFont(juce::FontOptions("Avenir Next",11.0f,juce::Font::bold));g.drawText("PATCH NAME / EDIT BUFFER",299,22,214,14,juce::Justification::left);
 g.setColour(juce::Colour(0xff393c3c));g.drawHorizontalLine(112,25,(float)getWidth()-25);
 g.setColour(processor.connected()?accent:juce::Colour(0xffd2a56e));g.fillEllipse(28,(float)getHeight()-27,6,6);
 for(auto pt:{juce::Point<float>(14,14),{(float)getWidth()-14,14},{14,(float)getHeight()-14},{(float)getWidth()-14,(float)getHeight()-14}}){g.setColour(juce::Colour(0xff111313));g.fillEllipse(pt.x-3,pt.y-3,6,6);g.setColour(juce::Colour(0xff555959));g.drawLine(pt.x-1.5f,pt.y+1.5f,pt.x+1.5f,pt.y-1.5f,.7f);}
}
void CMSEditor::resized(){title.setBounds(26,20,246,37);subtitle.setBounds(28,61,244,29);patchName.setBounds(297,41,215,31);patchNumber.setBounds(548,29,116,30);previous.setBounds(672,29,30,30);next.setBounds(707,29,30,30);load.setBounds(748,29,67,30);receive.setBounds(850,29,88,30);send.setBounds(947,29,72,30);importButton.setBounds(1050,29,78,30);exportButton.setBounds(1137,29,78,30);capture.setBounds(850,74,120,26);restore.setBounds(980,74,250,26);selectorLabel.setBounds(549,68,277,25);tabs.setBounds(18,123,getWidth()-36,getHeight()-166);statusLabel.setBounds(42,getHeight()-38,getWidth()-66,28);}
void CMSEditor::timerCallback(){auto name=processor.name();if(name!=shownName&&!patchName.hasKeyboardFocus(false)){shownName=name;patchName.setText(name,false);}int number=processor.program();if(number!=shownProgram&&number>0){shownProgram=number;patchNumber.setValue(number,juce::dontSendNotification);}statusLabel.setText(processor.status(),juce::dontSendNotification);capture.setEnabled(processor.hasPatch());send.setEnabled(processor.hasPatch());exportButton.setEnabled(processor.hasPatch());repaint();}
void CMSEditor::chooseFile(bool importing){chooser=std::make_unique<juce::FileChooser>(importing?"Import Circuit Mono Station patch":"Export Circuit Mono Station patch",juce::File::getSpecialLocation(juce::File::userDocumentsDirectory).getChildFile(processor.name()+".syx"),importing?"*.syx;*.bin":"*.syx");auto flags=importing?(juce::FileBrowserComponent::openMode|juce::FileBrowserComponent::canSelectFiles):(juce::FileBrowserComponent::saveMode|juce::FileBrowserComponent::canSelectFiles|juce::FileBrowserComponent::warnAboutOverwriting);juce::Component::SafePointer<CMSEditor> safe(this);chooser->launchAsync(flags,[safe,importing](const juce::FileChooser& fc){if(!safe)return;auto file=fc.getResult();if(file==juce::File())return;bool ok=importing?safe->processor.importPatch(file):safe->processor.exportPatch(file);if(!ok)juce::AlertWindow::showMessageBoxAsync(juce::MessageBoxIconType::WarningIcon,"Program transfer",importing?"That file does not contain a valid Circuit Mono Station patch.":"The program could not be saved.");});}
