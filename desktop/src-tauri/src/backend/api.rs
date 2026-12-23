//! The server calls. The token stays on this side of the web view.
use serde_json::{json, Value};
use std::time::Duration;
use ureq::tls::{RootCerts, TlsConfig};
use url::{Host, Url};

/// https, or http on this machine only. Returns the URL without a trailing slash.
pub fn server_url(value: &str) -> Result<String, String> {
    let url = Url::parse(value).map_err(|_| "that is not a web address".to_string())?;
    let local = match url.host() {
        Some(Host::Domain(d)) => d == "localhost",
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    };
    if url.scheme() != "https" && !(url.scheme() == "http" && local) {
        return Err("the server must use https".to_string());
    }
    Ok(format!("{}{}", url.origin().ascii_serialization(), url.path().trim_end_matches('/')))
}

/// `https://server/join#<code>` into the server address and the code.
pub fn parse_invite(link: &str) -> Result<(String, String), String> {
    let bad = || "paste the whole invite link, like https://.../join#code".to_string();
    let (address, code) = link.trim().split_once('#').ok_or_else(bad)?;
    let server = address.trim_end_matches('/').strip_suffix("/join").ok_or_else(bad)?;
    if code.len() != 32 || !code.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return Err(bad());
    }
    Ok((server_url(server)?, code.to_string()))
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(30)))
        // Never forward the token to wherever a redirect points.
        .max_redirects(0)
        .max_redirects_will_error(true)
        .http_status_as_error(false)
        // Trust what Windows trusts: antivirus and office networks add their own
        // roots. The system proxy comes from the `win-system-proxy` feature.
        .tls_config(TlsConfig::builder().root_certs(RootCerts::PlatformVerifier).build())
        .build()
        .into()
}

fn read(server: &str, sent: Result<ureq::http::Response<ureq::Body>, ureq::Error>) -> Result<Value, String> {
    let mut response = sent.map_err(|e| format!("cannot reach {server}: {e}"))?;
    let status = response.status();
    let data: Option<Value> = response.body_mut().read_json().ok();
    match data {
        Some(data) if status.is_success() => Ok(data),
        data => {
            let reason = data.as_ref().and_then(|d| d["error"].as_str()).unwrap_or("not a token-arena server");
            Err(format!("server said {}: {reason}", status.as_u16()))
        }
    }
}

pub fn join(server: &str, code: &str, name: &str) -> Result<Value, String> {
    let body = json!({ "code": code, "name": name });
    read(server, agent().post(format!("{server}/api/join")).send_json(&body))
}

pub fn upload(server: &str, token: &str, body: &str) -> Result<Value, String> {
    let request = agent()
        .put(format!("{server}/api/usage"))
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json");
    read(server, request.send(body))
}

pub fn board(server: &str, group_id: &str) -> Result<Value, String> {
    read(server, agent().get(format!("{server}/api/board/{group_id}")).call())
}

#[cfg(test)]
mod tests {
    use super::*;

    const CODE: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn reads_an_invite_link() {
        let link = format!("  https://arena.example/join#{CODE} ");
        assert_eq!(parse_invite(&link).unwrap(), ("https://arena.example".into(), CODE.into()));
        let local = format!("http://127.0.0.1:8787/join#{CODE}");
        assert_eq!(parse_invite(&local).unwrap().0, "http://127.0.0.1:8787");
    }

    #[test]
    fn refuses_bad_links() {
        for link in [
            format!("http://arena.example/join#{CODE}"),
            format!("https://arena.example/board#{CODE}"),
            "https://arena.example/join#short".to_string(),
            CODE.to_string(),
        ] {
            assert!(parse_invite(&link).is_err(), "{link}");
        }
    }
}
