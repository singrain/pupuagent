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
bool hover = false;
POINT origin{}, anchor{}, down{};
int sizePx = 128;

void PaintPet() {
  wchar_t path[32768];
  if (!GetModuleFileNameW(nullptr, path, _countof(path))) return;
  const auto image = std::filesystem::path(path).parent_path() /
      L"data/flutter_assets/assets/design/pupu-states" /
      (hover ? L"happy.png" : L"idle.png");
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

LRESULT CALLBACK PetProc(HWND window, UINT message, WPARAM w, LPARAM l) {
  POINT cursor{};
  switch (message) {
    case WM_LBUTTONDOWN:
      GetCursorPos(&down);
      origin = anchor;
      SetCapture(window);
      return 0;
    case WM_LBUTTONUP:
      if (GetCapture() == window) {
        ReleaseCapture();
        if (abs(origin.x-anchor.x)<4 && abs(origin.y-anchor.y)<4) ShowChat();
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
        PaintPet();
      }
      return 0;
    case WM_MOUSELEAVE:
      hover = false;
      PaintPet();
      return 0;
    case WM_TIMER: {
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

void ShowChat() {
  ShowWindow(tray.hWnd, SW_RESTORE);
  SetForegroundWindow(tray.hWnd);
}

void TogglePet() {
  if (!pet) return;
  if (IsWindowVisible(pet)) {
    KillTimer(pet,1);
    ShowWindow(pet,SW_HIDE);
  } else {
    RECT work{};
    SystemParametersInfoW(SPI_GETWORKAREA,0,&work,0);
    anchor = {work.right-sizePx-40,work.bottom-sizePx-40};
    PaintPet();
    ShowWindow(pet,SW_SHOWNOACTIVATE);
    SetTimer(pet,1,40,nullptr);
  }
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
  if (l == WM_LBUTTONUP) ShowChat();
  if (l == WM_RBUTTONUP) TogglePet();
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
