mod db;
mod miniapp;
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
pub struct ClickResult {
    pub kind: String,
    pub value: String,
}

impl From<ClickOutcome> for ClickResult {
    fn from(outcome: ClickOutcome) -> Self {
        match outcome {
            ClickOutcome::Answer(answer) => Self {
                kind: "answer".to_string(),
                value: answer.unwrap_or_default(),
            },
            ClickOutcome::Url(url) => Self {
                kind: "url".to_string(),
                value: url,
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
    pub async fn resolve_mini_app(&self, url: String) -> Result<String> {
        miniapp::resolve_url_if_miniapp(&self.connection.client, &url)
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

#[derive(Default)]
struct ChatState {
    last_message: Option<Message>,
    inline_keyboards: HashMap<i32, Vec<InlineCandidate>>,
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
    pub async fn click(&self, key: String, timeout_ms: Option<u32>) -> Result<ClickResult> {
        if key.trim().is_empty() {
            return Err(Error::from_reason("click(key) requires a non-empty key"));
        }
        let wait = timeout_ms
            .map(|ms| Duration::from_millis(u64::from(ms)))
            .unwrap_or(DEFAULT_CLICK_WAIT);
        let previous = self.state.lock().await.last_message.clone();
        let outcome =
            click::click_by_key(&self.connection, self.peer, previous.as_ref(), &key, wait)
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

        let message = &messages[0];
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

        self.state
            .lock()
            .await
            .inline_keyboards
            .insert(message_id, candidates);

        Ok(InlineKeyboardInfo {
            message_id,
            text,
            buttons,
        })
    }

    #[napi]
    pub async fn click_button(&self, message_id: i32, index: u32) -> Result<ClickResult> {
        let target = {
            let guard = self.state.lock().await;
            let candidates = guard.inline_keyboards.get(&message_id).ok_or_else(|| {
                Error::from_reason(format!(
                    "unknown inline keyboard messageId `{message_id}`; call waitInlineKeyboard() first"
                ))
            })?;
            let candidate = candidates.get(index as usize).ok_or_else(|| {
                Error::from_reason(format!(
                    "button index {index} out of range for messageId `{message_id}` (len={})",
                    candidates.len()
                ))
            })?;
            candidate.target.clone()
        };

        let outcome = click::click_target(&self.connection.client, self.peer, message_id, &target)
            .await
            .map_err(to_napi_err)?;
        Ok(outcome.into())
    }

    #[napi]
    pub async fn resolve_mini_app(&self, url: String) -> Result<String> {
        miniapp::resolve_url_if_miniapp(&self.connection.client, &url)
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
