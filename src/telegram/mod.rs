pub mod click;
pub mod webview;

use std::env;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, Result, anyhow, bail};
use grammers_client::sender::{SenderPoolFatHandle, UpdatesConfiguration};
use grammers_client::session::types::PeerRef;
use grammers_client::update::Update;
use grammers_client::{Client, SenderPool};
use tokio::sync::{Mutex, broadcast};
use tokio::task::JoinHandle;

use crate::session_store::RusqliteSession;

pub const DICE_EMOTICONS: [&str; 6] = ["🎲", "🏀", "🎯", "⚽", "🎳", "🎰"];

const DEFAULT_API_ID: i32 = 9911045;
const DEFAULT_API_HASH: &str = "45ae393448c97ddbd6c74d02b31ea024";
const SESSION_DIR: &str = ".tel/sessions";
const UPDATE_BUFFER: usize = 64;

pub struct TelegramConnection {
    pub client: Client,
    pub updates: Mutex<broadcast::Receiver<Update>>,
    updates_task: Mutex<Option<JoinHandle<()>>>,
    handle: SenderPoolFatHandle,
    runner_task: Mutex<Option<JoinHandle<()>>>,
}

impl TelegramConnection {
    pub async fn open<P: AsRef<Path>>(session_path: P) -> Result<Self> {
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
        } = SenderPool::new(Arc::clone(&session), api_id()?);
        let client = Client::new(handle.clone());
        let runner_task = tokio::spawn(runner.run());
        let mut stream = client
            .stream_updates(updates, UpdatesConfiguration::default())
            .await
            .map_err(|err| anyhow!("failed to start the update stream: {err}"))?;
        let (updates_tx, updates_rx) = broadcast::channel(UPDATE_BUFFER);
        let updates_task = tokio::spawn(async move {
            while let Ok(update) = stream.next().await {
                if updates_tx.send(update).is_err() {
                    break;
                }
            }
        });

        Ok(Self {
            client,
            updates: Mutex::new(updates_rx),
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
}

pub fn api_hash() -> String {
    env::var("TG_API_HASH").unwrap_or_else(|_| DEFAULT_API_HASH.to_string())
}

fn api_id() -> Result<i32> {
    match env::var("TG_API_ID") {
        Ok(value) => value
            .parse::<i32>()
            .context("TG_API_ID must be a valid i32"),
        Err(_) => Ok(DEFAULT_API_ID),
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

pub async fn resolve_peer(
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
