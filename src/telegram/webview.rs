use anyhow::{Context, Result, anyhow, bail};
use grammers_client::message::Message;
use grammers_client::peer::Peer;
use grammers_client::session::types::{PeerKind, PeerRef};
use grammers_client::{Client, tl};
use regex_lite::Regex;
use std::sync::LazyLock;
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

const DEFAULT_PLATFORM: &str = "android";

static RANDOM_ID_SEQ: AtomicI64 = AtomicI64::new(1);

static MINIAPP_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^https?://t\.me/(?P<bot>[^/?#]+)/(?P<app>[^/?#]+)(?:[?#]|$)").unwrap()
});
static STARTAPP_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[?&]startapp=(?P<v>[^&#]*)").unwrap());

/// Parsed Telegram Direct Link MiniApp (`https://t.me/<bot>/<short_name>[?startapp=...]`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MiniAppLink {
    pub bot: String,
    pub short_name: String,
    pub start_param: Option<String>,
}

/// Extensible options shared across Telegram WebView / MiniApp RPCs.
#[derive(Debug, Clone, Default)]
pub struct WebViewOptions {
    /// Client platform identifier sent to Telegram (defaults to `"android"`).
    pub platform: Option<String>,
    /// Optional `start_param` override.
    pub start_param: Option<String>,
    /// Optional JSON-serialized Telegram `theme_params`.
    pub theme_params: Option<String>,
    pub compact: bool,
    pub fullscreen: bool,
    /// Only used by `messages.requestAppWebView`.
    pub write_allowed: bool,
    /// Only used by `messages.requestWebView`.
    pub from_bot_menu: bool,
    /// Only used by `messages.requestWebView` / `messages.prolongWebView`.
    pub silent: bool,
}

impl WebViewOptions {
    fn platform_str(&self) -> String {
        self.platform
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_PLATFORM)
            .to_string()
    }

    fn theme_params_tl(&self) -> Option<tl::enums::DataJson> {
        self.theme_params
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|data| tl::types::DataJson {
                data: data.to_string(),
            })
            .map(Into::into)
    }
}

/// Structured result of launching a Telegram WebView or MiniApp.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebViewLaunch {
    /// Signed WebView URL containing `#tgWebAppData=...` (initData) for SDK auth.
    pub url: String,
    /// Optional WebView session `query_id` used for `prolongWebView`.
    pub query_id: Option<i64>,
    pub fullsize: bool,
    pub fullscreen: bool,
    pub same_origin: bool,
}

impl From<tl::enums::WebViewResult> for WebViewLaunch {
    fn from(result: tl::enums::WebViewResult) -> Self {
        match result {
            tl::enums::WebViewResult::Url(url) => Self {
                url: url.url,
                query_id: url.query_id,
                fullsize: url.fullsize,
                fullscreen: url.fullscreen,
                same_origin: url.same_origin,
            },
        }
    }
}

pub fn parse_miniapp_link(url: &str) -> Option<MiniAppLink> {
    let caps = MINIAPP_RE.captures(url.trim())?;
    let short_name = &caps["app"];
    if short_name.bytes().all(|b| b.is_ascii_digit()) {
        return None; // t.me/<channel>/<msg_id> is a post link, not a MiniApp
    }
    let start_param = STARTAPP_RE
        .captures(url)
        .map(|c| c["v"].to_string())
        .filter(|v| !v.is_empty());
    Some(MiniAppLink {
        bot: caps["bot"].to_string(),
        short_name: short_name.to_string(),
        start_param,
    })
}

/// Resolves a bot username (e.g. `@some_bot` or `some_bot`) to a `PeerRef`.
pub async fn resolve_bot_peer(client: &Client, username: &str) -> Result<PeerRef> {
    let clean = username.trim().trim_start_matches('@');
    let peer = client
        .resolve_username(clean)
        .await
        .with_context(|| format!("failed to resolve bot @{clean}"))?
        .with_context(|| format!("bot @{clean} not found"))?;
    peer.to_ref()
        .await
        .map_err(|err| anyhow!("{err}"))?
        .with_context(|| format!("cannot use @{clean} as a peer"))
}

