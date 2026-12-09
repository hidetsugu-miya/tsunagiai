use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, UNIX_EPOCH};

use crate::agy_log::{self, AgyParseState};
use crate::claude_log::{self, ClaudeParseState};
use crate::model::{IngestChunk, ManifestEntry, ManifestPage, SessionAgent};
use crate::{MAX_LINE_BYTES, PARSER_VERSION};

pub const CHUNK_BYTE_BUDGET: usize = 512 * 1024;
pub const CHUNK_TIME_BUDGET_MS: u64 = 5_000;

/// Allowed source roots on one machine.
#[derive(Debug, Clone)]
pub struct SourceRoots {
    /// (profile_name, projects_dir)
    pub claude_profiles: Vec<(Option<String>, PathBuf)>,
    /// `~/.gemini/antigravity-cli`
    pub agy_root: Option<PathBuf>,
}

impl SourceRoots {
    /// Discover the default Claude (main + profiles) and Antigravity directories under `$HOME`.
    pub fn discover_default() -> Self {
        let Some(home) = dirs::home_dir() else {
            return Self {
                claude_profiles: Vec::new(),
                agy_root: None,
            };
        };
        Self::from_home(&home)
    }

    pub fn from_home(home: &Path) -> Self {
        let mut claude_profiles = Vec::new();
        let default_projects = home.join(".claude").join("projects");
        if default_projects.is_dir() {
            claude_profiles.push((None, default_projects));
        }
        let profiles_dir = home.join(".config").join("claude").join("profiles");
        if let Ok(rd) = fs::read_dir(&profiles_dir) {
            let mut names: Vec<(String, PathBuf)> = rd
                .flatten()
                .filter_map(|e| {
                    let p = e.path();
                    let name = e.file_name().to_str()?.to_string();
                    let proj = p.join("projects");
                    proj.is_dir().then_some((name, proj))
                })
                .collect();
            names.sort_by(|a, b| a.0.cmp(&b.0));
            for (name, proj) in names {
                claude_profiles.push((Some(name), proj));
            }
        }
        let agy_dir = home.join(".gemini").join("antigravity-cli");
        let agy_root = agy_dir.is_dir().then_some(agy_dir);
        Self {
            claude_profiles,
            agy_root,
        }
    }
}

