use url::Url;

const REDACTED: &str = "[REDACTED]";

/// Truncate a string to `max_chars` Unicode scalar values, collapsing newlines to spaces.
pub fn clip_text(input: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut prev_ws = false;
    let mut count = 0usize;
    for ch in input.trim().chars() {
        let mapped = if ch.is_control() || ch == '\n' || ch == '\r' || ch == '\t' {
            ' '
        } else {
            ch
        };
        if mapped == ' ' {
            if prev_ws {
                continue;
            }
            prev_ws = true;
        } else {
            prev_ws = false;
        }
        if count >= max_chars {
            out.push('…');
            break;
        }
        out.push(mapped);
        count += 1;
    }
    out
}

/// Mask known secret token patterns, PEM private keys, sensitive assignments, and URL userinfo/query values.
pub fn mask_secrets(input: &str) -> String {
    let mut text = mask_pem_blocks(input);

    // Sanitize all inline HTTP(S) URLs first so earlier `[REDACTED]` replacements
    // (which contain `]`) cannot terminate URL scanning before trailing query params.
    text = sanitize_urls_in_text(&text);

    // Known token prefixes
    const PREFIXES: &[&str] = &[
        "sk-ant-",
        "ghp_",
        "gho_",
        "ghu_",
        "ghs_",
        "ghr_",
        "github_pat_",
        "xoxb-",
        "xoxp-",
        "xoxa-",
        "xoxr-",
        "xapp-",
        "AKIA",
        "ASIA",
        "AIza",
    ];
    for prefix in PREFIXES {
        text = mask_prefix(&text, prefix);
    }

    // Authorization: Bearer <token>
    text = mask_bearer(&text);

    // KEY=value / TOKEN: value style assignments
    text = mask_env_assignments(&text);

    text
}

fn mask_pem_blocks(input: &str) -> String {
    let mut text = input.to_string();
    let mut search_from = 0usize;
    while let Some(rel_start) = text[search_from..].find("-----BEGIN ") {
        let start = search_from + rel_start;
        let Some(rel_pk) = text[start..].find("PRIVATE KEY-----") else {
            search_from = start + "-----BEGIN ".len();
            continue;
        };
        let after_begin = start + rel_pk + "PRIVATE KEY-----".len();
        let end = if let Some(rel_end) = text[after_begin..].find("-----END ") {
            let tail_start = after_begin + rel_end;
            let after_end_prefix = tail_start + "-----END ".len();
            text[after_end_prefix..]
                .find("-----")
                .map(|i| after_end_prefix + i + 5)
                .unwrap_or(text.len())
        } else {
            text.len()
        };
        text.replace_range(start..end, REDACTED);
        search_from = start + REDACTED.len();
    }
    text
}

fn is_token_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'+' | b'/' | b'=')
}

