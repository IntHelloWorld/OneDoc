use super::{validate_artwork_budget, DrawingDisplay, ParagraphArtwork, WrapShape, MAX_BYTES};
use serde::de::{DeserializeSeed, Error, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value};

// Keep the unchecked deserializer private. Every caller receives a display
// with valid handles, geometry, draw limits and label encoding.
#[derive(Deserialize)]
#[serde(
    remote = "ParagraphArtwork",
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum ArtworkWire {
    Wrap {
        shapes: Vec<WrapShape>,
    },
    Inline {
        width_emu: u32,
        height_emu: u32,
        display: DrawingDisplay,
    },
}

impl ParagraphArtwork {
    pub(crate) fn parse_odxml(json: &str) -> Result<Self, String> {
        if json.len() > MAX_BYTES {
            return Err("段落绘图数据超过 256 KiB".into());
        }
        serde_json::from_str(json).map_err(|e| format!("段落绘图数据无效：{e}"))
    }
}

impl<'de> Deserialize<'de> for ParagraphArtwork {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let mut remaining = MAX_BYTES;
        let json = CheckedJson {
            depth: 0,
            remaining: &mut remaining,
        }
        .deserialize(d)?;
        let artwork = ArtworkWire::deserialize(&json).map_err(D::Error::custom)?;
        validate_artwork_budget(std::iter::once(&artwork)).map_err(D::Error::custom)?;
        // Serde's derived decoders can accept positional structs and numeric
        // tags. Require the exact JSON shape, independent of object key order.
        if serde_json::to_value(&artwork).map_err(D::Error::custom)? != json {
            return Err(D::Error::custom("段落绘图必须使用命名对象和字符串标签"));
        }
        Ok(artwork)
    }
}

// Value alone would collapse duplicate keys before checking the schema.
// Limit depth and charge a lower bound on canonical bytes while decoding.
// This also bounds IPC lists and strings before building the typed value.
struct CheckedJson<'a> {
    depth: usize,
    remaining: &'a mut usize,
}

impl<'de> DeserializeSeed<'de> for CheckedJson<'_> {
    type Value = Value;

    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Value, D::Error> {
        charge::<D::Error>(self.remaining, 1)?;
        d.deserialize_any(self)
    }
}

fn charge<E: Error>(remaining: &mut usize, bytes: usize) -> Result<(), E> {
    *remaining = remaining
        .checked_sub(bytes)
        .ok_or_else(|| E::custom("段落绘图数据过多"))?;
    Ok(())
}

impl CheckedJson<'_> {
    fn enter<E: Error>(&mut self) -> Result<(), E> {
        if self.depth >= 16 {
            return Err(E::custom("段落绘图嵌套过深"));
        }
        self.depth += 1;
        Ok(())
    }

    fn child(&mut self) -> CheckedJson<'_> {
        CheckedJson {
            depth: self.depth,
            remaining: self.remaining,
        }
    }
}

impl<'de> Visitor<'de> for CheckedJson<'_> {
    type Value = Value;

    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("an artwork property")
    }

    fn visit_map<M: MapAccess<'de>>(mut self, mut map: M) -> Result<Value, M::Error> {
        self.enter::<M::Error>()?;
        let mut object = Map::new();
        while let Some(key) = map.next_key::<String>()? {
            charge::<M::Error>(self.remaining, key.len())?;
            if object.contains_key(&key) {
                return Err(M::Error::custom("段落绘图属性重复"));
            }
            object.insert(key, map.next_value_seed(self.child())?);
        }
        Ok(Value::Object(object))
    }

    fn visit_seq<S: SeqAccess<'de>>(mut self, mut seq: S) -> Result<Value, S::Error> {
        self.enter::<S::Error>()?;
        let mut items = Vec::new();
        while let Some(item) = seq.next_element_seed(self.child())? {
            items.push(item);
        }
        Ok(Value::Array(items))
    }

    fn visit_bool<E: Error>(self, value: bool) -> Result<Value, E> {
        Ok(value.into())
    }

    fn visit_str<E: Error>(self, value: &str) -> Result<Value, E> {
        charge::<E>(self.remaining, value.len())?;
        Ok(value.into())
    }

    fn visit_i64<E: Error>(self, value: i64) -> Result<Value, E> {
        Ok(value.into())
    }

    fn visit_u64<E: Error>(self, value: u64) -> Result<Value, E> {
        Ok(value.into())
    }
}
