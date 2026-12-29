use super::*;
use protocol::{read_event, FRAME_LIMIT};
use serde_json::{json, Value};
use std::io::Cursor;

const BASE: &str = "https://example.invalid/compatible/v1";
const MODEL: &str = "deepseek-v4.1-flash";
const DUMMY: &str = "synthetic-secret";
const INSTANCE: &str = "fedcba98765432100123456789abcdef";
const REQUEST: &str = "76039fca-5db4-4ccd-b8d2-9d92077f3947";
const RUN: &str = "a09bfda9-31be-4ff2-b033-6fa3586a5655";

fn binding(key: &str, base: &str, model: &str) -> Outcome<Binding> {
    Binding::checked(key.into(), base.into(), model.into())
}

fn supervisor() -> Arc<Supervisor> {
    Arc::new(Supervisor {
        binding: binding(DUMMY, BASE, MODEL),
        lifecycle: Mutex::default(),
    })
}

fn command(instance: &str, kind: &str) -> Value {
    let mut command =
        json!({"type":kind, "instanceId":instance, "requestId":REQUEST, "revision":1});
    if kind != "configure" {
        command["runId"] = json!(RUN);
    }
    command
}

fn ack(instance: &str, kind: &str) -> Value {
    let mut ack = command(instance, kind);
    ack["type"] = json!("ack");
    ack["command"] = json!(kind);
    ack
}

fn terminal(instance: &str, reason: &str) -> Value {
    json!({"type":"agent_end", "instanceId":instance, "runId":RUN,
        "revision":1, "stopReason":reason, "hadToolError":false})
}

fn read(value: Value) -> Outcome<Event> {
    read_event(&mut Cursor::new(format!("{value}\n")))
}

#[test]
fn invalid_binding_does_not_start() {
    let supervisor = Arc::new(Supervisor {
        binding: Err(PiCode::NoKey),
        lifecycle: Mutex::default(),
    });
    let result = supervisor.start(|_, _| panic!("no spawn"), Box::new(|_| panic!("no events")));
    assert!(matches!(result, Err(PiCode::NoKey)));
    assert_eq!(json!(PiCode::NoKey), "NO_KEY");
    assert_eq!(json!(PiCode::Protocol), "PROTOCOL");
    for key in [
        "",
        "ollama",
        "trailing ",
        "a b",
        "a\nb",
        "\u{00a0}",
        &"s".repeat(4097),
    ] {
        assert_eq!(binding(key, BASE, MODEL).err(), Some(PiCode::NoKey));
    }
    for key in ["example", "flash"] {
        assert_eq!(binding(key, BASE, MODEL).err(), Some(PiCode::Echo));
    }
    assert_eq!(binding(DUMMY, BASE, "other").err(), Some(PiCode::Profile));
}

#[test]
fn only_exact_canonical_https_dns_routes_are_allowed() {
    for base in [
        "https://example.invalid",
        "http://example.invalid/v1",
        "https://user:pass@example.invalid/v1",
        "https://@example.invalid/v1",
        "https://example.invalid/v1/",
        "https://example.invalid//v1",
        "https://example.invalid/a/../v1",
        "https://example.invalid/./v1",
        "https://example.invalid/v%31",
        "https://example.invalid/v1?",
        "https://example.invalid/v1#fragment",
        "https://example.invalid/v1?x=y",
        "https://example.invalid:443/v1",
        "https://example.invalid:0/v1",
        "https://example.invalid:65536/v1",
        "https://example.invalid:081/v1",
        "https://Example.invalid/v1",
        "https://example.1test/v1",
        "https://example.invalid./v1",
        "https://-example.invalid/v1",
        "https://example-.invalid/v1",
        "https://localhost/v1",
        "https://127.0.0.1/v1",
        "https://[::1]/v1",
        "https://exa_mple.invalid/v1",
        "https://example.invalid/v1\\x",
        "https://example.invalid/v1:x",
        "https://example.invalid/λ",
        &format!("https://{}.invalid/v1", "a".repeat(64)),
        &format!("{BASE}{}", "a".repeat(2048)),
    ] {
        assert_eq!(
            binding(DUMMY, base, MODEL).err(),
            Some(PiCode::Profile),
            "{base}"
        );
    }
    for base in [BASE, "https://example-2.invalid:8888/custom_./api~test/v1"] {
        let profile = binding(DUMMY, base, MODEL).unwrap().profile;
        assert_eq!(json!(profile), json!({"baseUrl":base, "model":MODEL}));
    }
}

