use super::{Outcome, CREDENTIAL, INPUT, MAX_RESPONSE, RESPONSE};
use crate::validation::check_text;
use serde::de::{Error, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::{json, Map, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Input {
    pub request_id: String,
    endpoint: String,
    model: String,
    api_key: Option<String>,
    system: String,
    user: String,
}

pub(super) struct Post {
    pub url: String,
    pub api_key: Option<String>,
    pub body: String,
}

pub(super) fn check_id(id: &str) -> Outcome<()> {
    if id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_digit() || (b'a'..=b'f').contains(&b)
            }
        })
    {
        Ok(())
    } else {
        Err(INPUT)
    }
}

pub(super) fn parse(value: &Value) -> Outcome<Input> {
    let envelope = value.as_object().ok_or(INPUT)?;
    let request = envelope.get("request").ok_or(INPUT)?;
    if envelope.len() != 1
        || !request
            .as_object()
            .is_some_and(|fields| fields.values().all(Value::is_string))
    {
        return Err(INPUT);
    }
    let input = Input::deserialize(request).map_err(|_| INPUT)?;
    check_id(&input.request_id)?;
    Ok(input)
}

fn valid_host(host: &str) -> bool {
    if let Some(address) = host.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
        return address.parse::<std::net::Ipv6Addr>().is_ok();
    }
    host.len() <= 253
        && host.split('.').all(|part| {
            (1..=63).contains(&part.len())
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

// Validate the literal authority before any parser can normalize an alternate
// numeric address or an encoded delimiter into an apparent loopback URL.
fn completions_url(endpoint: &str) -> Outcome<String> {
    if endpoint.len() > 2048 || !endpoint.is_ascii() {
        return Err(INPUT);
    }
    let (scheme, rest) = endpoint.split_once("://").ok_or(INPUT)?;
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let mut parts = rest.split('/');
    let authority = parts.next().ok_or(INPUT)?;
    let host = match authority.rsplit_once(':') {
        Some((host, port)) if !authority.ends_with(']') => {
            if !port.bytes().all(|c| c.is_ascii_digit())
                || port.parse::<u16>().map_or(true, |p| p == 0)
            {
                return Err(INPUT);
            }
            host
        }
        _ => authority,
    };
    if !valid_host(host)
        || !(scheme == "https"
            || scheme == "http" && matches!(host, "localhost" | "127.0.0.1" | "[::1]"))
    {
        return Err(INPUT);
    }
    for part in parts {
        if matches!(part, "" | "." | "..")
            || !part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._~-".contains(&b))
        {
            return Err(INPUT);
        }
    }
    Ok(format!("{scheme}://{rest}/chat/completions"))
}

fn valid_token(token: &str) -> bool {
    let text = token.trim_end_matches('=');
    token.len() <= 4096
        && !text.is_empty()
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._~+/-".contains(&b))
}

impl Input {
    pub fn prepare(self) -> Outcome<Post> {
        let url = completions_url(&self.endpoint)?;
        if self.model.len() > 256
            || !self
                .model
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
            || !self
                .model
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._:/-".contains(&b))
            || self.api_key.as_ref().is_some_and(|key| !valid_token(key))
        {
            return Err(INPUT);
        }
        for (text, limit) in [(&self.system, 32 * 1024), (&self.user, 512 * 1024)] {
            if text.len() > limit || text.trim().is_empty() || check_text(text).is_err() {
                return Err(INPUT);
            }
        }
        let body = json!({
            "model": self.model,
            "messages": [
                {"role":"system", "content":self.system},
                {"role":"user", "content":self.user}
            ],
            "stream": false,
            "temperature": 0.15,
            "response_format":{"type":"json_object"}
        })
        .to_string();
        if self
            .api_key
            .as_ref()
            .is_some_and(|key| body.contains(key) || url.contains(key))
        {
            return Err(CREDENTIAL);
        }
        Ok(Post {
            url,
            api_key: self.api_key,
            body,
        })
    }
}

// Reject duplicate members at every depth, including in the JSON text inside
// message.content. Both the native boundary and the editor see the same object.
struct Unique(Value);

impl<'de> Deserialize<'de> for Unique {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Json;
        impl<'de> Visitor<'de> for Json {
            type Value = Unique;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a JSON value without duplicate keys")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Unique, A::Error> {
                let mut fields = Map::new();
                while let Some((name, Unique(value))) = map.next_entry::<String, Unique>()? {
                    if fields.insert(name, value).is_some() {
                        return Err(A::Error::custom("duplicate field"));
                    }
                }
                Ok(Unique(Value::Object(fields)))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Unique, A::Error> {
                let mut array = Vec::new();
                while let Some(Unique(value)) = seq.next_element()? {
                    array.push(value);
                }
                Ok(Unique(Value::Array(array)))
            }
            fn visit_bool<E: Error>(self, value: bool) -> Result<Unique, E> {
                Ok(Unique(value.into()))
            }
            fn visit_unit<E: Error>(self) -> Result<Unique, E> {
                Ok(Unique(Value::Null))
            }
            fn visit_str<E: Error>(self, value: &str) -> Result<Unique, E> {
                Ok(Unique(value.into()))
            }
            fn visit_u64<E: Error>(self, value: u64) -> Result<Unique, E> {
                Ok(Unique(value.into()))
            }
            fn visit_i64<E: Error>(self, value: i64) -> Result<Unique, E> {
                Ok(Unique(value.into()))
            }
            fn visit_f64<E: Error>(self, value: f64) -> Result<Unique, E> {
                Ok(Unique(value.into()))
            }
        }
        deserializer.deserialize_any(Json)
    }
}

fn includes(value: &Value, secret: &str) -> bool {
    match value {
        Value::Object(fields) => fields
            .iter()
            .any(|(name, v)| name.contains(secret) || includes(v, secret)),
        Value::Array(items) => items.iter().any(|v| includes(v, secret)),
        Value::String(text) => text.contains(secret),
        Value::Bool(_) | Value::Number(_) | Value::Null => false,
    }
}

fn checked_json(input: &str, key: Option<&str>) -> Outcome<Value> {
    let Unique(value) = serde_json::from_str(input).map_err(|_| RESPONSE)?;
    if key.is_some_and(|secret| input.contains(secret) || includes(&value, secret)) {
        return Err(CREDENTIAL);
    }
    Ok(value)
}

fn has_alternate_output(value: &Value) -> bool {
    [
        "tool_calls",
        "tool_call",
        "function_call",
        "refusal",
        "error",
        "delta",
        "text",
    ]
    .iter()
    .any(|key| value.get(key).is_some_and(|v| !v.is_null()))
}

pub(super) fn content(bytes: &[u8], key: Option<&str>) -> Outcome<String> {
    if bytes.len() > MAX_RESPONSE {
        return Err(RESPONSE);
    }
    let envelope = checked_json(std::str::from_utf8(bytes).map_err(|_| RESPONSE)?, key)?;
    let [choice] = envelope
        .get("choices")
        .and_then(Value::as_array)
        .ok_or(RESPONSE)?
        .as_slice()
    else {
        return Err(RESPONSE);
    };
    let message = choice.get("message").ok_or(RESPONSE)?;
    if [&envelope, choice, message]
        .into_iter()
        .any(has_alternate_output)
        || choice
            .get("index")
            .is_some_and(|index| index.as_u64() != Some(0))
        || choice.get("finish_reason").and_then(Value::as_str) != Some("stop")
        || message.get("role").and_then(Value::as_str) != Some("assistant")
    {
        return Err(RESPONSE);
    }
    let content = message
        .get("content")
        .and_then(Value::as_str)
        .ok_or(RESPONSE)?;
    if !checked_json(content, key)?.is_object() {
        return Err(RESPONSE);
    }
    Ok(content.to_owned())
}
