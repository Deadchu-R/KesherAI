//! Free cloud provider metadata and model selection rules.

use crate::json::Value;

/// Hebrew and English catalog copy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Bilingual {
    pub he: &'static str,
    pub en: &'static str,
}

/// Conservative request limits. Zero means the catalog does not count that window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub rpm: u32,
    pub rpd: u32,
}

/// A free cloud provider's display metadata and defaults.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FreeProviderInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub free: Bilingual,
    pub privacy: Bilingual,
    pub trains: Option<bool>,
    pub link: &'static str,
    pub key_link: &'static str,
    pub limits: Limits,
    pub default_model: &'static str,
    pub needs_account_id: Option<bool>,
}

/// The providers in their default display order.
pub const FREE_PROVIDERS: &[FreeProviderInfo; 5] = &[
    FreeProviderInfo {
        id: "fc-groq",
        name: "Groq",
        free: Bilingual {
            he: "שכבה חינמית קבועה, בלי כרטיס אשראי: כ-30 בקשות בדקה ו-1,000 עד 2,000 ביום.",
            en: "A permanent free tier, no card: about 30 requests a minute and 1,000 to 2,000 a day.",
        },
        privacy: Bilingual {
            he: "לא מאמנים מודלים על הפרומפטים. נשמר עד 30 יום רק לאבחון תקלות ולמניעת ניצול לרעה.",
            en: "Prompts are not used to train models. Kept up to 30 days for troubleshooting and abuse checks only.",
        },
        trains: None,
        link: "https://console.groq.com/docs/rate-limits",
        key_link: "https://console.groq.com/keys",
        limits: Limits { rpm: 30, rpd: 1000 },
        default_model: "llama-3.3-70b-versatile",
        needs_account_id: None,
    },
    FreeProviderInfo {
        id: "fc-openrouter",
        name: "OpenRouter (:free)",
        free: Bilingual {
            he: "רק מודלים שמסתיימים ב-:free: 20 בקשות בדקה ו-50 ביום בלי רכישה. KesherAI לא משתמש באף מודל בתשלום.",
            en: "Only models ending in :free: 20 requests a minute and 50 a day without a purchase. KesherAI never uses a paid model.",
        },
        privacy: Bilingual {
            he: "לא נשמרים גופי הפרומפטים כברירת מחדל. בחשבון יש מתג שמונע ספקים שמאמנים על הפרומפטים: כדאי להפעיל אותו.",
            en: "Prompt bodies are not logged by default. The account has a switch that avoids providers that train on prompts: turn it on.",
        },
        trains: None,
        link: "https://openrouter.ai/docs/api-reference/limits",
        key_link: "https://openrouter.ai/keys",
        limits: Limits { rpm: 20, rpd: 50 },
        default_model: "openrouter/free",
        needs_account_id: None,
    },
    FreeProviderInfo {
        id: "fc-cloudflare",
        name: "Cloudflare Workers AI",
        free: Bilingual {
            he: "10,000 Neurons ביום בחינם (מתאפס ב-00:00 UTC), בלי כרטיס. מעבר לזה הבקשה נכשלת ואין חיוב.",
            en: "10,000 Neurons a day free (resets at 00:00 UTC), no card. Beyond that the request fails and nothing is charged.",
        },
        privacy: Bilingual {
            he: "אין שמירת נתונים בהסקה, ולא מאמנים מודלים על הנתונים שלך.",
            en: "No data is kept for inference, and your data is not used to train models.",
        },
        trains: None,
        link: "https://developers.cloudflare.com/workers-ai/platform/pricing/",
        key_link: "https://dash.cloudflare.com/profile/api-tokens",
        limits: Limits { rpm: 0, rpd: 0 },
        default_model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        needs_account_id: Some(true),
    },
    FreeProviderInfo {
        id: "fc-mistral",
        name: "Mistral (free plan)",
        free: Bilingual {
            he: "התוכנית החינמית (Experiment): בערך בקשה או שתיים בשנייה ומכסת טוקנים חודשית. נדרש אימות בטלפון, בלי כרטיס.",
            en: "The free Experiment plan: about one or two requests a second and a monthly token limit. Phone verification, no card.",
        },
        privacy: Bilingual {
            he: "בתוכנית החינמית הפרומפטים משמשים לאימון המודלים של Mistral. אפשר לכבות בהגדרות הפרטיות של Mistral.",
            en: "On the free plan your prompts are used to train Mistral's models. You can turn that off in Mistral's privacy settings.",
        },
        trains: Some(true),
        link: "https://docs.mistral.ai/deployment/laplateforme/tier/",
        key_link: "https://console.mistral.ai/api-keys",
        limits: Limits { rpm: 30, rpd: 0 },
        default_model: "mistral-small-latest",
        needs_account_id: None,
    },
    FreeProviderInfo {
        id: "fc-zhipu",
        name: "Zhipu GLM-4-Flash",
        free: Bilingual {
            he: "glm-4-flash בחינם: כ-3 בקשות בדקה ו-1,000 ביום. העברית חלשה. ההרשמה בסין דורשת מספר טלפון סיני; הפורטל הבינלאומי z.ai פתוח יותר.",
            en: "glm-4-flash is free: about 3 requests a minute and 1,000 a day. Hebrew is weak. Signing up in China needs a Chinese phone number; the international z.ai portal is more open.",
        },
        privacy: Bilingual {
            he: "כפוף לתקנות רישום ותקשורת לפי הפורטל. אל תשלחו לשם מידע רגיש.",
            en: "Subject to the logging rules of the portal you use. Do not send sensitive data there.",
        },
        trains: None,
        link: "https://open.bigmodel.cn/pricing",
        key_link: "https://open.bigmodel.cn/usercenter/apikeys",
        limits: Limits { rpm: 3, rpd: 1000 },
        default_model: "glm-4.5-flash",
        needs_account_id: None,
    },
];

