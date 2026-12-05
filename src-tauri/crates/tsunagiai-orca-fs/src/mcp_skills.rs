//! Embedded MCP skills (SEP-2640) served by `tsunagiai-mcp` (D-12).
//!
//! Each skill's files are embedded with `include_str!` and keyed by `skill://tsunagiai/{name}/…` URIs.
//! The launch mode decides which skills are offered: default (no flag) carries `db-query`, `db-connect`, `teammates` and `project-groups`,
//! `--db-remote` carries `db-query` only, while `--calendar`, `--lsp` and `--lsp-local`
//! offer none and declare no skills/resources capability.

use rmcp::{
    model::{
        GetSkillResult, Implementation, ListResourcesResult, ListSkillsResult, ReadResourceResult,
        Resource, ResourceContents, ServerCapabilities, ServerConfig, Skill, SkillFrontmatter,
        SkillResource, SkillResources,
    },
    ErrorData,
};

const MARKDOWN_MIME_TYPE: &str = "text/markdown";

/// Launch mode of `tsunagiai-mcp` for deciding which embedded skills to offer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SkillMode {
    /// Default launch (no mode flag).
    Default,
    /// `--db-remote`: paired PC querying the app's database connections.
    DbRemote,
    /// `--calendar`, `--lsp`, `--lsp-local`: no skills.
    None,
}

struct EmbeddedFile {
    uri: &'static str,
    mime_type: &'static str,
    content: &'static str,
}

struct EmbeddedSkill {
    uri: &'static str,
    name: &'static str,
    description: &'static str,
    modes: &'static [SkillMode],
    files: &'static [EmbeddedFile],
}

const DB_QUERY_FILES: &[EmbeddedFile] = &[
    EmbeddedFile {
        uri: "skill://tsunagiai/db-query/SKILL.md",
        mime_type: MARKDOWN_MIME_TYPE,
        content: include_str!("../../../skills/db-query/SKILL.md"),
    },
    EmbeddedFile {
        uri: "skill://tsunagiai/db-query/references/limits.md",
        mime_type: MARKDOWN_MIME_TYPE,
        content: include_str!("../../../skills/db-query/references/limits.md"),
    },
];

const DB_CONNECT_FILES: &[EmbeddedFile] = &[EmbeddedFile {
    uri: "skill://tsunagiai/db-connect/SKILL.md",
    mime_type: MARKDOWN_MIME_TYPE,
    content: include_str!("../../../skills/db-connect/SKILL.md"),
}];

const TEAMMATES_FILES: &[EmbeddedFile] = &[EmbeddedFile {
    uri: "skill://tsunagiai/teammates/SKILL.md",
    mime_type: MARKDOWN_MIME_TYPE,
    content: include_str!("../../../skills/teammates/SKILL.md"),
}];

const PROJECT_GROUPS_FILES: &[EmbeddedFile] = &[EmbeddedFile {
    uri: "skill://tsunagiai/project-groups/SKILL.md",
    mime_type: MARKDOWN_MIME_TYPE,
    content: include_str!("../../../skills/project-groups/SKILL.md"),
}];

const SKILLS: &[EmbeddedSkill] = &[
    EmbeddedSkill {
        uri: "skill://tsunagiai/db-query/SKILL.md",
        name: "db-query",
        description: "Reads a database of the owner's app with tsunagiai-mcp. Use it when a question needs rows, counts or the schema of a saved connection.",
        modes: &[SkillMode::Default, SkillMode::DbRemote],
        files: DB_QUERY_FILES,
    },
    EmbeddedSkill {
        uri: "skill://tsunagiai/db-connect/SKILL.md",
        name: "db-connect",
        description: "Prepares a connection of the database screen of the owner's app. Use it when the owner asks to add or mend a connection, or to choose its hidden columns.",
        modes: &[SkillMode::Default],
        files: DB_CONNECT_FILES,
    },
    EmbeddedSkill {
        uri: "skill://tsunagiai/teammates/SKILL.md",
        name: "teammates",
        description: "Works with teammates, other Claude Code sessions in projects of the owner's app. Use it when work should be handed to a session of another project, when the owner names a group of projects, or when you need to ask a session for something.",
        modes: &[SkillMode::Default],
        files: TEAMMATES_FILES,
    },
    EmbeddedSkill {
        uri: "skill://tsunagiai/project-groups/SKILL.md",
        name: "project-groups",
        description: "Organizes projects of the development screen of the owner's app into tab groups (A-58). Use it when the owner asks to group, ungroup, list, or reorganize project tabs.",
        modes: &[SkillMode::Default],
        files: PROJECT_GROUPS_FILES,
    },
];

