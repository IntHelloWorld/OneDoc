use super::*;
use serde_json::{json, Value};

const ID: &str = "4efde563-ecb5-4725-8015-77eb2747179a";
const OTHER: &str = "10000000-0000-4000-8000-000000000000";
const KEY: &str = "test-token-never-send-as-context";

fn envelope() -> Value {
    json!({"request":{
        "requestId": ID,
        "endpoint": "https://api.example.org/compatible-mode/v1/",
        "model": "qwen-plus",
        "apiKey": KEY,
        "system": "仅返回 JSON。保留正文角色。",
        "user": "第一行\n第二行\tA < B，原文 $(literal)"
    }})
}

fn response(content: &str) -> Value {
    json!({
        "id":"generated",
        "choices":[{"index":0, "finish_reason":"stop",
            "message":{"role":"assistant","content":content, "refusal":null}}],
        "usage":{"total_tokens":25}
    })
}

fn prepare(input: &Value) -> Outcome<protocol::Post> {
    protocol::parse(input)?.prepare()
}

#[test]
fn endpoints_keep_credentials_out_of_urls_and_restrict_http_to_literal_loopback() {
    for valid in [
        "https://api.example.org/compatible-mode/v1/",
        "https://example.org:8443",
        "https://[2001:db8::1]/v1",
        "http://localhost",
        "http://127.0.0.1:12345/v1",
        "http://[::1]:8000/api/v1/",
    ] {
        let mut input = envelope();
        input["request"]["endpoint"] = json!(valid);
        let post = prepare(&input).unwrap();
        assert_eq!(
            post.url,
            format!("{}/chat/completions", valid.trim_end_matches('/'))
        );
    }
    for invalid in [
        "http://example.org/v1",
        "HTTP://localhost",
        "http://localhost.evil.test/v1",
        "http://127.1",
        "http://127.000.000.001",
        "http://127.0.0.2",
        "http://127.0.0.1.",
        "http://0x7f000001",
        "http://2130706433",
        "http://[::ffff:127.0.0.1]",
        "http://localhost@evil.test",
        "http://user:token@localhost:8000",
        "http://localhost:8000\\@evil.test",
        "https://user:password@provider.test/v1",
        "https://example.org?key=token",
        "https://example.org/#fragment",
        "https://example.org/v1//",
        "https://example.org/%2f",
        "https://example.org/../v1",
        "https://example.org/./v1",
        "https://example.org:0",
        "https://example.org:65536",
        "https://example.org/v1\r\nAuthorization: other",
        "https:///bad",
        "file:///example",
        "http://[::1]@evil.test",
        "http://[::1]:",
        "http://localhost%00.example",
        " http://127.0.0.1",
        "http://127.0.0.1\n",
        "http://localHost",
        "https://foo..example",
    ] {
        let mut input = envelope();
        input["request"]["endpoint"] = json!(invalid);
        assert_eq!(prepare(&input).err(), Some(INPUT), "{invalid}");
    }
}

#[test]
fn invalid_envelopes_and_credential_echoes_are_rejected_before_transport() {
    for invalid in [json!([]), json!({"request":[]}), json!({"request":null})] {
        assert_eq!(prepare(&invalid).err(), Some(INPUT));
    }
    let mut extra = envelope();
    extra["path"] = json!("hidden");
    assert_eq!(prepare(&extra).err(), Some(INPUT));
    for (field, value) in [
        ("requestId", json!(ID.to_uppercase())),
        ("requestId", json!("x")),
        ("model", json!(" ")),
        ("model", json!("model\ninjection")),
        ("model", json!("a".repeat(257))),
        ("apiKey", Value::Null),
        ("apiKey", json!("")),
        ("apiKey", json!("test\r\nX: value")),
        ("apiKey", json!("token=extra")),
        ("apiKey", json!("key with spaces")),
        ("apiKey", json!("k".repeat(4097))),
        ("system", json!("s".repeat(32 * 1024 + 1))),
        ("user", json!("a".repeat(512 * 1024 + 1))),
        ("user", json!(" ")),
        ("user", json!("text\u{0}")),
        ("tools", json!("untrusted")),
    ] {
        let mut input = envelope();
        input["request"][field] = value;
        assert_eq!(prepare(&input).err(), Some(INPUT), "{field}");
    }
    for field in ["system", "user", "model", "endpoint"] {
        let mut input = envelope();
        input["request"][field] = if field == "endpoint" {
            json!(format!("https://example.org/{KEY}"))
        } else {
            json!(format!("prefix-{KEY}"))
        };
        assert_eq!(prepare(&input).err(), Some(CREDENTIAL));
    }
    let mut without_key = envelope();
    without_key["request"]
        .as_object_mut()
        .unwrap()
        .remove("apiKey");
    assert!(prepare(&without_key).unwrap().api_key.is_none());
}

