#pragma once
#include <string>

// Only this opaque, per-sign-in id belongs in OBS settings.
namespace library_credential {
std::string read(const std::string &id);
bool store(const std::string &id, const std::string &token);
void remove(const std::string &id);
void remove_legacy(const std::string &id);
} // namespace library_credential
