use super::*;
use process::{resolve_entry, resolve_node};
use std::env;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::time::Duration;

const WAIT: Duration = Duration::from_secs(10);

fn node() -> PathBuf {
    resolve_node(&env::var_os("PATH").unwrap()).unwrap()
}

fn write_entry(root: &Path, script: &str) -> PathBuf {
    let dist = root.join("agent-sidecar/dist");
    std::fs::create_dir_all(&dist).unwrap();
    let entry = dist.join("server.js");
    std::fs::write(&entry, script).unwrap();
    let package = root.join("agent-sidecar");
    std::fs::write(
        package.join("package.json"),
        json!({
            "name":"onedoc-next-pi-sidecar",
            "dependencies":{"@earendil-works/pi-ai":"1.6.0","@earendil-works/pi-agent-core":"1.6.0"}
        })
        .to_string(),
    )
    .unwrap();
    for name in ["pi-agent-core", "pi-ai"] {
        let scope = package.join("node_modules/@earendil-works").join(name);
        std::fs::create_dir_all(&scope).unwrap();
        std::fs::write(
            scope.join("package.json"),
            json!({
                "name": format!("@earendil-works/{name}"), "version":"1.6.0"
            })
            .to_string(),
        )
        .unwrap();
    }
    assert_eq!(resolve_entry(root).unwrap(), entry);
    entry
}

#[test]
fn resolution_never_searches_default_working_or_parent_directories() {
    let root = tempfile::tempdir().unwrap();
    let next = root.path().join("standalone with spaces");
    write_entry(root.path(), "throw Error('wrong root')");
    assert_eq!(resolve_entry(&next), Err(PiCode::Entry));
    write_entry(&next, "process.exit(0)");
    for search in [
        Path::new(""),
        Path::new("."),
        Path::new("node_modules/.bin"),
        &next,
    ] {
        assert_eq!(resolve_node(search.as_os_str()), Err(PiCode::Node));
    }
    assert!(node().is_absolute());
    let package = next.join("agent-sidecar");
    let modules = package.join("node_modules");
    std::fs::rename(&modules, next.join("node_modules")).unwrap();
    assert_eq!(resolve_entry(&next), Err(PiCode::Entry));
    for name in ["pi-agent-core", "pi-ai"] {
        write_entry(&next, "process.exit(0)");
        let dependency = modules
            .join("@earendil-works")
            .join(name)
            .join("package.json");
        std::fs::write(
            dependency,
            json!({
                "name":format!("@earendil-works/{name}"), "version":"1.6.1"
            })
            .to_string(),
        )
        .unwrap();
        assert_eq!(resolve_entry(&next), Err(PiCode::Entry));
    }
    for bad in [
        json!({"name":"legacy","dependencies":{"@earendil-works/pi-ai":"1.6.0","@earendil-works/pi-agent-core":"1.6.0"}}),
        json!({"name":"onedoc-next-pi-sidecar","dependencies":{"@earendil-works/pi-ai":"^1.6.0","@earendil-works/pi-agent-core":"1.6.0"}}),
        json!({"name":"onedoc-next-pi-sidecar","dependencies":["1.6.0", "1.6.0"]}),
    ] {
        write_entry(&next, "process.exit(0)");
        std::fs::write(package.join("package.json"), bad.to_string()).unwrap();
        assert_eq!(resolve_entry(&next), Err(PiCode::Entry));
    }
}

fn sink(sender: Sender<Notice>) -> Sink {
    Box::new(move |notice| sender.send(notice).map_err(|_| PiCode::Exit))
}

fn launch(owner: &Arc<Supervisor>, entry: &Path, sender: Sender<Notice>) -> Started {
    owner
        .start(
            |binding, instance| Process::launch(binding, instance, &node(), entry),
            sink(sender),
        )
        .unwrap()
}

fn expect_exit(receiver: &Receiver<Notice>, instance: &str, code: PiCode) {
    let Notice::Exit(exit) = receiver.recv_timeout(WAIT).unwrap() else {
        panic!("unexpected event")
    };
    assert_eq!(json!(exit), json!({"instanceId":instance, "code":code}));
}

