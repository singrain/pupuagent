#include "desktop_host.h"
#include "desktop_shell.h"
#include "utils.h"
#include <shellapi.h>
#include <shobjidl.h>
#include <wrl/client.h>
#include <sapi.h>
#include <dwmapi.h>
#include <vector>

#include <flutter/method_channel.h>
#include <flutter/standard_method_codec.h>
#include <windows.h>
#include <shlobj.h>
#include <wincred.h>

#include <filesystem>
#include <string>

namespace {
using Value = flutter::EncodableValue;
using Map = flutter::EncodableMap;
using Result = flutter::MethodResult<Value>;
namespace fs = std::filesystem;

void Paths(Result& result) {
  wchar_t executable[32768];
  const DWORD length = GetModuleFileNameW(nullptr, executable, _countof(executable));
  PWSTR local = nullptr;
  if (!length || length >= _countof(executable) ||
      FAILED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &local))) {
    return result.Error("PATH_UNAVAILABLE");
  }
  const auto data = fs::path(local) / L"Pupu" / L"data";
  CoTaskMemFree(local);
  std::error_code error;
  fs::create_directories(data, error);
  if (error) return result.Error("DATA_UNAVAILABLE");
  const auto runtime = fs::path(executable).parent_path() / L"runtime";
  result.Success(Value(Map{
      {Value("data"), Value(data.u8string())},
      {Value("node"), Value((runtime / L"node.exe").u8string())},
      {Value("harness"), Value((runtime / L"harness" / L"server.mjs").u8string())},
      {Value("roots"), Value(flutter::EncodableList{})},
  }));
}

const std::string* Field(const Map& args, const char* name) {
  const auto it = args.find(Value(name));
  return it == args.end() ? nullptr : std::get_if<std::string>(&it->second);
}

struct Target {
  HWND window;
  DWORD pid;
  std::wstring title;
};
std::vector<Target> targets;
Microsoft::WRL::ComPtr<ISpVoice> narrator;

std::wstring Title(HWND window) {
  wchar_t text[512]{};
  GetWindowTextW(window,text,_countof(text));
  return text;
}

BOOL CALLBACK ListWindow(HWND window, LPARAM) {
  DWORD pid = 0;
  GetWindowThreadProcessId(window,&pid);
  DWORD cloaked = 0;
  DwmGetWindowAttribute(window,DWMWA_CLOAKED,&cloaked,sizeof(cloaked));
  if (pid && pid != GetCurrentProcessId() && !cloaked && IsWindowVisible(window) &&
      !(GetWindowLongPtrW(window,GWL_EXSTYLE) & WS_EX_TOOLWINDOW)) {
    const auto title = Title(window);
    if (!title.empty()) targets.push_back({window,pid,title});
  }
  return TRUE;
}

void ShellCall(const flutter::MethodCall<Value>& call, std::unique_ptr<Result> result) {
  const auto& method = call.method_name();
  if (method == "togglePet" || method == "showChat") {
    if (method == "togglePet") TogglePet();
    else ShowChat();
    return result->Success();
  }
  if (method == "openURL") {
    const auto* url = std::get_if<std::string>(call.arguments());
    if (!url || (url->compare(0, 8, "https://") && url->compare(0, 17, "http://127.0.0.1:")) ||
        url->find_first_of(" \t\r\n\"\\") != std::string::npos || url->find('\0') != std::string::npos)
      return result->Error("INVALID_URL");
    const auto address = fs::u8path(*url).wstring();
    if (reinterpret_cast<INT_PTR>(ShellExecuteW(nullptr,L"open",address.c_str(),nullptr,nullptr,SW_SHOW)) <= 32)
      return result->Error("OPEN_FAILED");
    return result->Success();
  }
  if (method == "dictate") {
    DWORD pid = 0;
    GetWindowThreadProcessId(GetForegroundWindow(),&pid);
    if (pid != GetCurrentProcessId()) return result->Error("NOT_ACTIVE");
    INPUT keys[4]{};
    for (auto& input : keys) input.type = INPUT_KEYBOARD;
    keys[0].ki.wVk = keys[3].ki.wVk = VK_LWIN;
    keys[1].ki.wVk = keys[2].ki.wVk = 'H';
    keys[2].ki.dwFlags = keys[3].ki.dwFlags = KEYEVENTF_KEYUP;
    if (SendInput(4,keys,sizeof(INPUT)) != 4) return result->Error("DICTATION_FAILED");
    return result->Success();
  }
  if (method == "speak") {
    const auto* text = std::get_if<std::string>(call.arguments());
    if (!text) return result->Error("INVALID_TEXT");
    if (!narrator && FAILED(CoCreateInstance(CLSID_SpVoice,nullptr,CLSCTX_INPROC_SERVER,
                                            IID_PPV_ARGS(&narrator)))) return result->Error("NO_VOICE");
    std::wstring words;
    if (!text->empty()) {
      const int count = MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,text->c_str(),-1,nullptr,0);
      if (count <= 0) return result->Error("INVALID_TEXT");
      words.resize(static_cast<size_t>(count));
      MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,text->c_str(),-1,words.data(),count);
    }
    if (FAILED(narrator->Speak(words.empty() ? nullptr : words.c_str(),
                               SPF_ASYNC|SPF_PURGEBEFORESPEAK|SPF_IS_NOT_XML,nullptr)))
      return result->Error("SPEECH_FAILED");
    return result->Success();
  }
  if (method == "windows") {
    targets.clear();
    EnumWindows(ListWindow,0);
    flutter::EncodableList titles;
    for (const auto& target : targets) titles.emplace_back(Utf8FromUtf16(target.title.c_str()));
    return result->Success(Value(titles));
  }
  if (method == "arrange") {
    const auto* args = std::get_if<Map>(call.arguments());
    if (!args) return result->Error("INVALID_ARGUMENTS");
    const auto* action = Field(*args,"action");
    const auto index = args->find(Value("index"));
    const auto* i = index == args->end() ? nullptr : std::get_if<int32_t>(&index->second);
    if (!action || !i || *i < 0 || static_cast<size_t>(*i) >= targets.size())
      return result->Error("INVALID_TARGET");
    const auto target = targets[static_cast<size_t>(*i)];
    targets.clear();
    DWORD pid = 0;
    GetWindowThreadProcessId(target.window,&pid);
    const int mode = *action == "minimize" ? SW_MINIMIZE : *action == "maximize" ? SW_MAXIMIZE :
                     *action == "restore" ? SW_RESTORE : -1;
    if (mode < 0 || pid != target.pid || !IsWindowVisible(target.window) ||
        Title(target.window) != target.title || !ShowWindowAsync(target.window,mode))
      return result->Error("TARGET_CHANGED");
    return result->Success(Value(true));
  }
  if (method == "pickSpace" || method == "pickFile") {
    Microsoft::WRL::ComPtr<IFileOpenDialog> picker;
    if (FAILED(CoCreateInstance(CLSID_FileOpenDialog,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&picker))) ||
        FAILED(picker->SetOptions((method == "pickSpace" ? FOS_PICKFOLDERS : FOS_FILEMUSTEXIST)|FOS_FORCEFILESYSTEM|FOS_PATHMUSTEXIST|FOS_DONTADDTORECENT)))
      return result->Error("PICK_FAILED");
    const auto hr = picker->Show(GetActiveWindow());
    if (hr == HRESULT_FROM_WIN32(ERROR_CANCELLED)) return result->Success();
    Microsoft::WRL::ComPtr<IShellItem> folder;
    PWSTR path = nullptr;
    if (FAILED(hr) || FAILED(picker->GetResult(&folder)) ||
        FAILED(folder->GetDisplayName(SIGDN_FILESYSPATH,&path))) return result->Error("PICK_FAILED");
    const auto selected = fs::path(path).u8string();
    CoTaskMemFree(path);
    return result->Success(Value(selected));
  }
  result->NotImplemented();
}

