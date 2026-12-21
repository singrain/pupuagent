#include "space_window.h"

#ifdef PUPU_WEBVIEW2
#include <windows.h>
#include <shellapi.h>
#include <shlobj.h>
#include <wrl.h>
#include <WebView2.h>
#include <filesystem>
#include <map>
#include <memory>

namespace {
using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;
constexpr wchar_t kClass[] = L"PupuSpaceWindow";

struct Space {
  HWND window = nullptr;
  std::wstring address;
  ComPtr<ICoreWebView2Controller> controller;

  void Resize() {
    RECT rect{};
    if (controller && GetClientRect(window, &rect)) controller->put_Bounds(rect);
  }

  void Fallback() {
    if (!window) return;
    ShellExecuteW(nullptr, L"open", address.c_str(), nullptr, nullptr, SW_SHOW);
    DestroyWindow(window);
  }

  bool Start(ICoreWebView2Controller* value) {
    controller = value;
    ComPtr<ICoreWebView2> view;
    if (FAILED(controller->get_CoreWebView2(&view))) return false;
    ComPtr<ICoreWebView2Settings> settings;
    if (FAILED(view->get_Settings(&settings))) return false;
    settings->put_AreHostObjectsAllowed(FALSE);
    settings->put_IsWebMessageEnabled(FALSE);
    settings->put_AreDevToolsEnabled(FALSE);
    const auto page = address.substr(0, address.find(L'#'));
    EventRegistrationToken token{};
    if (FAILED(view->add_NavigationStarting(
        Callback<ICoreWebView2NavigationStartingEventHandler>(
            [page](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) -> HRESULT {
              LPWSTR raw = nullptr;
              args->get_Uri(&raw);
              const std::wstring uri = raw ? raw : L"";
              CoTaskMemFree(raw);
              if (uri != page && uri.rfind(page + L"#", 0) != 0) args->put_Cancel(TRUE);
              return S_OK;
            }).Get(), &token))) return false;
    if (FAILED(view->add_NewWindowRequested(
        Callback<ICoreWebView2NewWindowRequestedEventHandler>(
            [](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) -> HRESULT {
              args->put_Handled(TRUE);
              BOOL gesture = FALSE;
              args->get_IsUserInitiated(&gesture);
              LPWSTR raw = nullptr;
              args->get_Uri(&raw);
              const std::wstring uri = raw ? raw : L"";
              CoTaskMemFree(raw);
              if (gesture && uri.rfind(L"https://", 0) == 0 &&
                  uri.find_first_of(L"\r\n\t \"\\") == std::wstring::npos) {
                ShellExecuteW(nullptr, L"open", uri.c_str(), nullptr, nullptr, SW_SHOW);
              }
              return S_OK;
            }).Get(), &token))) return false;
    Resize();
    controller->put_IsVisible(TRUE);
    if (FAILED(view->Navigate(address.c_str()))) return false;
    address.clear();
    return true;
  }
};

std::map<HWND, std::shared_ptr<Space>> spaces;
LRESULT CALLBACK SpaceProc(HWND window, UINT msg, WPARAM w, LPARAM l) {
  const auto it = spaces.find(window);
  if (it != spaces.end()) {
    auto space = it->second;
    if (msg == WM_SIZE) space->Resize();
    if (msg == WM_SETFOCUS && space->controller)
      space->controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
    if (msg == WM_DPICHANGED) {
      const auto* r = reinterpret_cast<RECT*>(l);
      SetWindowPos(window, nullptr, r->left, r->top, r->right-r->left, r->bottom-r->top,
                   SWP_NOACTIVATE | SWP_NOZORDER);
    }
    if (msg == WM_DESTROY) {
      spaces.erase(it);
      space->window = nullptr;
      if (space->controller) space->controller->Close();
    }
  }
  return DefWindowProcW(window, msg, w, l);
}
}  // namespace

bool OpenSpaceWindow(const std::wstring& address) {
  PWSTR local = nullptr;
  if (FAILED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &local))) return false;
  const auto profile = std::filesystem::path(local) / L"Pupu" / L"SpaceWebView";
  CoTaskMemFree(local);
  WNDCLASSW wc{};
  wc.lpfnWndProc = SpaceProc;
  wc.hInstance = GetModuleHandleW(nullptr);
  wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
  wc.lpszClassName = kClass;
  if (!RegisterClassW(&wc) && GetLastError() != ERROR_CLASS_ALREADY_EXISTS) return false;
  auto space = std::make_shared<Space>();
  space->address = address;
  auto window = CreateWindowW(kClass, L"Pupu", WS_OVERLAPPEDWINDOW, CW_USEDEFAULT,
      CW_USEDEFAULT, 1060, 780, nullptr, nullptr, wc.hInstance, nullptr);
  if (!window) return false;
  space->window = window;
  spaces.emplace(window, space);
  ShowWindow(window, SW_SHOW);
  const auto ready = Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
      [space](HRESULT status, ICoreWebView2Environment* environment) -> HRESULT {
        if (!space->window) return S_OK;
        if (FAILED(status) || !environment) { space->Fallback(); return S_OK; }
        auto created = Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
            [space](HRESULT result, ICoreWebView2Controller* controller) -> HRESULT {
              if (!space->window) { if (controller) controller->Close(); return S_OK; }
              if (FAILED(result) || !controller || !space->Start(controller)) space->Fallback();
              return S_OK;
            });
        if (FAILED(environment->CreateCoreWebView2Controller(space->window, created.Get())))
          space->Fallback();
        return S_OK;
      });
  if (SUCCEEDED(CreateCoreWebView2EnvironmentWithOptions(nullptr, profile.c_str(), nullptr, ready.Get())))
    return true;
  DestroyWindow(window);
  return false;
}

void CloseSpaceWindows() {
  while (!spaces.empty()) DestroyWindow(spaces.begin()->first);
}
#else
bool OpenSpaceWindow(const std::wstring&) { return false; }
void CloseSpaceWindows() {}
#endif
