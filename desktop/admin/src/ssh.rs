use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    io::{BufRead, BufReader, Read, Write},
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
};

#[derive(Clone, Deserialize, Serialize)]
pub struct Connection {
    pub host: String,
    pub user: String,
    pub port: u16,
    pub directory: String,
}

impl Default for Connection {
    fn default() -> Self {
        Self {
            host: String::new(),
            user: String::new(),
            port: 22,
            directory: String::new(),
        }
    }
}

pub fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

impl Connection {
    pub fn validate(&self) -> Result<(), String> {
        let valid = |s: &str, user: bool| {
            !s.is_empty()
                && s.bytes()
                    .next()
                    .is_some_and(|c| c.is_ascii_alphanumeric() || (user && c == b'_'))
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b".-".contains(&c) || (user && c == b'_'))
        };
        if !valid(&self.host, false)
            || !valid(&self.user, true)
            || self.port == 0
            || !self.directory.starts_with('/')
            || self.directory.chars().any(char::is_control)
        {
            return Err(
                "Enter a valid SSH host, user, port, and absolute project directory.".into(),
            );
        }
        Ok(())
    }

    fn command(&self, remote: &str) -> Result<Command, String> {
        self.validate()?;
        let mut command = Command::new("ssh");
        command.args([
            "-o",
            "BatchMode=yes",
            "-o",
            "StrictHostKeyChecking=yes",
            "-o",
            "ConnectTimeout=15",
            "-o",
            "ServerAliveInterval=5",
            "-o",
            "ServerAliveCountMax=3",
            "-p",
            &self.port.to_string(),
            &format!("{}@{}", self.user, self.host),
            &format!("cd {} && {remote}", quote(&self.directory)),
        ]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        Ok(command)
    }

    pub fn run(&self, remote: &str, input: Option<&Value>) -> Result<String, String> {
        let mut child = self
            .command(remote)?
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("SSH failed: {e}"))?;
        // Drain both pipes before writing a potentially large row update.
        let stdout = child.stdout.take().ok_or("Missing SSH stdout")?;
        let stderr = child.stderr.take().ok_or("Missing SSH stderr")?;
        let out = thread::spawn(move || read_bounded(stdout, 16 * 1024 * 1024));
        let err = thread::spawn(move || read_bounded(stderr, 1024 * 1024));
        if let Some(mut stdin) = child.stdin.take()
            && let Some(value) = input
        {
            let source = serde_json::to_vec(value).map_err(|e| e.to_string())?;
            if source.len() > 1024 * 1024 {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Request too large (maximum 1 MiB).".into());
            }
            if let Err(e) = stdin.write_all(&source) {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Could not send SSH request: {e}"));
            }
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        let output = out.join().map_err(|_| "SSH output reader failed")??;
        let errors = err.join().map_err(|_| "SSH error reader failed")??;
        if !status.success() {
            return Err(if errors.trim().is_empty() {
                format!("SSH exited with {status}")
            } else {
                errors.trim().into()
            });
        }
        Ok(output)
    }

    pub fn request(&self, payload: &Value) -> Result<Value, String> {
        let source = self.run(
            "docker compose run --rm --no-deps -T --entrypoint node api dist/adminCli.js",
            Some(payload),
        )?;
        let response: Value =
            serde_json::from_str(&source).map_err(|e| format!("Invalid server response: {e}"))?;
        if response.get("ok").and_then(Value::as_bool) != Some(true)
            || response.get("result").is_none()
        {
            return Err("Invalid server response; update and rebuild the server.".into());
        }
        Ok(response["result"].clone())
    }
}

fn read_bounded(mut reader: impl Read, limit: usize) -> Result<String, String> {
    let mut output = Vec::new();
    let mut buffer = [0; 8192];
    let mut overflow = false;
    loop {
        let count = reader.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 {
            break;
        }
        if output.len() + count <= limit {
            output.extend_from_slice(&buffer[..count]);
        } else {
            overflow = true;
        }
    }
    if overflow {
        return Err("SSH output exceeded the size limit.".into());
    }
    String::from_utf8(output).map_err(|e| format!("Invalid SSH UTF-8: {e}"))
}

pub struct Stream {
    child: Arc<Mutex<Child>>,
    cancelled: Arc<AtomicBool>,
}

