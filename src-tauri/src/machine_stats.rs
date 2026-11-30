//! #1455 (a part of #1454, A-48): the load of the machines, read from Orca's runtime. This Mac and each saved environment (the paired PC) are asked over `orca_link::Connection`: `diagnostics.memory` for the CPU and the memory. Only reads, and nothing is saved.
//! It is not a public interface of Orca: the fields were read in the `app.asar` of Orca 1.4.274 and the call was tried on this Mac and on a paired PC (`requirements/constraints.md`, Orca). No token and no account (its email or id) is in a return value, an error text or a log line.

use std::{future::Future, time::Duration};

use futures_util::future::join_all;
use serde::Serialize;
use serde_json::{json, Value};
use tokio::time::timeout;
#[cfg(test)]
use ts_rs::TS;

use crate::{
    orca_attach::Rpc,
    orca_link::{environment_names, Connection},
};

/// How long one machine has to answer `diagnostics.memory` (it answered in 0.4 seconds on this Mac).
const RESOURCES_TIMEOUT: Duration = Duration::from_secs(5);
/// Fallback name for this Mac when the system hostname cannot be read or is empty.
const THIS_MAC: &str = "この Mac";
const RESOURCES_NOT_READ: &str = "Orca のマシンの負荷を読めません";

/// The load of one machine. A value that Orca did not give, or gave in a form that is not read, is none, and `error` says why the machine gave nothing (Orca's code, never its message). `cpu_percent` is the load average of a minute divided by the cores, in percent (it can pass 100), and `memory_percent` is Orca's own figure; both are rounded.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct MachineResources {
    /// The saved environment's name; none for this Mac.
    pub environment: Option<String>,
    pub name: String,
    pub cpu_percent: Option<u32>,
    pub load_average: Option<f64>,
    pub cores: Option<u32>,
    pub memory_percent: Option<u32>,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub used_bytes: Option<u64>,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub total_bytes: Option<u64>,
    pub error: Option<String>,
}

/// A machine to ask: this Mac (no environment) or a saved environment.
#[derive(Debug, PartialEq)]
struct Target {
    environment: Option<String>,
    name: String,
}

/// Formats a raw hostname for display: trims whitespace, strips a trailing `.local`
/// (ASCII case-insensitive), and falls back to `THIS_MAC` when empty.
fn format_hostname(raw: &str) -> String {
    let trimmed = raw.trim();
    let suffix_len = ".local".len();
    let stripped = if trimmed.len() >= suffix_len
        && trimmed.as_bytes()[trimmed.len() - suffix_len..].eq_ignore_ascii_case(b".local")
    {
        trimmed[..trimmed.len() - suffix_len].trim_end()
    } else {
        trimmed
    };
    if stripped.is_empty() {
        THIS_MAC.to_owned()
    } else {
        stripped.to_owned()
    }
}

#[cfg(unix)]
fn hostname_from_bytes(buf: &[u8]) -> String {
    let len = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    match std::str::from_utf8(&buf[..len]) {
        Ok(name) => format_hostname(name),
        Err(_) => THIS_MAC.to_owned(),
    }
}

/// The display name of this Mac: the system hostname without a trailing `.local`,
/// falling back to `THIS_MAC` on failure, invalid UTF-8, or an empty name.
#[cfg(unix)]
pub(crate) fn local_machine_name() -> String {
    let mut buf = [0u8; 256];
    // SAFETY: `buf` is a valid writable buffer of `buf.len()` bytes; `gethostname` writes at most `len` bytes.
    let rc = unsafe { libc::gethostname(buf.as_mut_ptr().cast::<libc::c_char>(), buf.len()) };
    if rc != 0 {
        return THIS_MAC.to_owned();
    }
    hostname_from_bytes(&buf)
}

#[cfg(not(unix))]
pub(crate) fn local_machine_name() -> String {
    THIS_MAC.to_owned()
}

