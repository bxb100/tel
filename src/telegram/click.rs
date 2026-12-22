use crate::telegram::TelegramConnection;
use crate::telegram::webview::{self, WebViewLaunch, WebViewOptions};
use anyhow::{Result, bail};
use grammers_client::Client;
use grammers_client::message::Message;
use grammers_client::session::types::{PeerId, PeerRef};
use grammers_client::tl;
use grammers_client::tl::types::{InlineButtonTypeUrl, InlineButtonTypeWebView};
use grammers_client::update::Update;
use std::time::Duration;
use tokio::sync::broadcast::error::RecvError;
use tokio::time::{Instant, timeout_at};
use tracing::info;

pub const CLICK_LOOKUP_LIMIT: usize = 30;
pub const DEFAULT_CLICK_WAIT: Duration = Duration::from_secs(15);

/// What a completed inline button click produced.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClickOutcome {
    /// A callback button was clicked; carries the bot's answer text, if it replied.
    Answer(Option<String>),
    /// A URL button was matched; carries its target.
    Url(String),
    /// An Inline WebView button was launched via `messages.requestWebView`;
    /// carries the signed launch URL (with `#tgWebAppData=...`) and metadata.
    WebView(WebViewLaunch),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InlineButtonMatch {
    Callback(Vec<u8>),
    Url(String),
    WebView(String),
    Unsupported(String),
}

#[derive(Debug, Clone)]
pub struct InlineCandidate {
    pub text: String,
    pub target: InlineButtonMatch,
}

impl InlineCandidate {
    pub fn kind(&self) -> &'static str {
        match &self.target {
            InlineButtonMatch::Callback(_) => "callback",
            InlineButtonMatch::Url(_) => "url",
            InlineButtonMatch::WebView(_) => "webview",
            InlineButtonMatch::Unsupported(_) => "unsupported",
        }
    }

    pub fn url(&self) -> Option<&str> {
        match &self.target {
            InlineButtonMatch::Url(url) | InlineButtonMatch::WebView(url) => Some(url.as_str()),
            _ => None,
        }
    }
}

/// Finds or waits for messages containing an inline keyboard in `peer`.
pub async fn inline_keyboard_messages(
    connection: &TelegramConnection,
    peer: PeerRef,
    previous_message: Option<&Message>,
    key: Option<&str>,
    wait: Duration,
) -> Result<Vec<Message>> {
    let ready = |messages: &[Message]| match key {
        None => !messages.is_empty(),
        Some(key) => messages.iter().any(|message| {
            matches!(
                find_inline_button(message.reply_markup().as_ref(), key),
                Some(
                    InlineButtonMatch::Callback(_)
                        | InlineButtonMatch::Url(_)
                        | InlineButtonMatch::WebView(_)
                )
            )
        }),
    };

    let previous = previous_message
        .filter(|message| !extract_inline_buttons(message.reply_markup().as_ref()).is_empty())
        .cloned();
    let mut found: Vec<Message> = previous.iter().cloned().collect();
    if ready(&found) {
        return Ok(found);
    }

    found.extend(recent_inline_keyboards(&connection.client, peer).await?);
    if ready(&found) {
        return Ok(found);
    }

    let deadline = Instant::now() + wait;
    let mut updates = connection.updates.lock().await;
    loop {
        match timeout_at(deadline, updates.recv()).await {
            Ok(Ok(update)) => {
                if let Some(message) = inline_keyboard_from_update(update, peer.id) {
                    found.insert(0, message);
                    if ready(&found) {
                        return Ok(found);
                    }
                }
            }
            Ok(Err(RecvError::Lagged(_))) => {}
            Ok(Err(RecvError::Closed)) | Err(_) => break,
        }
    }

    if !found.is_empty() {
        return Ok(found);
    }

    bail!(
        "no inline keyboard buttons found in the latest {CLICK_LOOKUP_LIMIT} messages or within {wait:?}"
    )
}

/// Clicks the first inline keyboard button whose text starts with `key`.
pub async fn click_by_key(
    connection: &TelegramConnection,
    peer: PeerRef,
    previous_message: Option<&Message>,
    key: &str,
    wait: Duration,
    webview_options: &WebViewOptions,
) -> Result<ClickOutcome> {
    let messages =
        inline_keyboard_messages(connection, peer, previous_message, Some(key), wait).await?;
    click_inline_keyboard_key(&connection.client, peer, &messages, key, webview_options).await
}

