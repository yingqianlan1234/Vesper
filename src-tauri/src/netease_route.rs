use std::{
    future::Future,
    sync::Mutex,
    time::{Duration, Instant},
};

const COOLDOWN: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Route {
    Proxy,
    Direct,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RetryPolicy {
    Full,
    ConnectOnly,
}

pub(crate) fn retry_policy(path: &str) -> RetryPolicy {
    // Only known replay-safe queries opt in. Account lookup also completes QR login.
    match path {
        "cloudsearch/pc"
        | "search/suggest/web"
        | "song/lyric/v1"
        | "song/lyric"
        | "song/enhance/player/url/v1"
        | "v3/song/detail"
        | "user/playlist"
        | "v6/playlist/detail"
        | "song/like/get"
        | "v3/discovery/recommend/songs"
        | "v1/discovery/recommend/resource"
        | "personalized/playlist"
        | "personalized/newsong" => RetryPolicy::Full,
        _ => RetryPolicy::ConnectOnly,
    }
}

pub(crate) enum Failure {
    Connect,
    TimeoutOrRequest,
    Other,
}

impl Failure {
    pub(crate) fn classify(timeout: bool, connect: bool, request: bool) -> Self {
        // reqwest may flag a connection timeout as both timeout and connect.
        if timeout {
            Self::TimeoutOrRequest
        } else if connect {
            Self::Connect
        } else if request {
            Self::TimeoutOrRequest
        } else {
            Self::Other
        }
    }

    fn allows(self, policy: RetryPolicy) -> bool {
        match self {
            Self::Connect => true,
            Self::TimeoutOrRequest => policy == RetryPolicy::Full,
            Self::Other => false,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum State {
    #[default]
    Proxy,
    DirectUntil(Instant),
    Probing,
}

#[derive(Default)]
pub(crate) struct Router {
    state: Mutex<State>,
}

struct Probe<'a> {
    router: &'a Router,
    restore: State,
}

impl Drop for Probe<'_> {
    fn drop(&mut self) {
        // Only the probe owner changes Probing. On cancellation restore the expired deadline.
        *self.router.state.lock().unwrap() = self.restore;
    }
}

impl Router {
    pub(crate) async fn send<T, E, F: Future<Output = Result<T, E>>>(
        &self,
        policy: RetryPolicy,
        now: impl Fn() -> Instant,
        send: impl Fn(Route) -> F,
        classify: impl Fn(&E) -> Failure,
    ) -> Result<T, E> {
        let (direct, mut probe) = {
            let mut state = self.state.lock().unwrap();
            match *state {
                State::Proxy => (false, None),
                State::DirectUntil(end) if now() >= end => {
                    let guard = Probe {
                        router: self,
                        restore: *state,
                    };
                    *state = State::Probing;
                    (false, Some(guard))
                }
                State::DirectUntil(_) | State::Probing => (true, None),
            }
        };
        if direct {
            return send(Route::Direct).await;
        }

        let (response, next) = match send(Route::Proxy).await {
            Ok(response) => (response, State::Proxy),
            Err(original) if classify(&original).allows(policy) => {
                match send(Route::Direct).await {
                    Ok(response) => (response, State::DirectUntil(now() + COOLDOWN)),
                    Err(_) => return Err(original),
                }
            }
            Err(error) => return Err(error),
        };
        if let Some(guard) = &mut probe {
            guard.restore = next;
        } else {
            let mut current = self.state.lock().unwrap();
            if *current == State::Proxy {
                *current = next;
            }
        }
        Ok(response)
    }
}

#[cfg(test)]
mod tests {
    use super::{Route::*, *};
    use std::{
        cell::RefCell,
        task::{Context, Poll, Waker},
    };

    fn attempt(
        router: &Router,
        now: Instant,
        steps: &[(Route, Result<u16, &'static str>)],
    ) -> Result<u16, &'static str> {
        attempt_with(router, now, steps, RetryPolicy::Full)
    }

    fn attempt_with(
        router: &Router,
        now: Instant,
        steps: &[(Route, Result<u16, &'static str>)],
        policy: RetryPolicy,
    ) -> Result<u16, &'static str> {
        let remaining = RefCell::new(steps.iter());
        let future = router.send(
            policy,
            || now,
            |route| {
                let &(expected, result) = remaining.borrow_mut().next().expect("unexpected retry");
                assert_eq!(route, expected);
                std::future::ready(result)
            },
            |error| {
                Failure::classify(
                    matches!(*error, "timeout" | "connect timeout"),
                    matches!(*error, "connect" | "connect timeout"),
                    *error != "builder",
                )
            },
        );
        let Poll::Ready(result) =
            std::pin::pin!(future).poll(&mut Context::from_waker(Waker::noop()))
        else {
            panic!("fake sender should complete immediately");
        };
        assert_eq!(remaining.borrow().len(), 0);
        result
    }

    #[test]
    fn http_responses_stay_on_proxy() {
        let router = Router::default();
        for status in [200, 403, 503] {
            assert_eq!(
                attempt(&router, Instant::now(), &[(Proxy, Ok(status))]),
                Ok(status)
            );
            assert_eq!(*router.state.lock().unwrap(), State::Proxy);
        }
    }

    #[test]
    fn non_network_error_is_not_retried() {
        assert_eq!(
            attempt(
                &Router::default(),
                Instant::now(),
                &[(Proxy, Err("builder"))]
            ),
            Err("builder")
        );
    }

    fn fallback(router: &Router, now: Instant) {
        assert_eq!(
            attempt(router, now, &[(Proxy, Err("network")), (Direct, Ok(200))]),
            Ok(200)
        );
        assert_eq!(
            *router.state.lock().unwrap(),
            State::DirectUntil(now + Duration::from_secs(60))
        );
    }

    #[test]
    fn cooldown_uses_direct_even_on_failure() {
        let router = Router::default();
        let now = Instant::now();
        fallback(&router, now);
        assert_eq!(attempt(&router, now, &[(Direct, Ok(200))]), Ok(200));
        assert_eq!(
            attempt(
                &router,
                now + Duration::from_secs(59),
                &[(Direct, Err("timeout"))]
            ),
            Err("timeout")
        );
        assert_eq!(
            *router.state.lock().unwrap(),
            State::DirectUntil(now + COOLDOWN)
        );
    }

    #[test]
    fn successful_probe_restores_proxy() {
        let router = Router::default();
        let now = Instant::now();
        fallback(&router, now);
        assert_eq!(
            attempt(&router, now + COOLDOWN, &[(Proxy, Ok(500))]),
            Ok(500)
        );
        assert_eq!(*router.state.lock().unwrap(), State::Proxy);
    }

    #[test]
    fn failed_probe_renews_cooldown() {
        let router = Router::default();
        let now = Instant::now();
        fallback(&router, now);
        fallback(&router, now + COOLDOWN);
    }

    #[test]
    fn both_fail_preserves_proxy_error() {
        let router = Router::default();
        assert_eq!(
            attempt(
                &router,
                Instant::now(),
                &[(Proxy, Err("timeout")), (Direct, Err("network"))]
            ),
            Err("timeout")
        );
        assert_eq!(*router.state.lock().unwrap(), State::Proxy);
    }
    #[test]
    fn conservative_paths() {
        for path in [
            "login/qrcode/unikey",
            "login/qrcode/client/login",
            "nuser/account/get",
            "register/anonimous",
            "playlist/manipulate/tracks",
            "radio/like",
            "radio/trash/add",
            "v1/radio/get",
            "unknown",
        ] {
            assert_eq!(retry_policy(path), RetryPolicy::ConnectOnly);
        }
        assert_eq!(
            retry_policy("song/enhance/player/url/v1"),
            RetryPolicy::Full
        );
    }

    #[test]
    fn connect_only_rejects_timeouts_and_request_errors() {
        for error in ["timeout", "connect timeout", "network"] {
            assert_eq!(
                attempt_with(
                    &Router::default(),
                    Instant::now(),
                    &[(Proxy, Err(error))],
                    RetryPolicy::ConnectOnly
                ),
                Err(error)
            );
        }
    }

    #[test]
    fn connect_failure_retries_under_both_policies() {
        for policy in [RetryPolicy::ConnectOnly, RetryPolicy::Full] {
            assert_eq!(
                attempt_with(
                    &Router::default(),
                    Instant::now(),
                    &[(Proxy, Err("connect")), (Direct, Ok(200))],
                    policy
                ),
                Ok(200)
            );
        }
    }

    #[test]
    fn timeout_then_direct_503_starts_cooldown() {
        let router = Router::default();
        let now = Instant::now();
        assert_eq!(
            attempt(&router, now, &[(Proxy, Err("timeout")), (Direct, Ok(503))]),
            Ok(503)
        );
        assert_eq!(
            *router.state.lock().unwrap(),
            State::DirectUntil(now + COOLDOWN)
        );
    }

    #[test]
    fn both_probe_routes_fail_restores_deadline() {
        let router = Router::default();
        let now = Instant::now();
        fallback(&router, now);
        assert_eq!(
            attempt(
                &router,
                now + COOLDOWN,
                &[(Proxy, Err("network")), (Direct, Err("timeout"))]
            ),
            Err("network")
        );
        assert_eq!(
            *router.state.lock().unwrap(),
            State::DirectUntil(now + COOLDOWN)
        );
    }

    fn concurrent_probe(outcome: Option<Result<u16, &'static str>>) {
        use std::cell::Cell;
        let router = Router::default();
        let start = Instant::now();
        fallback(&router, start);
        let now = start + COOLDOWN;
        let calls = Cell::new(0);
        let released = Cell::new(false);
        let request = || {
            router.send(
                RetryPolicy::Full,
                || now,
                |route| {
                    if route == Proxy {
                        calls.set(calls.get() + 1);
                    }
                    let released = &released;
                    std::future::poll_fn(move |_| {
                        if route == Direct {
                            Poll::Ready(Ok(200))
                        } else if released.get() {
                            Poll::Ready(outcome.unwrap())
                        } else {
                            Poll::Pending
                        }
                    })
                },
                |_| Failure::TimeoutOrRequest,
            )
        };
        let mut cx = Context::from_waker(Waker::noop());
        let mut first = Box::pin(request());
        assert!(first.as_mut().poll(&mut cx).is_pending());
        for _ in 0..4 {
            assert_eq!(
                std::pin::pin!(request()).poll(&mut cx),
                Poll::Ready(Ok(200))
            );
        }
        assert_eq!(calls.get(), 1);
        if outcome.is_some() {
            released.set(true);
            assert_eq!(first.as_mut().poll(&mut cx), Poll::Ready(Ok(200)));
        }
        drop(first);
        match outcome {
            Some(Ok(_)) => assert_eq!(*router.state.lock().unwrap(), State::Proxy),
            Some(Err(_)) => assert_eq!(
                *router.state.lock().unwrap(),
                State::DirectUntil(now + COOLDOWN)
            ),
            None => {
                assert_eq!(*router.state.lock().unwrap(), State::DirectUntil(now));
                assert_eq!(attempt(&router, now, &[(Proxy, Ok(200))]), Ok(200));
            }
        }
    }

    #[test]
    fn concurrent_success_restores_proxy() {
        concurrent_probe(Some(Ok(200)));
    }

    #[test]
    fn concurrent_failure_renews_cooldown() {
        concurrent_probe(Some(Err("timeout")));
    }

    #[test]
    fn cancelled_probe_releases_slot() {
        concurrent_probe(None);
    }
}