/// The catalog's connection ids, in the same order as the provider table.
pub const FREE_PROVIDER_IDS: [&str; FREE_PROVIDERS.len()] = {
    let mut ids = [""; FREE_PROVIDERS.len()];
    let mut i = 0;
    while i < ids.len() {
        ids[i] = FREE_PROVIDERS[i].id;
        i += 1;
    }
    ids
};

/// Finds a free provider by its exact connection id.
pub fn free_provider(id: &str) -> Option<&'static FreeProviderInfo> {
    FREE_PROVIDERS.iter().find(|provider| provider.id == id)
}

/// Provider-specific fields used to construct an API address.
#[derive(Debug, Clone, Copy, Default)]
pub struct FreeAddress<'a> {
    pub account_id: Option<&'a str>,
    pub region: Option<Region>,
}

/// The mainland China or international Zhipu portal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Region {
    Cn,
    Global,
}

/// Whether an account id can be embedded in a Cloudflare API address.
pub fn valid_account_id(id: Option<&str>) -> bool {
    id.is_some_and(|id| (8..=64).contains(&id.len()) && id.bytes().all(|c| c.is_ascii_alphanumeric()))
}

/// The provider's OpenAI-style endpoint, when all required address fields are valid.
pub fn free_base_url(id: &str, address: FreeAddress<'_>) -> Option<String> {
    let base = match id {
        "fc-groq" => "https://api.groq.com/openai/v1",
        "fc-openrouter" => "https://openrouter.ai/api/v1",
        "fc-cloudflare" => {
            let account = address.account_id.filter(|id| valid_account_id(Some(id)))?;
            return Some(format!(
                "https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1"
            ));
        }
        "fc-mistral" => "https://api.mistral.ai/v1",
        "fc-zhipu" if address.region == Some(Region::Global) => "https://api.z.ai/api/paas/v4",
        "fc-zhipu" => "https://open.bigmodel.cn/api/paas/v4",
        _ => return None,
    };
    Some(base.to_owned())
}

/// Price information supplied by the provider's listing.
#[derive(Debug, Clone, Copy, Default)]
pub struct PriceFacts {
    pub priced: bool,
}

/// Gives the refusal reason for a model outside the provider's free offering.
pub fn paid_model_reason(provider_id: &str, model_id: &str, facts: PriceFacts) -> Option<String> {
    if facts.priced {
        return Some(format!(
            "{model_id} costs money (its listed price is above zero)."
        ));
    }
    match provider_id {
        "fc-openrouter" if model_id != "openrouter/free" && !model_id.ends_with(":free") => {
            Some(format!("{model_id} is not a :free model on OpenRouter."))
        }
        "fc-zhipu" if !model_id.to_ascii_lowercase().contains("flash") => {
            Some(format!(
                "{model_id} is not one of Zhipu's free Flash models."
            ))
        }
        _ => None,
    }
}

/// A text model and whether the catalog considers it free.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListedModel {
    pub id: String,
    pub free: bool,
    pub reason: Option<String>,
}

