#include "Protocol.h"
#include <cassert>
#include <fstream>
#include <iostream>
#include <set>
int main(int argc,char** argv){assert(argc==2);std::ifstream f(argv[1],std::ios::binary);std::vector<uint8_t> b{std::istreambuf_iterator<char>(f),{}};auto p=summit::parse(b.data(),b.size());assert(p);assert(std::vector<uint8_t>(b.begin()+1,b.end()-1)==*p);std::set<std::string> ids;for(auto& d:summit::parameters()){assert(ids.insert(d.id).second);if(d.part)continue;for(int v=d.min;v<=d.max;++v){auto q=*p;d.write(q,v);assert(d.read(q)==v);assert(summit::valid(q));for(size_t i=0;i<q.size();++i)if(i!=d.offset&&!(d.split&&i==d.offset+1))assert(q[i]==(*p)[i]);}}auto bad=*p;bad[7]=1;assert(!summit::valid(bad));bad=*p;bad.pop_back();assert(!summit::valid(bad));auto multi=*p;multi.resize(1037,0);multi[7]=2;std::copy(p->begin()+13,p->end(),multi.begin()+525);assert(summit::valid(multi));for(auto& d:summit::parameters())if(d.part){auto q=multi;d.write(q,d.max);assert(d.read(q)==d.max);assert(std::equal(multi.begin(),multi.begin()+525,q.begin()));}std::cout<<"PASS: Single/Multi raw preservation, field ranges, part isolation and stored-write rejection\n";}