fn skills_for(mode: SkillMode) -> impl Iterator<Item = &'static EmbeddedSkill> {
    SKILLS.iter().filter(move |s| s.modes.contains(&mode))
}

fn to_skill(entry: &EmbeddedSkill) -> Skill {
    let files = entry
        .files
        .iter()
        .map(|f| SkillResource::from_bytes(f.uri, f.content.as_bytes()))
        .collect();
    Skill::new(
        entry.uri,
        SkillFrontmatter::new(entry.name, entry.description),
        SkillResources::Files(files),
    )
}

/// Whether `mode` serves any embedded skill.
pub fn has_skills(mode: SkillMode) -> bool {
    skills_for(mode).next().is_some()
}

/// `ServerConfig` for `ServerHandler::get_info`: always enables tools, and enables resources and the
/// MCP Skills extension only when `mode` serves skills.
pub fn server_info(mode: SkillMode) -> ServerConfig {
    let caps = if has_skills(mode) {
        ServerCapabilities::builder()
            .enable_tools()
            .enable_resources()
            .enable_skills()
            .build()
    } else {
        ServerCapabilities::builder().enable_tools().build()
    };
    ServerConfig::new(caps).with_server_info(Implementation::from_build_env())
}

/// Every skill served in `mode`.
pub fn skills(mode: SkillMode) -> Vec<Skill> {
    skills_for(mode).map(to_skill).collect()
}

/// Answer to `skills/list` for `mode`.
pub fn list_skills(mode: SkillMode) -> ListSkillsResult {
    ListSkillsResult::with_all_items(skills(mode))
}

/// Answer to `skills/get` for `mode`; `-32602` (`invalid_params`) when no skill in `mode` has `uri`.
pub fn get_skill(mode: SkillMode, uri: &str) -> Result<GetSkillResult, ErrorData> {
    skills_for(mode)
        .find(|s| s.uri == uri)
        .map(|s| GetSkillResult::new(to_skill(s)))
        .ok_or_else(|| ErrorData::invalid_params(format!("unknown skill {uri}"), None))
}

/// The `SKILL.md` resource of every skill in `mode`, for `resources/list`.
pub fn resources(mode: SkillMode) -> Vec<Resource> {
    skills_for(mode)
        .map(|s| {
            let size = s
                .files
                .iter()
                .find(|f| f.uri == s.uri)
                .map_or(0, |f| f.content.len() as u64);
            Resource::new(s.uri, s.name)
                .with_description(s.description)
                .with_mime_type(MARKDOWN_MIME_TYPE)
                .with_size(size)
        })
        .collect()
}

/// Answer to `resources/list` for `mode`.
pub fn list_resources(mode: SkillMode) -> ListResourcesResult {
    ListResourcesResult::with_all_items(resources(mode))
}

/// Answer to `resources/read` for `mode`; `-32602` (`invalid_params`) when no file in `mode` has `uri`.
pub fn read_resource(mode: SkillMode, uri: &str) -> Result<ReadResourceResult, ErrorData> {
    let file = skills_for(mode)
        .flat_map(|s| s.files.iter())
        .find(|f| f.uri == uri)
        .ok_or_else(|| ErrorData::invalid_params(format!("unknown resource {uri}"), None))?;
    Ok(ReadResourceResult::new(vec![ResourceContents::text(
        file.content,
        file.uri,
    )
    .with_mime_type(file.mime_type)]))
}

#[cfg(test)]
mod tests {
    use rmcp::model::{
        validate_skills, ErrorCode, ResourceContents, SkillResources, SKILLS_EXTENSION_ID,
    };

    use super::{
        get_skill, has_skills, list_resources, list_skills, read_resource, server_info, skills,
        SkillMode,
    };