fn expect_event(receiver: &Receiver<Notice>, expected: Value) {
    let Notice::Event(event) = receiver.recv_timeout(WAIT).unwrap() else {
        panic!("unexpected exit")
    };
    assert_eq!(json!(event), expected);
}

#[test]
fn serialized_start_reuses_one_child_and_shutdown_closes_the_instance() {
    let root = tempfile::tempdir().unwrap();
    let entry = write_entry(root.path(), "process.stdin.resume();");
    let owner = supervisor();
    let (tx, rx) = channel();
    let starts = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..4)
            .map(|_| scope.spawn(|| launch(&owner, &entry, tx.clone())))
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().unwrap())
            .collect::<Vec<_>>()
    });
    let instance = &starts[0].instance_id;
    for started in &starts {
        assert_eq!(
            json!(started),
            json!({"instanceId":instance, "model":MODEL, "baseUrl":BASE})
        );
    }
    owner.shutdown().unwrap();
    owner.shutdown().unwrap();
    expect_exit(&rx, instance, PiCode::Exit);
    assert!(owner.lifecycle.lock().unwrap().live.is_none());
    assert!(matches!(
        owner.start(|_, _| panic!("shutdown"), sink(tx)),
        Err(PiCode::Exit)
    ));
    assert!(matches!(
        rx.recv_timeout(WAIT),
        Err(RecvTimeoutError::Disconnected)
    ));
}

#[test]
fn private_environment_and_correlated_round_trip_survive_restart_and_abort() {
    let root = tempfile::tempdir().unwrap();
    let entry = write_entry(
        &root.path().join("A B"),
        r#"
const allowed = ['OPENAI_API_KEY','ONEDOC_NEXT_PI_BASE_URL','ONEDOC_NEXT_PI_MODEL','ONEDOC_NEXT_PI_INSTANCE','SystemRoot'];
if (Object.keys(process.env).some(k => !allowed.includes(k)) ||
    process.env.OPENAI_API_KEY !== 'synthetic-secret' ||
    process.env.ONEDOC_NEXT_PI_MODEL !== 'deepseek-v4.1-flash' ||
    process.env.ONEDOC_NEXT_PI_BASE_URL !== 'https://example.invalid/compatible/v1' ||
    process.argv.some(v => v.includes(process.env.OPENAI_API_KEY)) ||
    !process.execArgv.includes('--no-global-search-paths') || process.cwd() !== __dirname)
    process.exit(10);
process.stderr.write(process.env.OPENAI_API_KEY);
const send = msg => process.stdout.write(JSON.stringify(msg) + '\n');
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
    const {type, ...fields} = JSON.parse(line);
    if (fields.instanceId !== process.env.ONEDOC_NEXT_PI_INSTANCE) process.exit(11);
    send({type:'ack', command:type, ...fields});
    if (type === 'abort') send({type:'agent_end', instanceId:fields.instanceId,
        runId:fields.runId, revision:fields.revision, stopReason:'aborted', hadToolError:false});
});"#,
    );
    let owner = supervisor();
    let (tx, rx) = channel();
    let id = launch(&owner, &entry, tx.clone()).instance_id;
    for kind in ["configure", "check", "abort"] {
        owner.send(&id, &command(&id, kind).to_string()).unwrap();
        expect_event(&rx, ack(&id, kind));
        if kind == "check" {
            assert_eq!(launch(&owner, &entry, tx.clone()).instance_id, id);
        }
    }
    expect_event(&rx, terminal(&id, "aborted"));
    owner.stop(&id).unwrap();
    let next = launch(&owner, &entry, tx.clone()).instance_id;
    assert_ne!(id, next);
    expect_exit(&rx, &id, PiCode::Exit);
    assert_eq!(owner.stop(&id), Err(PiCode::Stale));
    let old = command(&id, "configure").to_string();
    assert_eq!(owner.send(&id, &old), Err(PiCode::Stale));
    assert_eq!(owner.send(&next, &old), Err(PiCode::Stale));
    owner.retire_if_current(&id).unwrap();
    owner
        .send(&next, &command(&next, "configure").to_string())
        .unwrap();
    expect_event(&rx, ack(&next, "configure"));
    owner.stop(&next).unwrap();
    expect_exit(&rx, &next, PiCode::Exit);
    assert_eq!(owner.send(&id, &old), Err(PiCode::Stale));
    owner.stop(&next).unwrap();
    assert!(owner.lifecycle.lock().unwrap().live.is_none());
}

