//! Vice Terminal — Windows 11 File Explorer context menu.
//!
//! A packaged (sparse MSIX) `IExplorerCommand` handler: right-click a folder / folder background /
//! drive -> "Vice" ▸ Open Vice here | Claude | Codex | AGY | Shell. Each item starts
//! `<InstallRoot>\Vice.exe --open-tool=<tool> "<folder>\."`; Vice's single-instance lock hands
//! the request to an already running (tray) instance.
//!
//! Layout (InstallRoot = %LOCALAPPDATA%\Programs\Vice):
//!   Vice.exe                                (app\Vice.exe for source installs before 0.2)
//!   shell\<build>\ViceExplorerCommand.dll   <- this DLL (versioned folder: Explorer keeps it loaded)

#![allow(non_snake_case)]

use std::ffi::c_void;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicPtr, AtomicUsize, Ordering};

use windows::core::{implement, Interface, Ref, BOOL, GUID, HRESULT, PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    CLASS_E_CLASSNOTAVAILABLE, CLASS_E_NOAGGREGATION, E_FAIL, E_NOTIMPL, E_POINTER, HMODULE,
    S_FALSE, S_OK,
};
use windows::Win32::System::Com::{
    CoTaskMemFree, IBindCtx, IClassFactory, IClassFactory_Impl,
};
use windows::Win32::System::LibraryLoader::GetModuleFileNameW;
use windows::Win32::System::SystemServices::DLL_PROCESS_ATTACH;
use windows::Win32::UI::Shell::{
    IEnumExplorerCommand, IEnumExplorerCommand_Impl, IExplorerCommand, IExplorerCommand_Impl,
    IShellItemArray, SHStrDupW, ECF_DEFAULT, ECF_HASSUBCOMMANDS, ECS_ENABLED, SIGDN_FILESYSPATH,
};
use windows::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY};
use windows_core::IUnknown;

/// Must match the CLSID in the package manifest (scripts/win11-explorer-menu.ps1).
pub const CLSID_VICE_EXPLORER_COMMAND: GUID = GUID::from_u128(0x7b3e9a54_2c1d_4f8a_9e6b_5d0c3a1f8e27);

static MODULE: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());

#[no_mangle]
extern "system" fn DllMain(hinst: HMODULE, reason: u32, _reserved: *mut c_void) -> BOOL {
    if reason == DLL_PROCESS_ATTACH {
        MODULE.store(hinst.0, Ordering::SeqCst);
    }
    BOOL(1)
}

fn module_path() -> Option<PathBuf> {
    let h = HMODULE(MODULE.load(Ordering::SeqCst));
    let mut buf = vec![0u16; 2048];
    let n = unsafe { GetModuleFileNameW(Some(h), &mut buf) } as usize;
    if n == 0 || n >= buf.len() {
        return None;
    }
    Some(PathBuf::from(String::from_utf16_lossy(&buf[..n])))
}

/// <InstallRoot>\shell\<build>\ViceExplorerCommand.dll -> <InstallRoot>\Vice.exe (installer layout),
/// or <InstallRoot>\app\Vice.exe (source installs before 0.2)
fn vice_exe() -> Option<PathBuf> {
    let dll = module_path()?;
    let root = dll.parent()?.parent()?.parent()?;
    [root.join("Vice.exe"), root.join("app").join("Vice.exe")]
        .into_iter()
        .find(|exe| exe.exists())
}

fn wide(s: &str) -> Vec<u16> {
    std::ffi::OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

fn co_str(s: &str) -> windows::core::Result<PWSTR> {
    let w = wide(s);
    unsafe { SHStrDupW(PCWSTR(w.as_ptr())) }
}

#[derive(Clone, Copy)]
enum Item {
    Here,
    Claude,
    Codex,
    Agy,
    Shell,
}

const ITEMS: [Item; 5] = [Item::Here, Item::Claude, Item::Codex, Item::Agy, Item::Shell];

impl Item {
    fn title(self) -> &'static str {
        match self {
            Item::Here => "Open Vice here",
            Item::Claude => "Claude",
            Item::Codex => "Codex",
            Item::Agy => "AGY",
            Item::Shell => "Shell",
        }
    }
    fn tool(self) -> &'static str {
        match self {
            Item::Here => "here",
            Item::Claude => "claude",
            Item::Codex => "codex",
            Item::Agy => "agy",
            Item::Shell => "shell",
        }
    }
}

