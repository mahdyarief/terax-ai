//! Shared `--remote-serve` parser and the validated hand-off to the Solid
//! app. React parsed this in `web_remote/mod.rs` and started the listener
//! in the app; Solid splits the work: this crate only parses (strictly)
//! and launches the trusted app binary (resolved by the integrator in
//! [`super::solid_app::solid_app_path`]) with the validated flags. No
//! shell evaluation, no PATH fallback, no control request, no recursive
//! self-launch: the app path is an explicit argument or comes from that
//! one trusted resolver, and it must never be this CLI binary.

use std::ffi::{OsStr, OsString};
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus};

/// The port used when `--port` is absent (brief deliverable 4 default).
pub const DEFAULT_PORT: u16 = 18761;

/// `--remote-serve` asks for: loopback HTTP unless `--https` is given.
/// HTTPS needs explicit dev TLS configuration, supplied by the app
/// through its own trusted config; this parser never downgrades an
/// `--https` request to HTTP silently.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServeOptions {
    pub port: u16,
    pub https: bool,
}

impl Default for ServeOptions {
    fn default() -> Self {
        Self {
            port: DEFAULT_PORT,
            https: false,
        }
    }
}

/// Parse serve arguments (excluding argv[0]). Returns `Ok(None)` when the
/// `--remote-serve` marker is absent, leaving normal CLI handling
/// unchanged. When present, accepts `--remote-serve`, `--bind loopback`
/// or `--bind this-computer`, `--port N`, `--https` or `--no-https`, with
/// `--flag=value` spellings for the value flags. Rejects zero ports,
/// duplicates, unknown serve flags, and any non-loopback bind or
/// public-host override (this CLI launch path is loopback-only).
pub fn parse_serve_args<I, S>(args: I) -> Result<Option<ServeOptions>, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let mut marked = false;
    let mut port: Option<u16> = None;
    let mut bind_seen = false;
    let mut https_seen: Option<bool> = None;
    let mut https_flag = false;
    let mut no_https_flag = false;

    let mut iter = args.into_iter();
    while let Some(arg) = iter.next() {
        let arg = arg.as_ref();
        let text = arg
            .to_str()
            .ok_or_else(|| "serve argument is not valid UTF-8".to_string())?;
        match text {
            "--remote-serve" => {
                if marked {
                    return Err("duplicate --remote-serve".to_string());
                }
                marked = true;
            }
            "--https" => {
                if https_flag || no_https_flag {
                    return Err("duplicate --https/--no-https".to_string());
                }
                https_flag = true;
                https_seen = Some(true);
            }
            "--no-https" => {
                if https_flag || no_https_flag {
                    return Err("duplicate --https/--no-https".to_string());
                }
                no_https_flag = true;
                https_seen = Some(false);
            }
            "--bind" => {
                if bind_seen {
                    return Err("duplicate --bind".to_string());
                }
                bind_seen = true;
                let value = iter
                    .next()
                    .ok_or_else(|| "--bind requires a value".to_string())?;
                check_bind(value.as_ref())?;
            }
            "--port" => {
                if port.is_some() {
                    return Err("duplicate --port".to_string());
                }
                let value = iter
                    .next()
                    .ok_or_else(|| "--port requires a value".to_string())?;
                port = Some(parse_port(value.as_ref())?);
            }
            _ if text.starts_with("--bind=") => {
                if bind_seen {
                    return Err("duplicate --bind".to_string());
                }
                bind_seen = true;
                check_bind(OsStr::new(&text["--bind=".len()..]))?;
            }
            _ if text.starts_with("--port=") => {
                if port.is_some() {
                    return Err("duplicate --port".to_string());
                }
                port = Some(parse_port(OsStr::new(&text["--port=".len()..]))?);
            }
            _ => {
                return Err(format!("unknown serve flag '{text}'"));
            }
        }
    }

    if !marked {
        return Ok(None);
    }
    Ok(Some(ServeOptions {
        port: port.unwrap_or(DEFAULT_PORT),
        https: https_seen.unwrap_or(false),
    }))
}

fn check_bind(value: &OsStr) -> Result<(), String> {
    let value = value
        .to_str()
        .ok_or_else(|| "--bind value is not valid UTF-8".to_string())?;
    match value {
        "loopback" | "this-computer" | "127.0.0.1" | "::1" | "[::1]" => Ok(()),
        _ => Err(format!(
            "unsupported --bind '{value}': this launch path binds loopback only"
        )),
    }
}

fn parse_port(value: &OsStr) -> Result<u16, String> {
    let value = value
        .to_str()
        .ok_or_else(|| "--port value is not valid UTF-8".to_string())?;
    let port: u16 = value
        .parse()
        .map_err(|_| format!("invalid --port '{value}'"))?;
    if port == 0 {
        return Err("--port must be a nonzero port".to_string());
    }
    Ok(port)
}

/// The validated argument vector handed to the app: the marker first,
/// then the value flags in canonical spaced form.
pub fn serve_argv(options: &ServeOptions) -> Vec<OsString> {
    let mut argv = vec![OsString::from("--remote-serve")];
    argv.push("--bind".into());
    argv.push("loopback".into());
    argv.push("--port".into());
    argv.push(options.port.to_string().into());
    argv.push(if options.https {
        "--https".into()
    } else {
        "--no-https".into()
    });
    argv
}

/// How one launch seam runs. Production uses [`real_launcher`]; tests
/// inject a fake so no real binary is ever started.
pub type Launcher<'a> = &'a dyn Fn(&Path, &[OsString]) -> io::Result<ExitStatus>;

