//! Edit the verified graph without searching for a label or matching proof
//! elsewhere. A failed operation discards the entire private replay.
use super::{DocBlock, HashSet, StudioFieldForm, STALE};
use crate::models::{studio_form::host_text, StudioFieldDefinition, StudioFieldOccurrence};

const CONFLICT: &str = "选中位置已有填写项，请先解除绑定或选择其他位置";
const LOCKED: &str = "请先解除这个段落或单元格中的填写项绑定";
const REMOVAL: &str = "移除内容前请确认所有受影响的填写项";

pub(super) fn reserve(form: &Option<StudioFieldForm>, issued: &mut HashSet<String>) {
    if let Some(form) = form {
        issued.extend(form.definitions.iter().map(|d| d.key.clone()));
        issued.extend(form.occurrences.iter().map(|o| o.occurrence_id.clone()));
    }
}

pub(super) fn bind(
    form: &mut Option<StudioFieldForm>,
    issued: &mut HashSet<String>,
    host: &DocBlock,
    occurrence: StudioFieldOccurrence,
    definition: Option<StudioFieldDefinition>,
    expected: &str,
    reserved: &[String],
) -> Result<(), String> {
    if occurrence.validate(host)? != expected || !issued.insert(occurrence.occurrence_id.clone()) {
        return Err(STALE.into());
    }
    let form = form.get_or_insert_with(|| StudioFieldForm {
        definitions: Vec::new(),
        occurrences: Vec::new(),
    });
    if form.occurrences.iter().any(|o| o.conflicts(&occurrence)) {
        return Err(CONFLICT.into());
    }
    if let Some(d) = definition {
        d.validate(reserved)?;
        if d.key != occurrence.key || !issued.insert(d.key.clone()) {
            return Err(STALE.into());
        }
        form.definitions.push(d);
    } else if !form.definitions.iter().any(|d| d.key == occurrence.key) {
        return Err(STALE.into());
    }
    form.occurrences.push(occurrence);
    form.check_size()
}

pub(super) fn edit(
    form: &mut Option<StudioFieldForm>,
    id: &str,
    occurrence_id: &str,
    definition: StudioFieldDefinition,
) -> Result<(), String> {
    let form = form.as_mut().ok_or(STALE)?;
    definition.validate(&[])?;
    if !form
        .occurrences
        .iter()
        .any(|o| o.occurrence_id == occurrence_id && o.block_id == id && o.key == definition.key)
    {
        return Err(STALE.into());
    }
    let old = form
        .definitions
        .iter_mut()
        .find(|d| d.key == definition.key)
        .ok_or(STALE)?;
    if *old == definition {
        return Err("请修改填写项名称或初值".into());
    }
    *old = definition;
    Ok(())
}

fn prune(form: &mut Option<StudioFieldForm>) {
    if let Some(graph) = form {
        if graph.occurrences.is_empty() {
            *form = None;
        } else {
            graph
                .definitions
                .retain(|d| graph.occurrences.iter().any(|o| o.key == d.key));
        }
    }
}

pub(super) fn unbind(
    form: &mut Option<StudioFieldForm>,
    id: &str,
    occurrence_id: &str,
) -> Result<(), String> {
    let graph = form.as_mut().ok_or(STALE)?;
    let i = graph
        .occurrences
        .iter()
        .position(|o| o.occurrence_id == occurrence_id && o.block_id == id)
        .ok_or(STALE)?;
    graph.occurrences.remove(i);
    prune(form);
    Ok(())
}

pub(super) fn remove(
    form: &mut Option<StudioFieldForm>,
    id: &str,
    unbind_ids: Option<Vec<String>>,
) -> Result<(), String> {
    let affected = form
        .iter()
        .flat_map(|f| f.occurrences.iter())
        .filter(|o| o.block_id == id)
        .map(|o| o.occurrence_id.as_str())
        .collect::<Vec<_>>();
    match unbind_ids {
        None if affected.is_empty() => return Ok(()),
        Some(ids) if !ids.is_empty() && ids == affected => {}
        _ => return Err(REMOVAL.into()),
    }
    form.as_mut()
        .ok_or(STALE)?
        .occurrences
        .retain(|o| o.block_id != id);
    prune(form);
    Ok(())
}

pub(super) fn check_update(
    form: Option<&StudioFieldForm>,
    current: &DocBlock,
    next: &DocBlock,
) -> Result<(), String> {
    if next.has_field_refs() {
        return Err(LOCKED.into());
    }
    // update_cell accepts exactly one changed value. Its final full-block
    // comparison rejects style, shape or grid changes anywhere else.
    let mut before = None;
    let mut after = None;
    let mut checked = HashSet::new();
    for o in form
        .into_iter()
        .flat_map(|f| &f.occurrences)
        .filter(|o| o.block_id == current.id())
    {
        let cell = o.cell.as_ref().ok_or(LOCKED)?;
        if checked.insert(cell)
            && host_text(current, Some(cell), &mut before)?
                != host_text(next, Some(cell), &mut after)?
        {
            return Err(LOCKED.into());
        }
    }
    Ok(())
}
