//! Test driver for the app's backend without a window. Not part of the installer.
//! Usage: driver <ccusage> payload | local-tools | join <link> <name> | sync | syncs |
//! board | stats | invite-message | device-link | sign-out-others | devices | sign-out-one <id>
use std::path::Path;
use token_arena_lib::backend;

/// Syncs like the timer does, once for each line of input, in one process.
fn syncs(ccusage: &Path) -> Result<String, String> {
    for line in std::io::stdin().lines() {
        line.map_err(|e| e.to_string())?;
        println!("{}", match backend::sync(ccusage, false) {
            Ok(Some(s)) => format!("sent {}", s.stored),
            Ok(None) => "nothing new".to_string(),
            Err(e) => e,
        });
    }
    Ok("end".to_string())
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let result = match args.as_slice() {
        [ccusage, "payload"] => backend::payload(Path::new(ccusage)),
        [ccusage, "local-tools"] => backend::local_tools(Path::new(ccusage))
            .and_then(|list| serde_json::to_string(&list).map_err(|e| e.to_string())),
        [_, "join", link, name] => backend::join(link, name).map(|c| c.group_name),
        [ccusage, "sync"] => backend::sync(Path::new(ccusage), true).map(|s| s.map_or(0, |s| s.stored).to_string()),
        [ccusage, "syncs"] => syncs(Path::new(ccusage)),
        [_, "board"] => backend::board().map(|b| b.to_string()),
        [_, "stats"] => backend::stats().map(|s| s.to_string()),
        [_, "invite-message"] => backend::invite_message(),
        [_, "device-link"] => backend::device_link(),
        [_, "sign-out-others"] => backend::sign_out_others().map(|n| n.to_string()),
        [_, "devices"] => backend::devices().map(|d| d.to_string()),
        [_, "sign-out-one", id] => backend::sign_out_one(id).map(|()| "ok".to_string()),
        _ => Err("bad arguments".to_string()),
    };
    match result {
        Ok(out) => println!("{out}"),
        Err(e) => {
            eprintln!("error: {e}");
            std::process::exit(1);
        }
    }
}
