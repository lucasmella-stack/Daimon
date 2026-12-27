use std::path::PathBuf;

use crate::manifest::Visibility;

/// Errors that occur while loading or validating a spore manifest.
#[derive(Debug, thiserror::Error)]
pub enum SporeError {
    /// The manifest file could not be read from disk.
    #[error("could not read manifest at {path}: {source}")]
    Read {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },

    /// The manifest contains invalid TOML or is missing a required field.
    ///
    /// `toml::de::Error` is large (~128 bytes); boxing it keeps `SporeError`
    /// small enough to return by value without bloating every `Result`.
    #[error("could not parse manifest at {path}: {source}")]
    Parse {
        path: PathBuf,
        #[source]
        source: Box<toml::de::Error>,
    },

    /// The manifest declares a visibility that contradicts its on-disk folder.
    ///
    /// The folder always wins; this stops a `private/` spore from leaking
    /// because someone mislabeled it `public`, and vice versa.
    #[error("visibility mismatch at {path}: manifest declares {declared}, folder implies {folder}")]
    VisibilityMismatch {
        path: PathBuf,
        declared: Visibility,
        folder: Visibility,
    },
}
