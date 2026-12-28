#include "desktop_host.h"
#include "space_window.h"
#include "window_controls.h"
#include "desktop_shell.h"
#include "utils.h"
#include <objidl.h>
#include <shellapi.h>
#include <algorithm>
using std::min;
using std::max;
#include <gdiplus.h>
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

std::unique_ptr<flutter::MethodChannel<Value>> shellChannel;

flutter::EncodableList FileNames(HDROP files) {
  flutter::EncodableList paths;
  // Return a sixth item so the composer can reject an oversized selection.
  const UINT count = std::min(6u, DragQueryFileW(files, 0xffffffff, nullptr, 0));
  for (UINT i = 0; i < count; ++i) {
    std::vector<wchar_t> path(32768);
    if (DragQueryFileW(files, i, path.data(), static_cast<UINT>(path.size())))
      paths.emplace_back(Utf8FromUtf16(path.data()));
  }
  return paths;
}

Value ClipboardFiles() {
  const auto files = static_cast<HDROP>(GetClipboardData(CF_HDROP));
  if (files) return Value(FileNames(files));
  const UINT png = RegisterClipboardFormatW(L"PNG");
  constexpr SIZE_T limit = 10 * 1024 * 1024;
  if (png && IsClipboardFormatAvailable(png)) {
    const auto data = GetClipboardData(png);
    const auto size = GlobalSize(data);
    if (size && size <= limit) {
      const auto* ptr = static_cast<const uint8_t*>(GlobalLock(data));
      if (ptr) {
        Value bytes(std::vector<uint8_t>(ptr,ptr+size));
        GlobalUnlock(data);
        return bytes;
      }
    }
  }
  const auto bitmap = static_cast<HBITMAP>(GetClipboardData(CF_BITMAP));
  if (!bitmap) return Value();
  BITMAP details{};
  if (!GetObjectW(bitmap,sizeof(details),&details) || details.bmWidth<=0 || details.bmHeight<=0 ||
      static_cast<int64_t>(details.bmWidth)*details.bmHeight>8192LL*8192) return Value(std::vector<uint8_t>{});
  Gdiplus::Bitmap image(bitmap,nullptr);
  Microsoft::WRL::ComPtr<IStream> stream;
  const CLSID encoder = {0x557cf406,0x1a04,0x11d3,{0x9a,0x73,0x00,0x00,0xf8,0x1e,0xf3,0x2e}};
  STATSTG info{};
  if (FAILED(CreateStreamOnHGlobal(nullptr,TRUE,&stream)) ||
      image.Save(stream.Get(),&encoder,nullptr)!=Gdiplus::Ok ||
      FAILED(stream->Stat(&info,STATFLAG_NONAME)) || info.cbSize.QuadPart>limit ||
      FAILED(stream->Seek(LARGE_INTEGER{},STREAM_SEEK_SET,nullptr))) return Value(std::vector<uint8_t>{});
  std::vector<uint8_t> bytes(info.cbSize.LowPart);
  ULONG read = 0;
  if (FAILED(stream->Read(bytes.data(),info.cbSize.LowPart,&read)) || read!=info.cbSize.LowPart)
    return Value(std::vector<uint8_t>{});
  return Value(bytes);
}

std::wstring WideLabel(const std::string* text) {
  if (!text || text->empty() || text->size() > 512) return {};
  wchar_t label[513]{};
  if (!MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,text->c_str(),-1,label,513)) return {};
  return label;
}

