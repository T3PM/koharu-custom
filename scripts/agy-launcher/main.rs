#![windows_subsystem = "windows"]

use std::env;
use std::ffi::c_void;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::mem::size_of;
use std::net::{SocketAddr, TcpStream};
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::ptr::null_mut;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const DEFAULT_PORT: u16 = 17420;
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;

#[repr(C)]
#[derive(Copy, Clone, Default)]
struct IoCounters {
    read_operation_count: u64,
    write_operation_count: u64,
    other_operation_count: u64,
    read_transfer_count: u64,
    write_transfer_count: u64,
    other_transfer_count: u64,
}

#[repr(C)]
#[derive(Copy, Clone, Default)]
struct JobObjectBasicLimitInformation {
    per_process_user_time_limit: i64,
    per_job_user_time_limit: i64,
    limit_flags: u32,
    minimum_working_set_size: usize,
    maximum_working_set_size: usize,
    active_process_limit: u32,
    affinity: usize,
    priority_class: u32,
    scheduling_class: u32,
}

#[repr(C)]
#[derive(Copy, Clone, Default)]
struct JobObjectExtendedLimitInformation {
    basic_limit_information: JobObjectBasicLimitInformation,
    io_info: IoCounters,
    process_memory_limit: usize,
    job_memory_limit: usize,
    peak_process_memory_used: usize,
    peak_job_memory_used: usize,
}

#[link(name = "user32")]
extern "system" {
    fn MessageBoxW(hwnd: isize, text: *const u16, caption: *const u16, utype: u32) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn CreateJobObjectW(security_attributes: *mut c_void, name: *const u16) -> *mut c_void;
    fn SetInformationJobObject(
        job: *mut c_void,
        info_class: u32,
        info: *const c_void,
        info_length: u32,
    ) -> i32;
    fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
    fn CloseHandle(object: *mut c_void) -> i32;
}

struct KillOnCloseJob {
    handle: *mut c_void,
}

impl KillOnCloseJob {
    fn new() -> Option<Self> {
        let handle = unsafe { CreateJobObjectW(null_mut(), std::ptr::null()) };
        if handle.is_null() {
            return None;
        }
        let mut info = JobObjectExtendedLimitInformation::default();
        info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = unsafe {
            SetInformationJobObject(
                handle,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                (&info as *const JobObjectExtendedLimitInformation).cast(),
                size_of::<JobObjectExtendedLimitInformation>() as u32,
            )
        };
        if ok == 0 {
            unsafe {
                CloseHandle(handle);
            }
            return None;
        }
        Some(Self { handle })
    }

    fn assign(&self, child: &Child) -> bool {
        let proc_handle = child.as_raw_handle();
        unsafe { AssignProcessToJobObject(self.handle, proc_handle) != 0 }
    }
}

impl Drop for KillOnCloseJob {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe {
                CloseHandle(self.handle);
            }
        }
    }
}

fn show_error_dialog(title: &str, message: &str) {
    let mut t: Vec<u16> = title.encode_utf16().collect();
    t.push(0);
    let mut m: Vec<u16> = message.encode_utf16().collect();
    m.push(0);
    unsafe {
        MessageBoxW(0, m.as_ptr(), t.as_ptr(), 0x10);
    }
}

fn resolve_bridge_port() -> u16 {
    env::var("KOHARU_AGY_BRIDGE_PORT")
        .ok()
        .and_then(|v| v.trim().parse::<u16>().ok())
        .filter(|&p| p > 0)
        .unwrap_or(DEFAULT_PORT)
}

fn resolve_config_dir_override(exe_dir: &Path) -> Option<String> {
    if env::var_os("KOHARU_CONFIG_DIR").is_some() {
        return None;
    }
    let marker = exe_dir.join("koharu-config-dir.txt");
    let raw = fs::read_to_string(marker).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let candidate = Path::new(trimmed);
    if candidate.is_absolute() {
        return Some(trimmed.to_string());
    }
    let profile = env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(PathBuf::from))?;
    Some(profile.join(trimmed).to_string_lossy().into_owned())
}

fn read_http_response(stream: &mut TcpStream, max_bytes: usize) -> String {
    let mut out = Vec::with_capacity(512);
    let mut chunk = [0u8; 512];
    while out.len() < max_bytes {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                let take = (max_bytes - out.len()).min(n);
                out.extend_from_slice(&chunk[..take]);
                if out.ends_with(b"\r\n\r\n") && out.len() > 256 {
                    // Continue reading body if server flushed headers first.
                }
            }
            Err(_) => break,
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn fetch_bridge_health(port: u16) -> Option<String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(150)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(400)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(200)));
    let req = format!(
        "GET /health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return None;
    }
    let text = read_http_response(&mut stream, 4096);
    if text.contains("200") && text.contains("\"ok\":true") {
        Some(text)
    } else {
        None
    }
}

fn is_bridge_healthy(port: u16) -> bool {
    fetch_bridge_health(port).is_some()
}

