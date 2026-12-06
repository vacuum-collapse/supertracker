#pragma once
#include <array>
#include <vector>
#include <string>
#include <cstdint>
#include <optional>
namespace cms {
using Patch = std::array<uint8_t,134>;
enum class Storage { Byte, Word, Signed, Bits, Motion, Split };
struct Parameter {
 std::string id, name, section;
 int offset=0, minimum=0, maximum=127, cc=-1, nrpn=-1, nrpnBits=7;
 Storage storage=Storage::Byte;
 bool is14Bit=false;
 int ccLsb=-1, midiChannelOffset=0, defaultValue=0;
 int shift=0, mask=255, selector=-1, selected=-1;
 std::vector<std::string> choices;
 std::vector<int> ccValues;
 float displayOffset=0, displayScale=1;
 int read(const Patch&) const;
 void write(Patch&, int) const;
 int encodeCC(int) const;
 int decodeCC(int) const;
 bool isSelected(const Patch& p) const {return selector<0 || p[(size_t)selector]==selected;}
 std::string text(int value) const;
};
const std::vector<Parameter>& parameters();
const Parameter* find(const std::string& id);
const Parameter* fromCC(int cc,const Patch&,int channelOffset=0);
const Parameter* fromNRPN(int nrpn);
std::vector<uint8_t> pack(const uint8_t*,size_t);
std::optional<std::vector<uint8_t>> unpack(const uint8_t*,size_t);
std::vector<uint8_t> request(int channel,int command=0x10);
std::vector<uint8_t> dump(const Patch&,int channel);
std::optional<Patch> parseDump(const uint8_t*,size_t,int channel=-1);
bool valid(const Patch&);
Patch initialPatch();
std::string patchName(const Patch&);
void setName(Patch&,const std::string&);
std::vector<std::array<int,2>> midiFor(const Parameter&,int value,int channel,const Patch&);
}
