mod db;
mod session_store;
mod telegram;

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use grammers_client::SignInError;
use grammers_client::client::{LoginToken, PasswordToken};
use grammers_client::message::{InputMessage, Message};
use grammers_client::session::types::PeerRef;
use grammers_client::tl;
use napi::bindgen_prelude::*;
use napi_derive::napi;
use tokio::sync::Mutex;

use crate::db::{Db, SessionData};
use crate::telegram::click::{
    self, ClickOutcome, DEFAULT_CLICK_WAIT, InlineCandidate, extract_inline_buttons,
};
use crate::telegram::webview::{self, WebViewLaunch, WebViewOptions};
use crate::telegram::{DICE_EMOTICONS, TelegramConnection};

fn to_napi_err(err: impl std::fmt::Display) -> Error {
    Error::from_reason(format!("{err:#}"))
}

#[napi(object)]
pub struct SessionRecord {
    pub user_id: i64,
    pub name: String,
    pub session_path: String,
}

impl From<SessionData> for SessionRecord {
    fn from(s: SessionData) -> Self {
        Self {
            user_id: s.user_id,
            name: s.name,
            session_path: s.session_path,
        }
    }
}

#[napi(object)]
pub struct SentMessage {
    pub id: i32,
    pub text: String,
}

#[napi(object)]
pub struct SentDice {
    pub id: i32,
    pub emoticon: String,
}

#[napi(object)]
#[derive(Default)]
pub struct JsWebViewOptions {
    pub platform: Option<String>,
    pub start_param: Option<String>,
    pub theme_params: Option<String>,
    pub compact: Option<bool>,
    pub fullscreen: Option<bool>,
    pub write_allowed: Option<bool>,
    pub from_bot_menu: Option<bool>,
    pub silent: Option<bool>,
}

impl From<Option<JsWebViewOptions>> for WebViewOptions {
    fn from(opts: Option<JsWebViewOptions>) -> Self {
        let Some(opts) = opts else {
            return Self::default();
        };
        Self {
            platform: opts.platform,
            start_param: opts.start_param,
            theme_params: opts.theme_params,
            compact: opts.compact.unwrap_or(false),
            fullscreen: opts.fullscreen.unwrap_or(false),
            write_allowed: opts.write_allowed.unwrap_or(false),
            from_bot_menu: opts.from_bot_menu.unwrap_or(false),
            silent: opts.silent.unwrap_or(false),
        }
    }
}

#[napi(object)]
pub struct RequestWebViewOptions {
    pub bot: Option<String>,
    pub platform: Option<String>,
    pub start_param: Option<String>,
    pub theme_params: Option<String>,
    pub compact: Option<bool>,
    pub fullscreen: Option<bool>,
    pub from_bot_menu: Option<bool>,
    pub silent: Option<bool>,
}

impl RequestWebViewOptions {
    fn into_webview_options(self) -> (Option<String>, WebViewOptions) {
        let bot = self.bot;
        let opts = WebViewOptions {
            platform: self.platform,
            start_param: self.start_param,
            theme_params: self.theme_params,
            compact: self.compact.unwrap_or(false),
            fullscreen: self.fullscreen.unwrap_or(false),
            write_allowed: false,
            from_bot_menu: self.from_bot_menu.unwrap_or(false),
            silent: self.silent.unwrap_or(false),
        };
        (bot, opts)
    }
}

#[napi(object)]
pub struct ProlongWebViewOptions {
    pub bot: Option<String>,
    pub silent: Option<bool>,
}

#[napi(object)]
pub struct WebViewBotOptions {
    pub bot: Option<String>,
}

#[napi(object)]
pub struct WebViewResult {
    pub url: String,
    pub query_id: Option<String>,
    pub fullsize: bool,
    pub fullscreen: bool,
    pub same_origin: bool,
}

impl From<WebViewLaunch> for WebViewResult {
    fn from(launch: WebViewLaunch) -> Self {
        Self {
            url: launch.url,
            query_id: launch.query_id.map(|id| id.to_string()),
            fullsize: launch.fullsize,
            fullscreen: launch.fullscreen,
            same_origin: launch.same_origin,
        }
    }
}

