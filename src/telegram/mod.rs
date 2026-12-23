pub mod click;
pub mod webview;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use grammers_client::SignInError;
use grammers_client::client::{LoginToken, PasswordToken};
use grammers_client::message::{InputMessage, Message};
use grammers_client::sender::{SenderPoolFatHandle, UpdatesConfiguration};
use grammers_client::session::types::PeerRef;
use grammers_client::update::Update;
use grammers_client::{Client, SenderPool, tl};
use tokio::sync::{Mutex, broadcast};
use tokio::task::JoinHandle;

use crate::session_store::RusqliteSession;
use crate::telegram::click::{ClickOutcome, InlineButtonMatch};
use crate::telegram::webview::{WebViewLaunch, WebViewOptions};

pub const DICE_EMOTICONS: [&str; 6] = ["🎲", "🏀", "🎯", "⚽", "🎳", "🎰"];

const DEFAULT_API_ID: i32 = 9911045;
const DEFAULT_API_HASH: &str = "45ae393448c97ddbd6c74d02b31ea024";
const SESSION_DIR: &str = ".tel/sessions";
const UPDATE_BUFFER: usize = 64;

#[derive(Debug, Clone)]
pub struct TelegramConfig {
    pub api_id: i32,
    pub api_hash: String,
}

impl Default for TelegramConfig {
    fn default() -> Self {
        Self {
            api_id: DEFAULT_API_ID,
            api_hash: DEFAULT_API_HASH.to_string(),
        }
    }
}

pub struct AuthUser {
    pub user_id: i64,
    pub name: String,
}

pub enum AuthOutcome {
    SignedIn(AuthUser),
    PasswordRequired(PasswordToken),
}

pub struct TelegramConnection {
    client: Client,
    api_hash: String,
    updates_tx: broadcast::Sender<Update>,
    updates_task: Mutex<Option<JoinHandle<()>>>,
    handle: SenderPoolFatHandle,
    runner_task: Mutex<Option<JoinHandle<()>>>,
}

impl TelegramConnection {
    pub async fn open<P: AsRef<Path>>(session_path: P, config: TelegramConfig) -> Result<Self> {
        if config.api_id <= 0 {
            bail!("api_id must be a positive integer");
        }
        let api_hash = config.api_hash.trim().to_string();
        if api_hash.is_empty() {
            bail!("api_hash cannot be empty");
        }

        let session = Arc::new(RusqliteSession::open(session_path.as_ref()).with_context(
            || {
                format!(
                    "failed to open Telegram session at {}",
                    session_path.as_ref().display()
                )
            },
        )?);
        let SenderPool {
            runner,
            handle,
            updates,
        } = SenderPool::new(Arc::clone(&session), config.api_id);
        let client = Client::new(handle.clone());
        let runner_task = tokio::spawn(runner.run());
        let mut stream = client
            .stream_updates(updates, UpdatesConfiguration::default())
            .await
            .map_err(|err| anyhow!("failed to start the update stream: {err}"))?;
        let (updates_tx, _) = broadcast::channel(UPDATE_BUFFER);
        let updates_tx_task = updates_tx.clone();
        let updates_task = tokio::spawn(async move {
            while let Ok(update) = stream.next().await {
                let _ = updates_tx_task.send(update);
            }
        });

        Ok(Self {
            client,
            api_hash,
            updates_tx,
            updates_task: Mutex::new(Some(updates_task)),
            handle,
            runner_task: Mutex::new(Some(runner_task)),
        })
    }

    pub async fn shutdown(&self) {
        self.handle.quit();
        if let Some(runner_task) = self.runner_task.lock().await.take() {
            let _ = runner_task.await;
        }
        if let Some(updates_task) = self.updates_task.lock().await.take() {
            updates_task.abort();
            let _ = updates_task.await;
        }
    }

    pub async fn is_authorized(&self) -> Result<bool> {
        Ok(self.client.is_authorized().await?)
    }

    pub async fn request_login_code(&self, phone: &str) -> Result<LoginToken> {
        Ok(self
            .client
            .request_login_code(phone, &self.api_hash)
            .await?)
    }

