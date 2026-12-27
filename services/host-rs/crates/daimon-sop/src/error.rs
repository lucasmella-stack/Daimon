/// Errors raised while executing a SOP step.
#[derive(Debug, thiserror::Error)]
pub enum SopError {
    /// The step's program could not be spawned (not found, no permission, ...).
    #[error("could not spawn {program:?}: {source}")]
    Spawn {
        program: String,
        #[source]
        source: std::io::Error,
    },
}