#[napi(object)]
pub struct ClickOptions {
    pub timeout_ms: Option<u32>,
    pub web_view: Option<JsWebViewOptions>,
}

#[napi(object)]
pub struct ClickButtonOptions {
    pub web_view: Option<JsWebViewOptions>,
}

#[napi(object)]
pub struct ClickResult {
    pub kind: String,
    pub value: String,
    pub query_id: Option<String>,
    pub fullsize: Option<bool>,
    pub fullscreen: Option<bool>,
}

impl From<ClickOutcome> for ClickResult {
    fn from(outcome: ClickOutcome) -> Self {
        match outcome {
            ClickOutcome::Answer(answer) => Self {
                kind: "answer".to_string(),
                value: answer.unwrap_or_default(),
                query_id: None,
                fullsize: None,
                fullscreen: None,
            },
            ClickOutcome::Url(url) => Self {
                kind: "url".to_string(),
                value: url,
                query_id: None,
                fullsize: None,
                fullscreen: None,
            },
            ClickOutcome::WebView(launch) => Self {
                kind: "webview".to_string(),
                value: launch.url,
                query_id: launch.query_id.map(|id| id.to_string()),
                fullsize: Some(launch.fullsize),
                fullscreen: Some(launch.fullscreen),
            },
        }
    }
}

#[napi(object)]
pub struct InlineButtonInfo {
    pub index: u32,
    pub text: String,
    pub kind: String,
    pub url: Option<String>,
}

#[napi(object)]
pub struct InlineKeyboardInfo {
    pub message_id: i32,
    pub text: String,
    pub buttons: Vec<InlineButtonInfo>,
}

#[napi(object)]
pub struct WaitKeyboardOptions {
    pub timeout_ms: Option<u32>,
    pub key: Option<String>,
}

#[napi(object)]
pub struct LoggedInUser {
    pub user_id: i64,
    pub name: String,
}

#[napi(object)]
pub struct SignInOutcome {
    pub status: String,
    pub user: Option<LoggedInUser>,
}

#[napi]
pub struct NativeLoginToken {
    token: Mutex<Option<LoginToken>>,
}

#[napi]
pub struct NativeTelegramClient {
    connection: Arc<TelegramConnection>,
    pending_password: Arc<Mutex<Option<PasswordToken>>>,
}

#[napi]
impl NativeTelegramClient {
    #[napi(factory)]
    pub async fn open(session_path: String) -> Result<Self> {
        let connection = TelegramConnection::open(&session_path)
            .await
            .map_err(to_napi_err)?;
        Ok(Self {
            connection: Arc::new(connection),
            pending_password: Arc::new(Mutex::new(None)),
        })
    }

    #[napi]
    pub async fn is_authorized(&self) -> Result<bool> {
        self.connection
            .client
            .is_authorized()
            .await
            .map_err(to_napi_err)
    }

    #[napi]
    pub async fn resolve_chat(
        &self,
        chat_id: Option<String>,
        chat_name: Option<String>,
    ) -> Result<NativeChat> {
        let peer = telegram::resolve_peer(
            &self.connection.client,
            chat_id.as_deref(),
            chat_name.as_deref(),
        )
        .await
        .map_err(to_napi_err)?;

        Ok(NativeChat {
            connection: Arc::clone(&self.connection),
            peer,
            state: Arc::new(Mutex::new(ChatState::default())),
        })
    }

    #[napi]
    pub async fn open_mini_app(
        &self,
        url: String,
        options: Option<JsWebViewOptions>,
    ) -> Result<WebViewResult> {
        let opts: WebViewOptions = options.into();
        webview::open_miniapp(&self.connection.client, &url, &opts)
            .await
            .map(Into::into)
            .map_err(to_napi_err)
    }