#[test]
fn command_frames_are_single_typed_records_without_route_or_credential_fields() {
    let frame = command(INSTANCE, "configure");
    let encoded = frame.to_string();
    for bad in [
        format!("{encoded}\n"),
        format!("\r{encoded}"),
        format!("{encoded}{encoded}"),
        encoded.replacen('{', "{\"revision\":99,", 1),
        encoded.replacen(REQUEST, &REQUEST.to_uppercase(), 1),
        encoded.replacen("4ccd", "1ccd", 1),
        encoded.replacen("b8d2", "78d2", 1),
        "[]".into(),
        r#"{"configure":null}"#.into(),
    ] {
        assert_eq!(
            Command::parse(INSTANCE, &bad).unwrap_err(),
            PiCode::Protocol
        );
    }
    for (field, value) in [
        ("runId", json!(RUN)),
        ("runId", Value::Null),
        ("type", json!("prompt")),
        ("type", json!({"configure":null})),
        ("apiKey", json!(DUMMY)),
        ("baseUrl", json!(BASE)),
        ("revision", json!(0)),
        ("revision", json!(9_007_199_254_740_992_u64)),
        ("revision", json!("1")),
        ("revision", json!(1.5)),
        ("revision", json!(true)),
        ("instanceId", json!(INSTANCE.to_uppercase())),
        ("requestId", json!("invalid")),
    ] {
        let mut bad = frame.clone();
        bad[field] = value;
        assert_eq!(
            Command::parse(INSTANCE, &bad.to_string()).unwrap_err(),
            PiCode::Protocol,
            "{field}"
        );
    }
    assert_eq!(
        Command::parse(&"0".repeat(32), &encoded).unwrap_err(),
        PiCode::Stale
    );
    let padded = format!("{encoded}{}", " ".repeat(FRAME_LIMIT - encoded.len()));
    let parsed = Command::parse(INSTANCE, &padded).unwrap();
    assert_eq!(parsed.line().unwrap().len(), encoded.len() + 1);
    assert_eq!(
        Command::parse(INSTANCE, &(padded + " ")).unwrap_err(),
        PiCode::Limit
    );
    for kind in ["check", "abort"] {
        let mut check = command(INSTANCE, kind);
        check["runId"] = json!("invalid");
        assert_eq!(
            Command::parse(INSTANCE, &check.to_string()).unwrap_err(),
            PiCode::Protocol
        );
        check.as_object_mut().unwrap().remove("runId");
        assert_eq!(
            Command::parse(INSTANCE, &check.to_string()).unwrap_err(),
            PiCode::Protocol
        );
    }
}