#[test]
fn response_requires_one_final_assistant_json_object_without_tools_or_duplicate_fields() {
    let valid = response(" \n{\"blocks\":[{\"text\":\"输入\"}], \"ok\":true}\t");
    assert_eq!(
        protocol::content(valid.to_string().as_bytes(), Some(KEY)).unwrap(),
        valid["choices"][0]["message"]["content"]
    );
    for (pointer, invalid) in [
        ("/error", json!({"message":"raw provider failure"})),
        ("/choices", json!([])),
        (
            "/choices",
            json!([valid["choices"][0], valid["choices"][0]]),
        ),
        ("/choices/0/index", json!(1)),
        ("/choices/0/finish_reason", json!("length")),
        ("/choices/0/finish_reason", Value::Null),
        ("/choices/0/finish_reason", json!("tool_calls")),
        ("/choices/0/message/role", json!("tool")),
        ("/choices/0/message/content", json!([{"text":"{}"}])),
        ("/choices/0/message/content", json!("[]")),
        ("/choices/0/message/content", json!("{} {}")),
        (
            "/choices/0/message/content",
            json!("{\"blocks\":[{\"a\":1,\"\\u0061\":2}]}"),
        ),
        ("/choices/0/message/refusal", json!("no")),
    ] {
        let mut malformed = valid.clone();
        if pointer == "/error" {
            malformed["error"] = invalid;
        } else {
            *malformed.pointer_mut(pointer).unwrap() = invalid;
        }
        assert_eq!(
            protocol::content(malformed.to_string().as_bytes(), Some(KEY)),
            Err(RESPONSE)
        );
    }
    for field in ["tool_calls", "function_call", "text", "delta"] {
        let mut tools = valid.clone();
        tools["choices"][0]["message"][field] = json!([{"name":"ignored"}]);
        assert_eq!(
            protocol::content(tools.to_string().as_bytes(), None),
            Err(RESPONSE)
        );
    }
    let duplicate = valid
        .to_string()
        .replacen("\"choices\":", "\"choices\":[],\"choices\":", 1);
    assert_eq!(protocol::content(duplicate.as_bytes(), None), Err(RESPONSE));
    assert_eq!(protocol::content(&[0xff, 0xfe], None), Err(RESPONSE));
    assert_eq!(
        protocol::content(&vec![b' '; MAX_RESPONSE + 1], None),
        Err(RESPONSE)
    );
    for text in [KEY.to_owned(), KEY.replace('t', "\\u0074")] {
        let echoed = response(&format!("{{\"text\":\"{text}\"}}"));
        assert_eq!(
            protocol::content(echoed.to_string().as_bytes(), Some(KEY)),
            Err(CREDENTIAL)
        );
    }
}

#[test]
fn only_the_matching_ticket_may_cancel_and_the_slot_is_reusable() {
    let session = Session::default();
    let ticket = session.reserve(ID).unwrap();
    assert!(session.cancel(OTHER).unwrap());
    assert_eq!(session.reserve(OTHER).err(), Some(CANCELLED));
    assert!(!ticket.cancelled.load(Ordering::Acquire));
    assert_eq!(session.reserve(OTHER).err(), Some(BUSY));
    assert!(session.cancel(ID).unwrap());
    assert_eq!(
        ticket.complete(protocol::parse(&envelope()).unwrap(), TIME_LIMIT),
        Err(CANCELLED)
    );
    assert!(!session.cancel(ID).unwrap());
    let _next = session.reserve(OTHER).unwrap();
    assert!(!session.cancel(ID).unwrap());
}