    #[napi]
    pub async fn resolve_mini_app(
        &self,
        url: String,
        options: Option<JsWebViewOptions>,
    ) -> Result<String> {
        let opts: WebViewOptions = options.into();
        webview::resolve_url_if_miniapp(&self.connection.client, &url, &opts)
            .await
            .map_err(to_napi_err)
    }

    #[napi]
    pub async fn request_login_code(&self, phone: String) -> Result<NativeLoginToken> {
        let token = self
            .connection
            .client
            .request_login_code(&phone, &telegram::api_hash())
            .await
            .map_err(to_napi_err)?;
        Ok(NativeLoginToken {
            token: Mutex::new(Some(token)),
        })
    }

    #[napi]
    pub async fn sign_in(&self, token: &NativeLoginToken, code: String) -> Result<SignInOutcome> {
        let login_token = token
            .token
            .lock()
            .await
            .take()
            .ok_or_else(|| Error::from_reason("login token has already been consumed"))?;

        match self.connection.client.sign_in(&login_token, &code).await {
            Ok(user) => Ok(SignInOutcome {
                status: "signed_in".to_string(),
                user: Some(LoggedInUser {
                    user_id: user.id().bare_id_unchecked(),
                    name: user.full_name(),
                }),
            }),
            Err(SignInError::PasswordRequired(pw_token)) => {
                *self.pending_password.lock().await = Some(pw_token);
                Ok(SignInOutcome {
                    status: "password_required".to_string(),
                    user: None,
                })
            }
            Err(err) => Err(to_napi_err(err)),
        }
    }

    #[napi]
    pub async fn check_password(&self, password: String) -> Result<LoggedInUser> {
        let pw_token = self
            .pending_password
            .lock()
            .await
            .take()
            .ok_or_else(|| Error::from_reason("no pending 2FA password challenge"))?;

        let user = self
            .connection
            .client
            .check_password(pw_token, password.trim())
            .await
            .map_err(to_napi_err)?;

        Ok(LoggedInUser {
            user_id: user.id().bare_id_unchecked(),
            name: user.full_name(),
        })
    }

    #[napi]
    pub async fn shutdown(&self) -> Result<()> {
        self.connection.shutdown().await;
        Ok(())
    }
}

struct CachedKeyboard {
    message: Message,
    candidates: Vec<InlineCandidate>,
}

#[derive(Default)]
struct ChatState {
    last_message: Option<Message>,
    inline_keyboards: HashMap<i32, CachedKeyboard>,
}

#[napi]
pub struct NativeChat {
    connection: Arc<TelegramConnection>,
    peer: PeerRef,
    state: Arc<Mutex<ChatState>>,
}

#[napi]
impl NativeChat {
    #[napi]
    pub async fn send_text(&self, text: String) -> Result<SentMessage> {
        let message = self
            .connection
            .client
            .send_message(self.peer, text.as_str())
            .await
            .map_err(to_napi_err)?;
        let out = SentMessage {
            id: message.id(),
            text: message.text().to_string(),
        };
        self.state.lock().await.last_message = Some(message);
        Ok(out)
    }

    #[napi]
    pub async fn send_dice(&self, emoticon: Option<String>) -> Result<SentDice> {
        let emoticon = emoticon.unwrap_or_else(|| "🎲".to_string());
        if !DICE_EMOTICONS.contains(&emoticon.as_str()) {
            return Err(Error::from_reason(format!(
                "unsupported dice emoticon `{emoticon}`; expected one of {}",
                DICE_EMOTICONS.join(", ")
            )));
        }

        let input = InputMessage::new().media(tl::types::InputMediaDice {
            emoticon: emoticon.clone(),
        });
        let message = self
            .connection
            .client
            .send_message(self.peer, input)
            .await
            .map_err(to_napi_err)?;
        let id = message.id();
        self.state.lock().await.last_message = Some(message);
        Ok(SentDice { id, emoticon })
    }