/// Reads an OpenAI-style or Cloudflare listing in provider order.
pub fn parse_model_list(provider_id: &str, json: &Value) -> Vec<ListedModel> {
    let rows = match (json.get("data"), json.get("result")) {
        (Some(Value::Arr(rows)), _) | (_, Some(Value::Arr(rows))) => rows,
        _ => return Vec::new(),
    };
    rows.iter()
        .filter_map(|row| {
            let name = row.get("name").and_then(Value::as_str);
            // Cloudflare puts its callable names in `name` and UUIDs in `id`.
            let id = name
                .filter(|name| name.starts_with("@cf/") || name.starts_with("@hf/"))
                .or_else(|| row.get("id").and_then(Value::as_str))
                .or(name)
                .filter(|id| !id.is_empty() && is_text_model_id(id))?;
            let priced = row.get("pricing").is_some_and(|pricing| {
                ["prompt", "completion"]
                    .into_iter()
                    .filter_map(|key| pricing.get(key))
                    .any(|price| {
                        let price = price_number(price);
                        price > 0.0 || price.is_nan()
                    })
            });
            let reason = paid_model_reason(provider_id, id, PriceFacts { priced });
            Some(ListedModel {
                id: id.to_owned(),
                free: reason.is_none(),
                reason,
            })
        })
        .collect()
}

// Matches the name-part filter in packages/shared/src/text-models.ts.
pub(crate) fn is_text_model_id(id: &str) -> bool {
    let id = id.to_ascii_lowercase();
    let separators = ['/', '.', '_', ':', '@', '-'];
    // These names span a dash, and neither part is blocked on its own.
    let blocked_compound = ["dall-e", "stable-diffusion"].into_iter().any(|name| {
        id.match_indices(name).any(|(start, _)| {
            let rest = &id[start + name.len()..];
            (start == 0 || id[..start].ends_with(separators))
                && (rest.is_empty()
                    || rest.starts_with(separators)
                    || rest.starts_with(|c: char| c.is_ascii_digit()))
        })
    });
    !blocked_compound
        && !id.split(separators).any(|part| {
            part.char_indices()
                .filter(|(_, c)| c.is_ascii_digit())
                .map(|(index, _)| &part[..index])
                .chain(std::iter::once(part))
                .any(is_non_text_part)
        })
}

fn is_non_text_part(part: &str) -> bool {
    matches!(
        part,
        "audio" | "live" | "realtime" | "speech" | "transcribe" | "transcription" | "whisper"
            | "image" | "images" | "imagen" | "veo" | "lyria" | "flux" | "sdxl" | "moderation"
            | "guard" | "ocr" | "aqa" | "orpheus" | "kokoro" | "base" | "pt" | "starcoder"
            | "santacoder" | "codegen"
    ) || ((part.ends_with("tts") || part.starts_with("embed") || part.starts_with("rerank"))
        && part.bytes().all(|byte| byte.is_ascii_alphanumeric()))
}

// The listing uses JavaScript Number coercion and refuses positive or unparseable prices.
fn price_number(value: &Value) -> f64 {
    match value {
        Value::Null | Value::Bool(false) => 0.0,
        Value::Bool(true) => 1.0,
        Value::Num(text) | Value::Str(text) => parse_price(text),
        Value::Arr(items) => parse_price(&array_price_text(items)),
        Value::Obj(_) => f64::NAN,
    }
}

fn array_price_text(items: &[Value]) -> String {
    items
        .iter()
        .map(|item| match item {
            Value::Null => String::new(),
            Value::Bool(value) => value.to_string(),
            Value::Num(text) | Value::Str(text) => text.clone(),
            Value::Arr(items) => array_price_text(items),
            Value::Obj(_) => "[object Object]".to_owned(),
        })
        .collect::<Vec<_>>()
        .join(",")
}

fn parse_price(text: &str) -> f64 {
    let text = text.trim_matches(|c: char| {
        (c.is_whitespace() && c != '\u{0085}') || c == '\u{feff}'
    });
    match text {
        "" => return 0.0,
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    for (prefixes, radix) in [(["0x", "0X"], 16), (["0o", "0O"], 8), (["0b", "0B"], 2)] {
        if let Some(digits) = prefixes.into_iter().find_map(|prefix| text.strip_prefix(prefix)) {
            if digits.is_empty() || !digits.chars().all(|digit| digit.is_digit(radix)) {
                return f64::NAN;
            }
            return f64::from(digits.bytes().any(|digit| digit != b'0'));
        }
    }
    // Rust also accepts spellings such as `inf`, which Number treats as NaN.
    if text.bytes().any(|byte| byte.is_ascii_alphabetic() && !matches!(byte, b'e' | b'E')) {
        return f64::NAN;
    }
    text.parse().unwrap_or(f64::NAN)
}

/// The listing URL, including Cloudflare's text generation filter.
pub fn model_list_url(id: &str, base_url: &str) -> String {
    let base = base_url.trim_end_matches('/');
    if id == "fc-cloudflare" {
        let base = base.strip_suffix("/ai/v1").unwrap_or(base);
        format!("{base}/ai/models/search?task=Text%20Generation&per_page=100")
    } else {
        format!("{base}/models")
    }
}
