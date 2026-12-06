#include "PluginEditor.h"
namespace {
const juce::Colour ink{0xffe4e1d8},dim{0xffa7a7a1},panel{0xff262727},accent{0xffb7c9eb},blue{0xffc2d3f3};
class Skin : public juce::LookAndFeel_V4 {
public:
 Skin(){setColour(juce::ScrollBar::thumbColourId,juce::Colour(0xff737a7c));setColour(juce::Label::textColourId,ink);setColour(juce::Slider::textBoxTextColourId,ink);setColour(juce::Slider::textBoxBackgroundColourId,juce::Colours::transparentBlack);setColour(juce::Slider::textBoxOutlineColourId,juce::Colours::transparentBlack);setColour(juce::Slider::thumbColourId,accent);setColour(juce::Slider::trackColourId,accent);setColour(juce::ComboBox::backgroundColourId,juce::Colour(0xff151a1c));setColour(juce::ComboBox::outlineColourId,juce::Colour(0xff485153));setColour(juce::ComboBox::textColourId,ink);setColour(juce::PopupMenu::backgroundColourId,panel);setColour(juce::PopupMenu::textColourId,ink);setColour(juce::TextButton::buttonColourId,juce::Colour(0xff333b3c));setColour(juce::TextButton::textColourOffId,ink);setColour(juce::TextEditor::backgroundColourId,juce::Colour(0xff0d1618));setColour(juce::TextEditor::textColourId,blue);setColour(juce::TextEditor::outlineColourId,juce::Colour(0xff527071));}
 juce::Font getTextButtonFont(juce::TextButton&,int h)override{return juce::Font(juce::FontOptions("Avenir Next",juce::jmin(14.f,h*.56f),juce::Font::bold));}
 juce::Label* createSliderTextBox(juce::Slider& slider)override{auto* label=juce::LookAndFeel_V4::createSliderTextBox(slider);label->setFont(juce::FontOptions("Menlo",14,juce::Font::plain));return label;}
 void drawRotarySlider(juce::Graphics& g,int x,int y,int w,int h,float position,float start,float end,juce::Slider&)override{
  auto r=juce::Rectangle<float>((float)x,(float)y,(float)w,(float)h).reduced(9);float radius=std::min(r.getWidth(),r.getHeight())*.5f;auto c=r.getCentre();float angle=start+position*(end-start);
  for(int i=0;i<=10;++i){float a=start+(end-start)*i/10.f;g.setColour(ink.withAlpha(i==0||i==10?.65f:.26f));g.drawLine(c.x+std::sin(a)*(radius+3),c.y-std::cos(a)*(radius+3),c.x+std::sin(a)*(radius+5),c.y-std::cos(a)*(radius+5),1.f);}
  g.setColour(juce::Colours::black.withAlpha(.6f));g.fillEllipse(c.x-radius-2,c.y-radius+3,2*radius+4,2*radius+4);
  g.setGradientFill(juce::ColourGradient(juce::Colour(0xff424545),c.x-radius,c.y-radius,juce::Colour(0xff101212),c.x+radius,c.y+radius,false));g.fillEllipse(c.x-radius,c.y-radius,2*radius,2*radius);
  g.setColour(juce::Colour(0xff080a0a));g.drawEllipse(c.x-radius,c.y-radius,2*radius,2*radius,1.f);
  for(int i=0;i<36;++i){float a=i*juce::MathConstants<float>::twoPi/36;g.setColour(juce::Colours::black.withAlpha(.27f));g.drawLine(c.x+std::sin(a)*(radius-3),c.y-std::cos(a)*(radius-3),c.x+std::sin(a)*(radius-1),c.y-std::cos(a)*(radius-1),1);}
  g.setColour(juce::Colour(0xff303333));g.fillEllipse(c.x-radius*.76f,c.y-radius*.76f,1.52f*radius,1.52f*radius);
  g.setColour(ink);g.drawLine(c.x+std::sin(angle)*radius*.45f,c.y-std::cos(angle)*radius*.45f,c.x+std::sin(angle)*radius*.88f,c.y-std::cos(angle)*radius*.88f,2.2f);
 }
 void drawLinearSlider(juce::Graphics& g,int x,int y,int w,int h,float value,float,float,juce::Slider::SliderStyle,juce::Slider&)override{float cy=y+h*.5f;g.setColour(juce::Colour(0xff101212));g.fillRoundedRectangle((float)x,cy-2,(float)w,4,2);g.setColour(juce::Colour(0xff727a7c));g.fillRoundedRectangle((float)x,cy-1,std::max(0.f,value-x),2,1);g.setColour(juce::Colour(0xffd1d4d0));g.fillRoundedRectangle(value-3,cy-6,6,12,1);}
 void drawButtonBackground(juce::Graphics& g,juce::Button& b,const juce::Colour&,bool hover,bool down)override{auto r=b.getLocalBounds().toFloat().reduced(.5f);g.setColour(juce::Colours::black.withAlpha(.45f));g.fillRoundedRectangle(r.translated(0,1),2);g.setGradientFill(juce::ColourGradient(juce::Colour(down?0xff242626:hover?0xff444747:0xff373a3a),r.getTopLeft(),juce::Colour(0xff191b1c),r.getBottomLeft(),false));g.fillRoundedRectangle(r,2);g.setColour(juce::Colour(0xff555959).withAlpha(.6f));g.drawLine(r.getX()+2,r.getY()+1,r.getRight()-2,r.getY()+1);if(b.getToggleState()){g.setColour(accent);g.fillRoundedRectangle(r.getX()+5,r.getBottom()-3,r.getWidth()-10,2,1);}}
 void drawComboBox(juce::Graphics& g,int w,int h,bool,int,int,int,int,juce::ComboBox& box)override{
  auto r=juce::Rectangle<float>(0,0,(float)w,(float)h);g.setColour(juce::Colour(0xff1c1e1e));g.fillRoundedRectangle(r,2);
  if(box.getProperties().getWithDefault("panelSwitch",false)){
   g.setColour(juce::Colour(0xff090b0b));g.fillEllipse(5,1,18,18);g.setColour(juce::Colour(0xff666a6a));g.drawEllipse(5,1,18,18,1);
   float tilt=box.getNumItems()>1?((box.getSelectedItemIndex()/(float)(box.getNumItems()-1))-.5f)*8:0;
   g.setGradientFill(juce::ColourGradient(juce::Colour(0xfff3f3eb),10+tilt,1,juce::Colour(0xff737c7f),16+tilt,17,false));g.fillRoundedRectangle(10+tilt,1,6,16,2);g.setColour(juce::Colour(0xffeef0ed));g.fillEllipse(10+tilt,0,6,4);
  }else{g.setColour(juce::Colour(0xff4a4d4d));g.drawLine(0,(float)h-1,(float)w,(float)h-1);}
  juce::Path arrow;arrow.startNewSubPath((float)w-13,h*.45f);arrow.lineTo((float)w-9,h*.6f);arrow.lineTo((float)w-5,h*.45f);g.setColour(dim);g.strokePath(arrow,juce::PathStrokeType(1));
 }
 void positionComboBoxText(juce::ComboBox& b,juce::Label& l)override{l.setBounds(b.getProperties().getWithDefault("panelSwitch",false)?28:7,0,b.getWidth()-(b.getProperties().getWithDefault("panelSwitch",false)?45:24),b.getHeight());l.setFont(juce::FontOptions("Avenir Next",13.5f,juce::Font::plain));}
 void drawTabButton(juce::TabBarButton& b,juce::Graphics& g,bool hover,bool)override{auto r=b.getLocalBounds();g.setColour(b.isFrontTab()?ink:dim.withAlpha(hover?1.f:.7f));g.setFont(juce::FontOptions("Avenir Next",11.f,juce::Font::bold));g.drawText(b.getButtonText(),r.reduced(10,0),juce::Justification::centred);if(b.isFrontTab()){g.setColour(ink);g.fillRect(10,r.getBottom()-2,r.getWidth()-20,2);}}
 void drawTabbedButtonBarBackground(juce::TabbedButtonBar&,juce::Graphics&)override{}
 void drawTabAreaBehindFrontButton(juce::TabbedButtonBar&,juce::Graphics&,int,int)override{}
 void drawToggleButton(juce::Graphics& g,juce::ToggleButton& b,bool hover,bool)override{auto r=b.getLocalBounds();g.setColour(juce::Colour(0xff101212));g.fillRoundedRectangle(1,7,25,12,6);g.setColour(b.getToggleState()?accent:dim.darker(.4f));g.fillEllipse(b.getToggleState()?15.f:3.f,9,8,8);g.setColour(hover?ink:dim);g.setFont(juce::FontOptions("Avenir Next",13.5f,juce::Font::plain));g.drawText(b.getButtonText(),r.withTrimmedLeft(34),juce::Justification::centredLeft);}

};
class Control final : public juce::Component, private juce::Timer {
public:
 Control(XDProcessor& proc,const std::string& id,bool rotary=true,const juce::String& label={}):p(proc),d(*xd::find(id)),isRotary(rotary){
  title.setText(label.isEmpty()?juce::String(d.name):label,juce::dontSendNotification);title.setJustificationType(rotary?juce::Justification::centred:juce::Justification::centredLeft);title.setFont(juce::FontOptions("Avenir Next",rotary?12.5f:14,juce::Font::plain));addAndMakeVisible(title);
  if(d.choices.empty()){
   slider.setSliderStyle(rotary?juce::Slider::RotaryHorizontalVerticalDrag:juce::Slider::LinearHorizontal);slider.setTextBoxStyle(rotary?juce::Slider::TextBoxBelow:juce::Slider::TextBoxRight,false,rotary?72:100,18);slider.setRotaryParameters(juce::MathConstants<float>::pi*1.2f,juce::MathConstants<float>::pi*2.8f,true);slider.setMouseDragSensitivity(160);slider.setScrollWheelEnabled(true);
   slider.textFromValueFunction=[this](double v){if(d.name.find("Pitch")!=std::string::npos&&d.section.find("STEP")==0)return juce::MidiMessage::getMidiNoteName((int)v,true,true,3)+" ("+juce::String((int)v)+")";return juce::String(d.text((int)v));};
   slider.valueFromTextFunction=[this](const juce::String& text){return (text.getDoubleValue()-d.displayOffset)/d.displayScale;};
   if(d.maximum==1023){slider.setDoubleClickReturnValue(true,(d.id.find("pitch")!=std::string::npos||d.id=="egIntensity"||d.id=="lfoIntensity")?512:0);}
   addAndMakeVisible(slider);sliderAttachment=std::make_unique<editor::ManualSliderAttachment>(p,d.id,slider);
  }else {
   for(size_t n=0;n<d.choices.size();++n){auto choice=juce::String(d.choices[n]);if(!choice.startsWith("Reserved"))combo.addItem(choice,(int)n+1);}
   combo.getProperties().set("panelSwitch",d.choices.size()<=5 && d.section.find("STEP")!=0 && d.id!="egTarget");addAndMakeVisible(combo);combo.onChange=[this]{if(combo.getSelectedId()>0)p.editParameter(d.id,combo.getSelectedId()-1+d.minimum);};startTimerHz(12);timerCallback();
  }
  setTooltip(" ");
 }
 void paint(juce::Graphics& g)override{if(d.id!="vco1wave"&&d.id!="vco2wave"&&d.id!="lfoWave")return;float x=(float)getWidth()-23,y=7;juce::Path wave;int v=p.parameterValue(d.id);wave.startNewSubPath(x,y+6);if(v==0){wave.lineTo(x,y);wave.lineTo(x+7,y);wave.lineTo(x+7,y+6);wave.lineTo(x+14,y+6);}else if(v==1){wave.lineTo(x+7,y);wave.lineTo(x+14,y+6);}else{wave.lineTo(x+12,y);wave.lineTo(x+12,y+6);wave.lineTo(x+14,y+5);}g.setColour(ink.withAlpha(.7f));g.strokePath(wave,juce::PathStrokeType(1));}
 void resized()override{auto r=getLocalBounds();if(isRotary){title.setBounds(r.removeFromTop(19));if(d.choices.empty())slider.setBounds(r);else combo.setBounds(r.removeFromTop(30).reduced(3,0));}else{title.setBounds(r.removeFromTop(d.choices.empty()?19:juce::jmin(18,getHeight()-20)));if(d.choices.empty())slider.setBounds(r.removeFromTop(32));else combo.setBounds(r.removeFromTop(30));}}
 void timerCallback() override {int id=p.parameterValue(d.id)-d.minimum+1;if(combo.getSelectedId()!=id){combo.setSelectedId(id,juce::dontSendNotification);if(combo.getSelectedId()==0)combo.setText(juce::String(d.text(p.parameterValue(d.id))),juce::dontSendNotification);repaint();}}
 void setTooltip(const juce::String&){}
 XDProcessor& p;const xd::Parameter& d;bool isRotary;juce::Label title;juce::Slider slider;juce::ComboBox combo;
 std::unique_ptr<editor::ManualSliderAttachment> sliderAttachment;
 std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> comboAttachment;
};
class Envelope : public juce::Component,private juce::Timer {
public:
 Envelope(XDProcessor& proc):p(proc){startTimerHz(12);setTooltipText();}
 void setTooltipText(){}
 void paint(juce::Graphics& g)override{
  auto r=getLocalBounds().toFloat().reduced(8,2);g.setColour(juce::Colour(0xff111b1c));g.fillRoundedRectangle(r,3);g.setColour(accent.withAlpha(.07f));for(int i=1;i<5;++i)g.drawHorizontalLine((int)(r.getY()+i*r.getHeight()/5),r.getX(),r.getRight());
  float a=p.parameterValue("ampAttack")/1023.f,d=p.parameterValue("ampDecay")/1023.f,s=p.parameterValue("ampSustain")/1023.f,rel=p.parameterValue("ampRelease")/1023.f;
  auto c=r.reduced(8,6);float w=c.getWidth();float x1=c.getX()+w*(.08f+.2f*a),x2=x1+w*(.08f+.2f*d),x3=c.getX()+w*.72f,x4=x3+w*(.07f+.2f*rel);float sy=c.getBottom()-c.getHeight()*s;
  points={juce::Point<float>(x1,c.getY()),{x2,sy},{x3,sy},{x4,c.getBottom()}};
  juce::Path path;path.startNewSubPath(c.getX(),c.getBottom());for(auto point:points)path.lineTo(point);g.setColour(accent);g.strokePath(path,juce::PathStrokeType(1.6f));for(auto pt:points)g.fillEllipse(pt.x-2.5f,pt.y-2.5f,5,5);
 }
 void mouseDown(const juce::MouseEvent& e)override{handle=0;float best=1e9;for(int i=0;i<4;++i){float distance=points[(size_t)i].getDistanceFrom(e.position);if(distance<best){best=distance;handle=i;}}mouseDrag(e);}
 void mouseDrag(const juce::MouseEvent& e)override{auto c=getLocalBounds().toFloat().reduced(16,11);float w=c.getWidth();const char* id="ampAttack";float value=0;if(handle==0)value=(e.position.x-c.getX()-w*.08f)/(w*.2f);if(handle==1){id="ampDecay";value=(e.position.x-points[0].x-w*.08f)/(w*.2f);}if(handle==2){id="ampSustain";value=(c.getBottom()-e.position.y)/c.getHeight();}if(handle==3){id="ampRelease";value=(e.position.x-c.getX()-w*.79f)/(w*.2f);}p.editParameter(id,juce::jlimit(0,1023,(int)(value*1023)));}
 void timerCallback()override{repaint();}
 XDProcessor& p;int handle=0;std::array<juce::Point<float>,4> points{};
};
class Panel : public juce::Component,private juce::Timer {
public:
 Panel(XDProcessor& proc,std::function<void(int)> stepClicked):p(proc),envelope(proc){
  section("VOICE",10,12,132,526);section("VCO 1",150,12,410,148);section("VCO 2",150,170,410,185);section("MULTI ENGINE",150,365,410,173);section("MIXER",570,12,104,526);section("FILTER",684,12,134,526);section("AMP EG",830,12,318,183);section("EG",830,205,318,148);section("LFO",830,363,318,175);section("EFFECTS",1160,12,210,526);
  add("voiceDepth",22,48,108,110);add("voiceMode",17,174,116,60,false);add("portamento",22,250,108,110);add("octave",17,382,116,58,false);add("keyTrig",17,452,116,58,false);
  for(int n=1;n<=2;++n){int y=n==1?40:198;auto prefix="vco"+std::to_string(n);add(prefix+"wave",158,y+30,90,58,false);add(prefix+"octave",254,y+30,86,58,false);add(prefix+"pitch",350,y,96,112);add(prefix+"shape",450,y,96,112);}
  add("sync",158,286,90,56,false);add("ring",254,286,86,56,false);add("crossmod",350,303,196,50,false);
  add("multiType",158,398,90,58,false);add("multiSelect",254,398,90,58,false);add("multiShape",350,394,96,113);add("multiShift",450,394,96,113);
  add("vco1Level",576,46,92,119);add("vco2Level",576,216,92,119);add("multiLevel",576,391,92,119);
  add("cutoff",689,50,124,138);add("resonance",698,220,106,120);add("drive",691,380,120,60,false);add("keytrack",691,459,120,60,false);
  for(int n=0;n<4;++n)add(std::array<const char*,4>{"ampAttack","ampDecay","ampSustain","ampRelease"}[(size_t)n],835+n*77,38,77,106);
  addAndMakeVisible(envelope);envelope.setBounds(840,110,298,30);
  add("egAttack",835,233,76,111);add("egDecay",912,233,76,111);add("egIntensity",989,233,76,111);add("egTarget",1068,264,74,65,false);
  add("lfoRate",835,397,88,107);add("lfoIntensity",924,397,88,107);add("lfoWave",1018,391,123,46,false);add("lfoMode",1018,438,123,46,false);add("lfoTarget",1018,486,123,46,false);
  for(int k=0;k<3;++k){fxButtons[(size_t)k].setButtonText(std::array<const char*,3>{"MOD","DELAY","REVERB"}[(size_t)k]);addAndMakeVisible(fxButtons[(size_t)k]);fxButtons[(size_t)k].setBounds(1168+k*65,32,62,24);fxButtons[(size_t)k].onClick=[this,k]{fxPage=k;rebuildFx();};}
  rebuildFx();
  for(int n=0;n<16;++n){auto& b=steps[(size_t)n];b.setButtonText(juce::String(n+1));addAndMakeVisible(b);b.setBounds(152+n*65,453,57,26);b.onClick=[stepClicked,n]{stepClicked(n+1);};}
  startTimerHz(8);refreshMulti();
 }
 void section(const juce::String& name,int x,int y,int w,int h){sections.push_back({name,{x,(int)(y*.76f),w,(int)(h*.76f)}});}
 void add(const std::string& id,int x,int y,int w,int h,bool rotary=true){
  if(id=="multiSelect"||id=="multiShape"||id=="multiShift"){dynamicBoxes[id]={x,(int)(y*.76f),w,(int)(h*.76f)};return;}
  auto c=std::make_unique<Control>(p,id,rotary);addAndMakeVisible(*c);c->setBounds(x,(int)(y*.76f),w,(int)(h*.76f));controls.push_back(std::move(c));
 }
 void rebuildFx(){fxControls.clear();auto prefix=fxPage==0?std::string("mod"):fxPage==1?"delay":"reverb";fxButtons[(size_t)fxPage].setToggleState(true,juce::dontSendNotification);for(int k=0;k<3;++k)if(k!=fxPage)fxButtons[(size_t)k].setToggleState(false,juce::dontSendNotification);
  auto create=[&](std::string id,int x,int y,int w,int h,bool rot=true,const juce::String& name={}){auto c=std::make_unique<Control>(p,id,rot,name);addAndMakeVisible(*c);c->setBounds(x,(int)(y*.76f),w,(int)(h*.76f));fxControls.push_back(std::move(c));};
  create(prefix+"On",1170,89,190,54,false,"ON / OFF");create(prefix+"Type",1170,154,190,59,false,"TYPE");
  if(fxPage==0){int type=p.parameterValue("modType");create(std::array<const char*,5>{"chorus","ensemble","phaser","flanger","userFx"}[(size_t)juce::jlimit(1,5,type)-1],1170,224,190,59,false,"SUBTYPE");}
  create(prefix+"Time",1171,300,91,120,true,"TIME");create(prefix+"Depth",1264,300,91,120,true,"DEPTH");
  if(fxPage!=0)create(prefix+"Mix",1170,450,190,70,false,"DRY / WET");
  lastModType=p.parameterValue("modType");
 }
 void refreshMulti(){int type=p.parameterValue("multiType");if(type==lastMultiType)return;lastMultiType=type;multiControls.clear();std::string pre=std::array<const char*,3>{"noise","vpm","user"}[(size_t)juce::jlimit(0,2,type)];
  for(auto& key:std::array<std::string,3>{"multiSelect","multiShape","multiShift"}){std::string id=pre+(key=="multiSelect"?"Select":key=="multiShape"?"Shape":"ShiftShape");auto c=std::make_unique<Control>(p,id,key!="multiSelect",key=="multiSelect"?"SELECT":key=="multiShape"?"SHAPE":"SHIFT SHAPE");addAndMakeVisible(*c);c->setBounds(dynamicBoxes[key]);multiControls.push_back(std::move(c));}
 }
 void paint(juce::Graphics& g)override{
  g.setGradientFill(juce::ColourGradient(juce::Colour(0xff2b2d2d),0,0,panel,0,(float)getHeight(),false));g.fillRect(getLocalBounds());
  for(auto& s:sections){auto r=s.second;g.setColour(ink.withAlpha(.85f));g.setFont(juce::FontOptions("Avenir Next",13.0f,juce::Font::bold));g.drawText(s.first,r.getX()+9,r.getY()-4,r.getWidth()-18,18,juce::Justification::left);g.setColour(ink.withAlpha(.19f));g.drawLine((float)r.getX()+8,(float)r.getY()+17,(float)r.getRight()-8,(float)r.getY()+17);}
  for(int x:{145,565,679,823,1153}){g.setColour(ink.withAlpha(.15f));g.drawVerticalLine(x,16,408);}
  g.setColour(ink.withAlpha(.15f));g.drawHorizontalLine(430,15,1360);g.setColour(dim);g.setFont(juce::FontOptions("Avenir Next",12.0f,juce::Font::bold));g.drawText("SEQUENCER",19,451,125,28,juce::Justification::left);g.setFont(juce::FontOptions("Avenir Next",12.0f,juce::Font::plain));g.drawText("STEP / MOTION EDIT",1204,451,156,28,juce::Justification::centred);
 }

