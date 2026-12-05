// SPDX-License-Identifier: MIT
#include <windows.h>
#include <shlobj.h>
#include <propkey.h>
#include <wrl/client.h>
#include <cstdio>
#define CHECK(condition) if (!(condition)) { std::fprintf(stderr, "%s failed at line %d\n", #condition, __LINE__); return 1; }
#include <cwchar>

using Microsoft::WRL::ComPtr;

struct StackEntry { StackEntry* next; wchar_t text[1]; };
using Plugin = void (__cdecl *)(HWND, int, wchar_t*, StackEntry**, void*);

static StackEntry* push(const wchar_t* text, StackEntry* next) {
    const auto chars = wcslen(text) + 1;
    auto entry = static_cast<StackEntry*>(GlobalAlloc(GPTR, sizeof(StackEntry) + chars * sizeof(wchar_t)));
    if (!entry) return nullptr;
    entry->next = next;
    memcpy(entry->text, text, chars * sizeof(wchar_t));
    return entry;
}

int wmain(int argc, wchar_t** argv) {
    CHECK(argc == 3);
    CHECK(SUCCEEDED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED)));
    const auto plugin = LoadLibraryExW(argv[1], nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    CHECK(plugin);
    const auto setId = reinterpret_cast<Plugin>(GetProcAddress(plugin, "SetLnkAUMI"));
    CHECK(setId && GetProcAddress(plugin, "UninstShortcut") && GetProcAddress(plugin, "UninstAppUserModelId"));
    {
        wchar_t target[MAX_PATH];
        CHECK(GetModuleFileNameW(nullptr, target, MAX_PATH));
        ComPtr<IShellLinkW> link;
        CHECK(SUCCEEDED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&link))));
        CHECK(SUCCEEDED(link->SetPath(target)));
        ComPtr<IPersistFile> file;
        CHECK(SUCCEEDED(link.As(&file)));
        CHECK(SUCCEEDED(file->Save(argv[2], TRUE)));
    }
    constexpr wchar_t appId[] = L"com.glatttube.fixture.shortcut";
    auto stack = push(argv[2], push(appId, nullptr));
    CHECK(stack && stack->next);
    setId(nullptr, 8192, nullptr, &stack, nullptr);
    CHECK(stack == nullptr);
    {
        ComPtr<IPropertyStore> properties;
        ComPtr<IShellLinkW> link;
        CHECK(SUCCEEDED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&link))));
        ComPtr<IPersistFile> file;
        CHECK(SUCCEEDED(link.As(&file)));
        CHECK(SUCCEEDED(file->Load(argv[2], STGM_READ)));
        CHECK(SUCCEEDED(link.As(&properties)));
        PROPVARIANT value{};
        CHECK(SUCCEEDED(properties->GetValue(PKEY_AppUserModel_ID, &value)));
        CHECK(value.vt == VT_LPWSTR && wcscmp(value.pwszVal, appId) == 0);
        PropVariantClear(&value);
    }
    CHECK(DeleteFileW(argv[2]));
    FreeLibrary(plugin);
    CoUninitialize();
    return 0;
}