/// The production launcher: direct exec of the given path with the
/// validated argv. No shell, no PATH search.
pub fn real_launcher(app: &Path, argv: &[OsString]) -> io::Result<ExitStatus> {
    Command::new(app).args(argv).status()
}

/// Resolve the trusted app via the integrator resolver and launch it.
pub fn run_serve(options: &ServeOptions, app: &Path) -> io::Result<ExitStatus> {
    run_serve_with(options, app, &real_launcher)
}

/// Launch `app` with the validated serve arguments through `launch`.
/// Refuses a relative path, a missing/non-file path, and self-launch
/// (an app path that is this CLI binary). Never falls back to PATH.
pub fn run_serve_with(
    options: &ServeOptions,
    app: &Path,
    launch: Launcher<'_>,
) -> io::Result<ExitStatus> {
    validate_app_path(app)?;
    launch(app, &serve_argv(options))
}

/// The integrator-supplied trusted resolution, then launch.
pub fn run_serve_resolved(options: &ServeOptions) -> io::Result<ExitStatus> {
    let app = super::solid_app::solid_app_path()?;
    run_serve(options, &app)
}

fn validate_app_path(app: &Path) -> io::Result<()> {
    if !app.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "the Solid app path must be absolute (no PATH fallback)",
        ));
    }
    let meta = std::fs::metadata(app)?;
    if !meta.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "the Solid app path is not a regular file",
        ));
    }
    if is_self(app) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "refusing to launch this CLI binary as the app (recursive self-launch)",
        ));
    }
    Ok(())
}

fn is_self(app: &Path) -> bool {
    if let Ok(current) = std::env::current_exe() {
        if same_path(app, &current) {
            return true;
        }
    }
    // Canonical compare when both sides resolve (catches symlinks).
    if let (Ok(a), Ok(b)) = (
        std::fs::canonicalize(app),
        std::env::current_exe().and_then(|p| std::fs::canonicalize(p)),
    ) {
        return a == b;
    }
    false
}

fn same_path(a: &Path, b: &Path) -> bool {
    a == b
}

pub(crate) fn app_path_buf(app: &Path) -> PathBuf {
    app.to_path_buf()
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<OsString> {
        values.iter().map(OsString::from).collect()
    }

    #[test]
    fn absent_marker_returns_none() {
        assert_eq!(parse_serve_args(args(&[])).unwrap(), None);
        assert_eq!(
            parse_serve_args(args(&["--port", "9000"])).unwrap(),
            None,
            "options without the marker are not a serve launch"
        );
    }

    #[test]
    fn defaults_are_18761_http_loopback() {
        let options = parse_serve_args(args(&["--remote-serve"]))
            .unwrap()
            .unwrap();
        assert_eq!(
            options,
            ServeOptions {
                port: DEFAULT_PORT,
                https: false
            }
        );
        assert_eq!(DEFAULT_PORT, 18761);
    }

    #[test]
    fn spaced_and_equals_spellings_agree() {
        let spaced = parse_serve_args(args(&[
            "--remote-serve",
            "--bind",
            "this-computer",
            "--port",
            "9000",
            "--https",
        ]))
        .unwrap()
        .unwrap();
        let joined = parse_serve_args(args(&[
            "--remote-serve",
            "--bind=loopback",
            "--port=9000",
            "--https",
        ]))
        .unwrap()
        .unwrap();
        assert_eq!(spaced, joined);
        assert_eq!(
            spaced,
            ServeOptions {
                port: 9000,
                https: true
            }
        );
    }

    #[test]
    fn unknown_and_public_host_flags_are_rejected() {
        for bad in [
            &["--remote-serve", "--public-host", "x.example.com"][..],
            &["--remote-serve", "--public-host=x.example.com"][..],
            &["--remote-serve", "--bind", "all"][..],
            &["--remote-serve", "--bind=tailscale"][..],
            &["--remote-serve", "--wat"][..],
            &["--remote-serve", "extra"][..],
        ] {
            assert!(parse_serve_args(args(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn zero_duplicate_and_malformed_ports_are_rejected() {
        for bad in [
            &["--remote-serve", "--port", "0"][..],
            &["--remote-serve", "--port=0"][..],
            &["--remote-serve", "--port", "many"][..],
            &["--remote-serve", "--port", "-1"][..],
            &["--remote-serve", "--port", "9000", "--port", "9001"][..],
            &["--remote-serve", "--port=9000", "--port=9001"][..],
            &["--remote-serve", "--remote-serve"][..],
            &["--remote-serve", "--bind", "loopback", "--bind", "loopback"][..],
            &["--remote-serve", "--https", "--no-https"][..],
            &["--remote-serve", "--https", "--https"][..],
            &["--remote-serve", "--port"][..],
            &["--remote-serve", "--bind"][..],
        ] {
            assert!(parse_serve_args(args(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn serve_argv_is_validated_order_and_self_check() {
        let argv = serve_argv(&ServeOptions {
            port: 9000,
            https: true,
        });
        assert_eq!(
            parse_serve_args(argv.clone()).unwrap().unwrap(),
            ServeOptions {
                port: 9000,
                https: true
            }
        );
        // Self-launch refused even before any launch seam runs.
        let current = std::env::current_exe().unwrap();
        let seen = std::sync::Mutex::new(false);
        let launcher = |_: &Path, _: &[OsString]| -> io::Result<ExitStatus> {
            *seen.lock().unwrap() = true;
            unreachable!("launcher must not run for self path")
        };
        let err = run_serve_with(&ServeOptions::default(), &current, &launcher).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
        assert!(!*seen.lock().unwrap());
        assert!(is_self(&current));
    }
}