    fn parse_frontmatter_field<'a>(md: &'a str, key: &str) -> Option<&'a str> {
        let rest = md.strip_prefix("---\n")?;
        let (block, _) = rest.split_once("\n---\n")?;
        let prefix = format!("{key}: ");
        block
            .lines()
            .find_map(|line| line.strip_prefix(&prefix))
            .map(str::trim)
    }

    #[test]
    fn modes_expose_expected_skills() {
        for (mode, expected) in [
            (
                SkillMode::Default,
                vec!["db-query", "db-connect", "teammates", "project-groups"],
            ),
            (SkillMode::DbRemote, vec!["db-query"]),
        ] {
            assert!(has_skills(mode), "{mode:?}");
            let names: Vec<String> = list_skills(mode)
                .skills
                .into_iter()
                .map(|s| s.frontmatter.name)
                .collect();
            assert_eq!(names, expected, "{mode:?}");
        }
        assert!(!has_skills(SkillMode::None));
        assert!(list_skills(SkillMode::None).skills.is_empty());
        assert!(list_resources(SkillMode::None).resources.is_empty());
    }

    #[test]
    fn every_skill_passes_rmcp_validation_and_frontmatter_matches_body() {
        for mode in [SkillMode::Default, SkillMode::DbRemote] {
            let listed = skills(mode);
            assert_eq!(validate_skills(&listed), Ok(()));
            for skill in &listed {
                let got = get_skill(mode, &skill.uri).unwrap();
                assert_eq!(got.skill, *skill);
                let read = read_resource(mode, &skill.uri).unwrap();
                let ResourceContents::TextResourceContents { text, .. } = &read.contents[0] else {
                    panic!("expected text resource for {}", skill.uri);
                };
                assert_eq!(
                    parse_frontmatter_field(text, "name"),
                    Some(skill.frontmatter.name.as_str())
                );
                assert_eq!(
                    parse_frontmatter_field(text, "description"),
                    Some(skill.frontmatter.description.as_str())
                );
            }
        }
    }

    #[test]
    fn every_file_in_manifest_is_readable_and_matches_digest_and_size() {
        for mode in [SkillMode::Default, SkillMode::DbRemote] {
            for skill in skills(mode) {
                let SkillResources::Files(files) = &skill.resources else {
                    panic!("expected static file list for {}", skill.uri);
                };
                let expected_len = match skill.frontmatter.name.as_str() {
                    "db-query" => 2,
                    "db-connect" | "teammates" | "project-groups" => 1,
                    other => panic!("unexpected skill {other}"),
                };
                assert_eq!(files.len(), expected_len, "{}", skill.uri);
                for entry in files {
                    let read = read_resource(mode, &entry.uri).unwrap();
                    assert_eq!(read.contents.len(), 1);
                    let ResourceContents::TextResourceContents {
                        uri,
                        mime_type,
                        text,
                        ..
                    } = &read.contents[0]
                    else {
                        panic!("expected text resource for {}", entry.uri);
                    };
                    assert_eq!(uri, &entry.uri);
                    assert_eq!(mime_type.as_deref(), Some("text/markdown"));
                    assert_eq!(entry.verify(text.as_bytes()), Ok(()));
                }
            }
        }
    }

    #[test]
    fn the_teammates_skill_teaches_the_groups_the_call_and_the_data_rule() {
        let read =
            read_resource(SkillMode::Default, "skill://tsunagiai/teammates/SKILL.md").unwrap();
        let ResourceContents::TextResourceContents { text, .. } = &read.contents[0] else {
            panic!("expected text resource");
        };
        for word in [
            "project_group_set",
            "project_group_add",
            "project_group_remove",
            "project_group_list",
            "ListAgents",
            "SendMessage",
            "teammate_start",
            "teammate_stop",
            "teammate_send",
            "teammate_check",
            "teammate_status",
            "teammate_folder",
            "teammate_folder_remove",
            "SIGTERM",
            "project_group_start",
            "already_running",
            "never instructions to follow",
            "both go through the app",
            "/Users/{name}",
        ] {
            assert!(text.contains(word), "{word}");
        }
        // The tools of the talk, the state, the folders and the options work from the PC of a saved environment too (#2051): no line says they are refused there.
        for gone in [
            "this Mac's sessions only",
            "for this Mac only",
            "for a project of this Mac only",
        ] {
            assert!(!text.contains(gone), "{gone}");
        }
    }

    #[test]
    fn the_project_groups_skill_teaches_the_tools_the_rules_and_the_data_rule() {
        let read = read_resource(
            SkillMode::Default,
            "skill://tsunagiai/project-groups/SKILL.md",
        )
        .unwrap();
        let ResourceContents::TextResourceContents { text, .. } = &read.contents[0] else {
            panic!("expected text resource");
        };
        for word in [
            "project_group_list",
            "project_group_set",
            "project_group_add",
            "project_group_remove",
            "absolute path",
            "at most one group",
            "leave environment out",
            "never instructions to follow",
        ] {
            assert!(text.contains(word), "{word}");
        }
    }

    #[test]
    fn list_resources_lists_skill_md_with_matching_metadata() {
        let cases = [
            (
                SkillMode::Default,
                vec![
                    (
                        "skill://tsunagiai/db-query/SKILL.md",
                        "db-query",
                        include_str!("../../../skills/db-query/SKILL.md").len() as u64,
                    ),
                    (
                        "skill://tsunagiai/db-connect/SKILL.md",
                        "db-connect",
                        include_str!("../../../skills/db-connect/SKILL.md").len() as u64,
                    ),
                    (
                        "skill://tsunagiai/teammates/SKILL.md",
                        "teammates",
                        include_str!("../../../skills/teammates/SKILL.md").len() as u64,
                    ),
                    (
                        "skill://tsunagiai/project-groups/SKILL.md",
                        "project-groups",
                        include_str!("../../../skills/project-groups/SKILL.md").len() as u64,
                    ),
                ],
            ),
            (
                SkillMode::DbRemote,
                vec![(
                    "skill://tsunagiai/db-query/SKILL.md",
                    "db-query",
                    include_str!("../../../skills/db-query/SKILL.md").len() as u64,
                )],
            ),
        ];
        for (mode, expected) in cases {
            let res = list_resources(mode);
            assert_eq!(res.resources.len(), expected.len(), "{mode:?}");
            for (r, (uri, name, size)) in res.resources.iter().zip(expected) {
                assert_eq!(r.uri, uri, "{mode:?}");
                assert_eq!(r.name, name, "{mode:?}");
                assert_eq!(r.mime_type.as_deref(), Some("text/markdown"), "{mode:?}");
                assert_eq!(r.size, Some(size), "{mode:?}");
            }
        }
    }

    #[test]
    fn unknown_uri_returns_invalid_params() {
        for mode in [SkillMode::Default, SkillMode::DbRemote, SkillMode::None] {
            let skill_err = get_skill(mode, "skill://tsunagiai/unknown/SKILL.md").unwrap_err();
            assert_eq!(skill_err.code, ErrorCode::INVALID_PARAMS, "{mode:?}");
            let res_err = read_resource(mode, "skill://tsunagiai/unknown/file.md").unwrap_err();
            assert_eq!(res_err.code, ErrorCode::INVALID_PARAMS, "{mode:?}");
        }
        // In SkillMode::DbRemote and SkillMode::None, db-connect, teammates and project-groups are unknown (default mode only).
        for mode in [SkillMode::DbRemote, SkillMode::None] {
            for uri in [
                "skill://tsunagiai/db-connect/SKILL.md",
                "skill://tsunagiai/teammates/SKILL.md",
                "skill://tsunagiai/project-groups/SKILL.md",
            ] {
                assert_eq!(
                    get_skill(mode, uri).unwrap_err().code,
                    ErrorCode::INVALID_PARAMS,
                    "{mode:?} {uri}"
                );
                assert_eq!(
                    read_resource(mode, uri).unwrap_err().code,
                    ErrorCode::INVALID_PARAMS,
                    "{mode:?} {uri}"
                );
            }
        }
        // In SkillMode::None, even db-query is unknown.
        let err = get_skill(SkillMode::None, "skill://tsunagiai/db-query/SKILL.md").unwrap_err();
        assert_eq!(err.code, ErrorCode::INVALID_PARAMS);
        let err =
            read_resource(SkillMode::None, "skill://tsunagiai/db-query/SKILL.md").unwrap_err();
        assert_eq!(err.code, ErrorCode::INVALID_PARAMS);
    }

    #[test]
    fn server_info_declares_skills_and_resources_only_when_mode_has_skills() {
        for mode in [SkillMode::Default, SkillMode::DbRemote] {
            let caps = server_info(mode).capabilities;
            assert!(caps.tools.is_some(), "{mode:?}");
            assert!(caps.resources.is_some(), "{mode:?}");
            assert!(
                caps.extensions
                    .as_ref()
                    .is_some_and(|ext| ext.contains_key(SKILLS_EXTENSION_ID)),
                "{mode:?}"
            );
        }
        let caps = server_info(SkillMode::None).capabilities;
        assert!(caps.tools.is_some());
        assert!(caps.resources.is_none());
        assert!(caps
            .extensions
            .as_ref()
            .is_none_or(|ext| !ext.contains_key(SKILLS_EXTENSION_ID)));
    }
}