/// Tool badges rendered by Vice into %APPDATA%\Vice Terminal\explorer-icons\<tool>.ico;
/// falls back to the Vice.exe icon.
fn icon_for(item: Option<Item>) -> Option<String> {
    if let Some(item) = item {
        if !matches!(item, Item::Here) {
            if let Ok(appdata) = std::env::var("APPDATA") {
                let ico = Path::new(&appdata)
                    .join("Vice Terminal")
                    .join("explorer-icons")
                    .join(format!("{}.ico", item.tool()));
                if ico.exists() {
                    return Some(ico.to_string_lossy().into_owned());
                }
            }
        }
    }
    vice_exe().map(|exe| format!("{},0", exe.to_string_lossy()))
}

fn first_folder(items: Ref<'_, IShellItemArray>) -> Option<String> {
    let arr = items.as_ref()?;
    unsafe {
        let count = arr.GetCount().ok()?;
        if count == 0 {
            return None;
        }
        let item = arr.GetItemAt(0).ok()?;
        let p = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as *const c_void));
        s
    }
}

fn launch(item: Item, folder: &str) -> windows::core::Result<()> {
    let exe = vice_exe().ok_or_else(|| windows::core::Error::from(E_FAIL))?;
    // "<folder>\." keeps drive roots (C:\) intact through command-line quoting; Vice normalizes it.
    let folder_arg = format!("{}\\.", folder.trim_end_matches('\\'));
    unsafe {
        // Explorer owns the foreground; let Vice (new or already running) bring its window up.
        let _ = AllowSetForegroundWindow(ASFW_ANY);
    }
    let home = std::env::var("USERPROFILE").unwrap_or_else(|_| "C:\\".into());
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new(exe)
        .arg(format!("--open-tool={}", item.tool()))
        .arg(folder_arg)
        // never run Vice with the clicked (possibly untrusted) folder as its working directory
        .current_dir(home)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|_| windows::core::Error::from(E_FAIL))
}

// ------------------------------------------------------------------ root "Vice" command

#[implement(IExplorerCommand)]
struct RootCommand;

impl IExplorerCommand_Impl for RootCommand_Impl {
    fn GetTitle(&self, _items: Ref<'_, IShellItemArray>) -> windows::core::Result<PWSTR> {
        co_str("Vice")
    }
    fn GetIcon(&self, _items: Ref<'_, IShellItemArray>) -> windows::core::Result<PWSTR> {
        match icon_for(None) {
            Some(s) => co_str(&s),
            None => Err(E_NOTIMPL.into()),
        }
    }
    fn GetToolTip(&self, _items: Ref<'_, IShellItemArray>) -> windows::core::Result<PWSTR> {
        Err(E_NOTIMPL.into())
    }
    fn GetCanonicalName(&self) -> windows::core::Result<GUID> {
        Ok(CLSID_VICE_EXPLORER_COMMAND)
    }
    fn GetState(&self, _items: Ref<'_, IShellItemArray>, _slow: BOOL) -> windows::core::Result<u32> {
        if vice_exe().is_some() {
            Ok(ECS_ENABLED.0 as u32)
        } else {
            // ECS_HIDDEN
            Ok(2)
        }
    }
    fn Invoke(&self, _items: Ref<'_, IShellItemArray>, _pbc: Ref<'_, IBindCtx>) -> windows::core::Result<()> {
        Ok(())
    }
    fn GetFlags(&self) -> windows::core::Result<u32> {
        Ok(ECF_HASSUBCOMMANDS.0 as u32)
    }
    fn EnumSubCommands(&self) -> windows::core::Result<IEnumExplorerCommand> {
        Ok(SubCommandEnum { index: AtomicUsize::new(0) }.into())
    }
}

// ------------------------------------------------------------------ sub commands

#[implement(IExplorerCommand)]
struct SubCommand {
    item: Item,
}

