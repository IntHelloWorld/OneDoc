pub fn clean_hex(hex: &str, fallback: &str) -> String {
    let trimmed = hex.trim().trim_start_matches('#');
    if trimmed.len() == 6 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        trimmed.to_uppercase()
    } else if trimmed.len() == 3 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        trimmed
            .chars()
            .flat_map(|c| [c, c])
            .collect::<String>()
            .to_uppercase()
    } else {
        fallback.to_string()
    }
}

pub fn has_visible_color(hex: &str) -> bool {
    let t = hex.trim();
    !t.is_empty() && !t.eq_ignore_ascii_case("transparent") && !t.eq_ignore_ascii_case("none")
}

pub fn normalize_hex_color(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_start_matches('#');
    if trimmed.eq_ignore_ascii_case("auto")
        || trimmed.eq_ignore_ascii_case("none")
        || trimmed.eq_ignore_ascii_case("nil")
        || trimmed.is_empty()
    {
        return None;
    }
    if trimmed.len() == 6 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(format!("#{}", trimmed.to_ascii_uppercase()))
    } else if trimmed.len() == 3 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        let expanded: String = trimmed
            .chars()
            .flat_map(|c| [c, c])
            .collect::<String>()
            .to_ascii_uppercase();
        Some(format!("#{}", expanded))
    } else {
        None
    }
}

pub fn is_white_hex(hex: &str) -> bool {
    hex.eq_ignore_ascii_case("#FFFFFF")
}

pub fn parse_hex_rgb(hex: &str) -> Option<(u8, u8, u8)> {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&clean[0..2], 16).ok()?;
    let g = u8::from_str_radix(&clean[2..4], 16).ok()?;
    let b = u8::from_str_radix(&clean[4..6], 16).ok()?;
    Some((r, g, b))
}

pub fn is_chromatic_color(hex: &str) -> bool {
    let Some((r, g, b)) = parse_hex_rgb(hex) else {
        return false;
    };
    let max_c = r.max(g).max(b);
    let min_c = r.min(g).min(b);
    max_c.saturating_sub(min_c) >= 35
}

pub fn is_near_black_color(hex: &str) -> bool {
    let Some((r, g, b)) = parse_hex_rgb(hex) else {
        return false;
    };
    let max_c = r.max(g).max(b);
    let min_c = r.min(g).min(b);
    max_c <= 60 && max_c.saturating_sub(min_c) < 35
}

pub fn relative_luminance(hex: &str) -> Option<f64> {
    let (r, g, b) = parse_hex_rgb(hex)?;
    let lin = |c: u8| -> f64 {
        let v = c as f64 / 255.0;
        if v <= 0.03928 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    };
    Some(0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b))
}

pub fn is_dark_background(bg_hex: Option<&str>) -> bool {
    bg_hex
        .and_then(relative_luminance)
        .map(|lum| lum < 0.4)
        .unwrap_or(false)
}

pub fn resolve_auto_color_for_bg(bg_hex: Option<&str>) -> String {
    if is_dark_background(bg_hex) {
        "#FFFFFF".to_string()
    } else {
        "#000000".to_string()
    }
}

pub fn rgb_to_hsl(r: u8, g: u8, b: u8) -> (f64, f64, f64) {
    let rf = r as f64 / 255.0;
    let gf = g as f64 / 255.0;
    let bf = b as f64 / 255.0;
    let max = rf.max(gf).max(bf);
    let min = rf.min(gf).min(bf);
    let l = (max + min) / 2.0;
    if (max - min).abs() < f64::EPSILON {
        return (0.0, 0.0, l);
    }
    let d = max - min;
    let s = if l > 0.5 {
        d / (2.0 - max - min)
    } else {
        d / (max + min)
    };
    let h = if (max - rf).abs() < f64::EPSILON {
        let mut v = (gf - bf) / d;
        if gf < bf {
            v += 6.0;
        }
        v
    } else if (max - gf).abs() < f64::EPSILON {
        (bf - rf) / d + 2.0
    } else {
        (rf - gf) / d + 4.0
    } / 6.0;
    (h, s, l)
}

pub fn hsl_to_rgb(h: f64, s: f64, l: f64) -> (u8, u8, u8) {
    if s.abs() < f64::EPSILON {
        let v = (l.clamp(0.0, 1.0) * 255.0).round() as u8;
        return (v, v, v);
    }
    let hue_to_rgb = |p: f64, q: f64, mut t: f64| -> f64 {
        if t < 0.0 {
            t += 1.0;
        }
        if t > 1.0 {
            t -= 1.0;
        }
        if t < 1.0 / 6.0 {
            return p + (q - p) * 6.0 * t;
        }
        if t < 0.5 {
            return q;
        }
        if t < 2.0 / 3.0 {
            return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
        }
        p
    };
    let q = if l < 0.5 {
        l * (1.0 + s)
    } else {
        l + s - l * s
    };
    let p = 2.0 * l - q;
    let r = (hue_to_rgb(p, q, h + 1.0 / 3.0).clamp(0.0, 1.0) * 255.0).round() as u8;
    let g = (hue_to_rgb(p, q, h).clamp(0.0, 1.0) * 255.0).round() as u8;
    let b = (hue_to_rgb(p, q, h - 1.0 / 3.0).clamp(0.0, 1.0) * 255.0).round() as u8;
    (r, g, b)
}

pub fn apply_theme_tint_shade(
    base_hex: &str,
    theme_shade: Option<&str>,
    theme_tint: Option<&str>,
) -> String {
    let parse_mod = |raw: Option<&str>| -> Option<f64> {
        let s = raw?.trim();
        if s.is_empty() {
            return None;
        }
        u8::from_str_radix(s, 16).ok().map(|v| (v as f64) / 255.0)
    };
    let tint = parse_mod(theme_tint);
    let shade = parse_mod(theme_shade);
    if tint.is_none() && shade.is_none() {
        return base_hex.to_string();
    }
    let Some((r, g, b)) = parse_hex_rgb(base_hex) else {
        return base_hex.to_string();
    };
    let (h, s, mut l) = rgb_to_hsl(r, g, b);
    if let Some(t) = tint {
        l = (l + (1.0 - l) * (1.0 - t)).clamp(0.0, 1.0);
    }
    if let Some(sh) = shade {
        l = (l * sh).clamp(0.0, 1.0);
    }
    let (nr, ng, nb) = hsl_to_rgb(h, s, l);
    format!("#{:02X}{:02X}{:02X}", nr, ng, nb)
}