#[test]
fn child_exit_invalid_stdout_and_unsolicited_events_retire_once_and_allow_restart() {
    let root = tempfile::tempdir().unwrap();
    let owner = supervisor();
    let (tx, rx) = channel();
    for (script, code) in [
        ("process.exit(3)", PiCode::Exit),
        (
            r#"process.stdout.write(process.env.OPENAI_API_KEY + '\n');process.stdin.resume()"#,
            PiCode::Protocol,
        ),
        (
            r#"process.stdout.write('x'.repeat(512*1024+1));process.stdin.resume()"#,
            PiCode::Limit,
        ),
        (
            r#"process.stdout.write('{"type":"event"}');"#,
            PiCode::Protocol,
        ),
        (
            r#"process.stdout.write(JSON.stringify({type:'error',instanceId:process.env.ONEDOC_NEXT_PI_INSTANCE,
            requestId:'76039fca-5db4-4ccd-b8d2-9d92077f3947', code:'BUSY'}) + '\n'); process.stdin.resume()"#,
            PiCode::Protocol,
        ),
    ] {
        let entry = write_entry(root.path(), script);
        let id = launch(&owner, &entry, tx.clone()).instance_id;
        expect_exit(&rx, &id, code);
        assert!(owner.lifecycle.lock().unwrap().live.is_none());
        owner.stop(&id).unwrap();
    }
    drop(tx);
    assert!(matches!(
        rx.recv_timeout(WAIT),
        Err(RecvTimeoutError::Disconnected)
    ));
}

#[cfg(windows)]
#[test]
fn startup_removes_secrets_before_other_children_inherit_the_environment() {
    use std::os::windows::process::CommandExt;
    use std::process::Command as ChildCommand;
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

    // The test runner's environment is never modified. Simulate the trusted
    // launch in a dedicated process with a synthetic key and a debugger flag.
    const MARKER: &str = "NEXT_SYNTHETIC_BINDING_TEST";
    const CDP: &str = "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
    let system = crate::worker::system_directory().unwrap();
    if env::var_os(MARKER).is_none() {
        let output = ChildCommand::new(env::current_exe().unwrap())
            .creation_flags(CREATE_NO_WINDOW)
            .args(["--exact", "pi_sidecar::tests::children::startup_removes_secrets_before_other_children_inherit_the_environment"])
            .env_clear()
            .env(MARKER, "1")
            .env("PATH", node().parent().unwrap())
            .env("SystemRoot", system.parent().unwrap())
            .env("OPENAI_API_KEY", DUMMY)
            .env("ONEDOC_NEXT_PI_BASE_URL", BASE)
            .env("ONEDOC_NEXT_PI_MODEL", MODEL)
            .env("ONEDOC_NEXT_PI_INSTANCE", INSTANCE)
            .env(CDP, "--remote-debugging-port=9345")
            .output().unwrap();
        assert!(output.status.success());
        assert!(String::from_utf8(output.stdout)
            .unwrap()
            .contains("1 passed"));
        return;
    }
    let owner = Supervisor::capture();
    assert_eq!(owner.binding().unwrap().profile.base_url, BASE);
    assert_eq!(env::var(CDP).unwrap(), "--remote-debugging-port=9345");
    let clean_node = ChildCommand::new(node())
        .creation_flags(CREATE_NO_WINDOW)
        .args(["-e", "process.exit(Object.keys(process.env).some(k => k === 'OPENAI_API_KEY' || k.startsWith('ONEDOC_NEXT_PI_')) ? 1 : 0)"])
        .status().unwrap();
    assert!(clean_node.success());
    let clean_ps = ChildCommand::new(system.join(r"WindowsPowerShell\v1.0\powershell.exe"))
        .creation_flags(CREATE_NO_WINDOW)
        .args(["-NoProfile", "-NonInteractive", "-Command",
            "if ($env:OPENAI_API_KEY -or $env:ONEDOC_NEXT_PI_BASE_URL -or $env:ONEDOC_NEXT_PI_MODEL -or $env:ONEDOC_NEXT_PI_INSTANCE) { exit 1 }; exit 0"])
        .status().unwrap();
    assert!(clean_ps.success());
}

