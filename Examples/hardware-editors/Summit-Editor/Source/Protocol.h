#pragma once
#include <vector>
#include <string>
#include <optional>
#include <cstdint>
namespace summit {
using Patch=std::vector<uint8_t>;
struct Parameter {std::string id,name,section;int offset,min,max,cc,lsb,nrpn,part;bool split;int read(const Patch&) const;void write(Patch&,int) const;};
const std::vector<Parameter>& parameters();
const Parameter* find(const std::string&);
bool valid(const Patch&);
std::optional<Patch> parse(const uint8_t*,size_t);
Patch request(bool multi=false);
std::string name(const Patch&);
}
