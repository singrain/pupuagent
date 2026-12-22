#include "desktop_shell.h"

#include <objidl.h>
#include <algorithm>
#include <shellapi.h>
// Older SDK GDI+ headers use unqualified names even with NOMINMAX.
using std::min;
using std::max;
#include <gdiplus.h>
#include <cmath>
#include <filesystem>
#include "resource.h"

namespace {
constexpr UINT kTray = WM_APP + 83;
const UINT taskbarCreated = RegisterWindowMessageW(L"TaskbarCreated");
NOTIFYICONDATAW tray{};
HWND pet = nullptr;
ULONG_PTR token = 0;
bool installed = false;
std::wstring openLabel, toggleLabel, quitLabel;
constexpr wchar_t kPrefs[] = L"Software\\Pupu\\Desktop";
struct PetPreferences {
  POINT point;
  DWORD visible;
};
void SavePet();
bool hover = false;
bool busy = false;
bool sleeping = false;
bool positioned = false;
ULONGLONG lastTouch = 0;
POINT origin{}, anchor{}, down{};
int sizePx = 128;

void SavePet() {
  if (!pet || !positioned) return;
  const PetPreferences prefs{anchor, IsWindowVisible(pet) ? 1u : 0u};
  RegSetKeyValueW(HKEY_CURRENT_USER, kPrefs, L"Pet", REG_BINARY, &prefs, sizeof(prefs));
}

void PaintPet() {
  wchar_t path[32768];
  if (!GetModuleFileNameW(nullptr, path, _countof(path))) return;
  const auto image = std::filesystem::path(path).parent_path() /
      L"data/flutter_assets/assets/design/pupu-states" /
      (hover ? L"happy.png" : busy ? L"working.png" :
       sleeping ? L"sleep.png" : L"idle.png");
  Gdiplus::Bitmap source(image.c_str());
  if (source.GetLastStatus() != Gdiplus::Ok) return;
  BITMAPINFO info{};
  info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
  info.bmiHeader.biWidth = sizePx;
  info.bmiHeader.biHeight = -sizePx;
  info.bmiHeader.biPlanes = 1;
  info.bmiHeader.biBitCount = 32;
  void* pixels = nullptr;
  HDC dc = CreateCompatibleDC(nullptr);
  HBITMAP bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &pixels, nullptr, 0);
  if (bitmap) {
    auto old = SelectObject(dc, bitmap);
    {
      Gdiplus::Bitmap target(sizePx, sizePx, sizePx * 4, PixelFormat32bppPARGB,
                             static_cast<BYTE*>(pixels));
      Gdiplus::Graphics g(&target);
      g.Clear(Gdiplus::Color(0, 0, 0, 0));
      g.SetInterpolationMode(Gdiplus::InterpolationModeHighQualityBicubic);
      const double scale = sizePx / static_cast<double>((std::max)(source.GetWidth(), source.GetHeight()));
      const int width = static_cast<int>(source.GetWidth() * scale);
      const int height = static_cast<int>(source.GetHeight() * scale);
      g.DrawImage(&source, (sizePx-width)/2, (sizePx-height)/2, width, height);
    }
    POINT zero{};
    SIZE area{sizePx,sizePx};
    BLENDFUNCTION blend{AC_SRC_OVER,0,255,AC_SRC_ALPHA};
    UpdateLayeredWindow(pet,nullptr,&anchor,&area,dc,&zero,0,&blend,ULW_ALPHA);
    SelectObject(dc, old);
    DeleteObject(bitmap);
  }
  DeleteDC(dc);
}

// Monitor work areas may have negative coordinates or change after undocking.
void PlacePet(bool snap) {
  const POINT center{anchor.x+sizePx/2,anchor.y+sizePx/2};
  MONITORINFO monitor{};
  monitor.cbSize = sizeof(monitor);
  if (!GetMonitorInfoW(MonitorFromPoint(center,MONITOR_DEFAULTTONEAREST), &monitor)) return;
  const RECT r=monitor.rcWork;
  const LONG edge=sizePx/6;
  const LONG right=std::max(r.left,r.right-sizePx);
  anchor.x=std::clamp(anchor.x,r.left,right);
  anchor.y=std::clamp(anchor.y,r.top+5,std::max(r.top+5,r.bottom-sizePx-5));
  if (snap && anchor.x-r.left<=edge) anchor.x=r.left;
  if (snap && right-anchor.x<=edge) anchor.x=right;
  PaintPet();
}

