//! Test driver for the app's backend without a window. Not part of the installer.
//! Usage: driver <ccusage> payload <timezone> | join <link> <name> | sync
use std::path::Path;
use token_arena_lib::backend;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let result = match args.as_slice() {
        [ccusage, "payload", zone] => backend::payload(Path::new(ccusage), zone),
        [_, "join", link, name] => backend::join(link, name).map(|c| c.group_name),
        [ccusage, "sync"] => backend::sync(Path::new(ccusage)).map(|n| n.to_string()),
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