/// This Mac first, then the saved environments in the order of `orca-environments.json`.
fn targets(local_name: String, saved: Vec<String>) -> Vec<Target> {
    std::iter::once(Target {
        environment: None,
        name: local_name,
    })
    .chain(saved.into_iter().map(|name| Target {
        environment: Some(name.clone()),
        name,
    }))
    .collect()
}

/// The machines now. A file of environments that cannot be read leaves this Mac alone.
async fn targets_now() -> Vec<Target> {
    let saved = tokio::task::spawn_blocking(environment_names)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default();
    targets(local_machine_name(), saved)
}

/// A rounded percent: none for a value that is not a number or is below 0.
fn percent(value: &Value) -> Option<u32> {
    value
        .as_f64()
        .filter(|v| v.is_finite() && *v >= 0.0)
        .map(|v| v.round() as u32)
}

fn bytes(value: &Value) -> Option<u64> {
    value
        .as_f64()
        .filter(|v| v.is_finite() && *v >= 0.0)
        .map(|v| v.round() as u64)
}

/// What `diagnostics.memory` gives of a host, read.
#[derive(Debug, Default, PartialEq)]
struct Host {
    cpu_percent: Option<u32>,
    load_average: Option<f64>,
    cores: Option<u32>,
    memory_percent: Option<u32>,
    used_bytes: Option<u64>,
    total_bytes: Option<u64>,
}

/// The answer of `diagnostics.memory`: its `host` has `cpuCoreCount`, `loadAverage1m`, `memoryUsagePercent`, `usedMemory` and `totalMemory`. Orca gives no CPU use of the whole machine, so it is the load of a minute per core. An answer with no `host` is unreadable.
fn parse_resources(answer: &Value) -> Result<Host, String> {
    let host = &answer["host"];
    if !host.is_object() {
        return Err(RESOURCES_NOT_READ.into());
    }
    let cores = host["cpuCoreCount"]
        .as_u64()
        .filter(|c| *c > 0)
        .and_then(|c| u32::try_from(c).ok());
    let load_average = host["loadAverage1m"]
        .as_f64()
        .filter(|l| l.is_finite() && *l >= 0.0);
    let cpu_percent = cores
        .zip(load_average)
        .and_then(|(cores, load)| percent(&json!(load / f64::from(cores) * 100.0)));
    Ok(Host {
        cpu_percent,
        load_average,
        cores,
        memory_percent: percent(&host["memoryUsagePercent"]),
        used_bytes: bytes(&host["usedMemory"]),
        total_bytes: bytes(&host["totalMemory"]),
    })
}

/// `diagnostics.memory` of the machine `rpc` talks to.
async fn read_resources(rpc: &mut impl Rpc) -> Result<Host, String> {
    let answer = rpc
        .call("diagnostics.memory", json!({}))
        .await
        .map_err(|e| e.shown)?;
    parse_resources(&answer)
}

/// `read` within `limit`, or the message that the machine did not answer.
async fn within<T>(
    limit: Duration,
    read: impl Future<Output = Result<T, String>>,
) -> Result<T, String> {
    timeout(limit, read)
        .await
        .unwrap_or_else(|_| Err(format!("{} 秒以内に答えがありません", limit.as_secs())))
}

fn resources_row(target: Target, read: Result<Host, String>) -> MachineResources {
    let (host, error) = match read {
        Ok(host) => (host, None),
        Err(message) => (Host::default(), Some(message)),
    };
    MachineResources {
        environment: target.environment,
        name: target.name,
        cpu_percent: host.cpu_percent,
        load_average: host.load_average,
        cores: host.cores,
        memory_percent: host.memory_percent,
        used_bytes: host.used_bytes,
        total_bytes: host.total_bytes,
        error,
    }
}