impl Drop for Stream {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::SeqCst);
        if let Ok(mut child) = self.child.lock() {
            // The reader thread reaps the child; never block the UI waiting for it.
            drop(child.stdin.take());
            let _ = child.kill();
        }
    }
}

pub fn stream(
    connection: &Connection,
    command: &str,
    emit: impl Fn(Result<String, String>) + Send + 'static,
) -> Result<Stream, String> {
    stream_command(connection.command(command)?, emit)
}

fn stream_command(
    mut command: Command,
    emit: impl Fn(Result<String, String>) + Send + 'static,
) -> Result<Stream, String> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("SSH failed: {e}"))?;
    let stdout = child.stdout.take().ok_or("Missing SSH stdout")?;
    let stderr = child.stderr.take().ok_or("Missing SSH stderr")?;
    let child = Arc::new(Mutex::new(child));
    let cancelled = Arc::new(AtomicBool::new(false));
    let process = child.clone();
    let stopped = cancelled.clone();
    thread::spawn(move || {
        let errors = thread::spawn(move || read_bounded(stderr, 1024 * 1024));
        let mut reader = BufReader::new(stdout);
        loop {
            let mut line = String::new();
            let result = reader.by_ref().take(1024 * 1024 + 1).read_line(&mut line);
            if stopped.load(Ordering::SeqCst) {
                break;
            }
            match result {
                Ok(0) => break,
                Ok(_) if line.len() > 1024 * 1024 => {
                    emit(Err("SSH stream line exceeded 1 MiB.".into()));
                    if let Ok(mut child) = process.lock() {
                        let _ = child.kill();
                    }
                    break;
                }
                Ok(_) => emit(Ok(line.trim_end_matches(['\r', '\n']).to_owned())),
                Err(e) => {
                    emit(Err(format!("SSH stream read failed: {e}")));
                    if let Ok(mut child) = process.lock() {
                        let _ = child.kill();
                    }
                    break;
                }
            }
        }
        let status = loop {
            let result = match process.lock() {
                Ok(mut child) => {
                    if stopped.load(Ordering::SeqCst) {
                        let _ = child.kill();
                    }
                    child.try_wait()
                }
                Err(_) => break Err("SSH process lock failed".to_owned()),
            };
            match result {
                Ok(Some(status)) => break Ok(status),
                Ok(None) => thread::sleep(std::time::Duration::from_millis(20)),
                Err(e) => break Err(e.to_string()),
            }
        };
        let errors = errors
            .join()
            .unwrap_or_else(|_| Err("SSH error reader failed".into()));
        if !stopped.load(Ordering::SeqCst) {
            let error = match errors {
                Ok(text) if !text.trim().is_empty() => text.trim().to_owned(),
                Err(error) => error,
                _ => format!("Live SSH stream ended ({status:?}). Reconnect to resume."),
            };
            emit(Err(error));
        }
    });
    Ok(Stream { child, cancelled })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_ssh_options_and_control_characters() {
        let mut c = Connection {
            host: "example.org".into(),
            user: "deploy".into(),
            port: 22,
            directory: "/srv/project's data".into(),
        };
        assert!(c.validate().is_ok());
        assert_eq!(quote(&c.directory), "'/srv/project'\\''s data'");
        for host in ["-oProxyCommand=bad", "host;whoami", "host\nother"] {
            c.host = host.into();
            assert!(c.validate().is_err());
        }
        c.host = "example.org".into();
        c.directory = "/srv/project\nwhoami".into();
        assert!(c.validate().is_err());
    }

    #[cfg(unix)]
    #[test]
    fn delivers_output_before_process_exit_and_cancels_the_stream() {
        let mut command = Command::new("node");
        command.args(["-e", "process.stdout.write('first\\n'); process.stdin.resume(); process.stdin.on('end', () => process.exit(0));"]);
        let (tx, rx) = std::sync::mpsc::channel();
        let started = std::time::Instant::now();
        let stream = stream_command(command, move |line| {
            tx.send(line).unwrap();
        })
        .unwrap();
        assert_eq!(
            rx.recv_timeout(std::time::Duration::from_secs(1))
                .unwrap()
                .unwrap(),
            "first"
        );
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
        let process = stream.child.clone();
        assert!(process.lock().unwrap().try_wait().unwrap().is_none());
        drop(stream);
        assert!(!process.lock().unwrap().wait().unwrap().success());
    }
}