#[test]
fn cancellation_can_arrive_before_reservation_and_consumes_a_single_pending_id() {
    let session = Session::default();
    assert!(session.cancel(ID).unwrap());
    assert!(session.cancel(ID).unwrap());
    assert_eq!(session.0.lock().unwrap().pending.len(), 1);
    assert_eq!(session.reserve(ID).err(), Some(CANCELLED));
    assert!(session.0.lock().unwrap().pending.is_empty());
    assert!(!session.cancel(ID).unwrap());
    let next = session.reserve(OTHER).unwrap();
    assert!(!session.cancel(ID).unwrap());
    assert!(!next.cancelled.load(Ordering::Acquire));
}

#[test]
fn unclaimed_cancellations_and_finished_ids_are_both_bounded() {
    let session = Session::default();
    let id = |i| format!("aaaaaaaa-0000-4000-8000-{i:012x}");
    for i in 0..=RECENT {
        assert!(session.cancel(&id(i)).unwrap());
    }
    assert_eq!(session.0.lock().unwrap().pending.len(), RECENT);
    drop(session.reserve(&id(0)).unwrap());
    for i in 1..=RECENT {
        assert_eq!(session.reserve(&id(i)).err(), Some(CANCELLED));
    }
    assert_eq!(session.0.lock().unwrap().finished.len(), RECENT);
    assert!(!session.cancel(&id(RECENT)).unwrap());
}

#[cfg(windows)]
mod local {
    use super::*;
    use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::time::Instant;