#[cfg(windows)]
#[test]
fn abrupt_desktop_exit_reaps_the_owned_child_without_a_shutdown_callback() {
    use std::io::BufRead;
    use std::os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    };
    use std::process::{Command as ChildCommand, Stdio};
    use windows_sys::Win32::{
        Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT},
        System::Threading::{
            OpenProcess, WaitForSingleObject, CREATE_NO_WINDOW, PROCESS_SYNCHRONIZE,
        },
    };

    const MARKER: &str = "NEXT_SYNTHETIC_JOB_TEST";
    if env::var_os(MARKER).is_some() {
        let binding = binding(DUMMY, BASE, MODEL).unwrap();
        let entry = resolve_entry(&env::current_dir().unwrap()).unwrap();
        let (process, _) = Process::launch(&binding, INSTANCE, &node(), &entry).unwrap();
        println!("next-child={}", process.child.id());
        std::io::stdout().flush().unwrap();
        std::io::stdin().read_line(&mut String::new()).unwrap();
        // Skip all Rust destructors just as a forced desktop exit would.
        std::process::exit(0);
    }
    let root = tempfile::tempdir().unwrap();
    write_entry(root.path(), "setTimeout(() => {}, 30000);");
    let system = crate::worker::system_directory().unwrap();
    let mut desktop = ChildCommand::new(env::current_exe().unwrap())
        .creation_flags(CREATE_NO_WINDOW)
        .current_dir(root.path())
        .args(["--exact", "pi_sidecar::tests::children::abrupt_desktop_exit_reaps_the_owned_child_without_a_shutdown_callback", "--nocapture"])
        .env_clear()
        .env(MARKER, "1")
        .env("PATH", node().parent().unwrap())
        .env("SystemRoot", system.parent().unwrap())
        .stdin(Stdio::piped()).stdout(Stdio::piped())
        .spawn().unwrap();
    let id: u32 = BufReader::new(desktop.stdout.take().unwrap())
        .lines()
        .find_map(|line| {
            line.unwrap()
                .split_once("next-child=")
                .map(|(_, id)| id.parse().unwrap())
        })
        .expect("helper launched Node");
    // SAFETY: acquire a wait-only handle before letting the parent exit.
    // No PID is ever used for termination, even if a test assertion fails.
    let raw = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, id) };
    assert!(!raw.is_null());
    // SAFETY: the fresh non-null process handle is owned here exactly once.
    let node_handle = unsafe { OwnedHandle::from_raw_handle(raw) };
    // SAFETY: the process handle stays open throughout both waits.
    let wait = |ms| unsafe { WaitForSingleObject(node_handle.as_raw_handle(), ms) };
    assert_eq!(wait(0), WAIT_TIMEOUT);
    desktop.stdin.take().unwrap().write_all(b"\n").unwrap();
    assert!(desktop.wait().unwrap().success());
    assert_eq!(wait(5000), WAIT_OBJECT_0);
}

