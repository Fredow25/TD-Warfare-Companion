//! The companion API (contract v1, packages/contract). HTTPS only, except loopback.

use serde::{Deserialize, Serialize};
use std::time::Duration;

pub const CONTRACT_HEADER: &str = "x-companion-contract";
pub const CONTRACT_VERSION: &str = "1";
pub const MAX_LINES_PER_BATCH: usize = 500;
pub const MAX_RAW_LENGTH: usize = 4000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LinkedCharacter {
    pub character_id: i64,
    pub character_name: String,
    pub corporation_ticker: Option<String>,
    pub alliance_ticker: Option<String>,
    /// The character granted the location scope: the server can tell its system while a report is live.
    #[serde(default)]
    pub location_shared: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeResponse { pub device_id: String, pub characters: Vec<LinkedCharacter> }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReportSystem { pub system_id: i64, pub name: String }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ActiveReport {
    pub report_id: String,
    #[serde(default)]
    pub title: String,
    pub systems: Vec<ReportSystem>,
    pub started_at: String,
    pub state: String,          // "live" | "closed"
    #[serde(default)]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusResponse {
    pub server_time: String,
    pub poll_after_seconds: u64,
    pub reports: Vec<ActiveReport>,
    /// This device's characters' current system, from ESI (only while a report is live). Optional in contract v1.
    #[serde(default)]
    pub locations: Vec<CharacterLocation>,
}

/// Where ESI saw a character, and when.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CharacterLocation { pub character_id: i64, pub system_id: i64, pub name: String, pub observed_at: String }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RawLine { pub offset: u64, pub timestamp: String, pub raw: String }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinesRequest { pub report_id: String, pub character_id: i64, pub session_id: String, pub lines: Vec<RawLine> }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LinesResponse { pub accepted: u64, pub duplicates: u64, pub accepted_offset: u64, pub report_state: String }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStartRequest { pub code_challenge: String, pub code_challenge_method: String, pub redirect_uri: String, pub state: String }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStartResponse { pub authorize_url: String, pub expires_at: String }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthExchangeRequest { pub code: String, pub code_verifier: String, pub redirect_uri: String, #[serde(skip_serializing_if = "Option::is_none")] pub device_name: Option<String> }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthExchangeResponse { pub device_token: String, pub device_id: String }

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApiError {
    /// No connection, timeout, TLS failure, dropped socket.
    Network,
    /// Non-2xx with the contract's error code.
    Status { status: u16, code: String, retry_after: Option<u64> },
    /// 2xx whose body didn't match the contract.
    Decode,
}

impl ApiError {
    pub fn is_retryable(&self) -> bool {
        match self { ApiError::Network | ApiError::Decode => true, ApiError::Status { status, .. } => *status == 429 || *status >= 500 }
    }
}

/// Everything the engine needs from the server — a trait so tests can fake it.
pub trait Api: Send + Sync {
    /// With `token`, the flow adds the signed-in character to that device (and rotates its token).
    fn auth_start(&self, req: &AuthStartRequest, token: Option<&str>) -> Result<AuthStartResponse, ApiError>;
    fn auth_exchange(&self, req: &AuthExchangeRequest) -> Result<AuthExchangeResponse, ApiError>;
    fn delete_device(&self, token: &str) -> Result<(), ApiError>;
    fn me(&self, token: &str) -> Result<MeResponse, ApiError>;
    fn status(&self, token: &str) -> Result<StatusResponse, ApiError>;
    fn lines(&self, token: &str, req: &LinesRequest) -> Result<LinesResponse, ApiError>;
}

/// HTTPS everywhere; plain HTTP only to loopback (development, the mock server).
pub fn validate_base_url(s: &str) -> Result<url::Url, String> {
    let u = url::Url::parse(s).map_err(|_| "not a URL".to_string())?;
    let loopback = matches!(u.host_str(), Some("127.0.0.1") | Some("[::1]"));
    match u.scheme() {
        "https" => Ok(u),
        "http" if loopback => Ok(u),
        _ => Err("the server must use https:// (http:// is allowed only for 127.0.0.1)".into()),
    }
}

pub struct HttpApi { base: String, http: reqwest::blocking::Client }

impl HttpApi {
    pub fn new(base_url: &str) -> Result<Self, String> {
        let u = validate_base_url(base_url)?;
        let https_only = u.scheme() == "https";
        let http = reqwest::blocking::Client::builder()
            .https_only(https_only)
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!("TD-Warfare-Companion/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| format!("http client: {e}"))?;
        Ok(Self { base: u.as_str().trim_end_matches('/').to_string(), http })
    }

    fn send<T: for<'de> Deserialize<'de>>(&self, rb: reqwest::blocking::RequestBuilder) -> Result<T, ApiError> {
        let res = rb.header(CONTRACT_HEADER, CONTRACT_VERSION).send().map_err(|_| ApiError::Network)?;
        let status = res.status().as_u16();
        if (200..300).contains(&status) {
            if status == 204 { return serde_json::from_str("null").map_err(|_| ApiError::Decode); }
            return res.json::<T>().map_err(|_| ApiError::Decode);
        }
        let retry_after = res.headers().get("retry-after").and_then(|v| v.to_str().ok()).and_then(|v| v.trim().parse().ok());
        #[derive(Deserialize)]
        struct E { error: String }
        let code = res.json::<E>().map(|e| e.error).unwrap_or_else(|_| "unknown".into());
        Err(ApiError::Status { status, code, retry_after })
    }
    fn url(&self, path: &str) -> String { format!("{}{}", self.base, path) }
}

impl Api for HttpApi {
    fn auth_start(&self, req: &AuthStartRequest, token: Option<&str>) -> Result<AuthStartResponse, ApiError> {
        let mut r = self.http.post(self.url("/companion/auth/start")).json(req);
        if let Some(t) = token { r = r.bearer_auth(t); }
        self.send(r)
    }
    fn auth_exchange(&self, req: &AuthExchangeRequest) -> Result<AuthExchangeResponse, ApiError> { self.send(self.http.post(self.url("/companion/auth/exchange")).json(req)) }
    fn delete_device(&self, token: &str) -> Result<(), ApiError> {
        self.send::<serde_json::Value>(self.http.delete(self.url("/companion/auth/device")).bearer_auth(token)).map(|_| ())
    }
    fn me(&self, token: &str) -> Result<MeResponse, ApiError> { self.send(self.http.get(self.url("/companion/me")).bearer_auth(token)) }
    fn status(&self, token: &str) -> Result<StatusResponse, ApiError> { self.send(self.http.get(self.url("/companion/status")).bearer_auth(token)) }
    fn lines(&self, token: &str, req: &LinesRequest) -> Result<LinesResponse, ApiError> { self.send(self.http.post(self.url("/companion/lines")).bearer_auth(token).json(req)) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn https_only_except_loopback() {
        assert!(validate_base_url("https://warfare.example").is_ok());
        assert!(validate_base_url("http://127.0.0.1:8787").is_ok());
        assert!(validate_base_url("http://warfare.example").is_err());
        assert!(validate_base_url("http://192.168.1.5:8787").is_err());
        assert!(validate_base_url("ftp://x").is_err());
    }
}
