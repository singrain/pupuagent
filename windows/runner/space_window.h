#pragma once
#include <string>

// False asks the caller to open the same unused ticket in the browser.
bool OpenSpaceWindow(const std::wstring& address);
void CloseSpaceWindows();