/// Resolves the `InputUser` representing the bot that owns an inline WebView button
/// on `message` in `peer` (handles inline bots via `via_bot_id`, bots in groups via
/// `message.sender()`, and direct bot chats via `peer`).
pub async fn resolve_message_bot(peer: PeerRef, message: &Message) -> Result<tl::enums::InputUser> {
    if let Some(via_bot_id) = message.via_bot_id() {
        return Ok(tl::types::InputUserFromMessage {
            peer: peer.into(),
            msg_id: message.id(),
            user_id: via_bot_id,
        }
        .into());
    }

    if let Some(Peer::User(user)) = message.sender() {
        if let Ok(Some(user_ref)) = user.to_ref().await {
            return Ok(user_ref.into());
        }
        return Ok(tl::types::InputUserFromMessage {
            peer: peer.into(),
            msg_id: message.id(),
            user_id: user.id().bare_id_unchecked(),
        }
        .into());
    }

    if peer.id.kind() == PeerKind::User {
        return Ok(peer.into());
    }

    bail!(
        "cannot determine bot user for inline WebView button on message {}",
        message.id()
    )
}

/// Resolves an optional explicit bot username, falling back to `peer` when in a DM with a bot.
pub async fn resolve_chat_bot(
    client: &Client,
    peer: PeerRef,
    bot_username: Option<&str>,
) -> Result<tl::enums::InputUser> {
    if let Some(username) = bot_username.map(str::trim).filter(|s| !s.is_empty()) {
        let bot_ref = resolve_bot_peer(client, username).await?;
        return Ok(bot_ref.into());
    }

    if peer.id.kind() == PeerKind::User {
        return Ok(peer.into());
    }

    bail!("bot username is required when calling WebView APIs in a non-DM chat")
}

/// Invokes `messages.requestWebView` to obtain a Telegram-signed WebView launch URL
/// (used for `InlineButtonType::WebView` buttons and explicit WebView requests).
pub async fn request_web_view(
    client: &Client,
    peer: PeerRef,
    bot: tl::enums::InputUser,
    url: Option<String>,
    options: &WebViewOptions,
) -> Result<WebViewLaunch> {
    let result = client
        .invoke(&tl::functions::messages::RequestWebView {
            from_bot_menu: options.from_bot_menu,
            silent: options.silent,
            compact: options.compact,
            fullscreen: options.fullscreen,
            peer: peer.into(),
            bot,
            url,
            start_param: options.start_param.clone(),
            theme_params: options.theme_params_tl(),
            platform: options.platform_str(),
            reply_to: None,
            send_as: None,
        })
        .await
        .context("failed to request Telegram WebView (messages.requestWebView)")?;

    Ok(result.into())
}

/// Invokes `messages.requestAppWebView` for a Direct Link MiniApp (`t.me/<bot>/<app>`).
pub async fn request_app_web_view(
    client: &Client,
    link: &MiniAppLink,
    options: &WebViewOptions,
) -> Result<WebViewLaunch> {
    let bot_ref = resolve_bot_peer(client, &link.bot).await?;
    let start_param = options
        .start_param
        .clone()
        .or_else(|| link.start_param.clone());

    let result = client
        .invoke(&tl::functions::messages::RequestAppWebView {
            write_allowed: options.write_allowed,
            compact: options.compact,
            fullscreen: options.fullscreen,
            peer: (&bot_ref).into(),
            app: tl::enums::InputBotApp::ShortName(tl::types::InputBotAppShortName {
                bot_id: (&bot_ref).into(),
                short_name: link.short_name.clone(),
            }),
            start_param,
            theme_params: options.theme_params_tl(),
            platform: options.platform_str(),
        })
        .await
        .with_context(|| {
            format!(
                "failed to open MiniApp @{}/{} (messages.requestAppWebView)",
                link.bot, link.short_name
            )
        })?;

    Ok(result.into())
}

