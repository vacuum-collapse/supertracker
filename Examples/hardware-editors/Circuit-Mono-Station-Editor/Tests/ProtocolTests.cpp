#include "Protocol.h"
#include <cassert>
#include <iostream>
#include <fstream>
#include <iterator>
#include <set>
using namespace cms;
int main(int argc,char** argv){
 auto p=initialPatch();assert(valid(p));assert(p.size()==134);assert(patchName(p)=="Init Patch");
 assert(request(1)==std::vector<uint8_t>({0,32,41,1,97,64,0}));
 auto raw=dump(p,11);assert(raw.size()==134);assert(parseDump(raw.data(),raw.size())==p);
 auto framed=raw;framed.insert(framed.begin(),0xf0);framed.push_back(0xf7);assert(parseDump(framed.data(),framed.size())==p);
 for(size_t n=0;n<134;++n)assert(!parseDump(raw.data(),n));
 for(int i=0;i<8;++i){auto bad=raw;bad[(size_t)i]^=1;assert(!parseDump(bad.data(),bad.size()));}
 for(size_t i=8;i<134;++i){auto bad=raw;bad[i]=128;assert(!parseDump(bad.data(),bad.size()));}
 framed.back()=0;assert(!parseDump(framed.data(),framed.size()));assert(!parseDump(nullptr,134));
 std::set<std::string> ids;
 for(auto& param:parameters()){
  assert(ids.insert(param.id).second);assert(param.offset>=24&&param.offset<134);
  for(int v=param.minimum;v<=param.maximum;++v){auto q=p;param.write(q,v);assert(param.read(q)==v);assert(valid(q));assert(parseDump(dump(q,1).data(),134)==q);
   for(size_t k=0;k<p.size();++k)if(k!=(size_t)param.offset&&!(param.storage==Storage::Split&&k==(size_t)param.offset+1))assert(p[k]==q[k]);
   if(param.cc>=0){auto msg=midiFor(param,v,1,p);assert(msg.size()==(param.is14Bit?2:1));for(auto m:msg)assert(m[0]>=0&&m[0]<=127&&m[1]>=0&&m[1]<=127);assert(param.decodeCC(param.encodeCC(v))==v);}
  }
  auto q=p;param.write(q,-1000);assert(param.read(q)==param.minimum);param.write(q,100000);assert(param.read(q)==param.maximum);
 }
 auto cutoff=find("cutoff");assert(cutoff);auto q=p;q[cutoff->offset+1]=0x3f;cutoff->write(q,255);assert(q[cutoff->offset]==127&&q[cutoff->offset+1]==127);cutoff->write(q,0);assert(q[cutoff->offset+1]==63);
 assert(midiFor(*cutoff,255,11,p)==(std::vector<std::array<int,2>>{{16,127},{48,64}}));
 assert(fromCC(81,p,1)==find("osc2Wave"));assert(!fromCC(81,p,0));assert(fromCC(48,p)==cutoff);
 assert(midiFor(*find("envTrigger"),1,1,p).empty());
 // Arbitrary reserved bytes and undocumented low bits must survive editing.
 q=p;for(size_t i=24;i<40;++i)q[i]=(uint8_t)(i*3%128);q[133]=31;auto before=q;cutoff->write(q,99);for(size_t i=0;i<134;++i)if(i!=74&&i!=75)assert(q[i]==before[i]);assert(parseDump(dump(q,1).data(),134)==q);
 setName(q,"12345678901234567890");assert(patchName(q)=="1234567890123456");setName(q,"A\nB");assert(patchName(q)=="A B");
 if(argc>1){std::ifstream f(argv[1],std::ios::binary);std::vector<uint8_t> file((std::istreambuf_iterator<char>(f)),{});auto loaded=parseDump(file.data(),file.size());assert(loaded);auto saved=dump(*loaded,11);assert(std::equal(saved.begin(),saved.end(),file.begin()+(file.size()==136?1:0)));}
 std::cout<<"Circuit protocol: "<<parameters().size()<<" parameters; all checks passed\n";
}