    #[napi]
    pub async fn click(&self, key: String, options: Option<ClickOptions>) -> Result<ClickResult> {
        if key.trim().is_empty() {
            return Err(Error::from_reason("click(key) requires a non-empty key"));
        }
        let (timeout_ms, webview_opts) = match options {
            Some(opts) => (opts.timeout_ms, WebViewOptions::from(opts.web_view)),
            None => (None, WebViewOptions::default()),
        };
        let wait = timeout_ms
            .map(|ms| Duration::from_millis(u64::from(ms)))
            .unwrap_or(DEFAULT_CLICK_WAIT);
        let previous = self.state.lock().await.last_message.clone();
        let outcome = click::click_by_key(
            &self.connection,
            self.peer,
            previous.as_ref(),
            &key,
            wait,
            &webview_opts,
        )
        .await
        .map_err(to_napi_err)?;
        Ok(outcome.into())
    }

    #[napi]
    pub async fn wait_inline_keyboard(
        &self,
        options: Option<WaitKeyboardOptions>,
    ) -> Result<InlineKeyboardInfo> {
        let wait = options
            .as_ref()
            .and_then(|o| o.timeout_ms)
            .map(|ms| Duration::from_millis(u64::from(ms)))
            .unwrap_or(DEFAULT_CLICK_WAIT);
        let key = options
            .as_ref()
            .and_then(|o| o.key.as_deref())
            .filter(|k| !k.trim().is_empty());

        let previous = self.state.lock().await.last_message.clone();
        let messages = click::inline_keyboard_messages(
            &self.connection,
            self.peer,
            previous.as_ref(),
            key,
            wait,
        )
        .await
        .map_err(to_napi_err)?;

        let message = messages[0].clone();
        let candidates = extract_inline_buttons(message.reply_markup().as_ref());
        let message_id = message.id();
        let text = message.text().to_string();

        let buttons = candidates
            .iter()
            .enumerate()
            .map(|(index, c)| InlineButtonInfo {
                index: index as u32,
                text: c.text.clone(),
                kind: c.kind().to_string(),
                url: c.url().map(str::to_string),
            })
            .collect();

        self.state.lock().await.inline_keyboards.insert(
            message_id,
            CachedKeyboard {
                message,
                candidates,
            },
        );

        Ok(InlineKeyboardInfo {
            message_id,
            text,
            buttons,
        })
    }

    #[napi]
    pub async fn click_button(
        &self,
        message_id: i32,
        index: u32,
        options: Option<ClickButtonOptions>,
    ) -> Result<ClickResult> {
        let (message, target) = {
            let guard = self.state.lock().await;
            let cached = guard.inline_keyboards.get(&message_id).ok_or_else(|| {
                Error::from_reason(format!(
                    "unknown inline keyboard messageId `{message_id}`; call waitInlineKeyboard() first"
                ))
            })?;
            let candidate = cached.candidates.get(index as usize).ok_or_else(|| {
                Error::from_reason(format!(
                    "button index {index} out of range for messageId `{message_id}` (len={})",
                    cached.candidates.len()
                ))
            })?;
            (cached.message.clone(), candidate.target.clone())
        };

        let webview_opts: WebViewOptions = options.and_then(|o| o.web_view).into();
        let outcome = click::click_target(
            &self.connection.client,
            self.peer,
            &message,
            &target,
            &webview_opts,
        )
        .await
        .map_err(to_napi_err)?;
        Ok(outcome.into())
    }

    #[napi]
    pub async fn request_web_view(
        &self,
        url: Option<String>,
        options: Option<RequestWebViewOptions>,
    ) -> Result<WebViewResult> {
        let (bot_username, opts) = match options {
            Some(o) => o.into_webview_options(),
            None => (None, WebViewOptions::default()),
        };
        let bot =
            webview::resolve_chat_bot(&self.connection.client, self.peer, bot_username.as_deref())
                .await
                .map_err(to_napi_err)?;

        webview::request_web_view(&self.connection.client, self.peer, bot, url, &opts)
            .await
            .map(Into::into)
            .map_err(to_napi_err)
    }