#[test]
fn native_relay_retires_a_child_reusing_a_write_grant_after_success() {
    let root = tempfile::tempdir().unwrap();
    let entry = write_entry(
        root.path(),
        r#"
const send = data => process.stdout.write(JSON.stringify(data) + '\n');
const callId = 'ae015251-21be-4853-86bd-e411539f538d';
let call, expected;
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
    const command = JSON.parse(line);
    const {type, instanceId, requestId, runId, revision} = command;
    const run = {instanceId, revision, runId};
    const ack = {type:'ack', ...run, command:type, requestId};
    if (type === 'configure') return send(ack);
    if (type === 'prompt') {
        const {name, argumentsJson, resultJson} = JSON.parse(command.material);
        call = {callId, name};
        expected = resultJson;
        send(ack);
        return send({type:'tool_request', ...run, ...call, argumentsJson});
    }
    if (type !== 'tool_result' || command.name !== call.name || command.callId !== callId ||
        command.isError !== false || command.resultJson !== expected) process.exit(3);
    send({...ack, ...call});
    send({type:'turn_end', ...run, turn:1});
    send({type:'turn_end', ...run, turn:2});
    send({type:'agent_end', ...run, turns:2, stopReason:'stop', hadToolError:false, answer:'Staged'});
});"#,
    );
    for (scope, name, arguments, result) in [
        (
            "append",
            "insert_blocks",
            json!({"after":"end","blocks":[{"type":"paragraph","text":"Done"}]}),
            json!({"inserted":[{"handle":"b1","ref":"b1@1"}]}),
        ),
        (
            "edit_selection",
            "edit_table",
            json!({"ref":"b4@1","op":"set_cells","cells":[
                {"row":3,"column":2,"oldValue":"40","newValue":"43"},
                {"row":3,"column":4,"oldValue":"80%","newValue":"86%"}
            ]}),
            json!({"ref":"b4@2","op":"set_cells","cells":[{"row":3,"column":2},{"row":3,"column":4}]}),
        ),
        (
            "edit_document",
            "delete_blocks",
            json!({"refs":["b5@1","b6@1"]}),
            json!({"removed":["b5","b6"]}),
        ),
    ] {
        stage_then_deny(&entry, scope, name, arguments, result);
    }
}

fn stage_then_deny(entry: &Path, scope: &str, name: &str, arguments: Value, result: Value) {
    let owner = supervisor();
    let (tx, rx) = channel();
    let id = launch(&owner, entry, tx).instance_id;
    owner
        .send(&id, &command(&id, "configure").to_string())
        .unwrap();
    expect_event(&rx, ack(&id, "configure"));
    let mut prompt = command(&id, "prompt");
    prompt["instruction"] = json!("Stage a change");
    let fixture = json!({"name":name, "argumentsJson":arguments.to_string(), "resultJson":result.to_string()});
    prompt["material"] = json!(fixture.to_string());
    prompt["scope"] = json!(scope);
    owner.send(&id, &prompt.to_string()).unwrap();
    expect_event(&rx, ack(&id, "prompt"));
    let call = "ae015251-21be-4853-86bd-e411539f538d";
    expect_event(
        &rx,
        json!({"type":"tool_request","instanceId":id,"runId":RUN,"revision":1,
            "callId":call,"name":name,"argumentsJson":arguments.to_string()}),
    );
    let mut reply = command(&id, "tool_result");
    let mut accepted = ack(&id, "tool_result");
    for value in [&mut reply, &mut accepted] {
        value["callId"] = json!(call);
        value["name"] = json!(name);
    }
    reply["isError"] = json!(false);
    reply["resultJson"] = json!(result.to_string());
    owner.send(&id, &reply.to_string()).unwrap();
    expect_event(&rx, accepted);
    for turn in 1..=2 {
        expect_event(
            &rx,
            json!({"type":"turn_end","instanceId":id,"revision":1,"runId":RUN,"turn":turn}),
        );
    }
    let mut answer = terminal(&id, "stop");
    answer["answer"] = json!("Staged");
    answer["turns"] = json!(2);
    expect_event(&rx, answer);

    let mut ack = ack(&id, "prompt");
    for value in [&mut prompt, &mut ack] {
        value["requestId"] = json!(ABORT_ID);
        value["runId"] = json!("9c21eff9-7c53-4c3a-854f-991ab803a990");
    }
    prompt["scope"] = json!("document");
    owner.send(&id, &prompt.to_string()).unwrap();
    expect_event(&rx, ack);
    expect_exit(&rx, &id, PiCode::Protocol);
    assert!(owner.lifecycle.lock().unwrap().live.is_none());
}