impl IExplorerCommand_Impl for SubCommand_Impl {
    fn GetTitle(&self, _items: Ref<'_, IShellItemArray>) -> windows::core::Result<PWSTR> {
        co_str(self.item.title())
    }
    fn GetIcon(&self, _items: Ref<'_, IShellItemArray>) -> windows::core::Result<PWSTR> {
        match icon_for(Some(self.item)) {
            Some(s) => co_str(&s),
            None => Err(E_NOTIMPL.into()),
        }
    }
    fn GetToolTip(&self, _items: Ref<'_, IShellItemArray>) -> windows::core::Result<PWSTR> {
        Err(E_NOTIMPL.into())
    }
    fn GetCanonicalName(&self) -> windows::core::Result<GUID> {
        Ok(GUID::from_u128(
            CLSID_VICE_EXPLORER_COMMAND.to_u128() ^ (self.item as u128 + 1),
        ))
    }
    fn GetState(&self, _items: Ref<'_, IShellItemArray>, _slow: BOOL) -> windows::core::Result<u32> {
        Ok(ECS_ENABLED.0 as u32)
    }
    fn Invoke(&self, items: Ref<'_, IShellItemArray>, _pbc: Ref<'_, IBindCtx>) -> windows::core::Result<()> {
        let folder = first_folder(items).ok_or_else(|| windows::core::Error::from(E_FAIL))?;
        launch(self.item, &folder)
    }
    fn GetFlags(&self) -> windows::core::Result<u32> {
        Ok(ECF_DEFAULT.0 as u32)
    }
    fn EnumSubCommands(&self) -> windows::core::Result<IEnumExplorerCommand> {
        Err(E_NOTIMPL.into())
    }
}

#[implement(IEnumExplorerCommand)]
struct SubCommandEnum {
    index: AtomicUsize,
}

impl IEnumExplorerCommand_Impl for SubCommandEnum_Impl {
    fn Next(
        &self,
        celt: u32,
        puicommand: *mut Option<IExplorerCommand>,
        pceltfetched: *mut u32,
    ) -> HRESULT {
        if puicommand.is_null() {
            return E_POINTER;
        }
        let mut fetched = 0u32;
        while fetched < celt {
            let i = self.index.load(Ordering::SeqCst);
            if i >= ITEMS.len() {
                break;
            }
            self.index.store(i + 1, Ordering::SeqCst);
            let cmd: IExplorerCommand = SubCommand { item: ITEMS[i] }.into();
            unsafe { puicommand.add(fetched as usize).write(Some(cmd)) };
            fetched += 1;
        }
        if !pceltfetched.is_null() {
            unsafe { *pceltfetched = fetched };
        }
        if fetched == celt {
            S_OK
        } else {
            S_FALSE
        }
    }
    fn Skip(&self, celt: u32) -> windows::core::Result<()> {
        let i = self.index.load(Ordering::SeqCst);
        self.index.store((i + celt as usize).min(ITEMS.len()), Ordering::SeqCst);
        Ok(())
    }
    fn Reset(&self) -> windows::core::Result<()> {
        self.index.store(0, Ordering::SeqCst);
        Ok(())
    }
    fn Clone(&self) -> windows::core::Result<IEnumExplorerCommand> {
        Ok(SubCommandEnum {
            index: AtomicUsize::new(self.index.load(Ordering::SeqCst)),
        }
        .into())
    }
}

// ------------------------------------------------------------------ COM plumbing

#[implement(IClassFactory)]
struct ClassFactory;

impl IClassFactory_Impl for ClassFactory_Impl {
    fn CreateInstance(
        &self,
        outer: Ref<'_, IUnknown>,
        riid: *const GUID,
        ppv: *mut *mut c_void,
    ) -> windows::core::Result<()> {
        if ppv.is_null() || riid.is_null() {
            return Err(E_POINTER.into());
        }
        unsafe { *ppv = std::ptr::null_mut() };
        if outer.is_some() {
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        let cmd: IExplorerCommand = RootCommand.into();
        unsafe { cmd.query(riid, ppv).ok() }
    }
    fn LockServer(&self, _lock: BOOL) -> windows::core::Result<()> {
        Ok(())
    }
}

#[no_mangle]
extern "system" fn DllGetClassObject(
    rclsid: *const GUID,
    riid: *const GUID,
    ppv: *mut *mut c_void,
) -> HRESULT {
    if rclsid.is_null() || riid.is_null() || ppv.is_null() {
        return E_POINTER;
    }
    unsafe {
        *ppv = std::ptr::null_mut();
        if *rclsid != CLSID_VICE_EXPLORER_COMMAND {
            return CLASS_E_CLASSNOTAVAILABLE;
        }
        let factory: IClassFactory = ClassFactory.into();
        factory.query(riid, ppv)
    }
}

/// Explorer keeps shell extensions loaded; never ask to be unloaded mid-session.
#[no_mangle]
extern "system" fn DllCanUnloadNow() -> HRESULT {
    S_FALSE
}