    fn read_request(socket: &mut TcpStream) -> (String, Value) {
        let mut reader = BufReader::new(socket);
        let mut headers = String::new();
        while !headers.ends_with("\r\n\r\n") {
            assert_ne!(reader.read_line(&mut headers).unwrap(), 0);
        }
        let length: usize = headers
            .lines()
            .find_map(|line| {
                let (key, value) = line.split_once(':')?;
                key.eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse().unwrap())
            })
            .unwrap();
        let mut body = vec![0; length];
        reader.read_exact(&mut body).unwrap();
        (headers, serde_json::from_slice(&body).unwrap())
    }

    fn run(
        mut request: Value,
        limit: Duration,
        handler: impl FnOnce(&mut TcpStream, String, Value, &Session),
    ) -> Outcome<String> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        request["request"]["endpoint"] =
            json!(format!("http://{}/v1/", listener.local_addr().unwrap()));
        let session = Session::default();
        let ticket = session.reserve(ID).unwrap();
        let input = protocol::parse(&request).unwrap();
        let start = Instant::now();
        std::thread::scope(|scope| {
            let work = scope.spawn(move || ticket.complete(input, limit));
            let mut stream = loop {
                match listener.accept() {
                    Ok((stream, _)) => break stream,
                    Err(e) if e.kind() == ErrorKind::WouldBlock && work.is_finished() => {
                        return work.join().unwrap();
                    }
                    Err(e) if e.kind() == ErrorKind::WouldBlock => {
                        assert!(start.elapsed() < limit + Duration::from_secs(3));
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(e) => panic!("local service failed: {e}"),
                }
            };
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(8)))
                .unwrap();
            stream
                .set_write_timeout(Some(Duration::from_secs(8)))
                .unwrap();
            let (headers, body) = read_request(&mut stream);
            handler(&mut stream, headers, body, &session);
            drop(stream);
            let result = work.join().unwrap();
            assert!(!session.cancel(ID).unwrap());
            assert!(session.reserve(OTHER).is_ok());
            result
        })
    }

    fn respond(stream: &mut TcpStream, status: &str, extra_headers: &str, body: &str) {
        write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n{extra_headers}\r\n{body}", body.len()).unwrap();
    }

    #[test]
    fn loopback_receives_only_the_exact_selected_context_and_bearer_header() {
        let mut request = envelope();
        request["request"]["user"] =
            json!(request["request"]["user"].as_str().unwrap().repeat(5000));
        let raw = format!(
            " \n{{ \"blocks\": [{{\"text\":\"{}\"}}] }}\t",
            "新内容".repeat(15000)
        );
        let result = run(
            request.clone(),
            Duration::from_secs(15),
            |stream, headers, body, _| {
                assert!(headers.starts_with("POST /v1/chat/completions HTTP/1.1\r\n"));
                assert!(headers.contains(&format!("Authorization: Bearer {KEY}\r\n")));
                assert!(!headers.to_lowercase().contains("cookie:"));
                assert!(!headers.to_lowercase().contains("proxy-authorization:"));
                assert_eq!(
                    body,
                    json!({
                        "model":"qwen-plus", "stream":false, "temperature":0.15,
                        "response_format":{"type":"json_object"},
                        "messages":[
                            {"role":"system","content":request["request"]["system"]},
                            {"role":"user","content":request["request"]["user"]}
                        ]
                    })
                );
                respond(stream, "200 OK", "", &response(&raw).to_string());
            },
        );
        assert_eq!(result.unwrap(), raw);
    }

    #[test]
    fn redirects_do_not_forward_the_key_or_follow_the_location() {
        let trap = TcpListener::bind("127.0.0.1:0").unwrap();
        trap.set_nonblocking(true).unwrap();
        let result = run(envelope(), Duration::from_secs(12), |stream, _, _, _| {
            let location = format!("Location: http://{}/other\r\n", trap.local_addr().unwrap());
            respond(
                stream,
                "307 Temporary Redirect",
                &location,
                "private response",
            );
        });
        assert_eq!(result, Err(HTTP));
        assert_eq!(trap.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
    }

    #[test]
    fn optional_key_is_absent_on_the_wire_and_http_errors_are_fixed_codes() {
        let mut request = envelope();
        request["request"].as_object_mut().unwrap().remove("apiKey");
        for (status, error) in [
            ("401 Unauthorized", AUTH),
            ("429 Too Many Requests", RATE_LIMIT),
            ("500 Internal Server Error", HTTP),
        ] {
            let result = run(
                request.clone(),
                Duration::from_secs(12),
                |stream, headers, _, _| {
                    assert!(!headers.to_ascii_lowercase().contains("authorization:"));
                    respond(
                        stream,
                        status,
                        "WWW-Authenticate: Basic realm=\"test\"\r\n",
                        "untrusted diagnostic",
                    );
                },
            );
            assert_eq!(result, Err(error));
        }
    }

    #[test]
    fn response_limit_is_enforced_with_and_without_a_declared_size() {
        for declared in [true, false] {
            let result = run(envelope(), Duration::from_secs(12), |stream, _, _, _| {
                let size = MAX_RESPONSE + 1;
                if declared {
                    write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {size}\r\n\r\n").unwrap();
                } else {
                    write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n{size:x}\r\n"
                    )
                    .unwrap();
                    stream.write_all(&vec![b'x'; size]).unwrap();
                }
            });
            assert_eq!(result, Err(RESPONSE));
        }
    }

    fn assert_peer_closed(stream: &mut TcpStream) {
        match stream.read(&mut [0]) {
            Ok(0) => {}
            Err(e)
                if matches!(
                    e.kind(),
                    ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted
                ) => {}
            other => panic!("worker did not close the connection: {other:?}"),
        }
    }

    #[test]
    fn cancellation_closes_an_active_transfer_and_releases_the_session() {
        let result = run(
            envelope(),
            Duration::from_secs(15),
            |stream, _, _, session| {
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: 8000\r\n\r\nincomplete"
                )
                .unwrap();
                assert_eq!(session.reserve(OTHER).err(), Some(BUSY));
                assert!(session.cancel(OTHER).unwrap());
                assert_eq!(session.reserve(OTHER).err(), Some(CANCELLED));
                assert!(session.cancel(ID).unwrap());
                assert_peer_closed(stream);
            },
        );
        assert_eq!(result, Err(CANCELLED));
    }

    #[test]
    fn hung_server_is_unblocked_by_the_wall_deadline_and_disconnect_is_safe() {
        let timeout = run(envelope(), Duration::from_secs(3), |stream, _, _, _| {
            assert_peer_closed(stream);
        });
        assert_eq!(timeout, Err(TIMEOUT));
        let disconnected = run(envelope(), Duration::from_secs(12), |_, _, _, _| {});
        assert_eq!(disconnected, Err(CONNECTION));
    }
}
