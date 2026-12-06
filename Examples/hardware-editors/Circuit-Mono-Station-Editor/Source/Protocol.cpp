#include "Protocol.h"
#include <algorithm>
#include <sstream>
#include <iomanip>
namespace cms {
int Parameter::read(const Patch& p) const {
 int v=p[(size_t)offset];
 if(storage==Storage::Split) v=(v&127)*2+((p[(size_t)offset+1]>>6)&1);
 else if(storage==Storage::Bits) v=(v>>shift)&mask;
 return std::clamp(v,minimum,maximum);
}
void Parameter::write(Patch& p,int value) const {
 int v=std::clamp(value,minimum,maximum);
 if(storage==Storage::Split) {p[(size_t)offset]=(uint8_t)(v>>1);p[(size_t)offset+1]=(uint8_t)((p[(size_t)offset+1]&~64)|((v&1)<<6));}
 else p[(size_t)offset]=(uint8_t)((p[(size_t)offset]&~(mask<<shift))|((v&mask)<<shift));
}
int Parameter::encodeCC(int v) const {v=std::clamp(v,minimum,maximum);return is14Bit?v*64:v;}
int Parameter::decodeCC(int v) const {return std::clamp(is14Bit?v/64:v,minimum,maximum);}
std::string Parameter::text(int v) const {
 if(!choices.empty()&&v>=minimum&&v-minimum<(int)choices.size())return choices[(size_t)(v-minimum)];
 std::ostringstream s;if(displayScale!=1)s<<std::fixed<<std::setprecision(1);s<<v*displayScale+displayOffset;return s.str();
}
const std::vector<Parameter>& parameters() {
 static const auto all=[] {std::vector<Parameter> result;
 auto add=[&](const char* id,const char* name,const char* section,int offset,int minimum,int maximum)->Parameter& {
 Parameter p;p.id=id;p.name=name;p.section=section;p.offset=offset;p.minimum=minimum;p.maximum=maximum;result.push_back(p);return result.back();};
 #include "Parameters.inc"
 return result;}();return all;
}
const Parameter* find(const std::string& id){for(auto& p:parameters())if(p.id==id)return &p;return nullptr;}
const Parameter* fromCC(int cc,const Patch&,int channelOffset){for(auto& p:parameters())if(p.cc>=0&&p.midiChannelOffset==channelOffset&&(p.cc==cc||(p.is14Bit&&p.ccLsb==cc)))return &p;return nullptr;}
const Parameter* fromNRPN(int){return nullptr;}
std::vector<uint8_t> pack(const uint8_t* data,size_t len){if(!data&&len)return {};return {data,data+len};}
std::optional<std::vector<uint8_t>> unpack(const uint8_t* data,size_t len){if(!data&&len)return {};for(size_t i=0;i<len;++i)if(data[i]>127)return {};return std::vector<uint8_t>(data,data+len);}
std::vector<uint8_t> request(int,int){return {0,32,41,1,97,64,0};}
static constexpr uint8_t header[]={0,32,41,1,97,0,0,0};
bool valid(const Patch& p){return std::equal(std::begin(header),std::end(header),p.begin())&&std::all_of(p.begin(),p.end(),[](uint8_t b){return b<128;});}
std::vector<uint8_t> dump(const Patch& p,int){if(!valid(p))return {};return {p.begin(),p.end()};}
std::optional<Patch> parseDump(const uint8_t* data,size_t len,int){
 if(!data)return {};if(len==136){if(data[0]!=0xf0||data[len-1]!=0xf7)return {};data++;len-=2;}
 if(len!=134)return {};Patch p;std::copy_n(data,134,p.begin());if(!valid(p))return {};return p;
}
std::string patchName(const Patch& p){std::string s;for(size_t i=8;i<24;++i)s+=(p[i]>=32&&p[i]<=126)?(char)p[i]:' ';while(!s.empty()&&s.back()==' ')s.pop_back();return s;}
void setName(Patch& p,const std::string& name){for(size_t i=0;i<16;++i){unsigned char c=i<name.size()?(unsigned char)name[i]:' ';p[8+i]=c>=32&&c<=126?c:' ';}}
Patch initialPatch(){Patch p{};std::copy(std::begin(header),std::end(header),p.begin());setName(p,"Init Patch");for(auto& param:parameters())param.write(p,param.defaultValue);return p;}
std::vector<std::array<int,2>> midiFor(const Parameter& p,int value,int,const Patch&){
 if(p.cc<0)return {};int v=p.encodeCC(value);if(p.is14Bit)return {{p.cc,v>>7},{p.ccLsb,v&127}};return {{p.cc,v}};
}
}