LRESULT CALLBACK PetProc(HWND window, UINT message, WPARAM w, LPARAM l) {
  POINT cursor{};
  switch (message) {
    case WM_DPICHANGED:
      if (pet && HIWORD(w)) {
        sizePx=MulDiv(128,HIWORD(w),96);
        if (GetCapture()!=window) PlacePet(false);
        else PaintPet();
      }
      return 0;
    case WM_DISPLAYCHANGE:
    case WM_SETTINGCHANGE:
      if (pet && IsWindowVisible(window)) PlacePet(false);
      return 0;
    case WM_LBUTTONDOWN:
      lastTouch=GetTickCount64();
      GetCursorPos(&down);
      origin = anchor;
      SetCapture(window);
      return 0;
    case WM_LBUTTONUP:
      if (GetCapture() == window) {
        ReleaseCapture();
        if (abs(origin.x-anchor.x)<4 && abs(origin.y-anchor.y)<4) ShowChat();
        else { PlacePet(true); SavePet(); }
      }
      return 0;
    case WM_MOUSEMOVE:
      if (GetCapture() == window) {
        GetCursorPos(&cursor);
        anchor = {origin.x + cursor.x-down.x, origin.y + cursor.y-down.y};
      } else if (!hover) {
        TRACKMOUSEEVENT event{sizeof(TRACKMOUSEEVENT),TME_LEAVE,window,0};
        TrackMouseEvent(&event);
        hover = true;
        if (sleeping) SetTimer(window,1,40,nullptr);
        sleeping=false;
        lastTouch=GetTickCount64();
        PaintPet();
      }
      return 0;
    case WM_MOUSELEAVE:
      hover = false;
      lastTouch=GetTickCount64();
      PaintPet();
      return 0;
    case WM_TIMER: {
      const bool rest = !busy && !hover && GetCapture()!=window && GetTickCount64()-lastTouch>180000;
      if (rest) {
        sleeping=true;
        KillTimer(window,1);
        PaintPet();
        return 0;
      }
      const auto bob = hover || GetCapture() == window ? 0 :
          static_cast<int>(4 * sin(static_cast<double>(GetTickCount64()%3800) * 0.00165347));
      SetWindowPos(window,nullptr,anchor.x,anchor.y+bob,0,0,SWP_NOACTIVATE|SWP_NOSIZE|SWP_NOZORDER);
      return 0;
    }
    case WM_CLOSE:
      TogglePet();
      return 0;
  }
  return DefWindowProcW(window,message,w,l);
}
}  // namespace

bool TrayReady() { return installed; }

void SetTrayLabels(std::wstring open, std::wstring toggle, std::wstring quit) {
  openLabel = open;
  toggleLabel = toggle;
  quitLabel = quit;
}

bool NotifyInTray(const std::wstring& text) {
  if (!installed || GetForegroundWindow() == tray.hWnd) return false;
  auto info = tray;
  info.uFlags = NIF_INFO;
  info.dwInfoFlags = NIIF_INFO | NIIF_RESPECT_QUIET_TIME;
  wcscpy_s(info.szInfoTitle,L"Pupu");
  wcsncpy_s(info.szInfo,text.c_str(),_TRUNCATE);
  return Shell_NotifyIconW(NIM_MODIFY,&info) != FALSE;
}

void ShowChat() {
  ShowWindow(tray.hWnd, SW_RESTORE);
  SetForegroundWindow(tray.hWnd);
}

void SetPetBusy(bool value) {
  busy=value;
  sleeping=false;
  lastTouch=GetTickCount64();
  if (pet && IsWindowVisible(pet)) {
    SetTimer(pet,1,40,nullptr);
    PaintPet();
  }
}

void TogglePet() {
  if (!pet) return;
  if (IsWindowVisible(pet)) {
    KillTimer(pet,1);
    ShowWindow(pet,SW_HIDE);
  } else {
    RECT work{};
    SystemParametersInfoW(SPI_GETWORKAREA,0,&work,0);
    if (!positioned) anchor = {work.right-sizePx-40,work.bottom-sizePx-40};
    positioned=true;
    lastTouch=GetTickCount64();
    hover=sleeping=false;
    PlacePet(false);
    ShowWindow(pet,SW_SHOWNOACTIVATE);
    SetTimer(pet,1,40,nullptr);
  }
  SavePet();
}