/// Clicks a specific inline button target on `message`.
pub async fn click_target(
    client: &Client,
    peer: PeerRef,
    message: &Message,
    target: &InlineButtonMatch,
    webview_options: &WebViewOptions,
) -> Result<ClickOutcome> {
    match target {
        InlineButtonMatch::Callback(data) => {
            click_inline_callback(client, peer, message.id(), data.clone()).await
        }
        InlineButtonMatch::Url(url) => Ok(ClickOutcome::Url(url.clone())),
        InlineButtonMatch::WebView(url) => {
            let bot = webview::resolve_message_bot(peer, message).await?;
            let launch =
                webview::request_web_view(client, peer, bot, Some(url.clone()), webview_options)
                    .await?;
            Ok(ClickOutcome::WebView(launch))
        }
        InlineButtonMatch::Unsupported(text) => {
            bail!("matched inline keyboard button `{text}`, but this button type is not supported")
        }
    }
}

async fn recent_inline_keyboards(client: &Client, peer: PeerRef) -> Result<Vec<Message>> {
    let mut messages = client.iter_messages(peer).limit(CLICK_LOOKUP_LIMIT);

    let mut found = Vec::new();
    while let Some(message) = messages.next().await? {
        if !extract_inline_buttons(message.reply_markup().as_ref()).is_empty() {
            found.push(message);
        }
    }
    Ok(found)
}

fn inline_keyboard_from_update(update: Update, peer: PeerId) -> Option<Message> {
    let message = match update {
        Update::NewMessage(message) | Update::MessageEdited(message) => message.into_inner(),
        _ => return None,
    };
    (message.peer_id() == peer
        && !extract_inline_buttons(message.reply_markup().as_ref()).is_empty())
    .then_some(message)
}

pub fn extract_inline_buttons(markup: Option<&tl::enums::ReplyMarkup>) -> Vec<InlineCandidate> {
    match markup {
        Some(tl::enums::ReplyMarkup::ReplyInlineMarkup(markup)) => {
            let mut candidates = Vec::new();
            for row in &markup.rows {
                let tl::enums::KeyboardInlineButtonRow::Row(row) = row;
                for button in &row.buttons {
                    let tl::enums::KeyboardInlineButton::Button(button) = button;
                    let target = match &button.r#type {
                        tl::enums::InlineButtonType::Callback(callback) => {
                            InlineButtonMatch::Callback(callback.data.clone())
                        }
                        tl::enums::InlineButtonType::Url(InlineButtonTypeUrl { url }) => {
                            InlineButtonMatch::Url(url.clone())
                        }
                        tl::enums::InlineButtonType::WebView(InlineButtonTypeWebView { url }) => {
                            InlineButtonMatch::WebView(url.clone())
                        }
                        _ => InlineButtonMatch::Unsupported(button.text.clone()),
                    };
                    candidates.push(InlineCandidate {
                        text: button.text.clone(),
                        target,
                    });
                }
            }
            candidates
        }
        _ => Vec::new(),
    }
}

async fn click_inline_keyboard_key(
    client: &Client,
    peer: PeerRef,
    messages: &[Message],
    key: &str,
    webview_options: &WebViewOptions,
) -> Result<ClickOutcome> {
    let mut unsupported = None;
    for message in messages {
        match find_inline_button(message.reply_markup().as_ref(), key) {
            Some(
                target @ (InlineButtonMatch::Callback(_)
                | InlineButtonMatch::Url(_)
                | InlineButtonMatch::WebView(_)),
            ) => {
                return click_target(client, peer, message, &target, webview_options).await;
            }
            Some(InlineButtonMatch::Unsupported(text)) => unsupported = Some(text),
            None => {}
        }
    }

    if let Some(text) = unsupported {
        bail!("matched inline keyboard button `{text}`, but this button type is not supported")
    }

    bail!(
        "no inline keyboard button found for key `{key}` in the latest {CLICK_LOOKUP_LIMIT} messages"
    )
}