fn file_mtime_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Enumerate all session log files under the allowed roots.
pub fn scan_manifest(roots: &SourceRoots) -> Vec<(ManifestEntry, PathBuf)> {
    let mut out = Vec::new();

    for (profile, proj_root) in &roots.claude_profiles {
        let prof_key = profile.as_deref().unwrap_or("default");
        let Ok(proj_dirs) = fs::read_dir(proj_root) else {
            continue;
        };
        for proj_entry in proj_dirs.flatten() {
            let proj_path = proj_entry.path();
            if !proj_path.is_dir() {
                continue;
            }
            let Some(proj_name) = proj_entry.file_name().to_str().map(str::to_string) else {
                continue;
            };
            let Ok(files) = fs::read_dir(&proj_path) else {
                continue;
            };
            for fe in files.flatten() {
                let p = fe.path();
                if p.is_file() && p.extension().and_then(|e| e.to_str()) == Some("jsonl") {
                    let Some(stem) = p.file_stem().and_then(|s| s.to_str()) else {
                        continue;
                    };
                    if let Ok(md) = fe.metadata() {
                        let source_id = format!("claude:{prof_key}:{proj_name}:{stem}");
                        out.push((
                            ManifestEntry {
                                source_id,
                                agent: SessionAgent::Claude,
                                native_id: stem.to_string(),
                                parent_native_id: None,
                                profile: profile.clone(),
                                size: md.len(),
                                mtime_ms: file_mtime_ms(&md),
                            },
                            p,
                        ));
                    }
                } else if p.is_dir() {
                    let Some(parent_id) = fe.file_name().to_str().map(str::to_string) else {
                        continue;
                    };
                    let sub_dir = p.join("subagents");
                    if let Ok(sub_files) = fs::read_dir(&sub_dir) {
                        for sf in sub_files.flatten() {
                            let sp = sf.path();
                            if sp.is_file()
                                && sp.extension().and_then(|e| e.to_str()) == Some("jsonl")
                            {
                                let Some(stem) = sp.file_stem().and_then(|s| s.to_str()) else {
                                    continue;
                                };
                                if let Ok(md) = sf.metadata() {
                                    let source_id =
                                        format!("claude:{prof_key}:{proj_name}:{parent_id}/{stem}");
                                    out.push((
                                        ManifestEntry {
                                            source_id,
                                            agent: SessionAgent::Claude,
                                            native_id: stem.to_string(),
                                            parent_native_id: Some(parent_id.clone()),
                                            profile: profile.clone(),
                                            size: md.len(),
                                            mtime_ms: file_mtime_ms(&md),
                                        },
                                        sp,
                                    ));
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if let Some(agy_root) = &roots.agy_root {
        let brain = agy_root.join("brain");
        if let Ok(dirs_rd) = fs::read_dir(&brain) {
            for de in dirs_rd.flatten() {
                let dpath = de.path();
                if !dpath.is_dir() {
                    continue;
                }
                let Some(conv_id) = de.file_name().to_str().map(str::to_string) else {
                    continue;
                };
                let transcript = dpath
                    .join(".system_generated")
                    .join("logs")
                    .join("transcript.jsonl");
                if let Ok(md) = fs::metadata(&transcript) {
                    if md.is_file() {
                        let source_id = format!("agy:{conv_id}");
                        out.push((
                            ManifestEntry {
                                source_id,
                                agent: SessionAgent::Antigravity,
                                native_id: conv_id,
                                parent_native_id: None,
                                profile: None,
                                size: md.len(),
                                mtime_ms: file_mtime_ms(&md),
                            },
                            transcript,
                        ));
                    }
                }
            }
        }
    }

    // Sort newest first by mtime_ms, then source_id for stable paging.
    out.sort_by(|a, b| {
        b.0.mtime_ms
            .cmp(&a.0.mtime_ms)
            .then_with(|| a.0.source_id.cmp(&b.0.source_id))
    });
    out
}

/// Paginated manifest for RPC `sessions.manifest`.
pub fn manifest_page(
    roots: &SourceRoots,
    since_mtime_ms: Option<i64>,
    after: Option<&str>,
    limit: usize,
) -> ManifestPage {
    let limit = limit.clamp(1, 500);
    let mut entries: Vec<ManifestEntry> = scan_manifest(roots)
        .into_iter()
        .map(|(e, _)| e)
        .filter(|e| since_mtime_ms.is_none_or(|s| e.mtime_ms >= s))
        .collect();
    // Sort by source_id for cursor stability when paging.
    entries.sort_by(|a, b| a.source_id.cmp(&b.source_id));
    let filtered: Vec<ManifestEntry> = match after {
        Some(cursor) => entries
            .into_iter()
            .filter(|e| e.source_id.as_str() > cursor)
            .collect(),
        None => entries,
    };
    let has_more = filtered.len() > limit;
    let page: Vec<ManifestEntry> = filtered.into_iter().take(limit).collect();
    let next_after = if has_more {
        page.last().map(|e| e.source_id.clone())
    } else {
        None
    };
    ManifestPage {
        entries: page,
        next_after,
    }
}

/// Compute SHA-256 hex digest of the first 4 KiB of a file.
pub fn compute_head_hash(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let mut buf = [0u8; 4096];
    let n = file.read(&mut buf).map_err(|e| e.to_string())?;
    let digest = Sha256::digest(&buf[..n]);
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    Ok(hex)
}

/// Read and parse a single source incrementally from `offset`, bounded by byte budget and time budget.
/// Only accepts `source_id` present in `scan_manifest(roots)` (never raw caller paths).
pub fn read_from(
    roots: &SourceRoots,
    source_id: &str,
    offset: u64,
    byte_budget: usize,
    time_budget: Duration,
) -> Result<IngestChunk, String> {
    let manifest = scan_manifest(roots);
    let (entry, path) = manifest
        .into_iter()
        .find(|(e, _)| e.source_id == source_id)
        .ok_or_else(|| format!("source not found: {source_id}"))?;

    read_file_chunk(roots, &entry, &path, offset, byte_budget, time_budget)
}

pub fn read_file_chunk(
    roots: &SourceRoots,
    entry: &ManifestEntry,
    path: &Path,
    offset: u64,
    byte_budget: usize,
    time_budget: Duration,
) -> Result<IngestChunk, String> {
    let head_hash = compute_head_hash(path)?;
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let md = file.metadata().map_err(|e| e.to_string())?;
    let size = md.len();
    let mtime_ms = file_mtime_ms(&md);

    let start_offset = if offset > size { 0 } else { offset };
    file.seek(SeekFrom::Start(start_offset))
        .map_err(|e| e.to_string())?;

    let mut reader = BufReader::new(file);
    let mut buf = Vec::new();
    let mut cur_offset = start_offset;
    let started = Instant::now();
    let mut approx_out_bytes = 0usize;
    let mut skipped_oversize = 0u32;
    let eof;

    let mut claude_state = ClaudeParseState::default();
    let mut agy_state = AgyParseState::default();

    loop {
        if approx_out_bytes >= byte_budget || started.elapsed() >= time_budget {
            eof = false;
            break;
        }
        buf.clear();
        let n = (&mut reader)
            .take((MAX_LINE_BYTES + 1) as u64)
            .read_until(b'\n', &mut buf)
            .map_err(|e| e.to_string())?;
        if n == 0 {
            eof = true;
            break;
        }
        if n > MAX_LINE_BYTES && !buf.ends_with(b"\n") {
            let mut drained = n as u64;
            let mut found_nl = false;
            loop {
                let avail = reader.fill_buf().map_err(|e| e.to_string())?;
                if avail.is_empty() {
                    break;
                }
                if let Some(pos) = avail.iter().position(|&b| b == b'\n') {
                    let take = pos + 1;
                    reader.consume(take);
                    drained += take as u64;
                    found_nl = true;
                    break;
                }
                let len = avail.len();
                reader.consume(len);
                drained += len as u64;
            }
            if !found_nl {
                eof = true;
                break;
            }
            cur_offset += drained;
            skipped_oversize += 1;
            continue;
        }
        // Only consume complete newline-terminated lines so partial writes are retried next poll.
        if !buf.ends_with(b"\n") {
            eof = true;
            break;
        }
        let line_offset = cur_offset;
        cur_offset += n as u64;

        if n > MAX_LINE_BYTES {
            skipped_oversize += 1;
            continue;
        }
        let Ok(line_str) = std::str::from_utf8(&buf) else {
            continue;
        };
        let prev_events = match entry.agent {
            SessionAgent::Claude => {
                let before = claude_state.events.len();
                claude_log::parse_line(line_str, line_offset, &mut claude_state);
                claude_state.events.len() - before
            }
            SessionAgent::Antigravity => {
                let before = agy_state.events.len();
                agy_log::parse_line(line_str, line_offset, &mut agy_state);
                agy_state.events.len() - before
            }
        };
        approx_out_bytes += prev_events * 320 + 64;
    }

    let (mut meta, events, links, tokens, mut parent_native_id) = match entry.agent {
        SessionAgent::Claude => {
            let tokens = claude_state.seen_message_ids.into_values().collect();
            (
                claude_state.meta,
                claude_state.events,
                claude_state.links,
                tokens,
                entry.parent_native_id.clone(),
            )
        }
        SessionAgent::Antigravity => (
            agy_state.meta,
            agy_state.events,
            agy_state.links,
            agy_state.tokens,
            entry.parent_native_id.clone(),
        ),
    };

    // Enrich Antigravity metadata from conversation_summaries.db when available.
    if entry.agent == SessionAgent::Antigravity {
        if let Some(agy_root) = &roots.agy_root {
            let db_path = agy_root.join("conversation_summaries.db");
            if db_path.is_file() {
                let summaries = agy_log::read_summaries_db(&db_path);
                if let Some(row) = summaries.get(&entry.native_id) {
                    if !row.title.is_empty() {
                        meta.explicit_title = Some(row.title.clone());
                    }
                    if !row.cwd.is_empty() {
                        meta.cwd = Some(row.cwd.clone());
                    }
                    if parent_native_id.is_none() {
                        parent_native_id = row.parent_id.clone();
                    }
                }
            }
        }
    }

    Ok(IngestChunk {
        source_id: entry.source_id.clone(),
        agent: entry.agent,
        native_id: entry.native_id.clone(),
        parent_native_id,
        profile: entry.profile.clone(),
        meta,
        events,
        links,
        tokens,
        next_offset: cur_offset,
        size,
        mtime_ms,
        eof,
        head_hash,
        parser_version: PARSER_VERSION,
        skipped_oversize_lines: skipped_oversize,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn incremental_read_skips_partial_line_and_advances_offset() {
        let dir =
            std::env::temp_dir().join(format!("tsunagiai-sessions-ingest-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let proj = dir.join(".claude").join("projects").join("proj-a");
        fs::create_dir_all(&proj).unwrap();
        let file_path = proj.join("sess-1.jsonl");
        {
            let mut f = File::create(&file_path).unwrap();
            writeln!(
                f,
                r#"{{"type":"user","timestamp":"2026-12-09T07:00:00Z","cwd":"/tmp/repo","message":{{"content":"hello world"}}}}"#
            )
            .unwrap();
            write!(f, r#"{{"type":"user","partial"#).unwrap();
        }
        let roots = SourceRoots::from_home(&dir);
        let page = manifest_page(&roots, None, None, 50);
        assert_eq!(page.entries.len(), 1);
        let sid = &page.entries[0].source_id;
        let chunk = read_from(&roots, sid, 0, CHUNK_BYTE_BUDGET, Duration::from_secs(5)).unwrap();
        assert_eq!(chunk.events.len(), 1);
        assert!(chunk.next_offset < chunk.size);
        let _ = fs::remove_dir_all(&dir);
    }
}