    #[napi]
    pub async fn open_mini_app(
        &self,
        url: String,
        options: Option<JsWebViewOptions>,
    ) -> Result<WebViewResult> {
        let opts: WebViewOptions = options.into();
        webview::open_miniapp(&self.connection.client, &url, &opts)
            .await
            .map(Into::into)
            .map_err(to_napi_err)
    }

    #[napi]
    pub async fn resolve_mini_app(
        &self,
        url: String,
        options: Option<JsWebViewOptions>,
    ) -> Result<String> {
        let opts: WebViewOptions = options.into();
        webview::resolve_url_if_miniapp(&self.connection.client, &url, &opts)
            .await
            .map_err(to_napi_err)
    }

    #[napi]
    pub async fn prolong_web_view(
        &self,
        query_id: String,
        options: Option<ProlongWebViewOptions>,
    ) -> Result<bool> {
        let parsed_id = query_id
            .trim()
            .parse::<i64>()
            .map_err(|err| Error::from_reason(format!("invalid queryId `{query_id}`: {err}")))?;
        let (bot_username, silent) = match options {
            Some(o) => (o.bot, o.silent.unwrap_or(false)),
            None => (None, false),
        };
        let bot =
            webview::resolve_chat_bot(&self.connection.client, self.peer, bot_username.as_deref())
                .await
                .map_err(to_napi_err)?;

        webview::prolong_web_view(&self.connection.client, self.peer, bot, parsed_id, silent)
            .await
            .map_err(to_napi_err)
    }

    #[napi]
    pub async fn send_web_view_data(
        &self,
        button_text: String,
        data: String,
        options: Option<WebViewBotOptions>,
    ) -> Result<()> {
        let bot_username = options.and_then(|o| o.bot);
        let bot =
            webview::resolve_chat_bot(&self.connection.client, self.peer, bot_username.as_deref())
                .await
                .map_err(to_napi_err)?;

        webview::send_web_view_data(&self.connection.client, bot, button_text, data)
            .await
            .map_err(to_napi_err)
    }

    #[napi]
    pub async fn invoke_web_view_custom_method(
        &self,
        custom_method: String,
        params_json: String,
        options: Option<WebViewBotOptions>,
    ) -> Result<String> {
        let bot_username = options.and_then(|o| o.bot);
        let bot =
            webview::resolve_chat_bot(&self.connection.client, self.peer, bot_username.as_deref())
                .await
                .map_err(to_napi_err)?;

        webview::invoke_web_view_custom_method(
            &self.connection.client,
            bot,
            custom_method,
            params_json,
        )
        .await
        .map_err(to_napi_err)
    }
}

#[napi]
pub fn list_sessions() -> Result<Vec<SessionRecord>> {
    let db = Db::new().map_err(to_napi_err)?;
    let sessions = db.list_sessions().map_err(to_napi_err)?;
    Ok(sessions.into_iter().map(Into::into).collect())
}

#[napi]
pub fn get_session(user_id: i64) -> Result<Option<SessionRecord>> {
    let db = Db::new().map_err(to_napi_err)?;
    let session = db.get_session(user_id).map_err(to_napi_err)?;
    Ok(session.map(Into::into))
}

#[napi]
pub fn insert_session(record: SessionRecord) -> Result<()> {
    let db = Db::new().map_err(to_napi_err)?;
    db.insert_session(&SessionData {
        user_id: record.user_id,
        name: record.name,
        session_path: record.session_path,
    })
    .map_err(to_napi_err)
}

#[napi]
pub fn remove_all_sessions() -> Result<()> {
    let db = Db::new().map_err(to_napi_err)?;
    db.remove_all().map_err(to_napi_err)
}

#[napi]
pub fn session_path_for_phone(phone: String) -> Result<String> {
    let path = telegram::session_path_for_phone(&phone).map_err(to_napi_err)?;
    Ok(path.to_string_lossy().into_owned())
}

#[napi]
pub fn dice_emoticons() -> Vec<String> {
    DICE_EMOTICONS.iter().map(|s| (*s).to_string()).collect()
}
