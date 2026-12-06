#include "Protocol.h"
#include <algorithm>
#include <cmath>
#include <sstream>
#include <iomanip>
namespace xd {
int Parameter::read(const Patch& p) const {
 int v=p[(size_t)offset];
 if(storage==Storage::Word) v|=p[(size_t)offset+1]<<8;
 if(storage==Storage::Signed) v=(int8_t)v;
 if(storage==Storage::Bits) v=(v>>shift)&mask;
 if(storage==Storage::Motion) {int lowOff=shift<4 ? 5 : 6;int bit=(shift%4)*2;v=(p[(size_t)offset+shift]<<2)|((p[(size_t)offset+lowOff]>>bit)&3);}
 return std::clamp(v,minimum,maximum);
}
void Parameter::write(Patch& p,int value) const {
 int v=std::clamp(value,minimum,maximum);
 if(storage==Storage::Word) {p[(size_t)offset]=(uint8_t)v;p[(size_t)offset+1]=(uint8_t)(v>>8);}
 else if(storage==Storage::Bits) p[(size_t)offset]=(uint8_t)((p[(size_t)offset]&~(mask<<shift))|((v&mask)<<shift));
 else if(storage==Storage::Motion) {p[(size_t)offset+shift]=(uint8_t)(v>>2);int lowOff=shift<4?5:6;int bit=(shift%4)*2;p[(size_t)offset+lowOff]=(uint8_t)((p[(size_t)offset+lowOff]&~(3<<bit))|((v&3)<<bit));}
 else p[(size_t)offset]=(uint8_t)v;
}
int Parameter::encodeCC(int v) const {
 if(!ccValues.empty()) return ccValues[(size_t)std::clamp(v-minimum,0,(int)ccValues.size()-1)];
 return maximum==1023 ? v>>3 : std::clamp(v,0,127);
}
int Parameter::decodeCC(int v) const {
 if(!ccValues.empty()) return std::clamp(minimum+v*(maximum-minimum+1)/128,minimum,maximum);
 return std::clamp(v,minimum,maximum);
}
std::string Parameter::text(int v) const {
 if(!choices.empty() && v>=minimum && v-minimum<(int)choices.size()) return choices[(size_t)(v-minimum)];
 std::ostringstream s;
 if(displayScale!=1) s<<std::fixed<<std::setprecision(1);
 s<<((float)v*displayScale+displayOffset);
 return s.str();
}
const std::vector<Parameter>& parameters() {
 static const auto all=[] {
  std::vector<Parameter> result;
  auto add=[&](const char* id,const char* name,const char* section,int offset,int minimum,int maximum)->Parameter& {
   Parameter p;p.id=id;p.name=name;p.section=section;p.offset=offset;p.minimum=minimum;p.maximum=maximum;result.push_back(p);return result.back();
  };
  #include "Parameters.inc"
  // The direct NRPN controls also receive the front-panel's conditional CCs.
  for(auto& p:result) {
   if(p.offset>=39 && p.offset<=41) {p.cc=103;p.ccValues=p.maximum==3?std::vector<int>{0,42,84,127}:std::vector<int>{0,8,16,24,32,40,48,56,64,72,80,88,96,104,112,127};}
   if(p.offset>=42 && p.offset<=46 && p.storage==Storage::Word) p.cc=54;
   if(p.offset>=48 && p.offset<=52 && p.storage==Storage::Word) p.cc=104;
  }
  return result;
 }();return all;
}
const Parameter* find(const std::string& id) {for(auto& p:parameters())if(p.id==id)return &p;return nullptr;}
const Parameter* fromCC(int cc,const Patch& patch) {if(cc==59)cc=27;for(auto& p:parameters())if(p.cc==cc&&p.isSelected(patch))return &p;return nullptr;}
const Parameter* fromNRPN(int n) {for(auto& p:parameters())if(p.nrpn==n)return &p;return nullptr;}
std::vector<uint8_t> pack(const uint8_t* data,size_t len) {
 std::vector<uint8_t> out;out.reserve(len+(len+6)/7);
 for(size_t i=0;i<len;i+=7) {size_t n=std::min((size_t)7,len-i);uint8_t mask=0;for(size_t j=0;j<n;++j)mask|=(data[i+j]>>7)<<j;out.push_back(mask);for(size_t j=0;j<n;++j)out.push_back(data[i+j]&127);}
 return out;
}
std::optional<std::vector<uint8_t>> unpack(const uint8_t* data,size_t len) {
 std::vector<uint8_t> out;
 for(size_t i=0;i<len;) {uint8_t mask=data[i++];if(mask>127||i==len)return {};size_t n=std::min((size_t)7,len-i);if(n<7 && (mask>>n)!=0)return {};for(size_t j=0;j<n;++j){if(data[i]>127)return {};out.push_back(data[i++]|(((mask>>j)&1)<<7));}}
 return out;
}
std::vector<uint8_t> request(int channel,int command) {return {0x42,(uint8_t)(0x30+std::clamp(channel-1,0,15)),0,1,0x51,(uint8_t)command};}
std::vector<uint8_t> dump(const Patch& patch,int channel) {auto out=request(channel,0x40);auto data=pack(patch.data(),patch.size());out.insert(out.end(),data.begin(),data.end());return out;}
bool valid(const Patch& p) {return p[0]=='P'&&p[1]=='R'&&p[2]=='O'&&p[3]=='G';}
std::optional<Patch> parseDump(const uint8_t* data,size_t len,int channel) {
 if(len<6||data[0]!=0x42||(data[1]&0xf0)!=0x30||data[2]!=0||data[3]!=1||data[4]!=0x51||(channel>0&&data[1]!=(uint8_t)(0x30+channel-1)))return {};
 size_t skip=data[5]==0x40?6:data[5]==0x4c?8:0;
 if(skip==0||len<skip)return {};
 auto raw=unpack(data+skip,len-skip);if(!raw||raw->size()!=1024)return {};
 Patch p;std::copy(raw->begin(),raw->end(),p.begin());if(!valid(p))return {};return p;
}
Patch initialPatch() {
 Patch p{};p[0]='P';p[1]='R';p[2]='O';p[3]='G';setName(p,"Init Program");p[16]=2;p[21]=4;p[22]=p[28]=2;p[23]=p[29]=p[130]=1;p[34]=p[35]=1;p[89]=1;p[124]=50;p[135]=102;p[150]=13;
 for(const auto* id:{"vco1pitch","vco2pitch","egIntensity","lfoIntensity"})find(id)->write(p,512);
 for(const auto* id:{"vco1Level","cutoff","ampSustain"})find(id)->write(p,1023);
 for(int i=114;i<=121;++i)if(i==114||i==116||i==119||i==121)p[(size_t)i]=100;
 for(int i=136;i<=141;++i)p[(size_t)i]=100;
 p[156]='P';p[157]='R';p[158]='E';p[159]='D';p[160]='S';p[161]='Q';p[162]=p[163]=255;p[170]=p[171]=255;p[166]=16;p[169]=p[1022]=54;p[1023]=4;find("tempo")->write(p,1200);return p;
}
std::string patchName(const Patch& p) {std::string s;for(int i=4;i<16;++i)s+=(p[(size_t)i]>=32 && p[(size_t)i]<=126)?(char)p[(size_t)i]:' ';while(!s.empty()&&s.back()==' ')s.pop_back();return s;}
void setName(Patch& p,const std::string& name) {static const std::string allowed=" !#$%&'()*,-./0123456789:?ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";for(size_t i=0;i<12;++i){char c=i<name.size()?name[i]:' ';p[4+i]=(uint8_t)(allowed.find(c)!=std::string::npos?c:' ');}}
std::vector<std::array<int,2>> midiFor(const Parameter& p,int value,int,const Patch& patch) {
 std::vector<std::array<int,2>> result;
 if(p.nrpn<0&&!p.isSelected(patch))return result;
 auto cc=[&](int n,int v){result.push_back({n,v});};
 if(p.nrpn>=0) {
  cc(99,0);cc(98,p.nrpn);
  int v=value;
  if(p.id=="microTuning"&&v>=128)v-=16;
  if(p.id=="programLevel")v-=12;
  if(p.nrpnBits>7) {cc(63,v&7);v>>=3;}
  cc(6,v);cc(99,127);cc(98,127);
 } else if(p.cc>=0) {
  if(p.maximum==1023)cc(63,value&7);
  cc(p.cc,p.encodeCC(value));
 }
 return result;
}
}