    pub async fn sign_in(&self, token: &LoginToken, code: &str) -> Result<AuthOutcome> {
        match self.client.sign_in(token, code).await {
            Ok(user) => Ok(AuthOutcome::SignedIn(AuthUser {
                user_id: user.id().bare_id_unchecked(),
                name: user.full_name(),
            })),
            Err(SignInError::PasswordRequired(pw_token)) => {
                Ok(AuthOutcome::PasswordRequired(pw_token))
            }
            Err(err) => Err(err.into()),
        }
    }

    pub async fn check_password(&self, token: PasswordToken, password: &str) -> Result<AuthUser> {
        let user = self.client.check_password(token, password).await?;
        Ok(AuthUser {
            user_id: user.id().bare_id_unchecked(),
            name: user.full_name(),
        })
    }

    pub async fn resolve_peer(
        &self,
        chat_id: Option<&str>,
        chat_name: Option<&str>,
    ) -> Result<PeerRef> {
        resolve_peer(&self.client, chat_id, chat_name).await
    }

    pub async fn open_mini_app(
        &self,
        url: &str,
        options: &WebViewOptions,
    ) -> Result<WebViewLaunch> {
        webview::open_miniapp(&self.client, url, options).await
    }

    pub async fn resolve_mini_app(&self, url: &str, options: &WebViewOptions) -> Result<String> {
        webview::resolve_url_if_miniapp(&self.client, url, options).await
    }

    pub async fn send_text(&self, peer: PeerRef, text: &str) -> Result<Message> {
        Ok(self.client.send_message(peer, text).await?)
    }

    pub async fn send_dice(&self, peer: PeerRef, emoticon: &str) -> Result<Message> {
        let input = InputMessage::new().media(tl::types::InputMediaDice {
            emoticon: emoticon.to_string(),
        });
        Ok(self.client.send_message(peer, input).await?)
    }

    pub async fn wait_inline_keyboards(
        &self,
        peer: PeerRef,
        previous_message: Option<&Message>,
        key: Option<&str>,
        wait: Duration,
    ) -> Result<Vec<Message>> {
        click::inline_keyboard_messages(
            &self.client,
            self.updates_tx.subscribe(),
            peer,
            previous_message,
            key,
            wait,
        )
        .await
    }

    pub async fn click_by_key(
        &self,
        peer: PeerRef,
        previous_message: Option<&Message>,
        key: &str,
        wait: Duration,
        webview_options: &WebViewOptions,
    ) -> Result<ClickOutcome> {
        click::click_by_key(
            &self.client,
            self.updates_tx.subscribe(),
            peer,
            previous_message,
            key,
            wait,
            webview_options,
        )
        .await
    }

    pub async fn click_target(
        &self,
        peer: PeerRef,
        message: &Message,
        target: &InlineButtonMatch,
        webview_options: &WebViewOptions,
    ) -> Result<ClickOutcome> {
        click::click_target(&self.client, peer, message, target, webview_options).await
    }

    pub async fn request_chat_web_view(
        &self,
        peer: PeerRef,
        bot_username: Option<&str>,
        url: Option<String>,
        options: &WebViewOptions,
    ) -> Result<WebViewLaunch> {
        let bot = webview::resolve_chat_bot(&self.client, peer, bot_username).await?;
        webview::request_web_view(&self.client, peer, bot, url, options).await
    }

    pub async fn prolong_chat_web_view(
        &self,
        peer: PeerRef,
        bot_username: Option<&str>,
        query_id: i64,
        silent: bool,
    ) -> Result<bool> {
        let bot = webview::resolve_chat_bot(&self.client, peer, bot_username).await?;
        webview::prolong_web_view(&self.client, peer, bot, query_id, silent).await
    }

    pub async fn send_chat_web_view_data(
        &self,
        peer: PeerRef,
        bot_username: Option<&str>,
        button_text: String,
        data: String,
    ) -> Result<()> {
        let bot = webview::resolve_chat_bot(&self.client, peer, bot_username).await?;
        webview::send_web_view_data(&self.client, bot, button_text, data).await
    }

