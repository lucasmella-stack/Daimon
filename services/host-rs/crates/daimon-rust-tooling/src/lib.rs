//! The **rust-tooling spore**: a 100% deterministic spore.
//!
//! It runs the standard Rust quality gate — clippy, fmt, test, audit — as a
//! [`daimon_sop::Sop`], with no model in the loop. This is the reference
//! handler validating the whole pipeline (route → build SOP → execute) without
//! depending on any neural spore.

use std::path::Path;

use daimon_sop::{Sop, SopStep, StepCommand};

/// The spore's name, matching its `spore.toml` manifest and trie leaf.
pub const SPORE_NAME: &str = "rust-tooling";

/// Build the rust-tooling SOP for an optional package within `workspace_dir`.
///
/// `fix = false` runs read-only checks (`cargo fmt --check`); `fix = true`
/// rewrites formatting (`cargo fmt`). The audit step is non-required because
/// `cargo-audit` may not be installed, and a missing advisory tool should not
/// fail the gate.
pub fn rust_tooling_sop(workspace_dir: &Path, package: Option<&str>, fix: bool) -> Sop {
    let pkg_flag: Vec<String> = match package {
        Some(p) => vec!["-p".to_string(), p.to_string()],
        None => vec![],
    };

    let mut clippy = vec!["clippy".to_string()];
    clippy.extend(pkg_flag.clone());
    clippy.extend(["--all-targets", "--", "-D", "warnings"].map(String::from));

    let mut fmt = vec!["fmt".to_string()];
    fmt.extend(pkg_flag.clone());
    if !fix {
        fmt.push("--check".to_string());
    }

    let mut test = vec!["test".to_string()];
    test.extend(pkg_flag);

    let audit = vec!["audit".to_string()];

    let cargo = |args: Vec<String>| StepCommand::new("cargo", args).in_dir(workspace_dir);

    Sop::new(
        SPORE_NAME,
        vec![
            SopStep::new("clippy", cargo(clippy), true),
            SopStep::new("fmt", cargo(fmt), true),
            SopStep::new("test", cargo(test), true),
            SopStep::new("audit", cargo(audit), false),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn labels(sop: &Sop) -> Vec<&str> {
        sop.steps.iter().map(|s| s.label.as_str()).collect()
    }

    fn args_of<'a>(sop: &'a Sop, label: &str) -> &'a [String] {
        &sop.steps
            .iter()
            .find(|s| s.label == label)
            .expect("step present")
            .command
            .args
    }

    #[test]
    fn builds_the_four_steps_with_package() {
        let sop = rust_tooling_sop(&PathBuf::from("/ws"), Some("daimon-sop"), false);

        assert_eq!(labels(&sop), ["clippy", "fmt", "test", "audit"]);
        assert_eq!(
            args_of(&sop, "clippy"),
            [
                "clippy",
                "-p",
                "daimon-sop",
                "--all-targets",
                "--",
                "-D",
                "warnings"
            ]
        );
        assert!(args_of(&sop, "fmt").contains(&"--check".to_string()));
        assert_eq!(args_of(&sop, "test"), ["test", "-p", "daimon-sop"]);
    }

    #[test]
    fn audit_step_is_not_required() {
        let sop = rust_tooling_sop(&PathBuf::from("/ws"), None, false);
        let audit = sop.steps.iter().find(|s| s.label == "audit").unwrap();
        assert!(!audit.required, "audit must be advisory, not required");
    }

    #[test]
    fn fix_mode_omits_the_check_flag() {
        let sop = rust_tooling_sop(&PathBuf::from("/ws"), None, true);
        assert!(!args_of(&sop, "fmt").contains(&"--check".to_string()));
    }

    #[test]
    fn no_package_omits_the_p_flag() {
        let sop = rust_tooling_sop(&PathBuf::from("/ws"), None, false);
        assert!(!args_of(&sop, "clippy").contains(&"-p".to_string()));
    }
}
