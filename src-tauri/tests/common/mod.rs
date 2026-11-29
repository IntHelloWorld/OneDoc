use onedoc_lib::models::StyleProfile;
use onedoc_lib::style_store::presets::preset_gov_gbt9704;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub struct TempTestDir(PathBuf);

impl TempTestDir {
    pub fn new(prefix: &str) -> Self {
        let base = std::env::temp_dir();
        for _ in 0..16 {
            let dir = base.join(format!("{prefix}_{}", Uuid::new_v4()));
            match fs::create_dir(&dir) {
                Ok(()) => return Self(dir),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => panic!("create exclusive temp test dir {dir:?}: {e}"),
            }
        }
        panic!("failed to allocate exclusive temp test dir with prefix {prefix}");
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempTestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub fn assert_valid_xml(xml: &str, label: &str) {
    let mut reader = Reader::from_str(xml);
    loop {
        match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(_) => {}
            Err(e) => panic!("Invalid XML in {label}: {e}\n{xml}"),
        }
    }
}

pub fn sample_gbt9704_style() -> StyleProfile {
    preset_gov_gbt9704()
}
