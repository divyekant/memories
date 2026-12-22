//! Who makes a write: the tool of the request, or the job of the server. The
//! history of the changes (`writes::history`) reads it. A task local value
//! carries it, so that each write method keeps its arguments.

use std::future::Future;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Actor {
    /// `X-Memories-Client` of the request.
    pub client: String,
    /// The job or the rule, for example `extraction`. Empty for a direct write.
    pub reason: String,
    /// The writes leave no row: the caller writes one row for all of them.
    pub quiet: bool,
    /// A delete also removes the texts from the history.
    pub for_good: bool,
}

tokio::task_local! {
    static ACTOR: Actor;
}

pub fn current() -> Actor {
    ACTOR.try_with(Clone::clone).unwrap_or_default()
}

/// Runs `f` as `actor`. A task that `f` spawns does not have the actor.
pub async fn run<F: Future>(actor: Actor, f: F) -> F::Output {
    ACTOR.scope(actor, f).await
}

/// Runs `f` with a new reason and the same client.
pub async fn because<F: Future>(reason: &str, f: F) -> F::Output {
    let actor = Actor {
        reason: reason.to_owned(),
        ..current()
    };
    run(actor, f).await
}

/// Runs `f` with no rows in the history.
pub async fn quiet<F: Future>(f: F) -> F::Output {
    let actor = Actor {
        quiet: true,
        ..current()
    };
    run(actor, f).await
}

/// Runs `f` so that its deletes also remove the texts from the history.
pub async fn for_good<F: Future>(f: F) -> F::Output {
    let actor = Actor {
        for_good: true,
        ..current()
    };
    run(actor, f).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_actor_holds_for_the_calls_inside() {
        assert_eq!(current(), Actor::default());
        let codex = Actor {
            client: "codex".into(),
            ..Actor::default()
        };
        run(codex.clone(), async {
            assert_eq!(current(), codex);
            because("prune", async {
                assert_eq!(current().reason, "prune");
                assert_eq!(current().client, "codex");
                assert!(quiet(async { current() }).await.quiet);
            })
            .await;
            assert_eq!(current(), codex);
        })
        .await;
    }
}