fn parse_health_pid(health_response: &str) -> Option<u32> {
    let idx = health_response.find("\"pid\"")?;
    let after_key = &health_response[idx + 5..];
    let colon_idx = after_key.find(':')?;
    let after_colon = after_key[colon_idx + 1..].trim_start();
    let digits: String = after_colon
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if digits.is_empty() {
        None
    } else {
        digits.parse::<u32>().ok().filter(|&pid| pid > 0)
    }
}

fn has_running_koharu_app() -> bool {
    let output = Command::new("tasklist")
        .args(["/FI", "IMAGENAME eq koharu-app.exe", "/NH", "/FO", "CSV"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let Ok(out) = output else {
        return false;
    };
    let text = String::from_utf8_lossy(&out.stdout).to_ascii_lowercase();
    text.contains("koharu-app.exe")
}

fn taskkill_process_tree(pid: u32) {
    let pid_str = pid.to_string();
    let _ = Command::new("taskkill")
        .args(["/F", "/T", "/PID", &pid_str])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .status();
}

fn request_bridge_shutdown(port: u16, token: &str) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(300)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(800)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(300)));
    let req = format!(
        "POST /api/shutdown HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nx-koharu-shutdown-token: {token}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let text = read_http_response(&mut stream, 2048);
    text.contains("200")
}

fn find_server_mjs(exe_dir: &Path) -> Option<PathBuf> {
    let bundled = exe_dir.join("agy-bridge").join("server.mjs");
    if bundled.is_file() {
        return Some(bundled);
    }
    let repo_scripts = exe_dir
        .join("..")
        .join("..")
        .join("scripts")
        .join("agy-bridge")
        .join("server.mjs");
    if repo_scripts.is_file() {
        return Some(repo_scripts);
    }
    None
}

fn find_node_exe(exe_dir: &Path) -> Option<PathBuf> {
    if let Some(explicit) = env::var_os("KOHARU_NODE_EXE") {
        let p = PathBuf::from(explicit);
        if p.is_file() {
            return Some(p);
        }
    }

    let local_node = exe_dir.join("node.exe");
    if local_node.is_file() {
        return Some(local_node);
    }

    if let Some(path_var) = env::var_os("PATH") {
        for dir in env::split_paths(&path_var) {
            let candidate = dir.join("node.exe");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    let mut fallbacks = vec![
        PathBuf::from(r"C:\Program Files\nodejs\node.exe"),
        PathBuf::from(r"C:\Program Files (x86)\nodejs\node.exe"),
    ];
    if let Some(local_app_data) = env::var_os("LOCALAPPDATA") {
        fallbacks.push(
            PathBuf::from(local_app_data)
                .join("Programs")
                .join("nodejs")
                .join("node.exe"),
        );
    }
    fallbacks.into_iter().find(|p| p.is_file())
}

fn resolve_log_path() -> PathBuf {
    let base = env::var_os("USERPROFILE")
        .map(|p| PathBuf::from(p).join(".koharu"))
        .or_else(|| env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("Koharu")))
        .unwrap_or_else(env::temp_dir);
    let _ = fs::create_dir_all(&base);
    base.join("agy-bridge.log")
}

fn append_launcher_log(log_path: &Path, message: &str) {
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(log_path) {
        let _ = writeln!(file, "[koharu-launcher] {message}");
    }
}

fn generate_shutdown_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0x9e37_79b9_7f4a_7c15);
    let pid = std::process::id() as u64;
    let mut x = nanos ^ pid.rotate_left(19) ^ (&nanos as *const u64 as u64);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^= x >> 31;
    let mut y = x ^ 0xa076_1d64_78bd_642f;
    y = (y ^ (y >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    y ^= y >> 29;
    format!("{x:016x}{y:016x}")
}

struct OwnedBridge {
    child: Child,
    token: String,
    _job: Option<KillOnCloseJob>,
}

fn start_bridge_hidden(exe_dir: &Path, port: u16, keep_bridge: bool) -> Option<OwnedBridge> {
    let log_path = resolve_log_path();
    let Some(server_mjs) = find_server_mjs(exe_dir) else {
        append_launcher_log(&log_path, "agy-bridge/server.mjs not found; skipping bridge start");
        return None;
    };
    let Some(node_exe) = find_node_exe(exe_dir) else {
        append_launcher_log(&log_path, "node.exe not found; skipping bridge start");
        return None;
    };
    let token = generate_shutdown_token();

    let mut cmd = Command::new(&node_exe);
    cmd.arg(&server_mjs)
        .env("KOHARU_AGY_BRIDGE_PORT", port.to_string())
        .env("KOHARU_BRIDGE_SHUTDOWN_TOKEN", &token)
        .stdin(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW);

    if !keep_bridge {
        cmd.env("KOHARU_HOST_APP_PID", std::process::id().to_string());
    }

    if let Some(bridge_dir) = server_mjs.parent() {
        cmd.current_dir(bridge_dir);
    }

    if let Ok(log_out) = OpenOptions::new().create(true).write(true).truncate(true).open(&log_path) {
        if let Ok(log_err) = log_out.try_clone() {
            cmd.stdout(Stdio::from(log_out));
            cmd.stderr(Stdio::from(log_err));
        } else {
            cmd.stdout(Stdio::null()).stderr(Stdio::null());
        }
    } else {
        cmd.stdout(Stdio::null()).stderr(Stdio::null());
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            append_launcher_log(&log_path, &format!("failed to spawn node bridge: {err}"));
            return None;
        }
    };

    let job = if !keep_bridge {
        let j = KillOnCloseJob::new();
        if let Some(ref job_obj) = j {
            let _ = job_obj.assign(&child);
        }
        j
    } else {
        None
    };

    let deadline = Instant::now() + Duration::from_millis(8000);
    while Instant::now() < deadline {
        if is_bridge_healthy(port) {
            return Some(OwnedBridge {
                child,
                token,
                _job: job,
            });
        }
        if matches!(child.try_wait(), Ok(Some(_))) {
            append_launcher_log(&log_path, "node bridge process exited before passing /health");
            return None;
        }
        thread::sleep(Duration::from_millis(50));
    }
    append_launcher_log(
        &log_path,
        &format!("bridge did not respond healthy on port {port} within 8000ms"),
    );
    Some(OwnedBridge {
        child,
        token,
        _job: job,
    })
}