async fn click_inline_callback(
    client: &Client,
    peer: PeerRef,
    message_id: i32,
    data: Vec<u8>,
) -> Result<ClickOutcome> {
    let answer = client
        .invoke(&tl::functions::messages::GetBotCallbackAnswer {
            game: false,
            peer: peer.into(),
            msg_id: message_id,
            data: Some(data),
            password: None,
        })
        .await?;
    callback_answer_outcome(answer)
}

fn callback_answer_outcome(answer: tl::enums::messages::BotCallbackAnswer) -> Result<ClickOutcome> {
    let tl::enums::messages::BotCallbackAnswer::Answer(answer) = answer;
    let text = answer.message.filter(|message| !message.trim().is_empty());
    if answer.alert {
        bail!(
            "click received a modal alert: {}",
            text.as_deref().unwrap_or("no message")
        );
    }
    if let Some(url) = answer.url {
        return Ok(ClickOutcome::Url(url));
    }
    if let Some(text) = text.as_deref() {
        info!("{text}");
    }
    Ok(ClickOutcome::Answer(text))
}

fn find_inline_button(
    markup: Option<&tl::enums::ReplyMarkup>,
    key: &str,
) -> Option<InlineButtonMatch> {
    extract_inline_buttons(markup)
        .into_iter()
        .find(|candidate| candidate.text.starts_with(key))
        .map(|candidate| candidate.target)
}

#[cfg(test)]
mod tests {
    use grammers_client::tl;

    use super::{
        ClickOutcome, InlineButtonMatch, callback_answer_outcome, extract_inline_buttons,
        find_inline_button,
    };

    #[test]
    fn finds_inline_callback_button_by_text() {
        let markup = tl::types::ReplyInlineMarkup {
            force_reply: false,
            rows: vec![
                tl::types::KeyboardInlineButtonRow {
                    buttons: vec![
                        tl::types::KeyboardInlineButton {
                            style: None,
                            text: "🎯 签到".to_string(),
                            r#type: tl::enums::InlineButtonType::Callback(
                                tl::types::InlineButtonTypeCallback {
                                    requires_password: false,
                                    data: b"checkin".to_vec(),
                                },
                            ),
                        }
                        .into(),
                    ],
                }
                .into(),
            ],
        }
        .into();