void Handle(const flutter::MethodCall<Value>& call, std::unique_ptr<Result> result) {
  const auto& method = call.method_name();
  if (method == "paths") return Paths(*result);
  if (method != "getKey" && method != "saveKey") return result->NotImplemented();

  // The account includes the endpoint. A failed save must never cause another
  // provider's key to be sent to the newly configured endpoint on restart.
  const auto* args = std::get_if<Map>(call.arguments());
  if (!args) return result->Error("INVALID_ARGUMENTS");
  const auto* account = Field(*args, "account");
  if (!account || account->size() != 28 || account->compare(0, 4, "svc-") ||
      account->find_first_not_of("0123456789abcdef", 4) != std::string::npos) {
    return result->Error("INVALID_ACCOUNT");
  }
  std::wstring target = L"Pupu/Model/";
  for (char c : *account) target.push_back(static_cast<wchar_t>(c));
  if (method == "getKey") {
    PCREDENTIALW stored = nullptr;
    if (!CredReadW(target.c_str(), CRED_TYPE_GENERIC, 0, &stored)) {
      if (GetLastError() == ERROR_NOT_FOUND) return result->Success();
      return result->Error("CREDENTIAL_READ_FAILED");
    }
    if (stored->CredentialBlobSize) {
      result->Success(Value(std::string(
          reinterpret_cast<const char*>(stored->CredentialBlob), stored->CredentialBlobSize)));
      SecureZeroMemory(stored->CredentialBlob, stored->CredentialBlobSize);
    } else {
      result->Success();
    }
    CredFree(stored);
    return;
  }
  const auto* key = Field(*args, "key");
  if (!key || key->empty() || key->size() > CRED_MAX_CREDENTIAL_BLOB_SIZE) {
    return result->Error("INVALID_KEY");
  }
  CREDENTIALW credential{};
  credential.Type = CRED_TYPE_GENERIC;
  credential.TargetName = target.data();
  credential.Persist = CRED_PERSIST_LOCAL_MACHINE;
  credential.CredentialBlobSize = static_cast<DWORD>(key->size());
  credential.CredentialBlob = reinterpret_cast<LPBYTE>(const_cast<char*>(key->data()));
  if (!CredWriteW(&credential, 0)) return result->Error("CREDENTIAL_WRITE_FAILED");
  result->Success();
}
}  // namespace

void DisposeDesktopHost() {
  narrator.Reset();
  targets.clear();
}

void RegisterDesktopHost(flutter::BinaryMessenger* messenger) {
  flutter::MethodChannel<Value> channel(messenger, "pupu/data",
                                        &flutter::StandardMethodCodec::GetInstance());
  channel.SetMethodCallHandler(Handle);
  flutter::MethodChannel<Value> shell(messenger, "pupu/windows",
                                      &flutter::StandardMethodCodec::GetInstance());
  shell.SetMethodCallHandler(ShellCall);
}
