use std::{
    ffi::OsString,
    os::windows::ffi::{OsStrExt, OsStringExt},
    path::{Path, PathBuf},
    ptr::null,
    sync::mpsc::{self, Receiver, Sender},
    thread,
};
use tauri::Manager;
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment7;
use windows::{
    core::{w, AgileReference, Interface, Ref, Result, HRESULT, PCWSTR, PWSTR},
    Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE, PROPERTYKEY, S_OK, WAIT_TIMEOUT},
        Media::Audio::{
            eRender, AudioSessionStateExpired, EDataFlow, ERole, IAudioSessionControl,
            IAudioSessionControl2, IAudioSessionManager2, IAudioSessionNotification,
            IAudioSessionNotification_Impl, IMMDeviceEnumerator, IMMNotificationClient,
            IMMNotificationClient_Impl, MMDeviceEnumerator, DEVICE_STATE, DEVICE_STATE_ACTIVE,
        },
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
                COINIT_MULTITHREADED,
            },
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
                TH32CS_SNAPPROCESS,
            },
            Threading::{
                GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, WaitForSingleObject,
                PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
            },
        },
    },
};

pub fn install(window: &tauri::WebviewWindow) {
    let Ok(executable) = std::env::current_exe() else {
        return;
    };
    let app = window.app_handle().clone();
    let _ = window.with_webview(move |webview| {
        let browser_pid = (|| unsafe {
            let environment = webview
                .environment()
                .cast::<ICoreWebView2Environment7>()
                .ok()?;
            let mut folder = PWSTR::null();
            environment.UserDataFolder(&mut folder).ok()?;
            let actual = PathBuf::from(take_windows_string(folder));
            if actual.canonicalize().ok()?
                != app.path().app_local_data_dir().ok()?.canonicalize().ok()?
            {
                return None;
            }
            let mut browser_pid = 0;
            webview
                .controller()
                .CoreWebView2()
                .ok()?
                .BrowserProcessId(&mut browser_pid)
                .ok()?;
            (browser_pid != 0).then_some(browser_pid)
        })();
        let (sender, receiver) = mpsc::channel();
        let notifications = sender.clone();
        if thread::Builder::new()
            .name("vesper-audio-session".into())
            .spawn(move || unsafe {
                if CoInitializeEx(None, COINIT_MULTITHREADED).is_ok() {
                    let _ = watch(
                        receiver,
                        notifications,
                        browser_pid,
                        &icon_path(&executable),
                    );
                    CoUninitialize();
                }
            })
            .is_ok()
        {
            app.manage(Watcher(sender));
        }
    });
}

fn icon_path(executable: &Path) -> Vec<u16> {
    executable.as_os_str().encode_wide().chain([0]).collect()
}

unsafe fn take_windows_string(value: PWSTR) -> OsString {
    let result = if value.is_null() {
        OsString::new()
    } else {
        OsString::from_wide(value.as_wide())
    };
    CoTaskMemFree(Some(value.0.cast()));
    result
}

struct Handle(HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        let _ = unsafe { CloseHandle(self.0) };
    }
}

struct Process {
    handle: Handle,
    pid: u32,
    created: u64,
    image: PathBuf,
}

impl Process {
    unsafe fn open(pid: u32) -> Result<Self> {
        let handle = Handle(OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            false,
            pid,
        )?);
        let (mut created, mut exit, mut kernel, mut user) = Default::default();
        GetProcessTimes(handle.0, &mut created, &mut exit, &mut kernel, &mut user)?;
        let FILETIME {
            dwLowDateTime,
            dwHighDateTime,
        } = created;
        let mut path = vec![0; 32768];
        let mut len = path.len() as u32;
        QueryFullProcessImageNameW(
            handle.0,
            PROCESS_NAME_WIN32,
            PWSTR(path.as_mut_ptr()),
            &mut len,
        )?;
        Ok(Self {
            handle,
            pid,
            created: (u64::from(dwHighDateTime) << 32) | u64::from(dwLowDateTime),
            image: OsString::from_wide(&path[..len as usize]).into(),
        })
    }

    fn is_alive(&self) -> bool {
        unsafe { WaitForSingleObject(self.handle.0, 0) == WAIT_TIMEOUT }
    }
}

unsafe fn parent_pid(pid: u32) -> Option<u32> {
    let snapshot = Handle(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?);
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    Process32FirstW(snapshot.0, &mut entry).ok()?;
    loop {
        if entry.th32ProcessID == pid {
            return Some(entry.th32ParentProcessID);
        }
        Process32NextW(snapshot.0, &mut entry).ok()?;
    }
}

fn is_child(
    parent: u32,
    observed_parent: Option<u32>,
    parent_started: u64,
    child_started: u64,
) -> bool {
    observed_parent == Some(parent) && child_started >= parent_started
}

fn single_process(status: HRESULT, pid: u32) -> bool {
    status == S_OK && pid != 0
}

