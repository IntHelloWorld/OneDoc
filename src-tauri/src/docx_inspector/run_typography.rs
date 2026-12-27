use super::inline_loss::{InlineLosses, Kind};
use crate::models::RunTypography;
use quick_xml::events::BytesStart;

/// Read explicit run properties independently from style sampling. A run
/// containing only spaces still controls the position of the following text.
#[derive(Default)]
pub(super) struct DirectTypography(RunTypography);

impl DirectTypography {
    pub(super) fn properties(&self) -> Option<Box<RunTypography>> {
        (!self.0.is_empty()).then(|| Box::new(self.0.clone()))
    }

    pub(super) fn observe(
        &mut self,
        name: &str,
        element: &BytesStart<'_>,
        losses: &mut InlineLosses,
    ) {
        if name == "rFonts" {
            for slot in ["ascii", "hAnsi", "eastAsia", "hint"] {
                self.apply(slot, element, losses);
            }
            return;
        }
        if !matches!(name, "sz" | "spacing" | "snapToGrid" | "highlight") {
            return;
        }
        self.apply(name, element, losses);
    }

    fn apply(&mut self, name: &str, element: &BytesStart<'_>, losses: &mut InlineLosses) {
        let mut next = self.0.clone();
        match read_property(&mut next, name, element) {
            Ok(()) if next.is_empty() || next.validate().is_ok() => self.0 = next,
            _ => losses.record(Kind::UnsupportedTypography),
        }
    }
}

fn read_property(next: &mut RunTypography, name: &str, e: &BytesStart<'_>) -> Result<(), ()> {
    let attr = |key: &[u8]| -> Result<Option<String>, ()> {
        for attr in e.attributes() {
            let attr = attr.map_err(|_| ())?;
            if attr.key.local_name().as_ref() == key {
                return attr
                    .unescape_value()
                    .map(|v| Some(v.into_owned()))
                    .map_err(|_| ());
            }
        }
        Ok(None)
    };
    match name {
        "ascii" => next.ascii = attr(b"ascii")?,
        "hAnsi" => next.h_ansi = attr(b"hAnsi")?,
        "eastAsia" => next.east_asia = attr(b"eastAsia")?,
        "hint" => {
            next.hint = attr(b"hint")?
                .map(|s| s.parse())
                .transpose()
                .map_err(|_| ())?
        }
        "sz" => next.size_half_pt = Some(attr(b"val")?.ok_or(())?.parse().map_err(|_| ())?),
        "spacing" => next.spacing_twips = Some(attr(b"val")?.ok_or(())?.parse().map_err(|_| ())?),
        "highlight" => {
            if next.highlight.is_some() {
                return Err(());
            }
            next.highlight = Some(attr(b"val")?.ok_or(())?.parse().map_err(|_| ())?);
        }
        "snapToGrid" => {
            next.snap_to_grid = Some(match attr(b"val")?.as_deref() {
                None | Some("on" | "1" | "true") => true,
                Some("off" | "0" | "false") => false,
                _ => return Err(()),
            })
        }
        _ => unreachable!("filtered run property"),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_typography_bad_or_unsupported_properties_leave_other_settings_intact() {
        let mut reader = DirectTypography::default();
        let mut losses = InlineLosses::default();
        for (tag, value) in [
            ("sz", "24"),
            ("spacing", "32768"),
            ("snapToGrid", "?"),
            ("sz", "0"),
        ] {
            let e = BytesStart::new(tag).with_attributes([("w:val", value)]);
            reader.observe(tag, &e, &mut losses);
        }
        assert_eq!(
            reader.0,
            RunTypography {
                size_half_pt: Some(24),
                ..Default::default()
            }
        );
        let diagnostics: Vec<_> = losses.diagnostics().collect();
        assert_eq!(diagnostics.len(), 1);
        assert_eq!(diagnostics[0].code, "UNSUPPORTED_RUN_TYPOGRAPHY");
    }
}