/// Opens a Direct Link MiniApp URL (`https://t.me/<bot>/<app>[?startapp=...]`)
/// and returns its full [`WebViewLaunch`]. Fails if `url` is not a MiniApp link.
pub async fn open_miniapp(
    client: &Client,
    url: &str,
    options: &WebViewOptions,
) -> Result<WebViewLaunch> {
    let link =
        parse_miniapp_link(url).with_context(|| format!("not a Telegram MiniApp link: `{url}`"))?;
    request_app_web_view(client, &link, options).await
}

/// Resolves `url` via `messages.requestAppWebView` if it is a Telegram MiniApp link;
/// otherwise returns `url` unchanged.
pub async fn resolve_url_if_miniapp(
    client: &Client,
    url: &str,
    options: &WebViewOptions,
) -> Result<String> {
    let Some(link) = parse_miniapp_link(url) else {
        return Ok(url.to_string());
    };
    Ok(request_app_web_view(client, &link, options).await?.url)
}

/// Invokes `messages.prolongWebView` to keep an active WebView `query_id` alive.
pub async fn prolong_web_view(
    client: &Client,
    peer: PeerRef,
    bot: tl::enums::InputUser,
    query_id: i64,
    silent: bool,
) -> Result<bool> {
    client
        .invoke(&tl::functions::messages::ProlongWebView {
            silent,
            peer: peer.into(),
            bot,
            query_id,
            reply_to: None,
            send_as: None,
        })
        .await
        .context("failed to prolong Telegram WebView (messages.prolongWebView)")
}

/// Invokes `messages.sendWebViewData` to send data back to a bot from a WebView.
pub async fn send_web_view_data(
    client: &Client,
    bot: tl::enums::InputUser,
    button_text: String,
    data: String,
) -> Result<()> {
    client
        .invoke(&tl::functions::messages::SendWebViewData {
            bot,
            random_id: next_random_id(),
            button_text,
            data,
        })
        .await
        .context("failed to send WebView data (messages.sendWebViewData)")?;
    Ok(())
}

/// Invokes `bots.invokeWebViewCustomMethod` (e.g. CloudStorage / custom bot methods).
pub async fn invoke_web_view_custom_method(
    client: &Client,
    bot: tl::enums::InputUser,
    custom_method: String,
    params_json: String,
) -> Result<String> {
    let response = client
        .invoke(&tl::functions::bots::InvokeWebViewCustomMethod {
            bot,
            custom_method,
            params: tl::types::DataJson { data: params_json }.into(),
        })
        .await
        .context("failed to invoke WebView custom method (bots.invokeWebViewCustomMethod)")?;

    let tl::enums::DataJson::Json(json) = response;
    Ok(json.data)
}

fn next_random_id() -> i64 {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as i64)
        .unwrap_or(0);
    let seq = RANDOM_ID_SEQ.fetch_add(1, Ordering::Relaxed);
    nanos ^ (seq.wrapping_mul(0x517c_c1b7_2722_0a95_u64 as i64))
}

#[cfg(test)]
mod tests {
    use super::{MiniAppLink, WebViewOptions, parse_miniapp_link};

    #[test]
    fn parses_miniapp_link_with_and_without_startapp() {
        assert_eq!(
            parse_miniapp_link("https://t.me/my_bot/app"),
            Some(MiniAppLink {
                bot: "my_bot".to_string(),
                short_name: "app".to_string(),
                start_param: None,
            })
        );

        assert_eq!(
            parse_miniapp_link("https://t.me/my_bot/checkin?startapp=ref_123&foo=bar"),
            Some(MiniAppLink {
                bot: "my_bot".to_string(),
                short_name: "checkin".to_string(),
                start_param: Some("ref_123".to_string()),
            })
        );
    }

    #[test]
    fn ignores_non_miniapp_links_and_channel_posts() {
        assert_eq!(parse_miniapp_link("https://t.me/some_channel/12345"), None);
        assert_eq!(parse_miniapp_link("https://example.com/webapp"), None);
        assert_eq!(parse_miniapp_link("https://t.me/only_bot"), None);
    }

    #[test]
    fn webview_options_defaults_platform_to_android() {
        let opts = WebViewOptions::default();
        assert_eq!(opts.platform_str(), "android");
        assert!(opts.theme_params_tl().is_none());
    }
}
