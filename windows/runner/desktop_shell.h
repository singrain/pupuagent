#pragma once
#include <windows.h>

void StartShell(HWND owner);
void StopShell();
bool ShellMessage(UINT message, WPARAM w, LPARAM l);
void TogglePet();
void ShowChat();
