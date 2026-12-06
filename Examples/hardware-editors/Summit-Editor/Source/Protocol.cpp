#include "Protocol.h"
#include <algorithm>
namespace summit {
const std::vector<Parameter>& parameters(){static const std::vector<Parameter> p{
#include "Parameters.inc"
};return p;}
const Parameter* find(const std::string& id){for(auto& p:parameters())if(p.id==id)return &p;return nullptr;}
int Parameter::read(const Patch& p)const{if(offset+(split?1:0)>=(int)p.size())return min;int v=p[offset];if(split)v=v*2+((p[offset+1]>>6)&1);return std::clamp(v,min,max);}
void Parameter::write(Patch& p,int v)const{if(offset+(split?1:0)>=(int)p.size())return;v=std::clamp(v,min,max);if(split){p[offset]=v>>1;p[offset+1]=(p[offset+1]&63)|((v&1)<<6);}else p[offset]=v;}
bool valid(const Patch& p){const uint8_t head[]={0,32,41,1,17,1,51};return (p.size()==525||p.size()==1037)&&std::equal(std::begin(head),std::end(head),p.begin())&&p[7]==(p.size()==525?0:2)&&std::all_of(p.begin(),p.end(),[](auto b){return b<128;})&&std::all_of(p.begin()+8,p.begin()+13,[](auto b){return b==0;});}
std::optional<Patch> parse(const uint8_t* b,size_t n){if(!b)return {};if(n>1&&b[0]==240&&b[n-1]==247){++b;n-=2;}Patch p(b,b+n);if(!valid(p))return {};return p;}
Patch request(bool multi){return {0,32,41,1,17,1,51,uint8_t(multi?66:64),0,0,0,0,0};}
std::string name(const Patch& p){if(!valid(p))return "No patch received";size_t start=p.size()==1037?410:15;std::string s;for(size_t i=start;i<start+16;++i)s+=(p[i]>=32&&p[i]<127)?char(p[i]):' ';while(!s.empty()&&s.back()==' ')s.pop_back();return s;}
}
