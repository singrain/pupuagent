#pragma once

#include <flutter/binary_messenger.h>
#include <windows.h>
#include <shellapi.h>

void DropAttachments(HDROP drop);

void DisposeDesktopHost();
void RegisterDesktopHost(flutter::BinaryMessenger* messenger);
