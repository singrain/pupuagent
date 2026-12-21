#pragma once
#include <windows.h>
#include <flutter/method_channel.h>
#include <flutter/standard_method_codec.h>
#include <memory>
#include <string>

void WindowControls(HWND window, DWORD pid, std::wstring title, bool buttons,
                    std::string token, std::string label,
                    std::unique_ptr<flutter::MethodResult<flutter::EncodableValue>> result);