unsafe fn brand(
    session: &IAudioSessionControl,
    browser: Option<&Process>,
    icon: PCWSTR,
) -> Result<()> {
    let control = session.cast::<IAudioSessionControl2>()?;
    let mut pid = 0;
    let status = (control.vtable().GetProcessId)(control.as_raw(), &mut pid);
    if !single_process(status, pid) || session.GetState()? == AudioSessionStateExpired {
        return Ok(());
    }
    let _owner = if pid == std::process::id() {
        None
    } else {
        let Some(browser) = browser.filter(|process| process.is_alive()) else {
            return Ok(());
        };
        let process = Process::open(pid)?;
        if process.image != browser.image
            || (pid != browser.pid
                && !is_child(
                    browser.pid,
                    parent_pid(pid),
                    browser.created,
                    process.created,
                ))
            || !browser.is_alive()
            || !process.is_alive()
        {
            return Ok(());
        }
        Some(process)
    };
    let name = session.SetDisplayName(w!("Vesper"), null());
    name.and(session.SetIconPath(icon, null()))
}

enum Event {
    Session(AgileReference<IAudioSessionControl>),
    DevicesChanged,
    Stop,
}

struct Watcher(Sender<Event>);

impl Drop for Watcher {
    fn drop(&mut self) {
        let _ = self.0.send(Event::Stop);
    }
}

#[windows::core::implement(IAudioSessionNotification, IMMNotificationClient)]
struct Notifications(Sender<Event>);

impl IAudioSessionNotification_Impl for Notifications_Impl {
    fn OnSessionCreated(&self, session: Ref<IAudioSessionControl>) -> Result<()> {
        if let Some(session) = session.as_ref() {
            let _ = self.0.send(Event::Session(AgileReference::new(session)?));
        }
        Ok(())
    }
}

impl IMMNotificationClient_Impl for Notifications_Impl {
    fn OnDeviceStateChanged(&self, _: &PCWSTR, _: DEVICE_STATE) -> Result<()> {
        let _ = self.0.send(Event::DevicesChanged);
        Ok(())
    }

    fn OnDeviceAdded(&self, id: &PCWSTR) -> Result<()> {
        self.OnDeviceStateChanged(id, DEVICE_STATE_ACTIVE)
    }

    fn OnDeviceRemoved(&self, id: &PCWSTR) -> Result<()> {
        self.OnDeviceStateChanged(id, DEVICE_STATE_ACTIVE)
    }

    fn OnDefaultDeviceChanged(&self, _: EDataFlow, _: ERole, _: &PCWSTR) -> Result<()> {
        Ok(())
    }

    fn OnPropertyValueChanged(&self, _: &PCWSTR, _: &PROPERTYKEY) -> Result<()> {
        Ok(())
    }
}

unsafe fn watch(
    receiver: Receiver<Event>,
    sender: Sender<Event>,
    browser_pid: Option<u32>,
    icon: &[u16],
) -> Result<()> {
    let browser = browser_pid.and_then(|pid| {
        let host = Process::open(std::process::id()).ok()?;
        let browser = Process::open(pid).ok()?;
        (is_child(host.pid, parent_pid(pid), host.created, browser.created) && browser.is_alive())
            .then_some(browser)
    });
    let icon = PCWSTR(icon.as_ptr());
    let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
    let session_notifications: IAudioSessionNotification = Notifications(sender).into();
    let device_notifications: IMMNotificationClient = session_notifications.cast()?;
    devices.RegisterEndpointNotificationCallback(&device_notifications)?;
    let mut managers = Vec::<IAudioSessionManager2>::new();
    loop {
        if let Ok(endpoints) = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) {
            for manager in managers.drain(..) {
                let _ = manager.UnregisterSessionNotification(&session_notifications);
            }
            for index in 0..endpoints.GetCount().unwrap_or(0) {
                let Ok(manager) = endpoints
                    .Item(index)
                    .and_then(|device| device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None))
                else {
                    continue;
                };
                if manager
                    .RegisterSessionNotification(&session_notifications)
                    .is_err()
                {
                    continue;
                }
                managers.push(manager.clone());
                if let Ok(sessions) = manager.GetSessionEnumerator() {
                    for index in 0..sessions.GetCount().unwrap_or(0) {
                        if let Ok(session) = sessions.GetSession(index) {
                            let _ = brand(&session, browser.as_ref(), icon);
                        }
                    }
                }
            }
        }
        loop {
            match receiver.recv() {
                Ok(Event::Session(session)) => {
                    if let Ok(session) = session.resolve() {
                        let _ = brand(&session, browser.as_ref(), icon);
                    }
                }
                Ok(Event::DevicesChanged) => break,
                Ok(Event::Stop) | Err(_) => {
                    for manager in managers {
                        let _ = manager.UnregisterSessionNotification(&session_notifications);
                    }
                    let _ = devices.UnregisterEndpointNotificationCallback(&device_notifications);
                    return Ok(());
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_exact_success_with_a_nonzero_pid_identifies_a_single_process() {
        assert!(single_process(S_OK, 123));
        assert!(!single_process(S_OK, 0));
        assert!(!single_process(HRESULT(0x0889_000d), 123));
        assert!(!single_process(HRESULT(1), 123));
    }

    #[test]
    fn child_requires_matching_parent_and_creation_order() {
        assert!(is_child(123, Some(123), 40, 41));
        assert!(!is_child(123, Some(456), 40, 41));
        assert!(!is_child(123, Some(123), 40, 39));
        assert!(!is_child(123, None, 40, 41));
    }

    #[test]
    fn icon_path_preserves_unicode_and_spaces() {
        let executable = "C:\\Music Player\\Vesper \u{591c}.exe";
        let wide = icon_path(Path::new(executable));
        assert_eq!(wide.last(), Some(&0));
        assert_eq!(
            String::from_utf16(&wide[..wide.len() - 1]).unwrap(),
            executable
        );
    }
}
