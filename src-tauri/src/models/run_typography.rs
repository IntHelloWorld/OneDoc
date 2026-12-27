use serde::de::{value::MapAccessDeserializer, Error, MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RunFontHint {
    EastAsia,
    Default,
}

impl RunFontHint {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::EastAsia => "eastAsia",
            Self::Default => "default",
        }
    }
}

impl std::str::FromStr for RunFontHint {
    type Err = &'static str;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "eastAsia" => Ok(Self::EastAsia),
            "default" => Ok(Self::Default),
            _ => Err("行内字体提示必须为 eastAsia 或 default"),
        }
    }
}

impl<'de> Deserialize<'de> for RunFontHint {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        String::deserialize(d)?.parse().map_err(D::Error::custom)
    }
}

/// No value inherits. Word's explicit "none" cancels a highlight.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RunHighlight {
    None,
}

impl RunHighlight {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
        }
    }
}

impl std::str::FromStr for RunHighlight {
    type Err = &'static str;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "none" => Ok(Self::None),
            _ => Err("高亮仅支持显式取消 highlight=none"),
        }
    }
}

impl<'de> Deserialize<'de> for RunHighlight {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        String::deserialize(d)?.parse().map_err(D::Error::custom)
    }
}

/// A missing script switch retains the legacy paired output. Inherit
/// explicitly omits just this script's switch even if the other is set.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ScriptEmphasis {
    Inherit,
    On,
    Off,
}

impl ScriptEmphasis {
    /// The Word writer and the import preflight must agree on which slots
    /// are left open to the output paragraph style. Without a script setting,
    /// preserve the historical pairing of explicit ordinary overrides.
    pub(crate) fn word_switches(
        ordinary: Option<bool>,
        explicit: bool,
        script: Option<Self>,
    ) -> (Option<bool>, Option<bool>) {
        let ordinary = ordinary.filter(|on| *on || explicit || script.is_none());
        let cs = match script {
            None => ordinary.filter(|on| *on || explicit),
            Some(Self::On) => Some(true),
            Some(Self::Off) => Some(false),
            Some(Self::Inherit) => None,
        };
        (ordinary, cs)
    }

    pub(crate) fn resolved(ordinary: Option<bool>, complex: Option<bool>) -> Option<Self> {
        match complex {
            Some(true) => Some(Self::On),
            Some(false) => Some(Self::Off),
            None => ordinary.map(|_| Self::Inherit),
        }
    }

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Inherit => "inherit",
            Self::On => "on",
            Self::Off => "off",
        }
    }
}

impl std::str::FromStr for ScriptEmphasis {
    type Err = &'static str;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "inherit" => Ok(Self::Inherit),
            "on" => Ok(Self::On),
            "off" => Ok(Self::Off),
            _ => Err("复杂文字强调仅支持 on、off 或 inherit"),
        }
    }
}

impl<'de> Deserialize<'de> for ScriptEmphasis {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        String::deserialize(d)?.parse().map_err(D::Error::custom)
    }
}

/// Direct run properties. Every omitted font slot inherits independently, even
/// when another slot on the same Word font element has been specified.
#[derive(Debug, Default, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self", rename_all = "camelCase", deny_unknown_fields)]
pub struct RunTypography {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub ascii: Option<String>,
    #[serde(
        default,
        rename = "hAnsi",
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub h_ansi: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub east_asia: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub hint: Option<RunFontHint>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub size_half_pt: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub spacing_twips: Option<i16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub snap_to_grid: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub highlight: Option<RunHighlight>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub bold_cs: Option<ScriptEmphasis>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub italic_cs: Option<ScriptEmphasis>,
}

// Omission is inheritance. An explicit null would confuse inheritance with reset.
pub(super) fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

impl Serialize for RunTypography {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.validate().map_err(serde::ser::Error::custom)?;
        Self::serialize(self, serializer)
    }
}

impl<'de> Deserialize<'de> for RunTypography {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        // Serde structs also accept positional arrays. Only a named object
        // represents independently inheritable properties on this wire.
        struct NamedProperties;
        impl<'de> Visitor<'de> for NamedProperties {
            type Value = RunTypography;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a run typography object")
            }

            fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
                let props = RunTypography::deserialize(MapAccessDeserializer::new(map))?;
                props.validate().map_err(A::Error::custom)?;
                Ok(props)
            }
        }
        d.deserialize_map(NamedProperties)
    }
}

impl RunTypography {
    pub fn is_empty(&self) -> bool {
        self == &Self::default()
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.is_empty() {
            return Err("行内排版至少需指定一项属性".into());
        }
        for name in [&self.ascii, &self.h_ansi, &self.east_asia]
            .into_iter()
            .flatten()
        {
            if name.trim() != name
                || !(1..=63).contains(&name.chars().count())
                || name.chars().any(|c| {
                    c.is_control()
                        || matches!(
                            c,
                            '"' | '\''
                                | '<'
                                | '>'
                                | '\\'
                                | ','
                                | ';'
                                | '{'
                                | '}'
                                | '\u{fffe}'
                                | '\u{ffff}'
                        )
                })
            {
                return Err(
                    "行内字体名称需为 1 至 63 个字符，不能含首尾空白、控制字符或样式分隔符".into(),
                );
            }
        }
        if self.size_half_pt.is_some_and(|v| !(2..=400).contains(&v)) {
            return Err("行内字号应为 2 至 400 半磅".into());
        }
        if self
            .spacing_twips
            .is_some_and(|v| v.unsigned_abs() > 31_680)
        {
            return Err("行内字距应为 -31680 至 31680 缇".into());
        }
        Ok(())
    }
}
