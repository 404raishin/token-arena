//! The server calls. The token stays on this side of the web view.
use serde_json::{json, Value};
use std::time::Duration;
use ureq::tls::{RootCerts, TlsConfig};
use url::{Host, Url};

/// A longer reason from a server would not fit the window.
const MAX_REASON: usize = 200;
const NOT_OURS: &str = "not a token-arena server";

/// https, or http on this machine only. Returns the URL without a trailing slash.
pub fn server_url(value: &str) -> Result<String, String> {
    let url = Url::parse(value).map_err(|_| "that is not a web address".to_string())?;
    // `https://known-site@other-site` misleads whoever reads the link.
    if !url.username().is_empty() || url.password().is_some() {
        return Err("a web address with a user name or password in it is not accepted".to_string());
    }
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

/// The host name alone, for display.
pub fn host(server: &str) -> String {
    Url::parse(server).ok().and_then(|url| url.host_str().map(str::to_string)).unwrap_or_default()
}

/// What the server uses for group ids and codes.
pub fn is_id(value: &str) -> bool {
    value.len() == 32 && value.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[derive(Debug, PartialEq)]
pub struct Link {
    pub server: String,
    pub code: String,
    /// Adds a computer to an existing member, instead of a new member.
    pub device: bool,
}

/// `https://server/join#<code>` from a friend, or `https://server/device#<code>`
/// from another computer of the same member.
pub fn parse_link(link: &str) -> Result<Link, String> {
    let bad = || "paste the whole invite link, like https://.../join#code".to_string();
    let (address, code) = link.trim().split_once('#').ok_or_else(bad)?;
    let address = address.trim_end_matches('/');
    let (server, device) = match address.strip_suffix("/join") {
        Some(server) => (server, false),
        None => (address.strip_suffix("/device").ok_or_else(bad)?, true),
    };
    if !is_id(code) {
        return Err(bad());
    }
    Ok(Link { server: server_url(server)?, code: code.to_string(), device })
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

/// What a failed connection means for someone who only sees the window.
fn plainly(host: &str, error: &ureq::Error) -> String {
    use std::io::ErrorKind;
    match error {
        ureq::Error::HostNotFound => format!("cannot find {host}. Check your internet connection"),
        ureq::Error::Timeout(_) => format!("{host} did not answer in time. It is tried again later"),
        ureq::Error::ConnectProxyFailed(_) | ureq::Error::InvalidProxyUrl => {
            "the proxy set in Windows does not let the app through".to_string()
        }
        ureq::Error::Tls(_) | ureq::Error::Rustls(_) => {
            format!("no safe connection to {host}. Check the date of this computer, or its antivirus")
        }
        ureq::Error::TooManyRedirects | ureq::Error::RedirectFailed => {
            format!("{host} sends the app to another address. A network login page can do that")
        }
        // Windows reports a failed name lookup as a plain error.
        ureq::Error::Io(e) => match e.kind() {
            ErrorKind::ConnectionRefused => format!("{host} is not running, or something blocks the connection"),
            ErrorKind::TimedOut => format!("{host} did not answer in time. It is tried again later"),
            ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted | ErrorKind::UnexpectedEof => {
                format!("the connection to {host} broke off. It is tried again later")
            }
            _ if matches!(e.raw_os_error(), Some(11001..=11004)) => {
                format!("cannot find {host}. Check your internet connection")
            }
            _ => format!("cannot connect to {host}. Check your internet connection"),
        },
        _ => format!("cannot connect to {host}. Check your internet connection"),
    }
}

fn read(server: &str, sent: Result<ureq::http::Response<ureq::Body>, ureq::Error>) -> Result<Value, String> {
    let mut response = sent.map_err(|e| {
        // The window gets plain words, the log keeps the cause.
        super::log::line(&format!("cannot reach {server}: {e}"));
        plainly(&host(server), &e)
    })?;
    let status = response.status();
    let data: Option<Value> = response.body_mut().read_json().ok();
    match data {
        Some(data) if status.is_success() => Ok(data),
        data => {
            let reason = data.as_ref().and_then(|d| d["error"].as_str()).unwrap_or(NOT_OURS);
            let reason = super::clean(reason, MAX_REASON);
            Err(format!("server said {}: {reason}", status.as_u16()))
        }
    }
}

/// Whether an error from here means that the token is no longer valid.
pub fn is_signed_out(error: &str) -> bool {
    error.starts_with("server said 401:")
}

/// Servers before 0.3.0 or 0.4.0 do not have newer routes.
fn too_old(error: String) -> String {
    if error.ends_with(NOT_OURS) || error == "server said 404: page not found" {
        "this server is too old for that".to_string()
    } else {
        error
    }
}

pub fn join(server: &str, code: &str, name: &str) -> Result<Value, String> {
    let body = json!({ "code": code, "name": name });
    read(server, agent().post(format!("{server}/api/join")).send_json(&body))
}

pub fn join_device(server: &str, code: &str, old: Option<String>) -> Result<Value, String> {
    let mut body = json!({ "code": code });
    if let Some(old) = old {
        body["old"] = json!(old);
    }
    read(server, agent().post(format!("{server}/api/devices/join")).send_json(&body))
}

/// Asks for a one-time code for another computer of this member.
pub fn device_code(server: &str, token: &str) -> Result<String, String> {
    let request = agent().post(format!("{server}/api/devices")).header("authorization", format!("Bearer {token}"));
    let reply = read(server, request.send_empty()).map_err(too_old)?;
    let code = reply["code"].as_str().filter(|code| is_id(code));
    code.map(str::to_string).ok_or_else(|| "unexpected server reply".to_string())
}

/// Returns how many other computers lost their access.
pub fn sign_out_others(server: &str, token: &str) -> Result<u64, String> {
    let request =
        agent().post(format!("{server}/api/devices/reset")).header("authorization", format!("Bearer {token}"));
    let reply = read(server, request.send_empty()).map_err(too_old)?;
    reply["signedOut"].as_u64().ok_or_else(|| "unexpected server reply".to_string())
}

pub fn devices(server: &str, token: &str) -> Result<Value, String> {
    let request = agent().get(format!("{server}/api/devices")).header("authorization", format!("Bearer {token}"));
    let mut reply = read(server, request.call()).map_err(too_old)?;
    match reply["devices"].take() {
        list @ Value::Array(_) => Ok(list),
        _ => Err("unexpected server reply".to_string()),
    }
}

pub fn sign_out_one(server: &str, token: &str, id: &str) -> Result<(), String> {
    let request =
        agent().post(format!("{server}/api/devices/sign-out")).header("authorization", format!("Bearer {token}"));
    read(server, request.send_json(json!({ "id": id }))).map_err(too_old).map(|_| ())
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

pub fn stats(server: &str, group_id: &str) -> Result<Value, String> {
    read(server, agent().get(format!("{server}/api/stats/{group_id}")).call()).map_err(too_old)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CODE: &str = "0123456789abcdef0123456789abcdef";

    fn link(server: &str, device: bool) -> Link {
        Link { server: server.into(), code: CODE.into(), device }
    }

    #[test]
    fn explains_a_refused_token_and_an_old_server() {
        assert!(is_signed_out("server said 401: not authorized"));
        assert!(!is_signed_out("server said 503: 401"));
        assert_eq!(too_old(format!("server said 404: {NOT_OURS}")), "this server is too old for that");
        assert_eq!(too_old("server said 404: page not found".into()), "this server is too old for that");
        assert_eq!(too_old("server said 404: no such group".into()), "server said 404: no such group");
        assert_eq!(too_old("server said 429: wait".into()), "server said 429: wait");
    }

    #[test]
    fn reads_both_kinds_of_link() {
        for (text, want) in [
            (format!("  https://arena.example/join#{CODE} "), link("https://arena.example", false)),
            (format!("http://127.0.0.1:8787/join/#{CODE}"), link("http://127.0.0.1:8787", false)),
            (format!("https://arena.example/device#{CODE}"), link("https://arena.example", true)),
            (format!("https://arena.example/sub/device#{CODE}"), link("https://arena.example/sub", true)),
        ] {
            assert_eq!(parse_link(&text).unwrap(), want, "{text}");
        }
    }

    #[test]
    fn refuses_bad_links() {
        for link in [
            format!("http://arena.example/join#{CODE}"),
            format!("http://arena.example/device#{CODE}"),
            format!("https://arena.example/board#{CODE}"),
            format!("https://arena.example/join?x=1#{CODE}"),
            format!("https://user@arena.example/join#{CODE}"),
            format!("https://user:secret@arena.example/device#{CODE}"),
            format!("https://:secret@arena.example/join#{CODE}"),
            format!("https://arena.example/join#{}", CODE.to_uppercase()),
            "https://arena.example/join#short".to_string(),
            CODE.to_string(),
        ] {
            assert!(parse_link(&link).is_err(), "{link}");
        }
    }

    #[test]
    fn shows_only_the_host_name() {
        assert_eq!(host("https://arena.example/sub"), "arena.example");
        assert_eq!(host("http://127.0.0.1:8787"), "127.0.0.1");
    }

    #[test]
    fn connection_problems_are_told_plainly() {
        use std::io::{Error, ErrorKind};
        let lookup = Error::from_raw_os_error(11001);
        for (error, want) in [
            (ureq::Error::HostNotFound, "cannot find arena.example"),
            (ureq::Error::Io(lookup), "cannot find arena.example"),
            (ureq::Error::Io(ErrorKind::ConnectionRefused.into()), "not running"),
            (ureq::Error::Io(ErrorKind::ConnectionReset.into()), "broke off"),
            (ureq::Error::Io(ErrorKind::Other.into()), "cannot connect to arena.example"),
            (ureq::Error::Tls("bad certificate"), "no safe connection"),
            (ureq::Error::ConnectProxyFailed("407".into()), "proxy"),
            (ureq::Error::TooManyRedirects, "another address"),
        ] {
            let text = read("https://arena.example", Err(error)).unwrap_err();
            assert!(text.contains(want), "{text}");
            assert!(!is_signed_out(&text));
        }
    }

    #[test]
    fn real_failures_get_the_right_words() {
        // Nothing listens on the port a closed listener just had.
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let refused = board(&format!("http://127.0.0.1:{port}"), CODE).unwrap_err();
        assert!(refused.contains("not running"), "{refused}");
        let unknown = board("https://token-arena.invalid", CODE).unwrap_err();
        assert!(unknown.contains("cannot find token-arena.invalid"), "{unknown}");
    }

    #[test]
    fn a_server_error_is_cleaned_and_cut() {
        let body = json!({ "error": format!("no\n\u{1b}[2Jway {}", "x".repeat(500)) }).to_string();
        let response = ureq::http::Response::builder().status(409).body(ureq::Body::builder().data(body)).unwrap();
        let error = read("https://arena.example", Ok(response)).unwrap_err();
        assert!(error.starts_with("server said 409: no [2Jway xxx"), "{error}");
        assert!(error.len() < 230);
    }
}
