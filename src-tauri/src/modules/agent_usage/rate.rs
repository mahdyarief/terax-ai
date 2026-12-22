//! Estimated cost for rows lacking an actual cost, limited to verified rates.
//!
//! Prices are USD per 1M tokens and only cover the exact model names and
//! release dates listed below; any other name, older timestamp or unverified
//! token kind yields no estimate instead of a guess.

use serde_json::{json, Value};

pub(super) const RATE_VERSION: &str = "v1";

const MICROS_PER_USD: u64 = 1_000_000;

#[derive(Clone, Copy)]
struct Rate {
    model: &'static str,
    since_ms: u64,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: Option<u64>,
}

// Sources: developers.openai.com/api/docs/models/gpt-5-codex and
// platform.claude.com/docs/en/about-claude/pricing (standard tier).
const RATES: &[Rate] = &[
    Rate {
        model: "gpt-5-codex",
        since_ms: 1757894400000,
        input: 1_250_000,
        output: 10_000_000,
        cache_read: 125_000,
        cache_write: None,
    },
    Rate {
        model: "claude-sonnet-4-5",
        since_ms: 1759104000000,
        input: 3_000_000,
        output: 15_000_000,
        cache_read: 300_000,
        // 5m and 1h write tiers differ; unknown TTL means no estimate.
        cache_write: None,
    },
    Rate {
        model: "claude-sonnet-4-5-20250929",
        since_ms: 1759104000000,
        input: 3_000_000,
        output: 15_000_000,
        cache_read: 300_000,
        cache_write: None,
    },
];

fn micros(total: u128) -> Option<u64> {
    u64::try_from(total / MICROS_PER_USD as u128).ok()
}

/// Integer USD micros for a paid row, or `None` when rates are unverified.
pub(super) fn estimate(
    model: &str,
    at: u64,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
    has_actual: bool,
) -> Option<u64> {
    if has_actual {
        return None;
    }
    let rate = RATES
        .iter()
        .find(|r| r.model == model && at >= r.since_ms)?;
    // Unknown cache-write TTL (5m vs 1h) means no estimate; zero writes are free.
    let write_rate = if cache_write > 0 {
        rate.cache_write?
    } else {
        0
    };
    // Sum in micros first so each component is rounded only once.
    let total = input as u128 * rate.input as u128
        + output as u128 * rate.output as u128
        + cache_read as u128 * rate.cache_read as u128
        + cache_write as u128 * write_rate as u128;
    micros(total)
}

/// Adds `estimatedCostMicros` and `rateVersion` to a serialized ledger row.
pub(super) fn annotate(row: &mut Value) {
    let Some(obj) = row.as_object_mut() else {
        return;
    };
    let field = |key: &str| obj.get(key).and_then(Value::as_u64).unwrap_or(0);
    let at = field("at");
    let model = obj.get("model").and_then(Value::as_str).unwrap_or("");
    let has_actual = obj.get("costMicros").and_then(Value::as_u64).is_some();
    let estimate = estimate(
        model,
        at,
        field("input"),
        field("output"),
        field("cacheRead"),
        field("cacheWrite"),
        has_actual,
    );
    match estimate {
        Some(estimate) => {
            obj.insert("estimatedCostMicros".to_string(), json!(estimate));
            obj.insert("rateVersion".to_string(), json!(RATE_VERSION));
        }
        None => {
            obj.insert("estimatedCostMicros".to_string(), Value::Null);
            obj.insert("rateVersion".to_string(), Value::Null);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SONNET_AT: u64 = 1759104000000;
    const CODEX_AT: u64 = 1757894400000;

    #[test]
    fn sonnet_rates_first_million_tokens() {
        let est = estimate("claude-sonnet-4-5", SONNET_AT, 1_000_000, 1_000_000, 1_000_000, 0, false);
        // 3 + 15 + 0.30 USD
        assert_eq!(est, Some(18_300_000));
    }

    #[test]
    fn codex_cached_not_double_counted() {
        // input already excludes cached; cache_read billed at its own rate.
        let est = estimate("gpt-5-codex", CODEX_AT, 1_000_000, 0, 1_000_000, 0, false);
        assert_eq!(est, Some(1_375_000));
    }

    #[test]
    fn unknown_model_or_date_and_actual_cost_yield_none() {
        assert_eq!(estimate("gpt-4", CODEX_AT, 10, 10, 0, 0, false), None);
        assert_eq!(estimate("claude-sonnet-4-5", SONNET_AT - 1, 10, 10, 0, 0, false), None);
        assert_eq!(estimate("claude-sonnet-4-5", SONNET_AT, 10, 10, 0, 0, true), None);
    }

    #[test]
    fn cache_write_without_ttl_yields_none() {
        assert_eq!(
            estimate("claude-sonnet-4-5", SONNET_AT, 0, 0, 0, 100, false),
            None
        );
    }

    #[test]
    fn annotate_adds_fields_and_keeps_unknowns_null() {
        let mut known = json!({
            "at": SONNET_AT,
            "model": "claude-sonnet-4-5-20250929",
            "input": 1_000_000,
            "output": 0,
            "cacheRead": 0,
            "cacheWrite": 0,
            "costMicros": null,
        });
        annotate(&mut known);
        assert_eq!(known["estimatedCostMicros"], json!(3_000_000));
        assert_eq!(known["rateVersion"], json!(RATE_VERSION));

        let mut unknown = json!({
            "at": SONNET_AT,
            "model": "mystery",
            "input": 10,
            "output": 10,
            "cacheRead": 0,
            "cacheWrite": 0,
            "costMicros": null,
        });
        annotate(&mut unknown);
        assert_eq!(unknown["estimatedCostMicros"], Value::Null);
        assert_eq!(unknown["rateVersion"], Value::Null);
    }
}
