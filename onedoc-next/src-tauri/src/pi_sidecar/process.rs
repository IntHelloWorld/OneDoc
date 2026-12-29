use super::{protocol::Event, Outcome, PiCode, Profile};
use std::env;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex};

const MODEL: &str = "deepseek-v4.1-flash";
const KEY_ENV: &str = "OPENAI_API_KEY";
const BASE_ENV: &str = "ONEDOC_NEXT_PI_BASE_URL";
const MODEL_ENV: &str = "ONEDOC_NEXT_PI_MODEL";
const INSTANCE_ENV: &str = "ONEDOC_NEXT_PI_INSTANCE";

pub(super) struct Binding {
    pub profile: Profile,
    key: String,
}

fn valid_base(base: &str) -> bool {
    if base.len() > 2048 || !base.is_ascii() {
        return false;
    }
    let Ok(url) = tauri::Url::parse(base) else {
        return false;
    };
    // Never normalize a host, a port, an encoded delimiter or a dot segment
    // on the operator's behalf. Preserve the literal versioned route.
    if url.scheme() != "https"
        || url.as_str() != base
        || url.port() == Some(0)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    host.len() <= 253
        && host
            .rsplit_once('.')
            .is_some_and(|(_, tld)| tld.as_bytes().first().is_some_and(u8::is_ascii_lowercase))
        && host.split('.').all(|part| {
            (1..=63).contains(&part.len())
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        })
        && url.path()[1..].split('/').all(|part| {
            !matches!(part, "" | "." | "..")
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._~-".contains(&c))
        })
}

impl Binding {
    // Called exactly once, before Tauri, WebView2 or any application workers
    // start. All subsequent children inherit an environment without the binding.
    pub(super) fn capture() -> Outcome<Self> {
        let key = env::var(KEY_ENV);
        let base = env::var(BASE_ENV);
        let model = env::var(MODEL_ENV);
        for name in [KEY_ENV, BASE_ENV, MODEL_ENV, INSTANCE_ENV] {
            env::remove_var(name);
        }
        Self::checked(
            key.map_err(|_| PiCode::NoKey)?,
            base.map_err(|_| PiCode::Profile)?,
            model.map_err(|_| PiCode::Profile)?,
        )
    }

    // Recheck just the model-controlled content before it reaches the
    // WebView. Do not compare protocol constants or generated IDs to the key.
    pub(super) fn check_content(&self, event: &Event) -> Outcome<()> {
        let echo = match event {
            Event::AgentEnd {
                answer: Some(text), ..
            } => text.contains(&self.key),
            Event::ToolRequest { arguments_json, .. } => {
                let args =
                    crate::json::parse(arguments_json.as_bytes()).map_err(|_| PiCode::Protocol)?;
                crate::json::includes(&args, &self.key)
            }
            Event::Ack { .. }
            | Event::AgentEnd { answer: None, .. }
            | Event::TurnEnd { .. }
            | Event::Error { .. } => false,
        };
        if echo {
            return Err(PiCode::Echo);
        }
        Ok(())
    }

    pub(super) fn checked(key: String, base_url: String, model: String) -> Outcome<Self> {
        if key.is_empty()
            || key.len() > 4096
            || key == "ollama"
            || !key.bytes().all(|b| b.is_ascii_graphic())
        {
            return Err(PiCode::NoKey);
        }
        if model != MODEL || !valid_base(&base_url) {
            return Err(PiCode::Profile);
        }
        if base_url.contains(&key) || model.contains(&key) {
            return Err(PiCode::Echo);
        }
        Ok(Self {
            key,
            profile: Profile { base_url, model },
        })
    }
}

fn member(parent: &Path, name: &str, directory: bool) -> Outcome<PathBuf> {
    let path = parent.join(name);
    let meta = path.symlink_metadata().map_err(|_| PiCode::Entry)?;
    if (directory && !meta.is_dir()) || (!directory && !meta.is_file()) {
        return Err(PiCode::Entry);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(PiCode::Entry);
        }
    }
    Ok(path)
}

#[derive(serde::Deserialize)]
struct Package {
    name: String,
    dependencies: Pins,
}

#[derive(serde::Deserialize)]
struct Pins {
    #[serde(rename = "@earendil-works/pi-ai")]
    ai: String,
    #[serde(rename = "@earendil-works/pi-agent-core")]
    agent: String,
}

#[derive(serde::Deserialize)]
struct Installed {
    name: String,
    version: String,
}

