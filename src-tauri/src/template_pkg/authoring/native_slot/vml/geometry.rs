//! Closed Word dimensions and positioning. Parse hundredths of a point
//! without floating point, expression evaluation or arbitrary CSS.
use super::INVALID;

const MAX: u32 = 158_400; // 22 inches

pub(super) fn decimal(value: &str, max: u32) -> Result<u32, String> {
    if (value.len() > 1 && value.starts_with('0')) || !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err(INVALID.into());
    }
    value
        .parse()
        .ok()
        .filter(|n| *n <= max)
        .ok_or_else(|| INVALID.into())
}

fn points(value: &str) -> Result<u32, String> {
    let raw = value.strip_suffix("pt").ok_or(INVALID)?;
    let (whole, cents) = match raw.split_once('.') {
        Some((whole, fraction)) => {
            if !fraction.bytes().all(|b| b.is_ascii_digit()) || !(1..=2).contains(&fraction.len()) {
                return Err(INVALID.into());
            }
            let n = fraction.parse::<u32>().map_err(|_| INVALID)?;
            let cents = if fraction.len() == 1 { n * 10 } else { n };
            (if whole.is_empty() { "0" } else { whole }, cents)
        }
        None => (raw, 0),
    };
    let n = decimal(whole, MAX / 100)? * 100 + cents;
    if n > MAX {
        return Err(INVALID.into());
    }
    Ok(n)
}

fn size(value: &str) -> Result<u32, String> {
    let n = match value.strip_suffix("in") {
        Some(inches) => decimal(inches, 22)? * 7200,
        None => points(value)?,
    };
    if n == 0 {
        return Err(INVALID.into());
    }
    Ok(n)
}

fn offset(value: &str) -> Result<u32, String> {
    match value {
        "0" => Ok(0),
        _ => points(value),
    }
}

fn declarations<'a, const N: usize>(
    style: &'a str,
    names: [&str; N],
) -> Result<[&'a str; N], String> {
    let mut parts = style.split(';');
    let mut values = [""; N];
    for (i, name) in names.iter().enumerate() {
        let (key, val) = parts
            .next()
            .and_then(|s| s.split_once(':'))
            .ok_or(INVALID)?;
        if key != *name {
            return Err(INVALID.into());
        }
        values[i] = val;
    }
    if parts.next().is_some() {
        return Err(INVALID.into());
    }
    Ok(values)
}

const ABSOLUTE: &str = "position:absolute;left:0;text-align:left;";

pub(super) fn floating(style: &str) -> Result<(), String> {
    let rest = style.strip_prefix(ABSOLUTE).ok_or(INVALID)?;
    let [x, y, w, h, z] = declarations(
        rest,
        ["margin-left", "margin-top", "width", "height", "z-index"],
    )?;
    if offset(x)? + size(w)? > MAX || offset(y)? + size(h)? > MAX {
        return Err(INVALID.into());
    }
    decimal(z, i32::MAX as u32)?;
    Ok(())
}

pub(super) fn inline(style: &str) -> Result<(), String> {
    let [w, h, horizontal, vertical] = declarations(
        style,
        [
            "width",
            "height",
            "mso-position-horizontal-relative",
            "mso-position-vertical-relative",
        ],
    )?;
    size(w)?;
    size(h)?;
    if horizontal != "page" || vertical != "page" {
        return Err(INVALID.into());
    }
    Ok(())
}

pub(super) fn line(style: &str, from: &str, to: &str) -> Result<(), String> {
    let rest = style.strip_prefix(ABSOLUTE).ok_or(INVALID)?;
    let [z] = declarations(rest.strip_prefix("flip:y;").unwrap_or(rest), ["z-index"])?;
    decimal(z, i32::MAX as u32)?;
    let (left, a) = from.split_once(',').ok_or(INVALID)?;
    let (right, b) = to.split_once(',').ok_or(INVALID)?;
    if points(left)? >= points(right)? || points(a)? != points(b)? {
        return Err(INVALID.into());
    }
    Ok(())
}
