use super::*;

const CALL: &str = "df2acbab-8f1a-456a-8f8b-ed4854a3970c";

fn prompt() -> Value {
    let mut input = command(INSTANCE, "prompt");
    input["instruction"] = json!("Locate the repeated count");
    input["material"] = json!("");
    input["scope"] = json!("selection");
    input
}

fn request() -> Value {
    json!({"type":"tool_request", "instanceId":INSTANCE, "runId":RUN, "revision":1,
        "callId":CALL, "name":"search", "argumentsJson":r#"{"query":"40"}"#})
}

fn result() -> Value {
    let mut input = command(INSTANCE, "tool_result");
    input["name"] = json!("search");
    input["callId"] = json!(CALL);
    input["isError"] = json!(false);
    input["resultJson"] = json!(r#"{"matches":[]}"#);
    input
}

fn delivery(input: &Value) -> Value {
    json!({"type":"ack", "command":"tool_result", "instanceId":INSTANCE, "requestId":input["requestId"],
        "runId":RUN, "revision":1, "name":input["name"], "callId":input["callId"]})
}

fn turn(index: u8) -> Value {
    json!({"type":"turn_end", "instanceId":INSTANCE, "runId":RUN, "revision":1, "turn":index})
}

fn end(reason: &str, turns: u8) -> Value {
    let mut value = terminal(INSTANCE, reason);
    value["turns"] = json!(turns);
    if reason == "stop" {
        value["answer"] = json!("The payment row has 40 passes.");
    }
    value
}

fn send(ledger: &mut Correlation, value: Value) -> Outcome<()> {
    let command = Command::parse(INSTANCE, &value.to_string())?;
    assert_eq!(
        serde_json::from_slice::<Value>(&command.line()?).unwrap(),
        value
    );
    ledger.reserve(command)
}

fn receive(ledger: &mut Correlation, value: Value) -> Outcome<()> {
    let mut event = read(value.clone())?;
    assert_eq!(json!(event), value);
    ledger.accept(INSTANCE, &mut event)
}

fn active() -> Correlation {
    with_scope("selection")
}

fn with_scope(scope: &str) -> Correlation {
    let mut ledger = configured();
    let mut input = prompt();
    input["scope"] = json!(scope);
    send(&mut ledger, input).unwrap();
    receive(&mut ledger, ack(INSTANCE, "prompt")).unwrap();
    ledger
}

fn complete_call(ledger: &mut Correlation, name: &str, error: bool) {
    let call = Uuid::new_v4().to_string();
    let mut req = request();
    req["callId"] = json!(call);
    req["name"] = json!(name);
    req["argumentsJson"] = json!("{}");
    receive(ledger, req).unwrap();
    let mut reply = result();
    reply["requestId"] = json!(Uuid::new_v4().to_string());
    reply["isError"] = json!(error);
    reply["callId"] = json!(call);
    reply["name"] = json!(name);
    send(ledger, reply.clone()).unwrap();
    receive(ledger, delivery(&reply)).unwrap();
}

#[test]
fn prompt_and_tool_result_are_strict_and_count_utf8_bytes() {
    for (field, value) in [
        ("instruction", json!("\u{feff}\n ")),
        ("material", json!("a\0b")),
        ("scope", json!("other")),
        ("scope", json!(false)),
        ("apiKey", json!("unused")),
        ("name", json!("search")),
        ("callId", json!(CALL)),
        ("revision", json!("1")),
    ] {
        let mut input = prompt();
        input[field] = value;
        assert_eq!(
            send(&mut configured(), input),
            Err(PiCode::Protocol),
            "{field}"
        );
    }
    for field in ["instruction", "material"] {
        let mut input = prompt();
        input["scope"] = json!("document");
        input[field] = json!("字".repeat(2730) + "ab");
        send(&mut configured(), input.clone()).unwrap();
        input[field] = json!("字".repeat(2731));
        assert_eq!(send(&mut configured(), input), Err(PiCode::Limit));
    }
    for (field, value) in [
        ("callId", json!("old")),
        ("name", json!("write_file")),
        ("isError", json!("false")),
        ("isError", json!(1)),
        ("isError", Value::Null),
        ("resultJson", json!({"matches":[]})),
        ("instruction", json!("extra")),
    ] {
        let mut reply = result();
        reply[field] = value;
        assert_eq!(send(&mut configured(), reply), Err(PiCode::Protocol));
    }
}

const WRITE_TOOLS: [&str; 4] = ["insert_blocks", "edit_text", "edit_table", "delete_blocks"];

#[test]
fn only_acknowledged_write_prompts_can_mix_staging_and_read_tools() {
    for scope in ["append", "edit_selection", "edit_document"] {
        let mut ledger = configured();
        let mut input = prompt();
        input["scope"] = json!(scope);
        send(&mut ledger, input).unwrap();
        for name in WRITE_TOOLS {
            let mut early = request();
            early["name"] = json!(name);
            assert_eq!(receive(&mut ledger, early), Err(PiCode::Protocol));
        }
        receive(&mut ledger, ack(INSTANCE, "prompt")).unwrap();
        complete_call(&mut ledger, "insert_blocks", false);
        receive(&mut ledger, turn(1)).unwrap();
        for name in ["get_outline", "search", "read_blocks"] {
            complete_call(&mut ledger, name, false);
        }
        receive(&mut ledger, turn(2)).unwrap();
        complete_call(&mut ledger, "edit_text", false);
        complete_call(&mut ledger, "edit_table", false);
        complete_call(&mut ledger, "delete_blocks", false);
        receive(&mut ledger, turn(3)).unwrap();
        receive(&mut ledger, turn(4)).unwrap();
        receive(&mut ledger, end("stop", 4)).unwrap();
    }
}

#[test]
fn read_only_prompts_and_checks_reject_staging_and_scope_injection() {
    for name in WRITE_TOOLS {
        let mut write = request();
        write["name"] = json!(name);
        let mut check = pending("check");
        receive(&mut check, ack(INSTANCE, "check")).unwrap();
        assert_eq!(receive(&mut check, write.clone()), Err(PiCode::Protocol));
        for scope in ["selection", "document"] {
            let mut ledger = with_scope(scope);
            assert_eq!(receive(&mut ledger, write.clone()), Err(PiCode::Protocol));
            receive(&mut ledger, request()).unwrap();
            let mut forged = result();
            forged["name"] = json!(name);
            assert_eq!(send(&mut ledger, forged), Err(PiCode::Stale));
        }
    }
    for mut forged in [ack(INSTANCE, "prompt"), request(), delivery(&result())] {
        forged["scope"] = json!("edit_document");
        assert_eq!(read(forged).unwrap_err(), PiCode::Protocol);
    }
    for mut forged in [command(INSTANCE, "check"), result()] {
        forged["scope"] = json!("append");
        assert_eq!(send(&mut configured(), forged), Err(PiCode::Protocol));
    }
}

#[test]
fn table_and_deletion_cannot_trade_a_result_or_ack_for_the_same_call_id() {
    for (name, other) in [
        ("edit_table", "delete_blocks"),
        ("delete_blocks", "edit_table"),
    ] {
        let mut ledger = with_scope("edit_document");
        let mut write = request();
        write["name"] = json!(name);
        receive(&mut ledger, write).unwrap();
        let mut reply = result();
        reply["name"] = json!(other);
        assert_eq!(send(&mut ledger, reply.clone()), Err(PiCode::Stale));
        reply["name"] = json!(name);
        send(&mut ledger, reply.clone()).unwrap();
        let mut forged = delivery(&reply);
        forged["name"] = json!(other);
        assert_eq!(receive(&mut ledger, forged), Err(PiCode::Protocol));
        assert_eq!(receive(&mut ledger, turn(1)), Err(PiCode::Protocol));
    }
}

#[test]
fn a_failed_staged_change_prevents_a_successful_terminal_after_an_insertion() {
    for name in ["edit_text", "edit_table", "delete_blocks"] {
        let mut ledger = with_scope("edit_selection");
        complete_call(&mut ledger, "insert_blocks", false);
        complete_call(&mut ledger, name, true);
        receive(&mut ledger, turn(1)).unwrap();
        receive(&mut ledger, turn(2)).unwrap();
        assert_eq!(receive(&mut ledger, end("stop", 2)), Err(PiCode::Protocol));
        let mut failure = end("error", 2);
        failure["hadToolError"] = json!(true);
        failure["code"] = json!("PROVIDER");
        receive(&mut ledger, failure).unwrap();
    }
}

#[test]
fn a_rejected_or_cancelled_write_grant_never_leaks_to_the_next_prompt() {
    for rejected in [true, false] {
        let mut ledger = configured();
        let mut first = prompt();
        first["scope"] = json!("edit_document");
        send(&mut ledger, first.clone()).unwrap();
        if rejected {
            let denial = json!({"type":"error","instanceId":INSTANCE,
                "requestId":first["requestId"],"code":"STALE"});
            receive(&mut ledger, denial).unwrap();
        } else {
            receive(&mut ledger, ack(INSTANCE, "prompt")).unwrap();
            complete_call(&mut ledger, "insert_blocks", false);
            send(&mut ledger, command(INSTANCE, "abort")).unwrap();
            receive(&mut ledger, ack(INSTANCE, "abort")).unwrap();
            receive(&mut ledger, end("aborted", 0)).unwrap();
        }
        let mut next = prompt();
        let mut accepted = ack(INSTANCE, "prompt");
        for value in [&mut next, &mut accepted] {
            value["requestId"] = json!(CALL);
            value["runId"] = json!(ABORT_ID);
        }
        send(&mut ledger, next).unwrap();
        receive(&mut ledger, accepted).unwrap();
        let mut write = request();
        write["runId"] = json!(ABORT_ID);
        write["name"] = json!("edit_text");
        assert_eq!(receive(&mut ledger, write), Err(PiCode::Protocol));
    }
}

#[test]
fn inner_json_is_a_bounded_object_without_duplicate_members() {
    let at_limit = format!(r#"{{"value":"{}"}}"#, "x".repeat(128 * 1024 - 12));
    assert_eq!(at_limit.len(), 128 * 1024);
    let mut req = request();
    let mut reply = result();
    req["argumentsJson"] = json!(at_limit);
    reply["resultJson"] = json!(at_limit);
    let mut ledger = active();
    receive(&mut ledger, req.clone()).unwrap();
    send(&mut ledger, reply.clone()).unwrap();
    for (bad, code) in [
        ("[]", PiCode::Protocol),
        ("null", PiCode::Protocol),
        ("{\"quoted\":\"", PiCode::Protocol),
        (r#"{"query":"x","qu\u0065ry":"y"}"#, PiCode::Protocol),
        (r#"{"a":[{"x":1,"x":2}]}"#, PiCode::Protocol),
        (r#"{"x":1e999}"#, PiCode::Protocol),
        (&(at_limit + " "), PiCode::Limit),
    ] {
        req["argumentsJson"] = json!(bad);
        reply["resultJson"] = json!(bad);
        assert_eq!(read(req.clone()).unwrap_err(), code);
        assert_eq!(send(&mut configured(), reply.clone()), Err(code));
    }
}

#[test]
fn no_prompt_without_configuration_no_host_call_before_ack_and_no_replay() {
    let mut ledger = Correlation::default();
    assert_eq!(send(&mut ledger, prompt()), Err(PiCode::Stale));
    send(&mut ledger, command(INSTANCE, "configure")).unwrap();
    assert_eq!(send(&mut ledger, prompt()), Err(PiCode::Stale));
    receive(&mut ledger, ack(INSTANCE, "configure")).unwrap();
    let mut stale = command(INSTANCE, "configure");
    stale["requestId"] = json!(CALL);
    assert_eq!(send(&mut ledger, stale.clone()), Err(PiCode::Stale));
    send(&mut ledger, prompt()).unwrap();
    assert_eq!(receive(&mut ledger, request()), Err(PiCode::Protocol));
    stale["revision"] = json!(2);
    assert_eq!(send(&mut ledger, stale), Err(PiCode::Busy));
    receive(&mut ledger, ack(INSTANCE, "prompt")).unwrap();
    assert_eq!(
        send(&mut ledger, command(INSTANCE, "check")),
        Err(PiCode::Busy)
    );
    receive(&mut ledger, turn(1)).unwrap();
    receive(&mut ledger, end("stop", 1)).unwrap();
    assert_eq!(send(&mut ledger, prompt()), Err(PiCode::Stale));
    assert_eq!(
        send(&mut ledger, command(INSTANCE, "check")),
        Err(PiCode::Stale)
    );
    assert_eq!(receive(&mut ledger, request()), Err(PiCode::Protocol));
}

#[test]
fn host_calls_results_and_acks_are_bound_to_one_open_call() {
    let mut ledger = active();
    assert_eq!(send(&mut ledger, result()), Err(PiCode::Stale));
    receive(&mut ledger, request()).unwrap();
    assert_eq!(receive(&mut ledger, request()), Err(PiCode::Protocol));
    assert_eq!(receive(&mut ledger, turn(1)), Err(PiCode::Protocol));
    for (field, value) in [
        ("instanceId", json!("f".repeat(32))),
        ("revision", json!(2)),
        ("runId", json!(CALL)),
        ("callId", json!(REQUEST)),
        ("name", json!("read_blocks")),
    ] {
        let mut stale = result();
        stale[field] = value.clone();
        assert_eq!(send(&mut ledger, stale), Err(PiCode::Stale));
        let mut stream = active();
        receive(&mut stream, request()).unwrap();
        send(&mut stream, result()).unwrap();
        let mut bad = delivery(&result());
        bad[field] = value;
        assert_eq!(receive(&mut stream, bad), Err(PiCode::Protocol));
    }
    send(&mut ledger, result()).unwrap();
    let mut duplicate = result();
    duplicate["requestId"] = json!(CALL);
    assert_eq!(send(&mut ledger, duplicate), Err(PiCode::Stale));
    assert_eq!(receive(&mut ledger, turn(1)), Err(PiCode::Protocol));
    receive(&mut ledger, delivery(&result())).unwrap();
    assert_eq!(receive(&mut ledger, request()), Err(PiCode::Protocol));
    assert_eq!(
        receive(&mut ledger, delivery(&result())),
        Err(PiCode::Protocol)
    );
}

#[test]
fn sequential_calls_and_tool_free_final_turn_allow_one_answer() {
    let mut ledger = active();
    complete_call(&mut ledger, "get_outline", false);
    complete_call(&mut ledger, "read_blocks", false);
    receive(&mut ledger, turn(1)).unwrap();
    complete_call(&mut ledger, "search", false);
    receive(&mut ledger, turn(2)).unwrap();
    assert_eq!(receive(&mut ledger, end("stop", 2)), Err(PiCode::Protocol));
    receive(&mut ledger, turn(3)).unwrap();
    let mut answer = end("stop", 3);
    answer["inputTokens"] = json!(2147483647);
    answer["outputTokens"] = json!(0);
    receive(&mut ledger, answer.clone()).unwrap();
    assert_eq!(receive(&mut ledger, answer), Err(PiCode::Protocol));
}

#[test]
fn failed_host_tool_cannot_disappear_from_the_terminal_status() {
    let mut ledger = active();
    complete_call(&mut ledger, "read_blocks", true);
    complete_call(&mut ledger, "search", false);
    receive(&mut ledger, turn(1)).unwrap();
    receive(&mut ledger, turn(2)).unwrap();
    assert_eq!(receive(&mut ledger, end("stop", 2)), Err(PiCode::Protocol));
    let mut failure = end("error", 2);
    assert_eq!(receive(&mut ledger, failure.clone()), Err(PiCode::Protocol));
    failure["code"] = json!("PROTOCOL");
    failure["hadToolError"] = json!(true);
    receive(&mut ledger, failure).unwrap();
}

#[test]
fn interrupted_calls_release_the_run_and_cannot_deliver_a_late_result() {
    for waiting_for_ack in [false, true] {
        let mut ledger = active();
        receive(&mut ledger, request()).unwrap();
        if waiting_for_ack {
            send(&mut ledger, result()).unwrap();
        }
        send(&mut ledger, command(INSTANCE, "abort")).unwrap();
        assert_eq!(send(&mut ledger, result()), Err(PiCode::Stale));
        if waiting_for_ack {
            receive(&mut ledger, delivery(&result())).unwrap();
        }
        receive(&mut ledger, ack(INSTANCE, "abort")).unwrap();
        receive(&mut ledger, end("aborted", 0)).unwrap();
        assert_eq!(send(&mut ledger, result()), Err(PiCode::Stale));
        assert_eq!(receive(&mut ledger, request()), Err(PiCode::Protocol));
    }
    let mut ledger = active();
    receive(&mut ledger, request()).unwrap();
    send(&mut ledger, result()).unwrap();
    receive(&mut ledger, end("error", 0)).unwrap();
    let error = json!({"type":"error","requestId":result()["requestId"],"instanceId":INSTANCE,"code":"STALE"});
    receive(&mut ledger, error.clone()).unwrap();
    assert_eq!(receive(&mut ledger, error), Err(PiCode::Protocol));
    let mut next = command(INSTANCE, "check");
    next["runId"] = json!(CALL);
    send(&mut ledger, next).unwrap();
}

#[test]
fn limits_do_not_permit_skipped_turns_or_excess_calls() {
    let mut ledger = active();
    assert_eq!(receive(&mut ledger, turn(2)), Err(PiCode::Protocol));
    for _ in 0..16 {
        complete_call(&mut ledger, "search", false);
    }
    assert_eq!(receive(&mut ledger, request()), Err(PiCode::Limit));
    let mut ledger = active();
    for index in 1..8 {
        complete_call(&mut ledger, "read_blocks", false);
        receive(&mut ledger, turn(index)).unwrap();
    }
    receive(&mut ledger, turn(8)).unwrap();
    assert_eq!(receive(&mut ledger, turn(9)), Err(PiCode::Protocol));
    assert_eq!(receive(&mut ledger, request()), Err(PiCode::Protocol));
    receive(&mut ledger, end("stop", 8)).unwrap();
}

#[test]
fn only_clean_prompt_stops_can_include_a_bounded_nonempty_answer() {
    let mut ledger = active();
    assert_eq!(receive(&mut ledger, end("stop", 0)), Err(PiCode::Protocol));
    receive(&mut ledger, turn(1)).unwrap();
    assert_eq!(
        receive(&mut ledger, terminal(INSTANCE, "stop")),
        Err(PiCode::Protocol)
    );
    for (field, value) in [
        ("answer", json!(" ")),
        ("answer", json!("\u{feff}")),
        ("answer", json!("x\0y")),
        ("answer", json!(" padded ")),
        ("answer", Value::Null),
        ("inputTokens", json!(2147483648_u32)),
        ("outputTokens", json!(-1)),
        ("turns", json!(2)),
        ("turns", json!(9)),
        ("code", json!("LIMIT")),
        ("stopReason", json!("aborted")),
        ("hadToolError", json!(true)),
    ] {
        let mut bad = end("stop", 1);
        bad[field] = value;
        assert_eq!(receive(&mut ledger, bad), Err(PiCode::Protocol));
    }
    let mut large = end("stop", 1);
    large["answer"] = json!("字".repeat(10923));
    assert_eq!(receive(&mut ledger, large), Err(PiCode::Limit));
    let mut valid = end("stop", 1);
    valid["answer"] = json!("字".repeat(10922) + "xx");
    receive(&mut ledger, valid).unwrap();
    let mut check = pending("check");
    receive(&mut check, ack(INSTANCE, "check")).unwrap();
    assert_eq!(receive(&mut check, request()), Err(PiCode::Protocol));
    assert_eq!(receive(&mut check, turn(1)), Err(PiCode::Protocol));
    assert_eq!(receive(&mut check, end("stop", 1)), Err(PiCode::Protocol));
}

#[test]
fn abort_ack_and_rejected_delivery_settle_only_their_original_requests() {
    let mut ledger = active();
    receive(&mut ledger, request()).unwrap();
    send(&mut ledger, result()).unwrap();
    send(&mut ledger, command(INSTANCE, "abort")).unwrap();
    receive(&mut ledger, ack(INSTANCE, "abort")).unwrap();
    receive(&mut ledger, end("aborted", 0)).unwrap();
    let reject = json!({"type":"error", "requestId":result()["requestId"],"instanceId":INSTANCE,"code":"STALE"});
    receive(&mut ledger, reject.clone()).unwrap();
    assert_eq!(
        receive(&mut ledger, delivery(&result())),
        Err(PiCode::Protocol)
    );

    let mut ledger = active();
    receive(&mut ledger, request()).unwrap();
    send(&mut ledger, result()).unwrap();
    receive(&mut ledger, reject).unwrap();
    let mut replacement = result();
    replacement["requestId"] = json!(Uuid::new_v4().to_string());
    assert_eq!(send(&mut ledger, replacement), Err(PiCode::Stale));
    assert_eq!(receive(&mut ledger, end("stop", 0)), Err(PiCode::Protocol));
    send(&mut ledger, command(INSTANCE, "abort")).unwrap();
    receive(&mut ledger, ack(INSTANCE, "abort")).unwrap();
    receive(&mut ledger, end("aborted", 0)).unwrap();
}

#[test]
fn request_replay_memory_has_a_hard_cap_without_evicting_early_ids() {
    let mut ledger = Correlation::default();
    for revision in 1..=65_536 {
        let id = if revision == 1 {
            REQUEST.into()
        } else {
            format!("{revision:08x}-5db4-4ccd-b8d2-9d92077f3947")
        };
        let command = Command {
            instance_id: INSTANCE.into(),
            request_id: id.clone(),
            revision,
            run_id: None,
            action: protocol::Action::Configure {},
        };
        ledger.reserve(command).unwrap();
        ledger
            .accept(
                INSTANCE,
                &mut Event::Ack {
                    instance_id: INSTANCE.into(),
                    request_id: id,
                    revision,
                    run_id: None,
                    command: protocol::Kind::Configure,
                    name: None,
                    call_id: None,
                },
            )
            .unwrap();
    }
    let mut next = command(INSTANCE, "configure");
    next["revision"] = json!(65_537);
    assert_eq!(send(&mut ledger, next.clone()), Err(PiCode::Stale));
    next["requestId"] = json!(CALL);
    assert_eq!(send(&mut ledger, next), Err(PiCode::Limit));
}

#[test]
fn stop_overtaking_only_its_own_abort_hides_the_answer_then_settles_stale() {
    for is_prompt in [false, true] {
        let mut ledger = if is_prompt {
            let mut ledger = active();
            receive(&mut ledger, turn(1)).unwrap();
            ledger
        } else {
            let mut ledger = pending("check");
            receive(&mut ledger, ack(INSTANCE, "check")).unwrap();
            ledger
        };
        send(&mut ledger, command(INSTANCE, "abort")).unwrap();
        let mut event = read(if is_prompt {
            end("stop", 1)
        } else {
            terminal(INSTANCE, "stop")
        })
        .unwrap();
        ledger.accept(INSTANCE, &mut event).unwrap();
        assert_eq!(
            json!(event),
            if is_prompt {
                end("aborted", 1)
            } else {
                terminal(INSTANCE, "aborted")
            }
        );
        let mut next = command(INSTANCE, "check");
        next["requestId"] = json!(CALL);
        next["runId"] = json!(ABORT_ID);
        assert_eq!(send(&mut ledger, next.clone()), Err(PiCode::Busy));
        let stale =
            json!({"type":"error","instanceId":INSTANCE,"requestId":ABORT_ID,"code":"STALE"});
        receive(&mut ledger, stale.clone()).unwrap();
        assert_eq!(receive(&mut ledger, stale), Err(PiCode::Protocol));
        send(&mut ledger, next).unwrap();
    }
}

#[test]
fn completed_or_acknowledged_abort_cannot_mask_an_invalid_stop() {
    let mut ledger = active();
    receive(&mut ledger, turn(1)).unwrap();
    receive(&mut ledger, end("stop", 1)).unwrap();
    assert_eq!(
        send(&mut ledger, command(INSTANCE, "abort")),
        Err(PiCode::Stale)
    );

    let mut ledger = active();
    receive(&mut ledger, turn(1)).unwrap();
    send(&mut ledger, command(INSTANCE, "abort")).unwrap();
    let mut invalid = end("stop", 1);
    invalid["hadToolError"] = json!(true);
    assert_eq!(receive(&mut ledger, invalid), Err(PiCode::Protocol));
    receive(&mut ledger, ack(INSTANCE, "abort")).unwrap();
    assert_eq!(receive(&mut ledger, end("stop", 1)), Err(PiCode::Protocol));
    receive(&mut ledger, end("aborted", 1)).unwrap();

    let mut ledger = active();
    receive(&mut ledger, request()).unwrap();
    send(&mut ledger, result()).unwrap();
    send(&mut ledger, command(INSTANCE, "abort")).unwrap();
    assert_eq!(receive(&mut ledger, end("stop", 0)), Err(PiCode::Protocol));
    receive(&mut ledger, delivery(&result())).unwrap();
    receive(&mut ledger, turn(1)).unwrap();
    assert_eq!(receive(&mut ledger, end("stop", 1)), Err(PiCode::Protocol));
}
