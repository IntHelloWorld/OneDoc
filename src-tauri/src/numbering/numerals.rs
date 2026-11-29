use crate::models::HeadingNumbering;

pub fn to_chinese_numeral(num: i32) -> String {
    if num <= 0 {
        return "零".to_string();
    }
    const DIGITS: [&str; 10] = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
    let n = num as usize;
    if n <= 9 {
        return DIGITS[n].to_string();
    }
    if n < 20 {
        return format!("十{}", DIGITS[n - 10]);
    }
    if n < 100 {
        let tens = n / 10;
        let ones = n % 10;
        return format!("{}十{}", DIGITS[tens], DIGITS[ones]);
    }
    if n < 1000 {
        let hundreds = n / 100;
        let rem = n % 100;
        if rem == 0 {
            return format!("{}百", DIGITS[hundreds]);
        }
        let tens = rem / 10;
        let ones = rem % 10;
        if tens == 0 {
            return format!("{}百零{}", DIGITS[hundreds], DIGITS[ones]);
        }
        return format!("{}百{}十{}", DIGITS[hundreds], DIGITS[tens], DIGITS[ones]);
    }
    num.to_string()
}

/// Parse common Chinese numerals (1..999) or positive Arabic integers into `Some(n)`;
/// returns `None` if invalid or non-positive.
pub fn parse_chinese_numeral(input: &str) -> Option<u32> {
    let s = input.trim();
    if s.is_empty() {
        return None;
    }
    if s.bytes().all(|b| b.is_ascii_digit()) {
        let n = s.parse::<u32>().ok()?;
        return if n > 0 { Some(n) } else { None };
    }

    let mut total: u32 = 0;
    let mut current: u32 = 0;
    let mut saw_valid = false;

    for ch in s.chars() {
        if let Some(digit) = chinese_digit_value(ch) {
            current = digit;
            saw_valid = true;
        } else if ch == '十' {
            total = total.checked_add((if current == 0 { 1 } else { current }) * 10)?;
            current = 0;
            saw_valid = true;
        } else if ch == '百' {
            if current == 0 {
                return None;
            }
            total = total.checked_add(current * 100)?;
            current = 0;
            saw_valid = true;
        } else {
            return None;
        }
    }
    total = total.checked_add(current)?;
    if saw_valid && total > 0 {
        Some(total)
    } else {
        None
    }
}

pub(crate) fn is_zh_num_char(ch: char) -> bool {
    matches!(
        ch,
        '一' | '二' | '三' | '四' | '五' | '六' | '七' | '八' | '九' | '十' | '百' | '零'
    )
}

fn chinese_digit_value(ch: char) -> Option<u32> {
    match ch {
        '零' => Some(0),
        '一' => Some(1),
        '二' | '两' => Some(2),
        '三' => Some(3),
        '四' => Some(4),
        '五' => Some(5),
        '六' => Some(6),
        '七' => Some(7),
        '八' => Some(8),
        '九' => Some(9),
        _ => None,
    }
}

pub fn get_pattern_for_level(level: u8, numbering: &HeadingNumbering) -> &str {
    match level.clamp(1, 4) {
        1 => &numbering.h1_pattern,
        2 => &numbering.h2_pattern,
        3 => &numbering.h3_pattern,
        _ => &numbering.h4_pattern,
    }
}

pub fn is_heading_level_managed(level: u8, numbering: &HeadingNumbering) -> bool {
    !get_pattern_for_level(level, numbering).trim().is_empty()
}

/// Format a heading number prefix using the template's numbering pattern contract.
/// Evaluates patterns regardless of `numbering.enabled`, respecting `numbering.suffix`
/// (`"space"` appends a single trailing space if missing; `"none"` strips trailing `[ \t]`).
pub fn format_heading_number_by_pattern(
    level: u8,
    counters: [u32; 4],
    numbering: &HeadingNumbering,
) -> String {
    let pattern = get_pattern_for_level(level, numbering);
    if pattern.trim().is_empty() {
        return String::new();
    }

    let formatted = pattern
        .replace("{n1}", &counters[0].to_string())
        .replace("{n2}", &counters[1].to_string())
        .replace("{n3}", &counters[2].to_string())
        .replace("{n4}", &counters[3].to_string())
        .replace("{zh1}", &to_chinese_numeral(counters[0] as i32))
        .replace("{zh2}", &to_chinese_numeral(counters[1] as i32))
        .replace("{zh3}", &to_chinese_numeral(counters[2] as i32))
        .replace("{zh4}", &to_chinese_numeral(counters[3] as i32));

    match numbering.suffix.as_deref() {
        Some("space") => format!("{} ", formatted.trim_end_matches([' ', '\t'])),
        Some("none") => formatted.trim_end_matches([' ', '\t']).to_string(),
        _ => formatted,
    }
}
