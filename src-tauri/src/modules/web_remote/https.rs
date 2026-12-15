//! Optional HTTPS through `tailscale serve`.
//!
//! Tailscale terminates TLS on 443 and proxies to the loopback listener, so the
//! browser gets a real certificate and the cookie can be `Secure`. Terax only
//! configures serve when nothing else has: a serve config it did not create is
//! left untouched, and stopping takes only its own mount away.

use std::process::{Command, Output};

/// The HTTPS port `tailscale serve` listens on.
pub const HTTPS_PORT: u16 = 443;

/// Runs the CLI off the async runtime: it is a short, blocking call.
async fn tailscale(args: &[&str]) -> Result<Output, String> {
    let owned: Vec<String> = args.iter().map(|arg| arg.to_string()).collect();
    tauri::async_runtime::spawn_blocking(move || {
        Command::new("tailscale")
            .args(&owned)
            .output()
            .map_err(|error| format!("Could not run tailscale: {error}"))
    })
    .await
    .map_err(|error| format!("tailscale task failed: {error}"))?
}

fn failure(output: &Output) -> String {
    let text = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if text.is_empty() {
        format!("tailscale exited with {}", output.status)
    } else {
        text
    }
}

/// Whether a serve configuration for port 443 alone conflicts with Terax.
/// TCP/Web entries for other ports (e.g. an unrelated 18080 serve) are
/// ignored: they coexist with the 443 mount and are never touched.
pub fn serve_conflict(status_json: &str, ours: &[&str]) -> bool {
    let Ok(json) = serde_json::from_str::<serde_json::Value>(status_json) else {
        return false;
    };
    // Terax's own mount from an earlier run (a restart never releases it) is
    // not a conflict: HTTPS on 443 whose every handler proxies to one of `ours`.
    let https_port = HTTPS_PORT.to_string();
    let suffix = format!(":{https_port}");
    let web = json.get("Web").and_then(|value| value.as_object());
    if let Some(web) = web.filter(|web| !web.is_empty()) {
        // Only 443 entries matter; other ports' sites are left alone.
        return web
            .iter()
            .filter(|(host, _)| host.as_str().ends_with(&suffix))
            .any(|(_, site)| {
                let handlers = site.get("Handlers").and_then(|value| value.as_object());
                handlers.is_none_or(|handlers| {
                    handlers.is_empty()
                        || handlers.values().any(|handler| {
                            handler
                                .get("Proxy")
                                .and_then(|p| p.as_str())
                                .is_none_or(|proxy| !ours.contains(&proxy))
                        })
                })
            });
    }
    // No Web entries: only a 443 TCP listener conflicts. Other ports do not.
    json.get("TCP")
        .and_then(|value| value.as_object())
        .is_some_and(|tcp| tcp.contains_key(&https_port))
}

/// The MagicDNS host if port 443 already proxies `/` to one of `ours` for
/// exactly this host. Adoption is read-only: caller must not modify or
/// release 443 (or any other port).
pub fn verified_existing_proxy(
    status_json: &str,
    magic_dns_host: &str,
    ours: &[&str],
) -> Option<String> {
    let json: serde_json::Value = serde_json::from_str(status_json).ok()?;
    let tcp = json.get("TCP")?.as_object()?;
    if !tcp.contains_key(&HTTPS_PORT.to_string()) {
        return None;
    }
    let web = json.get("Web")?.as_object()?;
    let site = web.get(&format!("{magic_dns_host}:{HTTPS_PORT}"))?;
    let handlers = site.get("Handlers")?.as_object()?;
    let root = handlers.get("/")?.get("Proxy")?.as_str()?;
    if !ours.contains(&root) {
        return None;
    }
    // Every other handler on 443 must also be ours, else this is not a
    // proxy Terax may adopt wholesale.
    if handlers.values().any(|handler| {
        handler
            .get("Proxy")
            .and_then(|p| p.as_str())
            .is_none_or(|proxy| !ours.contains(&proxy))
    }) {
        return None;
    }
    Some(magic_dns_host.to_string())
}