fn main() {
    let exe_path = match env::current_exe() {
        Ok(p) => p,
        Err(err) => {
            show_error_dialog("Koharu Launcher Error", &format!("Failed to locate launcher executable: {err}"));
            std::process::exit(1);
        }
    };

    let exe_dir = match exe_path.parent() {
        Some(dir) => dir.to_path_buf(),
        None => {
            show_error_dialog("Koharu Launcher Error", "Launcher directory is unavailable.");
            std::process::exit(1);
        }
    };

    let app_exe = exe_dir.join("koharu-app.exe");
    if !app_exe.is_file() {
        show_error_dialog(
            "Koharu Launcher Error",
            &format!("Missing application binary: {}", app_exe.display()),
        );
        std::process::exit(1);
    }

    let config_dir_override = resolve_config_dir_override(&exe_dir);
    let port = resolve_bridge_port();
    let keep_bridge = env::var("KOHARU_AGY_KEEP_BRIDGE")
        .map(|v| v.trim() == "1")
        .unwrap_or(false);

    let owned_bridge = if let Some(health_body) = fetch_bridge_health(port) {
        let app_using_shared_port = port == DEFAULT_PORT && has_running_koharu_app();
        if !keep_bridge && !app_using_shared_port {
            if let Some(stale_pid) = parse_health_pid(&health_body) {
                let log_path = resolve_log_path();
                append_launcher_log(
                    &log_path,
                    &format!("terminating stale un-owned bridge pid {stale_pid} on port {port}"),
                );
                taskkill_process_tree(stale_pid);
                let evict_deadline = Instant::now() + Duration::from_millis(1200);
                while Instant::now() < evict_deadline {
                    if !is_bridge_healthy(port) {
                        break;
                    }
                    thread::sleep(Duration::from_millis(50));
                }
            }
            if is_bridge_healthy(port) {
                None
            } else {
                start_bridge_hidden(&exe_dir, port, keep_bridge)
            }
        } else {
            None
        }
    } else {
        start_bridge_hidden(&exe_dir, port, keep_bridge)
    };

    let forwarded_args: Vec<_> = env::args_os().skip(1).collect();
    let mut app_cmd = Command::new(&app_exe);
    app_cmd.args(&forwarded_args);
    if let Some(ref cfg_dir) = config_dir_override {
        app_cmd.env("KOHARU_CONFIG_DIR", cfg_dir);
    }

    let mut app_child = match app_cmd.spawn() {
        Ok(child) => child,
        Err(err) => {
            if let Some(mut owned) = owned_bridge {
                let bridge_pid = owned.child.id();
                let _ = request_bridge_shutdown(port, &owned.token);
                let _ = owned.child.kill();
                taskkill_process_tree(bridge_pid);
                let _ = owned.child.wait();
            }
            show_error_dialog(
                "Koharu Launcher Error",
                &format!("Failed to launch {}: {err}", app_exe.display()),
            );
            std::process::exit(1);
        }
    };

    let exit_code = app_child
        .wait()
        .ok()
        .and_then(|status| status.code())
        .unwrap_or(0);

    if let Some(mut owned) = owned_bridge {
        if !keep_bridge {
            let bridge_pid = owned.child.id();
            let _ = request_bridge_shutdown(port, &owned.token);
            let shutdown_deadline = Instant::now() + Duration::from_millis(1200);
            let mut exited = false;
            while Instant::now() < shutdown_deadline {
                if matches!(owned.child.try_wait(), Ok(Some(_))) {
                    exited = true;
                    break;
                }
                thread::sleep(Duration::from_millis(50));
            }
            if !exited {
                let _ = owned.child.kill();
                taskkill_process_tree(bridge_pid);
                let _ = owned.child.wait();
            }
        }
    }

    std::process::exit(exit_code);
}
