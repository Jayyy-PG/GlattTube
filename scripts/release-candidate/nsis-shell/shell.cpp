// SPDX-License-Identifier: MIT
// Unicode NSIS plug-in for the shell integration used by the installer templates.
#include <windows.h>
#include <shlobj.h>
#include <propkey.h>
#include <wrl/client.h>
#include <cwchar>
#include <cstddef>

using Microsoft::WRL::ComPtr;

namespace {
struct StackEntry {
    StackEntry* next;
    wchar_t text[1];
};

class Argument {
public:
    explicit Argument(StackEntry** stack) : entry(stack ? *stack : nullptr) {
        if (entry) *stack = entry->next;
    }
    ~Argument() { if (entry) GlobalFree(entry); }
    Argument(const Argument&) = delete;
    Argument& operator=(const Argument&) = delete;

    const wchar_t* get(int capacity) const {
        if (!entry || capacity <= 0) return nullptr;
        const size_t bytes = GlobalSize(entry);
        if (bytes <= offsetof(StackEntry, text)) return nullptr;
        const size_t available = (bytes - offsetof(StackEntry, text)) / sizeof(wchar_t);
        const size_t count = static_cast<size_t>(capacity);
        return wmemchr(entry->text, L'\0', available < count ? available : count)
            && entry->text[0] ? entry->text : nullptr;
    }
private:
    StackEntry* entry;
};

class ComApartment {
public:
    ComApartment() : result(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED)) {}
    ~ComApartment() { if (SUCCEEDED(result)) CoUninitialize(); }
    bool ready() const { return SUCCEEDED(result) || result == RPC_E_CHANGED_MODE; }
private:
    HRESULT result;
};

void setShortcutId(const wchar_t* path, const wchar_t* appId) {
    ComPtr<IShellLinkW> link;
    if (FAILED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&link)))) return;
    ComPtr<IPersistFile> file;
    if (FAILED(link.As(&file)) || FAILED(file->Load(path, STGM_READWRITE))) return;
    ComPtr<IPropertyStore> properties;
    if (FAILED(link.As(&properties))) return;
    PROPVARIANT value{};
    value.vt = VT_LPWSTR;
    value.pwszVal = const_cast<wchar_t*>(appId); // borrowed until SetValue returns
    if (SUCCEEDED(properties->SetValue(PKEY_AppUserModel_ID, value)) && SUCCEEDED(properties->Commit())) {
        file->Save(path, TRUE);
    }
}

void removeDestinations(const wchar_t* appId) {
    ComPtr<IApplicationDestinations> recent;
    if (SUCCEEDED(CoCreateInstance(CLSID_ApplicationDestinations, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&recent)))
        && SUCCEEDED(recent->SetAppID(appId))) {
        recent->RemoveAllDestinations();
    }
    ComPtr<ICustomDestinationList> list;
    if (SUCCEEDED(CoCreateInstance(CLSID_DestinationList, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&list)))) {
        list->DeleteList(appId);
    }
}

void removePinnedShortcut(const wchar_t* path) {
    ComPtr<IShellItem> item;
    if (FAILED(SHCreateItemFromParsingName(path, nullptr, IID_PPV_ARGS(&item)))) return;
    ComPtr<IStartMenuPinnedList> pins;
    if (SUCCEEDED(CoCreateInstance(CLSID_StartMenuPin, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&pins)))) {
        pins->RemoveFromList(item.Get());
    }
}
}

extern "C" void __cdecl SetLnkAUMI(HWND, int capacity, wchar_t*, StackEntry** stack, void*) {
    const Argument file(stack);
    const Argument id(stack);
    const auto path = file.get(capacity), appId = id.get(capacity);
    if (!path || !appId) return;
    const ComApartment com;
    if (com.ready()) setShortcutId(path, appId);
}

extern "C" void __cdecl UninstAppUserModelId(HWND, int capacity, wchar_t*, StackEntry** stack, void*) {
    const Argument id(stack);
    const auto appId = id.get(capacity);
    if (!appId) return;
    const ComApartment com;
    if (com.ready()) removeDestinations(appId);
}

extern "C" void __cdecl UninstShortcut(HWND, int capacity, wchar_t*, StackEntry** stack, void*) {
    const Argument file(stack);
    const auto path = file.get(capacity);
    if (!path) return;
    const ComApartment com;
    if (com.ready()) removePinnedShortcut(path);
}