 void timerCallback()override{refreshMulti();if(fxPage==0&&lastModType!=p.parameterValue("modType"))rebuildFx();auto patch=p.snapshot();for(int n=0;n<16;++n)steps[(size_t)n].setToggleState(xd::find("step"+std::to_string(n+1)+"_active")->read(patch)!=0,juce::dontSendNotification);}
 XDProcessor& p;Envelope envelope;std::vector<std::pair<juce::String,juce::Rectangle<int>>> sections;std::vector<std::unique_ptr<Control>> controls,multiControls,fxControls;std::map<std::string,juce::Rectangle<int>> dynamicBoxes;std::array<juce::TextButton,16> steps;std::array<juce::TextButton,3> fxButtons;int fxPage=0,lastMultiType=-1,lastModType=-1;
};
class ParameterGrid : public juce::Component {
public:
 ParameterGrid(XDProcessor& p,const std::vector<std::string>& sections,int columns=5):cols(columns){int n=0;for(auto& d:xd::parameters())if(std::find(sections.begin(),sections.end(),d.section)!=sections.end()){auto c=std::make_unique<Control>(p,d.id,false,juce::String(d.section+" / "+d.name));addAndMakeVisible(*c);c->setBounds(16+(n%cols)*264,16+(n/cols)*78,250,64);controls.push_back(std::move(c));++n;}setSize(cols*264+20,((n+cols-1)/cols)*78+25);}
 void paint(juce::Graphics& g)override{g.fillAll(panel);}
 int cols;std::vector<std::unique_ptr<Control>> controls;
};
class Sequence : public juce::Component {
public:
 Sequence(XDProcessor& proc):p(proc){
  for(int k=0;k<16;++k){auto& b=buttons[(size_t)k];b.setButtonText(juce::String(k+1));addAndMakeVisible(b);b.onClick=[this,k]{select(k+1);};}
  addAndMakeVisible(viewport);viewport.setScrollBarsShown(true,false);select(1);
 }
 void select(int step){selected=step;for(int k=0;k<16;++k)buttons[(size_t)k].setToggleState(k+1==step,juce::dontSendNotification);auto grid=std::make_unique<ParameterGrid>(p,std::vector<std::string>{"SEQUENCER","MOTION","STEP "+std::to_string(step)},5);viewport.setViewedComponent(grid.release(),true);}
 void resized()override{for(int k=0;k<16;++k)buttons[(size_t)k].setBounds(18+k*76,15,68,30);viewport.setBounds(0,82,getWidth(),getHeight()-82);}
 void paint(juce::Graphics& g)override{g.fillAll(panel);g.setColour(dim);g.setFont(juce::FontOptions("Avenir Next",14.0f,juce::Font::plain));g.drawText("Eight notes per step. Velocity 0 = no event. Gate 73-127 = tie. Motion has five points per step; edits send the complete edit buffer.",20,51,getWidth()-40,24,juce::Justification::left);}
 XDProcessor& p;std::array<juce::TextButton,16> buttons;juce::Viewport viewport;int selected=1;
};
class Connections : public juce::Component {
public:
 Connections(XDProcessor& proc):p(proc){
  for(auto* l:{&inputLabel,&outputLabel,&channelLabel}){addAndMakeVisible(*l);l->setFont(juce::FontOptions("Avenir Next",16.0f,juce::Font::plain));}
  inputLabel.setText("Synth MIDI input",juce::dontSendNotification);outputLabel.setText("Synth MIDI output",juce::dontSendNotification);channelLabel.setText("Synth MIDI channel",juce::dontSendNotification);
  for(auto& d:juce::MidiInput::getAvailableDevices())input.addItem(d.name,input.getNumItems()+1);for(auto& d:juce::MidiOutput::getAvailableDevices())output.addItem(d.name,output.getNumItems()+1);
  input.setEditableText(true);output.setEditableText(true);input.setText(p.inputPort(),juce::dontSendNotification);output.setText(p.outputPort(),juce::dontSendNotification);addAndMakeVisible(input);addAndMakeVisible(output);
  ch.setRange(1,16,1);ch.setSliderStyle(juce::Slider::LinearHorizontal);ch.setTextBoxStyle(juce::Slider::TextBoxRight,false,60,25);ch.setValue(p.channel());addAndMakeVisible(ch);
  electra.setButtonText("Sync with Electra One (Port 1, channel 1)");router.setButtonText("Electra router is already running");electra.setToggleState(p.electraEnabled(),juce::dontSendNotification);router.setToggleState(p.routerEnabled(),juce::dontSendNotification);addAndMakeVisible(electra);addAndMakeVisible(router);
  hostNotes.setButtonText("Send MIDI from this track to the synth");hostNotes.setToggleState(p.hostNotesEnabled(),juce::dontSendNotification);hostNotes.onClick=[this]{p.setHostNotesEnabled(hostNotes.getToggleState());};addAndMakeVisible(hostNotes);
  hostNotesHelp.setText("Sends notes and MIDI CC automation. Set the host Sound MIDI output to None to avoid duplicates.",juce::dontSendNotification);hostNotesHelp.setFont(juce::FontOptions("Avenir Next",13,juce::Font::plain));hostNotesHelp.setColour(juce::Label::textColourId,dim);hostNotesHelp.setJustificationType(juce::Justification::topLeft);addAndMakeVisible(hostNotesHelp);
  apply.setButtonText("APPLY & RECONNECT");apply.onClick=[this]{p.setConnection(input.getText(),output.getText(),(int)ch.getValue(),electra.getToggleState(),router.getToggleState());};addAndMakeVisible(apply);
  help.setText("Setup: choose the MIDI port the synth is on and its channel in CONNECTION, and monitor the synth's audio on an input track of the host.\n\nThe track with this editor plays the synth over MIDI. The editor saves the complete patch in the project and restores the edit buffer automatically.\n\nThe editor forwards Electra channel 1 directly to the minilogue. A MIDI router that follows the editor yields this route while the editor is active. Leave the external-router option off unless a separate router already forwards minilogue edits. Circuit controls on channel 11 are ignored.\n\nReceive captures the current patch. Send restores the project patch to the temporary edit buffer. Load selects a numbered hardware program and receives its full data. Import accepts a single XD .syx program or a raw 1024-byte program; Export saves .syx.\n\nNo stored synth slots or global settings are overwritten. Custom user oscillators/effects and user tuning tables must already be installed on the synth. Master volume is a local hardware control, outside the patch format.",juce::dontSendNotification);help.setJustificationType(juce::Justification::topLeft);help.setFont(juce::FontOptions("Avenir Next",16.0f,juce::Font::plain));addAndMakeVisible(help);
 }
 void resized()override{inputLabel.setBounds(28,25,190,30);input.setBounds(225,25,390,30);outputLabel.setBounds(28,70,190,30);output.setBounds(225,70,390,30);channelLabel.setBounds(28,115,190,30);ch.setBounds(225,115,390,30);electra.setBounds(28,170,560,30);router.setBounds(28,205,560,30);apply.setBounds(28,255,260,35);hostNotes.setBounds(28,312,560,30);hostNotesHelp.setBounds(61,345,527,40);help.setBounds(670,30,getWidth()-700,getHeight()-60);}
 void paint(juce::Graphics& g)override{g.fillAll(panel);}
 XDProcessor& p;juce::Label inputLabel,outputLabel,channelLabel,help,hostNotesHelp;juce::ComboBox input,output;juce::Slider ch;juce::ToggleButton electra,router,hostNotes;juce::TextButton apply;
};
}
XDEditor::XDEditor(XDProcessor& proc):AudioProcessorEditor(proc),processor(proc),skin(std::make_unique<Skin>()){
 setLookAndFeel(skin.get());setSize(1420,700);setResizable(false,false);
 title.setText("minilogue xd",juce::dontSendNotification);title.setFont(juce::FontOptions("Helvetica Neue","Light",32));subtitle.setText("POLYPHONIC ANALOGUE SYNTHESIZER / HARDWARE EDITOR",juce::dontSendNotification);subtitle.setFont(juce::FontOptions("Avenir Next",12.0f,juce::Font::plain));subtitle.setColour(juce::Label::textColourId,dim);
 for(auto* component:std::vector<juce::Component*>{&title,&subtitle,&patchName,&patchNumber,&capture,&receive,&send,&load,&previous,&next,&importButton,&exportButton,&restore,&statusLabel,&selectorLabel,&tabs})addAndMakeVisible(*component);
 patchName.setFont(juce::FontOptions("Menlo",19,juce::Font::plain));patchName.setColour(juce::TextEditor::outlineColourId,juce::Colours::transparentBlack);patchName.setColour(juce::TextEditor::focusedOutlineColourId,juce::Colours::transparentBlack);patchName.setColour(juce::TextEditor::backgroundColourId,juce::Colours::transparentBlack);patchName.setInputRestrictions(12);patchName.onReturnKey=[this]{processor.renamePatch(patchName.getText());patchName.giveAwayKeyboardFocus();};patchName.onFocusLost=[this]{if(processor.hasPatch()&&patchName.getText()!=processor.name())processor.renamePatch(patchName.getText());};
 patchNumber.setRange(1,500,1);patchNumber.setSliderStyle(juce::Slider::IncDecButtons);patchNumber.setTextBoxStyle(juce::Slider::TextBoxLeft,false,72,30);patchNumber.textFromValueFunction=[](double v){return "P"+juce::String((int)v).paddedLeft('0',3);};patchNumber.valueFromTextFunction=[](const juce::String& s){return s.retainCharacters("0123456789").getDoubleValue();};patchNumber.setValue(1);patchNumber.updateText();
 capture.onClick=[this]{processor.captureBasePatch();};receive.onClick=[this]{processor.receivePatch();};send.onClick=[this]{processor.sendPatch();};load.onClick=[this]{processor.loadProgram((int)patchNumber.getValue());};previous.onClick=[this]{patchNumber.setValue(std::max(1,(int)patchNumber.getValue()-1));processor.loadProgram((int)patchNumber.getValue());};next.onClick=[this]{patchNumber.setValue(std::min(500,(int)patchNumber.getValue()+1));processor.loadProgram((int)patchNumber.getValue());};
 importButton.onClick=[this]{chooseFile(true);};exportButton.onClick=[this]{chooseFile(false);};selectorLabel.setText("PROGRAM / select then load",juce::dontSendNotification);selectorLabel.setFont(juce::FontOptions("Avenir Next",13.0f,juce::Font::plain));selectorLabel.setColour(juce::Label::textColourId,dim);restore.setToggleState(processor.autoRestoreEnabled(),juce::dontSendNotification);restore.onClick=[this]{processor.setAutoRestore(restore.getToggleState());};
 auto* seq=new Sequence(proc);tabs.addTab("PANEL",panel,new Panel(proc,[this,seq](int n){seq->select(n);tabs.setCurrentTabIndex(2);}),true);
 auto* scroll=new juce::Viewport();scroll->setScrollBarsShown(true,false);std::vector<std::string> groups;for(auto& d:xd::parameters())if(d.section!="SEQUENCER"&&d.section!="MOTION"&&d.section.find("STEP ")!=0&&std::find(groups.begin(),groups.end(),d.section)==groups.end())groups.push_back(d.section);scroll->setViewedComponent(new ParameterGrid(proc,groups),true);tabs.addTab("ALL PATCH PARAMETERS",panel,scroll,true);
 tabs.addTab("SEQUENCER & MOTION",panel,seq,true);tabs.addTab("CONNECTION",panel,new Connections(proc),true);tabs.setOutline(0);tabs.setTabBarDepth(36);startTimerHz(12);timerCallback();
}
XDEditor::~XDEditor(){stopTimer();setLookAndFeel(nullptr);}
void XDEditor::paint(juce::Graphics& g){
 g.fillAll(juce::Colour(0xff1d1f1f));g.setColour(juce::Colour(0xff272929));g.fillRect(10,10,getWidth()-20,103);g.setColour(juce::Colour(0xff121718));g.fillRoundedRectangle(282,18,247,68,4);g.setColour(juce::Colour(0xff465253));g.drawRoundedRectangle(282,18,247,68,4,1);g.setColour(dim);g.setFont(juce::FontOptions("Avenir Next",11.0f,juce::Font::bold));g.drawText("PROGRAM NAME / EDIT BUFFER",299,22,214,14,juce::Justification::left);
 g.setColour(juce::Colour(0xff393c3c));g.drawHorizontalLine(112,25,(float)getWidth()-25);
 g.setColour(processor.connected()?accent:juce::Colour(0xffd2a56e));g.fillEllipse(28,(float)getHeight()-27,6,6);
 for(auto pt:{juce::Point<float>(14,14),{(float)getWidth()-14,14},{14,(float)getHeight()-14},{(float)getWidth()-14,(float)getHeight()-14}}){g.setColour(juce::Colour(0xff111313));g.fillEllipse(pt.x-3,pt.y-3,6,6);g.setColour(juce::Colour(0xff555959));g.drawLine(pt.x-1.5f,pt.y+1.5f,pt.x+1.5f,pt.y-1.5f,.7f);}
}
void XDEditor::resized(){title.setBounds(26,20,246,37);subtitle.setBounds(28,61,244,29);patchName.setBounds(297,41,215,31);patchNumber.setBounds(548,29,116,30);previous.setBounds(672,29,30,30);next.setBounds(707,29,30,30);load.setBounds(748,29,67,30);receive.setBounds(850,29,88,30);send.setBounds(947,29,72,30);importButton.setBounds(1050,29,78,30);exportButton.setBounds(1137,29,78,30);capture.setBounds(850,74,120,26);restore.setBounds(980,74,250,26);selectorLabel.setBounds(549,68,277,25);tabs.setBounds(18,123,getWidth()-36,getHeight()-166);statusLabel.setBounds(42,getHeight()-38,getWidth()-66,28);}
void XDEditor::timerCallback(){auto name=processor.name();if(name!=shownName&&!patchName.hasKeyboardFocus(false)){shownName=name;patchName.setText(name,false);}int number=processor.program();if(number!=shownProgram&&number>0){shownProgram=number;patchNumber.setValue(number,juce::dontSendNotification);}statusLabel.setText(processor.status(),juce::dontSendNotification);capture.setEnabled(processor.hasPatch());send.setEnabled(processor.hasPatch());exportButton.setEnabled(processor.hasPatch());repaint();}
void XDEditor::chooseFile(bool importing){chooser=std::make_unique<juce::FileChooser>(importing?"Import minilogue xd program":"Export minilogue xd program",juce::File::getSpecialLocation(juce::File::userDocumentsDirectory).getChildFile(processor.name()+".syx"),importing?"*.syx;*.bin":"*.syx");auto flags=importing?(juce::FileBrowserComponent::openMode|juce::FileBrowserComponent::canSelectFiles):(juce::FileBrowserComponent::saveMode|juce::FileBrowserComponent::canSelectFiles|juce::FileBrowserComponent::warnAboutOverwriting);juce::Component::SafePointer<XDEditor> safe(this);chooser->launchAsync(flags,[safe,importing](const juce::FileChooser& fc){if(!safe)return;auto file=fc.getResult();if(file==juce::File())return;bool ok=importing?safe->processor.importPatch(file):safe->processor.exportPatch(file);if(!ok)juce::AlertWindow::showMessageBoxAsync(juce::MessageBoxIconType::WarningIcon,"Program transfer",importing?"That file does not contain a valid minilogue xd program.":"The program could not be saved.");});}