#[test]
fn stdout_is_bounded_before_lf_and_rejects_ambiguous_or_truncated_frames() {
    let record = ack(INSTANCE, "configure").to_string();
    let padded = format!("{record}{}\n", " ".repeat(FRAME_LIMIT - record.len()));
    assert!(read_event(&mut Cursor::new(padded)).is_ok());
    let mut oversized = Cursor::new("x".repeat(FRAME_LIMIT * 2));
    assert_eq!(read_event(&mut oversized).unwrap_err(), PiCode::Limit);
    assert_eq!(oversized.position(), (FRAME_LIMIT + 1) as u64);
    assert_eq!(read_event(&mut Cursor::new(b"")).unwrap_err(), PiCode::Exit);
    for invalid in [
        record.clone(),
        format!("{record}\r\n"),
        "\n".into(),
        "[]\n".into(),
        format!("{}\n", record.replacen('{', "{\"type\":\"ack\",", 1)),
        format!("{}\n", record.replacen('{', "{\"command\":\"check\",", 1)),
        format!("{}\n", record.replacen('{', "{\"runId\":null,", 1)),
    ] {
        assert_eq!(
            read_event(&mut Cursor::new(invalid)).unwrap_err(),
            PiCode::Protocol
        );
    }
    assert_eq!(
        read_event(&mut Cursor::new(b"\xff\n")).unwrap_err(),
        PiCode::Protocol
    );
    for (field, value) in [
        ("code", Value::Null),
        ("code", json!("OTHER")),
        ("stopReason", json!("wrong")),
        ("stopReason", json!({"stop":null})),
        ("hadToolError", json!(0)),
        ("text", json!(DUMMY)),
    ] {
        let mut end = terminal(INSTANCE, "stop");
        end[field] = value;
        assert_eq!(read(end).unwrap_err(), PiCode::Protocol);
    }
}

fn pending(kind: &str) -> Correlation {
    let mut ledger = Correlation::default();
    let message = Command::parse(INSTANCE, &command(INSTANCE, kind).to_string()).unwrap();
    ledger.reserve(message).unwrap();
    ledger
}

#[test]
fn acknowledgements_errors_and_terminal_events_require_exact_current_calls() {
    let valid_ack = read(ack(INSTANCE, "check")).unwrap();
    let mut ledger = pending("check");
    ledger.accept(INSTANCE, &valid_ack).unwrap();
    let end = read(terminal(INSTANCE, "stop")).unwrap();
    ledger.accept(INSTANCE, &end).unwrap();
    assert_eq!(ledger.accept(INSTANCE, &end), Err(PiCode::Protocol));
    assert_eq!(ledger.accept(INSTANCE, &valid_ack), Err(PiCode::Protocol));
    let err =
        read(json!({"type":"error", "instanceId":INSTANCE, "requestId":REQUEST, "code":"BUSY"}))
            .unwrap();
    let mut ledger = pending("abort");
    ledger.accept(INSTANCE, &err).unwrap();
    assert_eq!(ledger.accept(INSTANCE, &err), Err(PiCode::Protocol));
    for (field, value) in [
        ("instanceId", json!("0".repeat(32))),
        ("runId", json!(REQUEST)),
        ("requestId", json!(RUN)),
        ("revision", json!(2)),
        ("command", json!("abort")),
    ] {
        let mut bad = ack(INSTANCE, "check");
        bad[field] = value;
        assert_eq!(
            pending("check").accept(INSTANCE, &read(bad).unwrap()),
            Err(PiCode::Protocol)
        );
    }
    for (field, value) in [
        ("instanceId", json!("0".repeat(32))),
        ("revision", json!(2)),
        ("runId", json!(REQUEST)),
        ("hadToolError", json!(true)),
        ("code", json!("PROVIDER")),
    ] {
        let mut ledger = pending("check");
        ledger.accept(INSTANCE, &valid_ack).unwrap();
        let mut bad = terminal(INSTANCE, "stop");
        bad[field] = value;
        assert_eq!(
            ledger.accept(INSTANCE, &read(bad).unwrap()),
            Err(PiCode::Protocol)
        );
    }
    for reason in ["length", "aborted", "error"] {
        let mut ledger = pending("check");
        ledger.accept(INSTANCE, &valid_ack).unwrap();
        let mut end = terminal(INSTANCE, reason);
        end["code"] = json!("TIMEOUT");
        let event = read(end.clone()).unwrap();
        ledger.accept(INSTANCE, &event).unwrap();
        assert_eq!(json!(event), end);
    }
}

mod children;