fn manifest<T: serde::de::DeserializeOwned>(directory: &Path) -> Outcome<T> {
    let bytes = crate::storage::read(&directory.join("package.json"), 128 * 1024)
        .map_err(|_| PiCode::Entry)?;
    let data: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| PiCode::Entry)?;
    if !data.is_object() || data.get("dependencies").is_some_and(|d| !d.is_object()) {
        return Err(PiCode::Entry);
    }
    serde_json::from_slice(&bytes).map_err(|_| PiCode::Entry)
}

pub(super) fn resolve_entry(root: &Path) -> Outcome<PathBuf> {
    const PIN: &str = "1.6.0";
    let package = member(root, "agent-sidecar", true)?;
    let dist = member(&package, "dist", true)?;
    let entry = member(&dist, "server.js", false)?;
    let local: Package = manifest(&package)?;
    if local.name != "onedoc-next-pi-sidecar"
        || local.dependencies.ai != PIN
        || local.dependencies.agent != PIN
    {
        return Err(PiCode::Entry);
    }

    // Missing local packages must never fall through to an ancestor install.
    let modules = member(&package, "node_modules", true)?;
    let scope = member(&modules, "@earendil-works", true)?;
    for name in ["pi-ai", "pi-agent-core"] {
        let installed: Installed = manifest(&member(&scope, name, true)?)?;
        if installed.name != format!("@earendil-works/{name}") || installed.version != PIN {
            return Err(PiCode::Entry);
        }
    }
    Ok(entry)
}

fn entry() -> Outcome<PathBuf> {
    #[cfg(debug_assertions)]
    let location = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    #[cfg(not(debug_assertions))]
    let location = env::current_exe().map_err(|_| PiCode::Entry)?;
    resolve_entry(location.parent().ok_or(PiCode::Entry)?)
}

// Resolve the exact executable via absolute PATH entries only. Passing a bare
// name to CreateProcess would also search the caller's working directory.
pub(super) fn resolve_node(search: &OsStr) -> Outcome<PathBuf> {
    let name = if cfg!(windows) { "node.exe" } else { "node" };
    env::split_paths(search)
        .filter(|path| path.is_absolute())
        .map(|path| path.join(name))
        .find(|path| path.is_file())
        .ok_or(PiCode::Node)
}

pub(super) struct Process {
    pub child: Child,
    pub input: Arc<Mutex<ChildStdin>>,
    #[cfg(windows)]
    job: std::os::windows::io::OwnedHandle,
}

impl Process {
    pub(super) fn start(binding: &Binding, instance: &str) -> Outcome<(Self, ChildStdout)> {
        let node = resolve_node(&env::var_os("PATH").ok_or(PiCode::Node)?)?;
        Self::launch(binding, instance, &node, &entry()?)
    }

    pub(super) fn launch(
        binding: &Binding,
        instance: &str,
        node: &Path,
        entry: &Path,
    ) -> Outcome<(Self, ChildStdout)> {
        let mut command = Command::new(node);
        command
            .current_dir(entry.parent().ok_or(PiCode::Entry)?)
            .arg("--no-global-search-paths")
            .arg(entry)
            .env_clear()
            .env(KEY_ENV, &binding.key)
            .env(BASE_ENV, &binding.profile.base_url)
            .env(MODEL_ENV, &binding.profile.model)
            .env(INSTANCE_ENV, instance)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        #[cfg(windows)]
        let (mut child, job) = {
            use std::os::windows::process::CommandExt;
            use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
            let directory = crate::worker::system_directory().map_err(|_| PiCode::Node)?;
            command
                .creation_flags(CREATE_NO_WINDOW)
                .env("SystemRoot", directory.parent().ok_or(PiCode::Node)?);
            crate::worker::spawn(&mut command).map_err(|_| PiCode::Node)?
        };
        #[cfg(not(windows))]
        let mut child = command.spawn().map_err(|_| PiCode::Node)?;
        let input = Arc::new(Mutex::new(child.stdin.take().ok_or(PiCode::Exit)?));
        let output = child.stdout.take().ok_or(PiCode::Exit)?;
        Ok((
            Self {
                child,
                input,
                #[cfg(windows)]
                job,
            },
            output,
        ))
    }

    pub(super) fn stop(mut self) -> Outcome<()> {
        #[cfg(windows)]
        drop(self.job);
        #[cfg(not(windows))]
        if self.child.try_wait().map_err(|_| PiCode::Exit)?.is_none() {
            self.child.kill().map_err(|_| PiCode::Exit)?;
        }
        self.child.wait().map(|_| ()).map_err(|_| PiCode::Exit)
    }
}