/// A-48: the CPU and the memory of this Mac and of each saved environment, asked at the same time (a machine that fails or is silent for 5 seconds has its `error` and the others are returned). Only reads.
#[tauri::command]
pub async fn machine_resources() -> Vec<MachineResources> {
    join_all(targets_now().await.into_iter().map(|target| async move {
        let read = within(RESOURCES_TIMEOUT, async {
            let mut connection = Connection::open(target.environment.clone()).await?;
            read_resources(&mut connection).await
        })
        .await;
        resources_row(target, read)
    }))
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orca_link::CallError;

    /// Orca's side of the call: the calls it was given, and its answer.
    struct Fake {
        calls: Vec<(String, Value)>,
        answer: Result<Value, CallError>,
    }

    impl Rpc for Fake {
        async fn call(&mut self, method: &str, params: Value) -> Result<Value, CallError> {
            self.calls.push((method.to_owned(), params));
            match &self.answer {
                Ok(v) => Ok(v.clone()),
                Err(e) => Err(CallError {
                    shown: e.shown.clone(),
                    detail: e.detail.clone(),
                }),
            }
        }
    }

    fn fake(answer: Result<Value, CallError>) -> Fake {
        Fake {
            calls: Vec::new(),
            answer,
        }
    }

    /// The host of this Mac as Orca 1.4.274 answered (12 cores, a load of 9.23, 10% of 64 GB).
    fn mac_memory() -> Value {
        json!({"host": {
            "totalMemory": 68_719_476_736_u64,
            "usedMemory": 6_871_947_674_u64,
            "memoryUsagePercent": 10,
            "cpuCoreCount": 12,
            "loadAverage1m": 9.23,
        }})
    }

    fn target(environment: Option<&str>, name: &str) -> Target {
        Target {
            environment: environment.map(str::to_owned),
            name: name.to_owned(),
        }
    }

    #[test]
    fn the_cpu_is_the_load_of_a_minute_per_core_in_percent() {
        let host = parse_resources(&mac_memory()).unwrap();
        assert_eq!(host.cpu_percent, Some(77));
        assert_eq!(host.load_average, Some(9.23));
        assert_eq!(host.cores, Some(12));
        assert_eq!(host.memory_percent, Some(10));
        assert_eq!(host.used_bytes, Some(6_871_947_674));
        assert_eq!(host.total_bytes, Some(68_719_476_736));
        // A paired PC: 18 cores, a load of 1.56 and 11%.
        let pc = parse_resources(&json!({"host": {
            "cpuCoreCount": 18, "loadAverage1m": 1.56, "memoryUsagePercent": 11,
        }}))
        .unwrap();
        assert_eq!((pc.cpu_percent, pc.memory_percent), (Some(9), Some(11)));
    }

    #[test]
    fn the_cpu_can_pass_a_hundred_and_the_memory_is_rounded() {
        let host = parse_resources(&json!({"host": {
            "cpuCoreCount": 4, "loadAverage1m": 6.1, "memoryUsagePercent": 49.5,
        }}))
        .unwrap();
        assert_eq!(host.cpu_percent, Some(153));
        assert_eq!(host.memory_percent, Some(50));
    }

    #[test]
    fn a_figure_that_is_not_usable_is_none_and_the_rest_is_kept() {
        // No core, so no CPU: the memory is still read.
        let host = parse_resources(&json!({"host": {
            "cpuCoreCount": 0, "loadAverage1m": 1.0, "memoryUsagePercent": 30,
        }}))
        .unwrap();
        assert_eq!(host.cpu_percent, None);
        assert_eq!(host.cores, None);
        assert_eq!(host.memory_percent, Some(30));
        // A negative or text figure is none; an answer with no load has no CPU.
        let host = parse_resources(&json!({"host": {
            "cpuCoreCount": 8, "loadAverage1m": "high", "memoryUsagePercent": -1,
            "usedMemory": null, "totalMemory": "x",
        }}))
        .unwrap();
        assert_eq!(
            host,
            Host {
                cores: Some(8),
                ..Host::default()
            }
        );
    }

    #[test]
    fn an_answer_with_no_host_is_unreadable() {
        for answer in [
            Value::Null,
            json!({}),
            json!({"host": null}),
            json!({"host": 3}),
        ] {
            assert_eq!(parse_resources(&answer), Err(RESOURCES_NOT_READ.to_owned()));
        }
    }

    #[tokio::test]
    async fn the_load_is_asked_with_diagnostics_memory_and_no_parameter() {
        let mut rpc = fake(Ok(mac_memory()));
        assert!(read_resources(&mut rpc).await.is_ok());
        assert_eq!(rpc.calls, [("diagnostics.memory".to_owned(), json!({}))]);
    }

    #[tokio::test]
    async fn a_failed_call_is_the_code_orca_gave_and_never_its_message() {
        let failed = || {
            Err(CallError {
                shown: "Orca のエラー（unauthorized）".into(),
                detail: "secret message".into(),
            })
        };
        let error = read_resources(&mut fake(failed())).await.unwrap_err();
        assert_eq!(error, "Orca のエラー（unauthorized）");
        assert!(!error.contains("secret"));
    }

    #[test]
    fn format_hostname_strips_trailing_local_and_falls_back_when_empty() {
        assert_eq!(format_hostname("my-mac"), "my-mac");
        assert_eq!(format_hostname("my-mac.local"), "my-mac");
        assert_eq!(format_hostname("my-mac.LOCAL"), "my-mac");
        assert_eq!(format_hostname("  my-mac.Local  "), "my-mac");
        assert_eq!(format_hostname("my.host.local"), "my.host");
        assert_eq!(format_hostname("foo.local.bar"), "foo.local.bar");
        assert_eq!(format_hostname(""), THIS_MAC);
        assert_eq!(format_hostname("   "), THIS_MAC);
        assert_eq!(format_hostname(".local"), THIS_MAC);
        assert_eq!(format_hostname(" .LOCAL "), THIS_MAC);
    }

    #[cfg(unix)]
    #[test]
    fn hostname_from_bytes_stops_at_nul_and_falls_back_on_invalid_utf8() {
        assert_eq!(hostname_from_bytes(b"my-mac.local\0ignored"), "my-mac");
        assert_eq!(hostname_from_bytes(b"my-mac"), "my-mac");
        assert_eq!(hostname_from_bytes(&[0xff, 0xfe, 0]), THIS_MAC);
        assert_eq!(hostname_from_bytes(b"\0"), THIS_MAC);
    }

    #[test]
    fn local_machine_name_returns_non_empty_name() {
        let name = local_machine_name();
        assert!(!name.trim().is_empty());
        assert!(!name.to_ascii_lowercase().ends_with(".local"));
    }

    #[test]
    fn this_mac_comes_first_and_has_no_environment() {
        assert_eq!(
            targets("my-mac".into(), vec!["studio".into(), "lab".into()]),
            [
                target(None, "my-mac"),
                target(Some("studio"), "studio"),
                target(Some("lab"), "lab"),
            ]
        );
        assert_eq!(
            targets("my-mac".into(), Vec::new()),
            [target(None, "my-mac")]
        );
    }

    #[test]
    fn a_machine_that_fails_has_an_error_and_no_figure() {
        let ok = resources_row(
            target(Some("studio"), "studio"),
            parse_resources(&mac_memory()),
        );
        assert_eq!(ok.environment.as_deref(), Some("studio"));
        assert_eq!((ok.cpu_percent, ok.error), (Some(77), None));
        let failed = resources_row(
            target(None, THIS_MAC),
            Err("Orca が起動していません".into()),
        );
        assert_eq!(
            failed,
            MachineResources {
                environment: None,
                name: THIS_MAC.into(),
                cpu_percent: None,
                load_average: None,
                cores: None,
                memory_percent: None,
                used_bytes: None,
                total_bytes: None,
                error: Some("Orca が起動していません".into()),
            }
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_silent_machine_is_given_up_after_the_limit() {
        let silent = within(RESOURCES_TIMEOUT, async {
            std::future::pending::<()>().await;
            Ok::<u8, String>(1)
        })
        .await;
        assert_eq!(silent, Err("5 秒以内に答えがありません".to_owned()));
        let quick = within(RESOURCES_TIMEOUT, async { Ok::<u8, String>(1) }).await;
        assert_eq!(quick, Ok(1));
    }
}
