#pragma once
#include <windows.h>
#include <string>

int LoginStart(const bool* requested);
bool TrayReady();
void SetTrayLabels(std::wstring open, std::wstring toggle, std::wstring quit);
bool NotifyInTray(const std::wstring& text);

void StartShell(HWND owner);
void StopShell();
bool ShellMessage(UINT message, WPARAM w, LPARAM l);
void SetPetBusy(bool busy);
void TogglePet();
void ShowChat();