void ShellCall(const flutter::MethodCall<Value>& call, std::unique_ptr<Result> result) {
  const auto& method = call.method_name();
  if (method == "trayLabels") {
    const auto* args = std::get_if<Map>(call.arguments());
    if (!args) return result->Error("INVALID_ARGUMENTS");
    SetTrayLabels(WideLabel(Field(*args,"open")),WideLabel(Field(*args,"pet")),WideLabel(Field(*args,"quit")));
    return result->Success();
  }
  if (method == "notifyInTray") {
    const auto text = WideLabel(std::get_if<std::string>(call.arguments()));
    return result->Success(Value(!text.empty() && NotifyInTray(text)));
  }
  if (method == "loginStart") {
    const auto* change = call.arguments() ? std::get_if<bool>(call.arguments()) : nullptr;
    const int state = LoginStart(change);
    if (state < 0 && change) return result->Error("SHORTCUT_UNAVAILABLE");
    return result->Success(Value(state));
  }
  if (method == "togglePet" || method == "showChat") {
    if (method == "togglePet") TogglePet();
    else ShowChat();
    return result->Success();
  }
  if (method == "openSpace") {
    const auto* url = std::get_if<std::string>(call.arguments());
    if (!url || url->rfind("http://127.0.0.1:", 0) != 0) return result->Error("INVALID_URL");
    const bool localSpace = url->find("/local-space#") != std::string::npos;
    const auto boards = url->find("/boards");
    bool sharedSpace = false;
    if (boards != std::string::npos) {
      const auto tail = url->substr(boards);
      sharedSpace = tail == "/boards" || tail == "/boards?dialog=create" ||
                    tail == "/boards?dialog=join";
    }
    if (!localSpace && !sharedSpace) return result->Error("INVALID_URL");
    return result->Success(Value(OpenSpaceWindow(std::wstring(url->begin(),url->end()))));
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
  if (method == "openLocalPath") {
    const auto* args = call.arguments() ? std::get_if<Map>(call.arguments()) : nullptr;
    const auto* path = args ? Field(*args, "path") : nullptr;
    if (!path || path->empty() || path->find('\0') != std::string::npos)
      return result->Error("INVALID_PATH");
    const auto wide = fs::u8path(*path).wstring();
    const bool drive = wide.size() >= 3 &&
      ((wide[0] >= L'A' && wide[0] <= L'Z') || (wide[0] >= L'a' && wide[0] <= L'z')) &&
      wide[1] == L':' && (wide[2] == L'\\' || wide[2] == L'/');
    const bool unc = wide.size() >= 3 && wide[0] == L'\\' && wide[1] == L'\\';
    if (!drive && !unc) return result->Error("INVALID_PATH");
    const DWORD attrs = GetFileAttributesW(wide.c_str());
    if (attrs == INVALID_FILE_ATTRIBUTES) return result->Error("FILE_NOT_FOUND");
    if (attrs & FILE_ATTRIBUTE_DIRECTORY) {
      const auto opened = ShellExecuteW(nullptr, L"open", wide.c_str(), nullptr, nullptr, SW_SHOW);
      if (reinterpret_cast<INT_PTR>(opened) <= 32) return result->Error("OPEN_FAILED");
    } else {
      PIDLIST_ABSOLUTE pidl = ILCreateFromPathW(wide.c_str());
      if (!pidl) return result->Error("OPEN_FAILED");
      const HRESULT opened = SHOpenFolderAndSelectItems(pidl, 0, nullptr, 0);
      ILFree(pidl);
      if (FAILED(opened)) return result->Error("OPEN_FAILED");
    }
    return result->Success();
  }
  if (method == "petBusy") {
    const auto* busy = std::get_if<bool>(call.arguments());
    if (!busy) return result->Error("INVALID_STATE");
    SetPetBusy(*busy);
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
  if (method == "arrange" || method == "controls" || method == "pressControl") {
    const auto* args = std::get_if<Map>(call.arguments());
    if (!args) return result->Error("INVALID_ARGUMENTS");
    const auto* action = Field(*args,"action");
    const auto index = args->find(Value("index"));
    const auto* i = index == args->end() ? nullptr : std::get_if<int32_t>(&index->second);
    if (!action || !i || *i < 0 || static_cast<size_t>(*i) >= targets.size())
      return result->Error("INVALID_TARGET");
    const auto target = targets[static_cast<size_t>(*i)];
    if (method != "arrange") {
      const bool press = method == "pressControl";
      const auto* id = Field(*args, "id");
      const auto* label = Field(*args, "name");
      if ((*action != "readControls" && *action != "pressButton") ||
          (press && (*action != "pressButton" || !id || id->empty() || !label || label->empty())))
        return result->Error("INVALID_ACTION");
      if (press || *action == "readControls") targets.clear();
      WindowControls(target.window, target.pid, target.title, *action == "pressButton",
                     press ? *id : "", press ? *label : "", std::move(result));
      return;
    }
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
  if (method == "pasteAttachments") {
    if (!OpenClipboard(nullptr)) return result->Error("CLIPBOARD_BUSY");
    auto items = ClipboardFiles();
    CloseClipboard();
    return result->Success(items);
  }
  if (method == "pickSpace" || method == "pickFile" || method == "pickAttachments") {
    Microsoft::WRL::ComPtr<IFileOpenDialog> picker;
    const DWORD multi = method == "pickAttachments" ? static_cast<DWORD>(FOS_ALLOWMULTISELECT) : 0u;
    if (FAILED(CoCreateInstance(CLSID_FileOpenDialog,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&picker))) ||
        FAILED(picker->SetOptions(multi|(method == "pickSpace" ? FOS_PICKFOLDERS : FOS_FILEMUSTEXIST)|FOS_FORCEFILESYSTEM|FOS_PATHMUSTEXIST|FOS_DONTADDTORECENT)))
      return result->Error("PICK_FAILED");
    const auto hr = picker->Show(GetActiveWindow());
    if (hr == HRESULT_FROM_WIN32(ERROR_CANCELLED)) return result->Success();
    if (method == "pickAttachments") {
      Microsoft::WRL::ComPtr<IShellItemArray> items;
      DWORD count = 0;
      if (FAILED(hr) || FAILED(picker->GetResults(&items)) || FAILED(items->GetCount(&count)))
        return result->Error("PICK_FAILED");
      flutter::EncodableList paths;
      for (DWORD i=0; i<count && i<6; ++i) {
        Microsoft::WRL::ComPtr<IShellItem> item;
        PWSTR selectedPath = nullptr;
        if (FAILED(items->GetItemAt(i,&item)) ||
            FAILED(item->GetDisplayName(SIGDN_FILESYSPATH,&selectedPath))) return result->Error("PICK_FAILED");
        paths.emplace_back(Utf8FromUtf16(selectedPath));
        CoTaskMemFree(selectedPath);
      }
      return result->Success(Value(paths));
    }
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

void DropAttachments(HDROP drop) {
  auto paths = FileNames(drop);
  DragFinish(drop);
  if (shellChannel) shellChannel->InvokeMethod("dropAttachments",std::make_unique<Value>(paths));
}

void DisposeDesktopHost() {
  CloseSpaceWindows();
  shellChannel.reset();
  narrator.Reset();
  targets.clear();
}

void RegisterDesktopHost(flutter::BinaryMessenger* messenger) {
  flutter::MethodChannel<Value> channel(messenger, "pupu/data",
                                        &flutter::StandardMethodCodec::GetInstance());
  channel.SetMethodCallHandler(Handle);
  shellChannel = std::make_unique<flutter::MethodChannel<Value>>(messenger, "pupu/windows",
                                      &flutter::StandardMethodCodec::GetInstance());
  shellChannel->SetMethodCallHandler(ShellCall);
}
