#include <flutter/dart_project.h>
#include <flutter/flutter_view_controller.h>
#include <windows.h>

#include "flutter_window.h"
#include "utils.h"

int APIENTRY wWinMain(_In_ HINSTANCE instance, _In_opt_ HINSTANCE prev,
                      _In_ wchar_t *command_line, _In_ int show_command) {
  auto arguments = GetCommandLineArguments();
  const bool tray_start = arguments.size() == 1 && arguments.front() == "--tray";
  // The process owns the mutex until exit, including Flutter teardown.
  HANDLE instance_lock = CreateMutexW(nullptr, FALSE, L"Local\\Pupu.Desktop");
  if (!instance_lock) return EXIT_FAILURE;
  if (GetLastError() == ERROR_ALREADY_EXISTS) {
    HWND existing = FindWindowW(L"PUPU_RUNNER_WINDOW", nullptr);
    if (existing && !tray_start) {
      if (!IsWindowVisible(existing) || IsIconic(existing)) ShowWindow(existing, SW_RESTORE);
      SetForegroundWindow(existing);
    }
    CloseHandle(instance_lock);
    return EXIT_SUCCESS;
  }

  // Attach to console when present (e.g., 'flutter run') or create a
  // new console when running with a debugger.
  if (!::AttachConsole(ATTACH_PARENT_PROCESS) && ::IsDebuggerPresent()) {
    CreateAndAttachConsole();
  }

  // Initialize COM, so that it is available for use in the library and/or
  // plugins.
  ::CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

  flutter::DartProject project(L"data");

  if (!tray_start) project.set_dart_entrypoint_arguments(std::move(arguments));

  FlutterWindow window(project, tray_start);
  Win32Window::Point origin(10, 10);
  Win32Window::Size size(1000, 720);
  if (!window.Create(L"Pupu", origin, size)) {
    return EXIT_FAILURE;
  }
  window.SetQuitOnClose(true);

  ::MSG msg;
  while (::GetMessage(&msg, nullptr, 0, 0)) {
    ::TranslateMessage(&msg);
    ::DispatchMessage(&msg);
  }

  ::CoUninitialize();
  return EXIT_SUCCESS;
}