void StartShell(HWND owner) {
  tray.cbSize = sizeof(tray);
  tray.hWnd = owner;
  tray.uID = 1;
  tray.uFlags = NIF_ICON|NIF_TIP|NIF_MESSAGE;
  tray.uCallbackMessage = kTray;
  tray.hIcon = LoadIconW(GetModuleHandleW(nullptr),MAKEINTRESOURCEW(IDI_APP_ICON));
  wcscpy_s(tray.szTip,L"Pupu");
  installed = Shell_NotifyIconW(NIM_ADD,&tray) != FALSE;
  Gdiplus::GdiplusStartupInput input;
  if (Gdiplus::GdiplusStartup(&token,&input,nullptr) != Gdiplus::Ok) return;
  WNDCLASSW cls{};
  cls.hInstance = GetModuleHandleW(nullptr);
  cls.lpfnWndProc = PetProc;
  cls.hCursor = LoadCursor(nullptr,IDC_HAND);
  cls.lpszClassName = L"PupuPet";
  RegisterClassW(&cls);
  sizePx = MulDiv(128,static_cast<int>(GetDpiForWindow(owner)),96);
  pet = CreateWindowExW(WS_EX_TOPMOST|WS_EX_TOOLWINDOW|WS_EX_LAYERED|WS_EX_NOACTIVATE,
      cls.lpszClassName,L"Pupu",WS_POPUP,0,0,sizePx,sizePx,nullptr,nullptr,cls.hInstance,nullptr);
  PetPreferences prefs{};
  DWORD bytes = sizeof(prefs);
  if (RegGetValueW(HKEY_CURRENT_USER,kPrefs,L"Pet",RRF_RT_REG_BINARY,nullptr,&prefs,&bytes) == ERROR_SUCCESS &&
      bytes == sizeof(prefs) && prefs.visible <= 1) {
    anchor = prefs.point;
    positioned = true;
    if (!prefs.visible) return;
  }
  TogglePet();
}

bool ShellMessage(UINT message, WPARAM w, LPARAM l) {
  if (!tray.hWnd) return false;
  if (taskbarCreated != 0 && message == taskbarCreated) {
    installed = Shell_NotifyIconW(NIM_ADD,&tray) != FALSE;
    if (!installed) ShowChat();
  }
  if (message == WM_SIZE && w == SIZE_MINIMIZED && installed) ShowWindow(tray.hWnd,SW_HIDE);
  if (message != kTray) return false;
  if (l == WM_LBUTTONUP || l == NIN_BALLOONUSERCLICK) ShowChat();
  if (l == WM_RBUTTONUP) {
    if (openLabel.empty()) { ShowChat(); return true; }
    HMENU menu = CreatePopupMenu();
    if (!menu) return true;
    AppendMenuW(menu,MF_STRING,1,openLabel.c_str());
    AppendMenuW(menu,MF_STRING | (pet && IsWindowVisible(pet) ? MF_CHECKED : MF_UNCHECKED),2,toggleLabel.c_str());
    AppendMenuW(menu,MF_SEPARATOR,0,nullptr);
    AppendMenuW(menu,MF_STRING,3,quitLabel.c_str());
    POINT cursor{};
    GetCursorPos(&cursor);
    SetForegroundWindow(tray.hWnd);
    const int selection = TrackPopupMenu(menu,TPM_RETURNCMD | TPM_RIGHTBUTTON,
                                         cursor.x,cursor.y,0,tray.hWnd,nullptr);
    DestroyMenu(menu);
    PostMessageW(tray.hWnd,WM_NULL,0,0);
    if (selection == 1) ShowChat();
    if (selection == 2) TogglePet();
    if (selection == 3) PostMessageW(tray.hWnd,WM_CLOSE,0,0);
  }
  return true;
}

void StopShell() {
  if (installed) Shell_NotifyIconW(NIM_DELETE,&tray);
  if (pet) DestroyWindow(pet);
  if (token) Gdiplus::GdiplusShutdown(token);
  tray = {};
  token = 0;
  pet = nullptr;
  installed = false;
}