#[test]
fn native_relay_forwards_correlated_reads_but_stops_replayed_calls_and_credential_echoes() {
    let root = tempfile::tempdir().unwrap();
    let entry = write_entry(
        root.path(),
        r#"
const send = msg => process.stdout.write(JSON.stringify(msg) + '\n');
const instanceId = process.env.ONEDOC_NEXT_PI_INSTANCE;
const callId = 'ae015251-21be-4853-86bd-e411539f538d';
let mode;
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
    const {type, requestId, runId, revision, instruction, material, resultJson, isError} = JSON.parse(line);
    const scope = {instanceId, revision, runId};
    const ack = {type:'ack', ...scope, command:type, requestId};
    const call = {callId, name:'search'};
    const read = {type:'tool_request', ...scope, ...call, argumentsJson:'{"query":"40"}'};
    if (type === 'configure') return send(ack);
    if (type === 'prompt' && instruction === '定位重复值') {
        mode = material;
        send(ack);
        if (mode === 'argument_echo') read.argumentsJson = '{"query":"synthetic\\u002dsecret"}';
        return send(read);
    }
    if (type !== 'tool_result' || isError !== false || JSON.parse(resultJson).row !== 3) process.exit(3);
    send({...ack, ...call});
    if (mode === 'replay') return send(read);
    send({type:'turn_end', ...scope, turn:1});
    send({type:'turn_end', ...scope, turn:2});
    const answer = mode === 'answer_echo' ? process.env.OPENAI_API_KEY : '第 3 行';
    send({type:'agent_end', ...scope, turns:2, stopReason:'stop', hadToolError:false, answer});
});"#,
    );
    let owner = supervisor();
    let (tx, rx) = channel();
    for mode in ["ok", "replay", "argument_echo", "answer_echo"] {
        let id = launch(&owner, &entry, tx.clone()).instance_id;
        owner
            .send(&id, &command(&id, "configure").to_string())
            .unwrap();
        expect_event(&rx, ack(&id, "configure"));
        let mut prompt = command(&id, "prompt");
        prompt["instruction"] = json!("定位重复值");
        prompt["material"] = json!(mode);
        prompt["scope"] = json!("document");
        owner.send(&id, &prompt.to_string()).unwrap();
        expect_event(&rx, ack(&id, "prompt"));
        if mode == "argument_echo" {
            expect_exit(&rx, &id, PiCode::Echo);
            continue;
        }
        let call = "ae015251-21be-4853-86bd-e411539f538d";
        expect_event(
            &rx,
            json!({
                "type":"tool_request", "instanceId":id, "revision":1, "runId":RUN, "callId":call,
                "name":"search", "argumentsJson":r#"{"query":"40"}"#
            }),
        );
        let mut reply = command(&id, "tool_result");
        reply["callId"] = json!(call);
        reply["name"] = json!("search");
        reply["resultJson"] = json!(r#"{"row":3}"#);
        reply["isError"] = json!(false);
        owner.send(&id, &reply.to_string()).unwrap();
        let mut accepted = ack(&id, "tool_result");
        accepted["name"] = json!("search");
        accepted["callId"] = json!(call);
        expect_event(&rx, accepted);
        if mode == "replay" {
            expect_exit(&rx, &id, PiCode::Protocol);
            continue;
        }
        for turn in 1..=2 {
            expect_event(
                &rx,
                json!({"type":"turn_end","instanceId":id,"revision":1,"runId":RUN,"turn":turn}),
            );
        }
        if mode == "answer_echo" {
            expect_exit(&rx, &id, PiCode::Echo);
            continue;
        }
        let mut answer = terminal(&id, "stop");
        answer["answer"] = json!("第 3 行");
        answer["turns"] = json!(2);
        expect_event(&rx, answer);
        assert_eq!(
            owner.send(&id, &command(&id, "abort").to_string()),
            Err(PiCode::Stale)
        );
        owner.stop(&id).unwrap();
        expect_exit(&rx, &id, PiCode::Exit);
    }
}
