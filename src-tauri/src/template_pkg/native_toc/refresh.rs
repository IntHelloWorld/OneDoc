//! Resolve the current styles for a Word TOC field at compile time. The
//! captured direct formatting describes its old result, which a full update
//! can replace. Keep this projection separate from validated slot metadata.
use super::{read_styles, valid_tab_properties, Style, Styles, BAD_LAYOUT};
use crate::models::{NativeTocLayout, NativeTocTab};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Debug, Clone, Default)]
pub(crate) struct PrefixTocStyles {
    inherited: HashMap<String, i32>,
    shared: Option<NativeTocTab>,
    occupied: HashMap<String, HashSet<i32>>,
    pub(crate) inherit_spacing: bool,
    pub(crate) hyperlink: Option<String>,
}

// Tabs are cumulative. The nearest stop at a position wins, including a
// clear. Keep clears in the map so a sibling cannot reinstate a removed tab.
fn effective_tabs<'a>(
    mut current: &'a Style,
    styles: &'a Styles,
    spacing: &mut bool,
) -> Result<BTreeMap<i32, &'a NativeTocTab>, String> {
    let mut stops = BTreeMap::new();
    for _ in 0..32 {
        if !matches!(current.kind.as_str(), "paragraph" | "")
            || !valid_tab_properties(&current.tabs)
        {
            return Err(BAD_LAYOUT.into());
        }
        *spacing |= current.spacing;
        for tab in &current.tabs {
            stops.entry(tab.position).or_insert(tab);
        }
        let Some(base) = current.based_on.as_ref() else {
            return Ok(stops);
        };
        current = styles.get(base).ok_or(BAD_LAYOUT)?;
    }
    Err(BAD_LAYOUT.into())
}

impl PrefixTocStyles {
    pub(crate) fn resolve(
        layout: &NativeTocLayout,
        xml: &str,
        level_ids: &[String],
        generated_ids: &[String],
    ) -> Result<Option<Self>, String> {
        if layout.prefix_max_level.is_none() {
            return Ok(None);
        }
        let mut styles = read_styles(xml)?;
        // A synthesized level's own spacing is a compiler default. Keep
        // following its native base for both spacing and tab definitions.
        for id in generated_ids {
            styles.get_mut(id).ok_or(BAD_LAYOUT)?.spacing = false;
        }
        let mut result = Self {
            hyperlink: layout.hyperlink_style.clone(),
            ..Self::default()
        };
        let mut links = styles
            .iter()
            .filter(|(_, s)| s.kind == "character" && s.name == "hyperlink");
        if let (Some((id, _)), None) = (links.next(), links.next()) {
            result.hyperlink = Some(id.clone());
        }

        // Match the emitter. Unobserved levels (including deeper editable
        // contents) use the compiler's resolved IDs, even for localized styles.
        let mut ids: HashSet<_> = layout.levels.iter().map(|r| &r.style_id).collect();
        for (index, id) in level_ids.iter().enumerate() {
            if !layout
                .levels
                .iter()
                .any(|r| usize::from(r.level) == index + 1)
            {
                ids.insert(id);
            }
        }

        // A right stop is shareable only when all participating styles agree
        // on its position AND its leader. Never infer it from the page width.
        let mut first_right = None;
        let mut conflict = false;
        for id in ids {
            let style = styles.get(id).ok_or(BAD_LAYOUT)?;
            let stops = effective_tabs(style, &styles, &mut result.inherit_spacing)?;
            for &tab in stops.values().filter(|t| t.alignment == "right") {
                result.inherited.insert(id.clone(), tab.position);
                conflict |= *first_right.get_or_insert(tab) != tab;
            }
            result
                .occupied
                .insert(id.clone(), stops.into_keys().collect());
        }
        result.inherit_spacing |= first_right.is_some();
        if !conflict {
            result.shared = first_right.cloned();
        }
        Ok(Some(result))
    }

    pub(crate) fn direct_tabs<'a>(
        &'a self,
        style: &str,
        captured: &'a [NativeTocTab],
        numbered: bool,
    ) -> Vec<&'a NativeTocTab> {
        let occupied = self.occupied.get(style);
        let free = |tab: &&NativeTocTab| !occupied.is_some_and(|s| s.contains(&tab.position));
        let inherited = self.inherited.get(style);
        let shared = self.shared.as_ref().filter(free);
        let available = captured.iter().filter(free);
        let Some(&right) = inherited.or_else(|| shared.map(|t| &t.position)) else {
            return available.collect();
        };
        available
            .filter(|t| numbered && t.alignment == "left" && t.position < right)
            .chain(shared)
            .collect()
    }
}