    pub async fn invoke_chat_web_view_custom_method(
        &self,
        peer: PeerRef,
        bot_username: Option<&str>,
        custom_method: String,
        params_json: String,
    ) -> Result<String> {
        let bot = webview::resolve_chat_bot(&self.client, peer, bot_username).await?;
        webview::invoke_web_view_custom_method(&self.client, bot, custom_method, params_json).await
    }
}

pub fn session_path_for_phone(phone: &str) -> Result<PathBuf> {
    let dir = ensure_session_dir()?;
    Ok(dir.join(format!("{}.sqlite", sanitize_filename(phone))))
}

pub fn ensure_session_dir() -> Result<PathBuf> {
    let dir = PathBuf::from(SESSION_DIR);
    std::fs::create_dir_all(&dir).context("failed to create Telegram session directory")?;
    Ok(dir)
}

fn sanitize_filename(value: &str) -> String {
    let sanitized: String = value
        .chars()
        .filter_map(|ch| match ch {
            'a'..='z' | 'A'..='Z' | '0'..='9' => Some(ch),
            '+' => Some('p'),
            '-' | '_' => Some(ch),
            _ => None,
        })
        .collect();

    if sanitized.is_empty() {
        "default".to_string()
    } else {
        sanitized
    }
}

async fn resolve_peer(
    client: &Client,
    chat_id: Option<&str>,
    chat_name: Option<&str>,
) -> Result<PeerRef> {
    if let Some(chat_id) = chat_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(peer) = find_dialog_peer(client, Some(chat_id), None).await? {
            return Ok(peer);
        }
        if let Some(peer) = resolve_username_peer(client, chat_id).await? {
            return Ok(peer);
        }
    }

    if let Some(chat_name) = chat_name.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(peer) = find_dialog_peer(client, None, Some(chat_name)).await? {
            return Ok(peer);
        }
        if let Some(peer) = resolve_username_peer(client, chat_name).await? {
            return Ok(peer);
        }
    }

    bail!(
        "failed to resolve chat; chat_id={}, chat_name={}",
        chat_id.unwrap_or(""),
        chat_name.unwrap_or("")
    )
}

async fn find_dialog_peer(
    client: &Client,
    chat_id: Option<&str>,
    chat_name: Option<&str>,
) -> Result<Option<PeerRef>> {
    let mut dialogs = client.iter_dialogs().limit(500);
    while let Some(dialog) = dialogs.next().await? {
        let peer = dialog.peer();

        if let Some(chat_id) = chat_id {
            let id_matches = dialog.peer_id().bot_api_dialog_id_unchecked().to_string() == chat_id;
            let username_matches = peer
                .username()
                .is_some_and(|username| username.eq_ignore_ascii_case(trim_username(chat_id)));
            if id_matches || username_matches {
                return Ok(Some(dialog.peer_ref()));
            }
        }

        if let Some(chat_name) = chat_name {
            let name_matches = peer.name().is_some_and(|name| name == chat_name);
            let username_matches = peer
                .username()
                .is_some_and(|username| username.eq_ignore_ascii_case(trim_username(chat_name)));
            if name_matches || username_matches {
                return Ok(Some(dialog.peer_ref()));
            }
        }
    }

    Ok(None)
}

async fn resolve_username_peer(client: &Client, value: &str) -> Result<Option<PeerRef>> {
    let username = trim_username(value);
    if username.is_empty()
        || username.parse::<i64>().is_ok()
        || username.contains(char::is_whitespace)
    {
        return Ok(None);
    }

    let peer = client.resolve_username(username).await?;
    match peer {
        Some(peer) => Ok(Some(peer.to_ref().await.unwrap().with_context(|| {
            format!("resolved @{username}, but it cannot be used as a peer")
        })?)),
        None => Ok(None),
    }
}

//noinspection HttpUrlsUsage
fn trim_username(value: &str) -> &str {
    value
        .trim()
        .trim_start_matches('@')
        .trim_start_matches("https://t.me/")
        .trim_start_matches("http://t.me/")
        .trim_start_matches("t.me/")
}