        let matched = find_inline_button(Some(&markup), "🎯 签到");
        match matched {
            Some(InlineButtonMatch::Callback(data)) => assert_eq!(data, b"checkin"),
            _ => panic!("expected inline callback button"),
        }
    }

    #[test]
    fn finds_inline_url_button_by_prefix() {
        let markup = tl::types::ReplyInlineMarkup {
            force_reply: false,
            rows: vec![
                tl::types::KeyboardInlineButtonRow {
                    buttons: vec![
                        tl::types::KeyboardInlineButton {
                            style: None,
                            text: "打开网页".to_string(),
                            r#type: tl::enums::InlineButtonType::Url(
                                tl::types::InlineButtonTypeUrl {
                                    url: "https://example.com/dashboard".to_string(),
                                },
                            ),
                        }
                        .into(),
                    ],
                }
                .into(),
            ],
        }
        .into();

        let matched = find_inline_button(Some(&markup), "打开网页");
        match matched {
            Some(InlineButtonMatch::Url(url)) => assert_eq!(url, "https://example.com/dashboard"),
            _ => panic!("expected inline url button"),
        }
    }

    #[test]
    fn finds_inline_webview_button_by_prefix() {
        let markup = tl::types::ReplyInlineMarkup {
            force_reply: false,
            rows: vec![
                tl::types::KeyboardInlineButtonRow {
                    buttons: vec![
                        tl::types::KeyboardInlineButton {
                            style: None,
                            text: "📱 打开小程序".to_string(),
                            r#type: tl::enums::InlineButtonType::WebView(
                                tl::types::InlineButtonTypeWebView {
                                    url: "https://app.example.com/checkin".to_string(),
                                },
                            ),
                        }
                        .into(),
                    ],
                }
                .into(),
            ],
        }
        .into();

        let matched = find_inline_button(Some(&markup), "📱");
        match matched {
            Some(InlineButtonMatch::WebView(url)) => {
                assert_eq!(url, "https://app.example.com/checkin")
            }
            _ => panic!("expected inline webview button"),
        }
    }

    #[test]
    fn ignores_reply_keyboard_buttons_for_click() {
        let markup = tl::types::ReplyKeyboardMarkup {
            resize: false,
            single_use: false,
            selective: false,
            persistent: false,
            force_reply: false,
            rows: vec![
                tl::types::KeyboardButtonRow {
                    buttons: vec![
                        tl::types::KeyboardButton {
                            style: None,
                            text: "🎯 签到".to_string(),
                            r#type: tl::enums::ButtonType::Default,
                        }
                        .into(),
                    ],
                }
                .into(),
            ],
            placeholder: None,
        }
        .into();

        assert!(find_inline_button(Some(&markup), "🎯 签到").is_none());
    }

    #[test]
    fn extracts_non_empty_callback_answer_text() {
        let answer = tl::types::messages::BotCallbackAnswer {
            alert: false,
            has_url: false,
            native_ui: false,
            message: Some("checked in".to_string()),
            url: None,
            cache_time: 0,
        }
        .into();

        match callback_answer_outcome(answer).unwrap() {
            ClickOutcome::Answer(text) => assert_eq!(text.as_deref(), Some("checked in")),
            other => panic!("expected an answer, got {other:?}"),
        }
    }

    #[test]
    fn ignores_blank_callback_answer_text() {
        let answer = tl::types::messages::BotCallbackAnswer {
            alert: false,
            has_url: false,
            native_ui: false,
            message: Some("   ".to_string()),
            url: None,
            cache_time: 0,
        }
        .into();

        match callback_answer_outcome(answer).unwrap() {
            ClickOutcome::Answer(text) => assert!(text.is_none()),
            other => panic!("expected an answer, got {other:?}"),
        }
    }

    #[test]
    fn returns_the_url_of_a_callback_answer() {
        let answer = tl::types::messages::BotCallbackAnswer {
            alert: false,
            has_url: true,
            native_ui: false,
            message: None,
            url: Some("https://example.com/app".to_string()),
            cache_time: 0,
        }
        .into();

        match callback_answer_outcome(answer).unwrap() {
            ClickOutcome::Url(url) => assert_eq!(url, "https://example.com/app"),
            other => panic!("expected a url, got {other:?}"),
        }
    }

    #[test]
    fn modal_alert_stops_click_with_an_error() {
        let answer = tl::types::messages::BotCallbackAnswer {
            alert: true,
            has_url: false,
            native_ui: false,
            message: Some("Please verify your account".to_string()),
            url: None,
            cache_time: 0,
        }
        .into();

        let err = callback_answer_outcome(answer).unwrap_err().to_string();
        assert!(err.contains("modal alert"), "got: {err}");
        assert!(err.contains("Please verify your account"), "got: {err}");
    }

    #[test]
    fn extracts_all_inline_buttons_including_webview() {
        let markup = tl::types::ReplyInlineMarkup {
            force_reply: false,
            rows: vec![
                tl::types::KeyboardInlineButtonRow {
                    buttons: vec![
                        tl::types::KeyboardInlineButton {
                            style: None,
                            text: "Option A".to_string(),
                            r#type: tl::enums::InlineButtonType::Callback(
                                tl::types::InlineButtonTypeCallback {
                                    requires_password: false,
                                    data: b"a".to_vec(),
                                },
                            ),
                        }
                        .into(),
                        tl::types::KeyboardInlineButton {
                            style: None,
                            text: "Option B".to_string(),
                            r#type: tl::enums::InlineButtonType::Url(
                                tl::types::InlineButtonTypeUrl {
                                    url: "https://example.com/b".to_string(),
                                },
                            ),
                        }
                        .into(),
                        tl::types::KeyboardInlineButton {
                            style: None,
                            text: "Option C".to_string(),
                            r#type: tl::enums::InlineButtonType::WebView(
                                tl::types::InlineButtonTypeWebView {
                                    url: "https://app.example.com/c".to_string(),
                                },
                            ),
                        }
                        .into(),
                    ],
                }
                .into(),
            ],
        }
        .into();

        let candidates = extract_inline_buttons(Some(&markup));
        assert_eq!(candidates.len(), 3);
        assert_eq!(candidates[0].kind(), "callback");
        assert_eq!(candidates[1].kind(), "url");
        assert_eq!(candidates[1].url(), Some("https://example.com/b"));
        assert_eq!(candidates[2].kind(), "webview");
        assert_eq!(candidates[2].url(), Some("https://app.example.com/c"));
    }
}
