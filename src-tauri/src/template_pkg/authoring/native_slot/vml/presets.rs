//! Match the complete Office preset, not just its advertised type number.
//! The paths, equations, locks and handles are inert literals. No caller
//! evaluates formulas or accepts additional instructions under a preset.
use super::{attributes, element, end, BytesStart, Reader, INVALID};

#[derive(Clone, Copy, Hash, PartialEq, Eq)]
pub(super) enum Preset {
    FoldedCorner,
    Picture,
}

const FOLD: &[&str] = &[
    "val #0",
    "sum 21600 0 @0",
    "prod @1 8481 32768",
    "sum @2 @0 0",
    "prod @1 1117 32768",
    "sum @4 @0 0",
    "prod @1 11764 32768",
    "sum @6 @0 0",
    "prod @1 6144 32768",
    "sum @8 @0 0",
    "prod @1 20480 32768",
    "sum @10 @0 0",
    "prod @1 6144 32768",
    "sum @12 @0 0",
];

const IMAGE: &[&str] = &[
    "if lineDrawn pixelLineWidth 0",
    "sum @0 1 0",
    "sum 0 0 @1",
    "prod @2 1 2",
    "prod @3 21600 pixelWidth",
    "prod @3 21600 pixelHeight",
    "sum @0 0 1",
    "prod @6 1 2",
    "prod @7 21600 pixelWidth",
    "sum @8 21600 0",
    "prod @7 21600 pixelHeight",
    "sum @10 21600 0",
];

fn formulas(reader: &mut Reader<&[u8]>, equations: &[&str]) -> Result<(), String> {
    element(reader, "v:formulas", &[], [])?;
    for eqn in equations {
        element(reader, "v:f", &[("eqn", eqn)], [])?;
    }
    end(reader, "v:formulas")
}

pub(super) fn definition(
    reader: &mut Reader<&[u8]>,
    tag: &BytesStart<'_>,
) -> Result<Preset, String> {
    let id = tag
        .try_get_attribute("id")
        .map_err(|_| INVALID)?
        .ok_or(INVALID)?;
    let kind =
        match id.value.as_ref() {
            b"_x0000_t65" => {
                attributes(tag,"v:shapetype",&[
                ("id","_x0000_t65"),("coordsize","21600,21600"),("o:spt","65"),("adj","18900"),
                ("path","m,l,21600@0,21600,21600@0,21600,xem@0,21600nfl@3@5c@7@9@11@13,21600@0e")
            ],[])?;
                formulas(reader, FOLD)?;
                element(
                    reader,
                    "v:path",
                    &[
                        ("o:extrusionok", "f"),
                        ("gradientshapeok", "t"),
                        ("o:connecttype", "rect"),
                        ("textboxrect", "0,0,21600,@13"),
                    ],
                    [],
                )?;
                element(reader, "v:handles", &[], [])?;
                element(
                    reader,
                    "v:h",
                    &[("position", "#0,bottomRight"), ("xrange", "10800,21600")],
                    [],
                )?;
                end(reader, "v:handles")?;
                element(reader, "o:complex", &[("v:ext", "view")], [])?;
                Preset::FoldedCorner
            }
            b"_x0000_t75" => {
                attributes(
                    tag,
                    "v:shapetype",
                    &[
                        ("id", "_x0000_t75"),
                        ("coordsize", "21600,21600"),
                        ("o:spt", "75"),
                        ("o:preferrelative", "t"),
                        ("path", "m@4@5l@4@11@9@11@9@5xe"),
                        ("filled", "f"),
                        ("stroked", "f"),
                    ],
                    [],
                )?;
                element(reader, "v:stroke", &[("joinstyle", "miter")], [])?;
                formulas(reader, IMAGE)?;
                element(
                    reader,
                    "v:path",
                    &[
                        ("o:extrusionok", "f"),
                        ("gradientshapeok", "t"),
                        ("o:connecttype", "rect"),
                    ],
                    [],
                )?;
                element(
                    reader,
                    "o:lock",
                    &[("v:ext", "edit"), ("aspectratio", "t")],
                    [],
                )?;
                Preset::Picture
            }
            _ => return Err(INVALID.into()),
        };
    end(reader, "v:shapetype")?;
    Ok(kind)
}
