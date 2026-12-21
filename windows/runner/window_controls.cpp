#include "window_controls.h"
#include "utils.h"
#include <UIAutomation.h>
#include <wrl/client.h>
#include <thread>

namespace {
using Microsoft::WRL::ComPtr;
using Value = flutter::EncodableValue;
using Result = flutter::MethodResult<Value>;

std::string Identity(IUIAutomationElement* element) {
  SAFEARRAY* ids = nullptr;
  if (FAILED(element->GetRuntimeId(&ids)) || !ids) return {};
  LONG low = 0, high = -1;
  std::string id;
  if (SUCCEEDED(SafeArrayGetLBound(ids, 1, &low)) &&
      SUCCEEDED(SafeArrayGetUBound(ids, 1, &high)) && low >= 0 && high < 128) {
    for (LONG i = low; i <= high; ++i) {
      LONG part = 0;
      if (FAILED(SafeArrayGetElement(ids, &i, &part))) { id.clear(); break; }
      id += "/" + std::to_string(part);
    }
  }
  SafeArrayDestroy(ids);
  return id;
}

struct Scan {
  HWND window;
  DWORD pid;
  std::wstring title;
  bool buttons;
  std::string token;
  std::string label;
  ComPtr<IUIAutomationTreeWalker> walker;
  flutter::EncodableList rows;
  int budget = 240;
  bool invoked = false;
  ULONGLONG deadline = GetTickCount64() + 5000;

  bool Valid() const {
    DWORD current = 0;
    GetWindowThreadProcessId(window, &current);
    wchar_t caption[512]{};
    GetWindowTextW(window, caption, _countof(caption));
    return current == pid && pid != GetCurrentProcessId() && IsWindowVisible(window) &&
           !IsIconic(window) && title == caption && GetTickCount64() < deadline;
  }

  bool Read(IUIAutomationElement* item) {
    BOOL password = TRUE, hidden = TRUE, enabled = FALSE;
    int owner = 0;
    CONTROLTYPEID type = 0;
    if (FAILED(item->get_CurrentProcessId(&owner)) || static_cast<DWORD>(owner) != pid ||
        FAILED(item->get_CurrentIsPassword(&password)) || password ||
        FAILED(item->get_CurrentIsOffscreen(&hidden)) || hidden ||
        FAILED(item->get_CurrentControlType(&type)) || type == UIA_EditControlTypeId) return false;
    if (type != UIA_ButtonControlTypeId && (buttons || type != UIA_TextControlTypeId)) return true;
    BSTR name = nullptr;
    if (FAILED(item->get_CurrentName(&name)) || !name) return true;
    const auto text = Utf8FromUtf16(name);
    SysFreeString(name);
    if (text.empty() || text.size() > 512) return true;
    std::string id;
    ComPtr<IUIAutomationInvokePattern> invoke;
    if (buttons) {
      if (FAILED(item->get_CurrentIsEnabled(&enabled)) || !enabled ||
          FAILED(item->GetCurrentPatternAs(UIA_InvokePatternId, IID_PPV_ARGS(&invoke))) || !invoke)
        return true;
      id = Identity(item);
      if (id.empty()) return true;
    }
    if (token.empty()) {
      rows.emplace_back(flutter::EncodableMap{{Value("name"),Value(text)}, {Value("id"),Value(id)}});
    } else if (buttons && id == token && text == label && Valid()) {
      // A failed invocation can have side effects. Never repeat it.
      budget = 0;
      invoked = SUCCEEDED(invoke->Invoke());
    }
    return true;
  }

  void Walk(IUIAutomationElement* parent, int depth) {
    if (depth > 16 || budget <= 0 || GetTickCount64() >= deadline) return;
    ComPtr<IUIAutomationElement> child;
    if (FAILED(walker->GetFirstChildElement(parent, &child))) return;
    while (child && budget > 0 && rows.size() < 60 && GetTickCount64() < deadline) {
      --budget;
      if (Read(child.Get())) Walk(child.Get(), depth + 1);
      if (budget <= 0 || rows.size() >= 60) return;
      ComPtr<IUIAutomationElement> next;
      if (FAILED(walker->GetNextSiblingElement(child.Get(), &next))) return;
      child = std::move(next);
    }
  }

  void Run(Result& result) {
    ComPtr<IUIAutomation> automation;
    ComPtr<IUIAutomationElement> root;
    if (!Valid() || FAILED(CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER,
                                            IID_PPV_ARGS(&automation))) ||
        FAILED(automation->ElementFromHandle(window, &root)) || !root ||
        FAILED(automation->get_ControlViewWalker(&walker)) || !walker)
      return result.Error("TARGET_CHANGED");
    Walk(root.Get(), 0);
    if (!token.empty()) return result.Success(Value(invoked));
    if (!Valid()) return result.Error("TARGET_CHANGED");
    result.Success(Value(rows));
  }
};
}  // namespace

void WindowControls(HWND window, DWORD pid, std::wstring title, bool buttons, std::string token,
                    std::string label, std::unique_ptr<Result> result) {
  // UI Automation can block on another application's message loop.
  std::thread([window,pid,title,buttons,token,label,reply=std::move(result)]() {
    if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) return reply->Error("UIA_UNAVAILABLE");
    {
      Scan scan{window,pid,title,buttons,token,label,{},{}};
      scan.Run(*reply);
    }
    CoUninitialize();
  }).detach();
}