/// Outcome of [`claim`]: either Terax created the mount (and may release
/// it), or it adopted a pre-existing read-only proxy (never release).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClaimOutcome {
    Claimed,
    AdoptedReadOnly,
}

/// `Self.DNSName` from `tailscale status --json`, without its trailing dot.
pub fn parse_magic_dns(status_json: &str) -> Option<String> {
    let json: serde_json::Value = serde_json::from_str(status_json).ok()?;
    let name = json.get("Self")?.get("DNSName")?.as_str()?;
    let name = name.trim_end_matches('.');
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

/// This machine's MagicDNS name, which is what the browser opens.
pub async fn magic_dns() -> Result<String, String> {
    let output = tailscale(&["status", "--json"]).await?;
    if !output.status.success() {
        return Err(failure(&output));
    }
    parse_magic_dns(&String::from_utf8_lossy(&output.stdout))
        .ok_or_else(|| "Tailscale did not report a DNS name for this machine.".to_string())
}

/// Claims `https://<magic dns>/` for the listener behind `target`, or adopts
/// an existing verified 443 proxy to `target` read-only. Refuses when the
/// 443 configuration belongs to something else. Entries for other ports
/// never block adoption and are never modified.
/// `ours` are the targets Terax itself may have mounted before (this one, and
/// the loopback address older builds used).
pub async fn claim(
    target: &str,
    magic_dns_host: &str,
    ours: &[&str],
) -> Result<ClaimOutcome, String> {
    let status = tailscale(&["serve", "status", "--json"]).await?;
    if status.status.success() {
        let text = String::from_utf8_lossy(&status.stdout);
        if verified_existing_proxy(&text, magic_dns_host, ours).is_some() {
            return Ok(ClaimOutcome::AdoptedReadOnly);
        }
        if serve_conflict(&text, ours) {
            return Err(
                "Tailscale serve is already configured on this machine. Remove it first."
                    .to_string(),
            );
        }
    }
    let port = format!("--https={HTTPS_PORT}");
    let served = tailscale(&["serve", "--bg", &port, target]).await?;
    if !served.status.success() {
        return Err(failure(&served));
    }
    Ok(ClaimOutcome::Claimed)
}

/// Removes only the mount Terax itself claimed. Never call for an adopted
/// read-only proxy: that would release a 443 Terax did not create.
pub async fn release() -> Result<(), String> {
    let port = format!("--https={HTTPS_PORT}");
    let output = tailscale(&["serve", &port, "off"]).await?;
    if output.status.success() {
        Ok(())
    } else {
        Err(failure(&output))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_empty_status_has_nothing_to_conflict_with() {
        assert!(!serve_conflict("{}", OURS));
        assert!(!serve_conflict(r#"{"Web":{},"TCP":{}}"#, OURS));
        assert!(!serve_conflict("not json", OURS));
    }

    #[test]
    fn any_existing_443_handler_is_a_conflict_other_ports_are_not() {
        assert!(serve_conflict(
            r#"{"Web":{"box.tail1.ts.net:443":{"Handlers":{}}}}"#,
            OURS
        ));
        assert!(serve_conflict(r#"{"TCP":{"443":{"HTTPS":true}}}"#, OURS));
        assert!(serve_conflict(
            r#"{"TCP":{"443":{"HTTPS":true}},"Web":{"box.tail1.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:3000"}}}}}"#,
            OURS
        ));
        // An extra TCP port beside our own 443 proxy no longer conflicts:
        // other ports coexist and are never touched.
        assert!(!serve_conflict(
            r#"{"TCP":{"443":{"HTTPS":true},"8443":{"HTTPS":true}},"Web":{"box.tail1.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:18761"}}}}}"#,
            OURS
        ));
        // But a foreign 443 proxy still conflicts even with other ports present.
        assert!(serve_conflict(
            r#"{"TCP":{"443":{"HTTPS":true},"8443":{"HTTPS":true}},"Web":{"box.tail1.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:3000"}}}}}"#,
            OURS
        ));
    }

    const OURS: &[&str] = &["http://100.64.0.1:18761", "http://127.0.0.1:18761"];

    #[test]
    fn terax_s_own_mount_from_an_earlier_run_is_not_a_conflict() {
        assert!(!serve_conflict(
            r#"{"TCP":{"443":{"HTTPS":true}},"Web":{"box.tail1.ts.net:443":{"Handlers":{"/":{"Proxy":"http://100.64.0.1:18761"}}}}}"#,
            OURS
        ));
        assert!(!serve_conflict(
            r#"{"TCP":{"443":{"HTTPS":true}},"Web":{"box.tail1.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:18761"}}}}}"#,
            OURS
        ));
    }

    #[test]
    fn unrelated_18080_does_not_block_adoption_of_verified_443() {
        // 443 proxies / to our bound-IP target for this exact MagicDNS host;
        // 18080 proxies elsewhere (e.g. keirouter). Must coexist.
        let status = r#"{"TCP":{"443":{"HTTPS":true},"18080":{"HTTPS":true}},"Web":{"aspirexc.tail7aebcd.ts.net:443":{"Handlers":{"/":{"Proxy":"http://100.64.0.1:18761"}}},"aspirexc.tail7aebcd.ts.net:18080":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:18080"}}}}}"#;
        assert!(!serve_conflict(status, OURS));
        assert_eq!(
            verified_existing_proxy(status, "aspirexc.tail7aebcd.ts.net", OURS).as_deref(),
            Some("aspirexc.tail7aebcd.ts.net")
        );
    }

    #[test]
    fn unrelated_18080_alone_is_not_a_conflict() {
        let status = r#"{"TCP":{"18080":{"HTTPS":true}},"Web":{"aspirexc.tail7aebcd.ts.net:18080":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:18080"}}}}}"#;
        assert!(!serve_conflict(status, OURS));
        assert_eq!(
            verified_existing_proxy(status, "aspirexc.tail7aebcd.ts.net", OURS),
            None
        );
    }

    #[test]
    fn verified_existing_proxy_requires_exact_host_and_our_target() {
        // Wrong target, wrong host, missing 443, or mixed handlers: no adopt.
        let wrong_target = r#"{"TCP":{"443":{"HTTPS":true}},"Web":{"aspirexc.tail7aebcd.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:3000"}}}}}"#;
        assert_eq!(
            verified_existing_proxy(wrong_target, "aspirexc.tail7aebcd.ts.net", OURS),
            None
        );
        assert!(serve_conflict(wrong_target, OURS));
        let wrong_host = r#"{"TCP":{"443":{"HTTPS":true}},"Web":{"other.tail1.ts.net:443":{"Handlers":{"/":{"Proxy":"http://100.64.0.1:18761"}}}}}"#;
        assert_eq!(
            verified_existing_proxy(wrong_host, "aspirexc.tail7aebcd.ts.net", OURS),
            None
        );
        let mixed = r#"{"TCP":{"443":{"HTTPS":true}},"Web":{"aspirexc.tail7aebcd.ts.net:443":{"Handlers":{"/":{"Proxy":"http://100.64.0.1:18761"},"/x":{"Proxy":"http://127.0.0.1:3000"}}}}}"#;
        assert_eq!(
            verified_existing_proxy(mixed, "aspirexc.tail7aebcd.ts.net", OURS),
            None
        );
    }

    #[test]
    fn reads_the_magic_dns_name_without_the_trailing_dot() {
        let status = r#"{"Self":{"DNSName":"box.tail1.ts.net."}}"#;
        assert_eq!(parse_magic_dns(status).as_deref(), Some("box.tail1.ts.net"));
        assert_eq!(parse_magic_dns(r#"{"Self":{}}"#), None);
        assert_eq!(parse_magic_dns("garbage"), None);
    }
}
