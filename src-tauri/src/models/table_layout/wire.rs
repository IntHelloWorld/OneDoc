use super::{validate_table_layouts, TableLayout, MAX_LAYOUTS, MAX_RULES};
use crate::models::MAX_TABLE_GRID_COLUMNS;
use serde::de::{value::MapAccessDeserializer, Error, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer};
use std::fmt;
use std::marker::PhantomData;

// Derived struct deserializers also accept positional arrays. These records
// must be JSON objects, with no ambiguous order for sparse optional fields.
struct Object<T>(PhantomData<T>);

impl<'de, T: Deserialize<'de>> Visitor<'de> for Object<T> {
    type Value = T;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a property object")
    }

    fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<T, M::Error> {
        T::deserialize(MapAccessDeserializer::new(map))
    }
}

pub(super) fn record<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<T, D::Error> {
    d.deserialize_map(Object(PhantomData))
}

pub(in crate::models) fn present_record<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    record(d).map(Some)
}

struct Record<T>(T);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Record<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        record(d).map(Self)
    }
}

// Enforce the bound during decoding, before allocating an entire untrusted list.
struct List<T>(usize, PhantomData<T>);

impl<'de, T: Deserialize<'de>> Visitor<'de> for List<T> {
    type Value = Vec<T>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "a table property array of at most {} entries", self.0)
    }

    fn visit_seq<S: SeqAccess<'de>>(self, mut seq: S) -> Result<Vec<T>, S::Error> {
        let mut items = Vec::new();
        while let Some(item) = seq.next_element()? {
            if items.len() == self.0 {
                return Err(S::Error::invalid_length(items.len() + 1, &self));
            }
            items.push(item);
        }
        Ok(items)
    }
}

pub(super) fn columns<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Vec<u16>>, D::Error> {
    d.deserialize_seq(List(MAX_TABLE_GRID_COLUMNS, PhantomData))
        .map(Some)
}

pub(in crate::models) fn records<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
    max: usize,
) -> Result<Vec<T>, D::Error> {
    let items = d.deserialize_seq(List::<Record<T>>(max, PhantomData))?;
    Ok(items.into_iter().map(|item| item.0).collect())
}

pub(super) fn rules<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<Vec<T>>, D::Error> {
    records(d, MAX_RULES).map(Some)
}

pub(in crate::models) fn deserialize_layouts<'de, D: Deserializer<'de>>(
    d: D,
) -> Result<Option<Vec<TableLayout>>, D::Error> {
    let layouts = records(d, MAX_LAYOUTS)?;
    validate_table_layouts(Some(&layouts)).map_err(D::Error::custom)?;
    Ok(Some(layouts))
}

pub(crate) fn parse_table_layout_override(
    value: &serde_json::Value,
) -> Result<Option<Vec<TableLayout>>, String> {
    if value.as_array().is_some_and(Vec::is_empty) {
        return Ok(None);
    }
    deserialize_layouts(value).map_err(|e| format!("表格版式覆写无效：{e}"))
}
