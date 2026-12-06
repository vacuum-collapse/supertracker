#include "Protocol.h"
#include <iostream>
#include <random>
#include <set>
#include <stdexcept>
void require(bool value,const char* msg){if(!value)throw std::runtime_error(msg);}
int main(){try{
 std::mt19937 gen(42);
 for(int iteration=0;iteration<100;++iteration){xd::Patch p;for(auto& b:p)b=(uint8_t)gen();p[0]='P';p[1]='R';p[2]='O';p[3]='G';auto dump=xd::dump(p,7);auto parsed=xd::parseDump(dump.data(),dump.size(),7);require(parsed&&*parsed==p,"Full 1024-byte roundtrip");require(!xd::parseDump(dump.data(),dump.size(),6),"Wrong channel rejection");dump[4]=0x50;require(!xd::parseDump(dump.data(),dump.size()),"Wrong model rejection");}
 auto patch=xd::initialPatch();require(xd::find("lfoIntensity")->read(patch)==512,"Neutral LFO is 512");std::set<std::string> ids;
 for(auto& p:xd::parameters()){require(ids.insert(p.id).second,"Duplicate parameter ID");for(int v:{p.minimum,p.maximum,(p.minimum+p.maximum)/2}){auto before=patch;p.write(patch,v);require(p.read(patch)==v,"Field read/write");auto start=(size_t)p.offset;auto end=start+(p.storage==xd::Storage::Word?1:p.storage==xd::Storage::Motion?6:0);for(size_t n=0;n<patch.size();++n)if(n<start||n>end)require(before[n]==patch[n],"Reserved bytes preserved");}}
 auto reserved=xd::initialPatch();reserved[148]=reserved[149]=255;for(int k=1;k<=6;++k){auto* d=xd::find("userParamType"+std::to_string(k));require(d->read(reserved)==3,"Reserved user type is not clipped");auto before=reserved;d->write(reserved,d->read(reserved));require(before==reserved,"Reserved type roundtrip preserves all bits");}
 auto cutoff=xd::find("cutoff");auto midi=xd::midiFor(*cutoff,565,1,patch);require(midi.size()==2&&midi[0][0]==63&&midi[0][1]==5&&midi[1][0]==43&&midi[1][1]==70,"10-bit MIDI precision");
 auto level=xd::midiFor(*xd::find("programLevel"),102,1,patch);require(level[2][0]==6&&level[2][1]==90,"NRPN level offset");
 auto mt=xd::midiFor(*xd::find("microTuning"),139,1,patch);require(mt[2][1]==123,"User tuning NRPN conversion");
 patch[1016]=0xfc;auto motion=xd::find("step16_motion4Point5");motion->write(patch,1023);require(motion->read(patch)==1023,"Last step motion packing");
 xd::setName(patch,"Pad<test>123456");require(xd::patchName(patch)=="Pad test 123","12 character sanitized name");
 auto bad=xd::dump(patch,1);bad.pop_back();require(!xd::parseDump(bad.data(),bad.size()),"Truncated dump rejection");
 std::cout<<"PASS: lossless 1024-byte SysEx, all "<<ids.size()<<" fields, reserved bytes, 10-bit CC, NRPN, malformed inputs.\n";
 }catch(const std::exception& e){std::cerr<<"FAIL: "<<e.what()<<'\n';return 1;}return 0;}
