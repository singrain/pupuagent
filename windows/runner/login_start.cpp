#include "desktop_shell.h"

#include <shlobj.h>
#include <wrl/client.h>
#include <filesystem>
#include <string>

namespace {
using Microsoft::WRL::ComPtr;
namespace fs = std::filesystem;

fs::path ResolveKnownFolder(REFKNOWNFOLDERID id) {
  PWSTR path = nullptr;
  if (FAILED(SHGetKnownFolderPath(id, 0, nullptr, &path))) return {};
  fs::path value(path);
  CoTaskMemFree(path);
  return value;
}
}  // namespace

// A portable copy must never register a different installed version at login.
int LoginStart(const bool* requested) {
  const auto local = ResolveKnownFolder(FOLDERID_LocalAppData);
  const auto startup = ResolveKnownFolder(FOLDERID_Startup);
  if (local.empty() || startup.empty()) return -1;
  const auto root = local / L"Programs" / L"Pupu";
  const auto launcher = root / L"Pupu.cmd";
  const auto shortcut = startup / L"Pupu Desktop.lnk";
  wchar_t executable[32768]{};
  const DWORD size = GetModuleFileNameW(nullptr, executable, _countof(executable));
  std::error_code error;
  if (!size || size >= _countof(executable) || !fs::is_regular_file(launcher,error) ||
      !fs::equivalent(fs::path(executable).parent_path().parent_path(),root / L"versions",error))
    return -1;
  ComPtr<IShellLinkW> link;
  ComPtr<IPersistFile> file;
  if (FAILED(CoCreateInstance(CLSID_ShellLink,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&link))) ||
      FAILED(link.As(&file))) return -1;
  const bool exists = fs::exists(shortcut,error);
  if (error) return -1;
  if (exists) {
    wchar_t target[MAX_PATH]{}, args[128]{};
    if (FAILED(file->Load(shortcut.c_str(),STGM_READ)) ||
        FAILED(link->GetPath(target,MAX_PATH,nullptr,SLGP_RAWPATH)) ||
        FAILED(link->GetArguments(args,_countof(args))) ||
        _wcsicmp(target,launcher.c_str()) || wcscmp(args,L"--tray")) return -1;
  }
  if (!requested || *requested == exists) return exists ? 1 : 0;
  if (!*requested) return DeleteFileW(shortcut.c_str()) ? 0 : -1;
  if (FAILED(link->SetPath(launcher.c_str())) ||
      FAILED(link->SetArguments(L"--tray")) ||
      FAILED(link->SetWorkingDirectory(root.c_str())) ||
      FAILED(link->SetShowCmd(SW_SHOWMINNOACTIVE)) ||
      FAILED(file->Save(shortcut.c_str(),TRUE))) return -1;
  return 1;
}
