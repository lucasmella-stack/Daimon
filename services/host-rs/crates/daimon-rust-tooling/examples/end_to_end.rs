//! End-to-end demo of A1 -> A4: registry -> binary trie -> route -> SOP -> run.
//!
//! Run from the workspace:
//!   cargo run -p daimon-rust-tooling --example end_to_end -- "corré clippy" daimon-sop

use std::path::PathBuf;

use daimon_router::{BinaryTrie, RouteOutcome, route};
use daimon_rust_tooling::{SPORE_NAME, rust_tooling_sop};
use daimon_sop::{ProcessExecutor, run_sop};
use daimon_spore_core::load_registry;

fn main() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let host_rs = manifest_dir
        .join("../..")
        .canonicalize()
        .expect("resolve host-rs dir");
    let spores_dir = host_rs.join("spores");

    let args: Vec<String> = std::env::args().skip(1).collect();
    let input = args
        .first()
        .cloned()
        .unwrap_or_else(|| "corré clippy en el crate".to_string());
    let package = args.get(1).map(String::as_str);

    // A1: load the spore registry from disk.
    let load = load_registry(&spores_dir);
    if !load.errors.is_empty() {
        eprintln!("registry load errors: {:?}", load.errors);
    }
    println!(
        "loaded {} spore(s) from {}",
        load.registry.len(),
        spores_dir.display()
    );

    // A2: build the binary trie and route the input.
    let trie = BinaryTrie::from_spores(load.registry.spores()).expect("trie builds");
    println!("routing: {input:?}");
    match route(&trie, &input) {
        RouteOutcome::Resolved { spore, path } => {
            println!("  -> resolved to {spore:?} via {}", path.join("/"));
            if spore != SPORE_NAME {
                println!("  (no handler wired for {spore:?})");
                return;
            }
        }
        RouteOutcome::NeedsModel {
            node_path, options, ..
        } => {
            println!("  -> needs model at {node_path}: {options:?}");
            return;
        }
        RouteOutcome::NoMatch => {
            println!("  -> no match");
            return;
        }
    }

    // A3 + A4: build the rust-tooling SOP and run it deterministically.
    let sop = rust_tooling_sop(&host_rs, package, false);
    println!(
        "running SOP {:?} ({} steps) in {}",
        sop.name,
        sop.steps.len(),
        host_rs.display()
    );
    let run = run_sop(&sop, &ProcessExecutor);

    for step in &run.steps {
        let code = step.outcome.as_ref().and_then(|o| o.exit_code);
        println!("  [{:?}] {} (exit {code:?})", step.status, step.label);
    }
    println!("status: {:?}, all_passed: {}", run.status, run.all_passed());
}