fn mask_prefix(input: &str, prefix: &str) -> String {
    let bytes = input.as_bytes();
    let pbytes = prefix.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i..].starts_with(pbytes) {
            let mut end = i + pbytes.len();
            while end < bytes.len() && is_token_char(bytes[end]) {
                end += 1;
            }
            if end > i + pbytes.len() + 3 {
                out.push_str(REDACTED);
                i = end;
                continue;
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn mask_bearer(input: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < input.len() {
        if lower[i..].starts_with("bearer ") {
            out.push_str(&input[i..i + 7]);
            let mut j = i + 7;
            while j < input.len() && input.as_bytes()[j] == b' ' {
                out.push(' ');
                j += 1;
            }
            let start = j;
            while j < input.len() && is_token_char(input.as_bytes()[j]) {
                j += 1;
            }
            if j > start {
                out.push_str(REDACTED);
            }
            i = j;
            continue;
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn mask_env_assignments(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_alphabetic() || bytes[i] == b'_' {
            let key_start = i;
            let mut j = i;
            while j < bytes.len() && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
                j += 1;
            }
            let key = &input[key_start..j];
            let upper = key.to_ascii_uppercase();
            let sensitive = upper.contains("TOKEN")
                || upper.contains("SECRET")
                || upper.contains("PASSWORD")
                || upper.ends_with("_KEY")
                || upper == "APIKEY";
            if sensitive && j < bytes.len() && (bytes[j] == b'=' || bytes[j] == b':') {
                let sep = bytes[j] as char;
                out.push_str(key);
                out.push(sep);
                j += 1;
                while j < bytes.len() && bytes[j] == b' ' {
                    out.push(' ');
                    j += 1;
                }
                let quote = if j < bytes.len() && (bytes[j] == b'"' || bytes[j] == b'\'') {
                    let q = bytes[j];
                    out.push(q as char);
                    j += 1;
                    Some(q)
                } else {
                    None
                };
                let val_start = j;
                while j < bytes.len() {
                    if let Some(q) = quote {
                        if bytes[j] == q {
                            break;
                        }
                    } else if bytes[j].is_ascii_whitespace()
                        || matches!(bytes[j], b',' | b';' | b')' | b'}' | b'"' | b'\'')
                    {
                        break;
                    }
                    j += 1;
                }
                if j > val_start {
                    out.push_str(REDACTED);
                }
                if let Some(q) = quote {
                    if j < bytes.len() && bytes[j] == q {
                        out.push(q as char);
                        j += 1;
                    }
                }
                i = j;
                continue;
            }
            out.push_str(key);
            i = j;
            continue;
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn next_url_pos(s: &str) -> Option<usize> {
    match (s.find("http://"), s.find("https://")) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}

fn sanitize_urls_in_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = next_url_pos(rest) {
        out.push_str(&rest[..pos]);
        let slice = &rest[pos..];
        let end = slice
            .find(|c: char| {
                c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | '`' | ')' | ']')
            })
            .unwrap_or(slice.len());
        let candidate = &slice[..end];
        if let Some(clean) = sanitize_url(candidate) {
            out.push_str(&clean);
        } else {
            out.push_str(candidate);
        }
        rest = &slice[end..];
    }
    out.push_str(rest);
    out
}

/// Sanitize a URL: drop userinfo and mask all query parameter values.
pub fn sanitize_url(raw: &str) -> Option<String> {
    let trimmed = raw
        .trim()
        .trim_end_matches([')', ']', '>', ',', '.', ';', '\'', '"']);
    let mut parsed = Url::parse(trimmed).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let _ = parsed.set_username("");
    let _ = parsed.set_password(None);
    if parsed.query().is_some() {
        let keys: Vec<String> = parsed.query_pairs().map(|(k, _)| k.into_owned()).collect();
        parsed.set_query(None);
        if !keys.is_empty() {
            let mut pairs = parsed.query_pairs_mut();
            for k in keys {
                pairs.append_pair(&k, "REDACTED");
            }
        }
    }
    Some(parsed.to_string())
}

/// Extract sanitized HTTP(S) URLs from arbitrary text in order of appearance.
pub fn extract_urls(text: &str) -> Vec<String> {
    let mut results = Vec::new();
    let mut rest = text;
    while let Some(pos) = next_url_pos(rest) {
        let slice = &rest[pos..];
        let end = slice
            .find(|c: char| {
                c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | '`' | ')' | ']')
            })
            .unwrap_or(slice.len());
        let candidate = &slice[..end];
        if let Some(clean) = sanitize_url(candidate) {
            if !results.contains(&clean) {
                results.push(clean);
            }
        }
        rest = &slice[end..];
    }
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_known_tokens_env_inline_urls_and_multiple_pems() {
        let s = "export API_KEY=secret123 && curl -H 'Authorization: Bearer abcdef123456' https://user:pw@example.com/a?X-Amz-Credential=AKIAIOSFODNN7EXAMPLE&X-Amz-Signature=deadbeef sk-ant-api03-1234567890";
        let m = mask_secrets(s);
        assert!(!m.contains("secret123"));
        assert!(!m.contains("abcdef123456"));
        assert!(!m.contains("sk-ant-api03"));
        assert!(!m.contains("user:pw"));
        assert!(!m.contains("AKIAIOSFODNN7EXAMPLE"));
        assert!(!m.contains("deadbeef"));
        assert!(m.contains("X-Amz-Signature=REDACTED"));

        let pems = "-----BEGIN RSA PRIVATE KEY-----\nAAA\n-----END RSA PRIVATE KEY-----\nmid\n-----BEGIN EC PRIVATE KEY-----\nBBB\n-----END EC PRIVATE KEY-----";
        let mp = mask_secrets(pems);
        assert!(!mp.contains("AAA"));
        assert!(!mp.contains("BBB"));
        assert!(mp.contains("mid"));
    }

    #[test]
    fn extracts_https_before_http_in_order() {
        let urls = extract_urls("see https://example.com/one and http://example.com/two");
        assert_eq!(urls.len(), 2);
        assert_eq!(urls[0], "https://example.com/one");
        assert_eq!(urls[1], "http://example.com/two");
    }

    #[test]
    fn clips_long_text_with_ellipsis() {
        let out = clip_text("hello\n  world   from  rust", 11);
        assert_eq!(out, "hello world…");
    }
}
