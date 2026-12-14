#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod database;
mod docker;
mod json_tree;
mod ssh;

use database::{Editor, Page, Table};
use docker::Container;
use eframe::egui;
use serde_json::{Value, json};
use ssh::{Connection, Stream};
use std::{
    collections::{HashMap, VecDeque},
    fs::{File, OpenOptions},
    net::UdpSocket,
    sync::mpsc::{self, Receiver, SyncSender},
    thread,
    time::{Duration, Instant},
};

const APP: &str = "Prestigious Admin";
const BACKGROUND: egui::Color32 = egui::Color32::from_rgb(11, 17, 32);
const SIDEBAR: egui::Color32 = egui::Color32::from_rgb(13, 22, 41);
const SURFACE: egui::Color32 = egui::Color32::from_rgb(20, 32, 53);
const RAISED: egui::Color32 = egui::Color32::from_rgb(26, 41, 66);
const INPUT: egui::Color32 = egui::Color32::from_rgb(10, 19, 35);
const BORDER: egui::Color32 = egui::Color32::from_rgb(41, 57, 85);
const TEXT: egui::Color32 = egui::Color32::from_rgb(230, 237, 247);
const MUTED: egui::Color32 = egui::Color32::from_rgb(144, 164, 191);
const ACCENT: egui::Color32 = egui::Color32::from_rgb(101, 201, 244);
const SUCCESS: egui::Color32 = egui::Color32::from_rgb(82, 211, 160);
const WARNING: egui::Color32 = egui::Color32::from_rgb(240, 184, 102);
const ERROR: egui::Color32 = egui::Color32::from_rgb(245, 141, 147);

fn configure_theme(ctx: &egui::Context) {
    ctx.set_theme(egui::Theme::Dark);
    ctx.all_styles_mut(|style| {
        style.visuals = egui::Visuals::dark();
        style.visuals.override_text_color = Some(TEXT);
        style.visuals.weak_text_color = Some(MUTED);
        style.visuals.panel_fill = BACKGROUND;
        style.visuals.window_fill = SURFACE;
        style.visuals.window_stroke = egui::Stroke::new(1.0_f32, BORDER);
        style.visuals.extreme_bg_color = INPUT;
        style.visuals.text_edit_bg_color = Some(INPUT);
        style.visuals.code_bg_color = INPUT;
        style.visuals.faint_bg_color = RAISED;
        style.visuals.hyperlink_color = ACCENT;
        style.visuals.warn_fg_color = WARNING;
        style.visuals.error_fg_color = ERROR;
        style.visuals.selection.bg_fill = egui::Color32::from_rgb(30, 69, 94);
        style.visuals.selection.stroke = egui::Stroke::new(1.0_f32, ACCENT);
        for widget in [
            &mut style.visuals.widgets.noninteractive,
            &mut style.visuals.widgets.inactive,
            &mut style.visuals.widgets.hovered,
            &mut style.visuals.widgets.active,
            &mut style.visuals.widgets.open,
        ] {
            widget.corner_radius = egui::CornerRadius::same(8);
            widget.bg_fill = RAISED;
            widget.weak_bg_fill = RAISED;
            widget.bg_stroke = egui::Stroke::new(1.0_f32, BORDER);
            widget.fg_stroke = egui::Stroke::new(1.0_f32, TEXT);
        }
        style.visuals.widgets.hovered.bg_stroke = egui::Stroke::new(1.0_f32, ACCENT);
        style.visuals.widgets.active.bg_fill = egui::Color32::from_rgb(30, 69, 94);
        style.visuals.widgets.active.weak_bg_fill = style.visuals.widgets.active.bg_fill;
        style.spacing.item_spacing = egui::vec2(10.0, 10.0);
        style.spacing.button_padding = egui::vec2(12.0, 8.0);
        style.spacing.interact_size.y = 34.0;
        style
            .text_styles
            .insert(egui::TextStyle::Heading, egui::FontId::proportional(24.0));
        style
            .text_styles
            .insert(egui::TextStyle::Body, egui::FontId::proportional(14.0));
        style
            .text_styles
            .insert(egui::TextStyle::Button, egui::FontId::proportional(13.0));
        style
            .text_styles
            .insert(egui::TextStyle::Small, egui::FontId::proportional(11.0));
        style
            .text_styles
            .insert(egui::TextStyle::Monospace, egui::FontId::monospace(12.0));
    });
}

fn card() -> egui::Frame {
    egui::Frame::new()
        .fill(SURFACE)
        .stroke(egui::Stroke::new(1.0_f32, BORDER))
        .corner_radius(14)
        .inner_margin(20)
}

fn badge(ui: &mut egui::Ui, text: &str, color: egui::Color32) {
    egui::Frame::new()
        .fill(color.gamma_multiply(0.12))
        .stroke(egui::Stroke::new(1.0_f32, color.gamma_multiply(0.35)))
        .corner_radius(12)
        .inner_margin(egui::Margin::symmetric(10, 5))
        .show(ui, |ui| {
            ui.label(egui::RichText::new(text).size(11.0).strong().color(color));
        });
}

fn metric(ui: &mut egui::Ui, label: &str, value: &str, color: egui::Color32) {
    card().fill(RAISED).inner_margin(16).show(ui, |ui| {
        ui.set_width(ui.available_width());
        ui.set_min_height(70.0);
        ui.label(egui::RichText::new(label).size(10.0).strong().color(MUTED));
        ui.add_space(4.0);
        ui.label(
            egui::RichText::new(value)
                .size(if value.len() > 14 { 18.0 } else { 24.0 })
                .strong()
                .color(color),
        );
    });
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum View {
    Database,
    Logs,
    Status,
}
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Feed {
    Bot,
    Logs,
    Stats,
    Events,
}
#[derive(Clone, Copy)]
enum Job {
    Connect,
    Tables,
    Browse,
    Save,
    History,
}

enum Event {
    Job(u64, Job, Result<Value, String>),
    Inventory(u64, Result<(Vec<Container>, String, u64), String>),
    Disk(u64, u64, Result<Value, String>),
    Wire(u64, u64, Feed, Result<String, String>),
    Wake,
    #[cfg(windows)]
    Exit,
}

enum Pending {
    Connect,
    Browse(Table, usize, String),
    Select(usize),
    Save(Value),
    Exit,
}

struct Admin {
    connection: Connection,
    connected: bool,
    generation: u64,
    revision: u64,
    busy: bool,
    message: String,
    view: View,
    tx: SyncSender<Event>,
    rx: Receiver<Event>,
    streams: HashMap<Feed, Stream>,
    feed_epochs: HashMap<Feed, u64>,
    tables: Vec<Table>,
    table: Option<Table>,
    page: Option<Page>,
    offset: usize,
    row_filter: String,
    applied_filter: String,
    editor: Option<Editor>,
    pending: Option<Pending>,
    containers: Vec<Container>,
    stats: HashMap<String, Value>,
    disks: Value,
    inventory_pending: bool,
    inventory_again: bool,
    disk_pending: bool,
    inventory_error: Option<String>,
    disk_error: Option<String>,
    feed_errors: HashMap<Feed, String>,
    bot: Option<(Value, Instant)>,
    logs: VecDeque<String>,
    live_logs: bool,
    log_filter: String,
    history_offset: u64,
    history_more: bool,
    exiting: bool,
    #[cfg(windows)]
    tray: Option<tray_icon::TrayIcon>,
}

fn emit(tx: &SyncSender<Event>, ctx: &egui::Context, event: Event) {
    // Repaint before a bounded send as well, so backpressure cannot deadlock a sleeping UI.
    ctx.request_repaint();
    if tx.send(event).is_ok() {
        ctx.request_repaint();
    }
}

impl Admin {
    fn new(cc: &eframe::CreationContext<'_>, tx: SyncSender<Event>, rx: Receiver<Event>) -> Self {
        configure_theme(&cc.egui_ctx);
        cc.egui_ctx
            .send_viewport_cmd(egui::ViewportCommand::SetTheme(egui::SystemTheme::Dark));
        let connection = cc
            .storage
            .and_then(|s| eframe::get_value(s, "connection"))
            .unwrap_or_default();
        let mut app = Self::with_connection(connection, tx, rx);
        #[cfg(windows)]
        if let Err(error) = app.create_tray(&cc.egui_ctx) {
            app.message =
                format!("System tray unavailable: {error}. Closing the window will exit.");
        }
        let _ = &mut app;
        app
    }

    fn with_connection(connection: Connection, tx: SyncSender<Event>, rx: Receiver<Event>) -> Self {
        Self {
            connection,
            connected: false,
            generation: 0,
            revision: 0,
            busy: false,
            message: "Use a trusted SSH host key and a key or agent. No passwords are stored."
                .into(),
            view: View::Database,
            tx,
            rx,
            streams: HashMap::new(),
            feed_epochs: HashMap::new(),
            tables: Vec::new(),
            table: None,
            page: None,
            offset: 0,
            row_filter: String::new(),
            applied_filter: String::new(),
            editor: None,
            pending: None,
            containers: Vec::new(),
            stats: HashMap::new(),
            disks: Value::Null,
            inventory_pending: false,
            inventory_again: false,
            disk_pending: false,
            inventory_error: None,
            disk_error: None,
            feed_errors: HashMap::new(),
            bot: None,
            logs: VecDeque::new(),
            live_logs: true,
            log_filter: String::new(),
            history_offset: 0,
            history_more: false,
            exiting: false,
            #[cfg(windows)]
            tray: None,
        }
    }

    fn job(&mut self, ctx: &egui::Context, job: Job, payload: Value) {
        self.busy = true;
        self.message = "Working over SSH...".into();
        let connection = self.connection.clone();
        let generation = self.generation;
        let tx = self.tx.clone();
        let ctx = ctx.clone();
        thread::spawn(move || {
            let result = connection.request(&payload);
            emit(&tx, &ctx, Event::Job(generation, job, result));
        });
    }

    fn start_feed(&mut self, ctx: &egui::Context, feed: Feed, command: &str) {
        self.streams.remove(&feed);
        self.feed_errors.remove(&feed);
        let tx = self.tx.clone();
        let ctx = ctx.clone();
        let generation = self.generation;
        let epoch = self.feed_epochs.entry(feed).or_default();
        *epoch += 1;
        let epoch = *epoch;
        match ssh::stream(&self.connection, command, move |result| {
            emit(&tx, &ctx, Event::Wire(generation, epoch, feed, result));
        }) {
            Ok(stream) => {
                self.streams.insert(feed, stream);
            }
            Err(error) => {
                self.feed_errors.insert(feed, error);
            }
        }
    }

    fn start_logs(&mut self, ctx: &egui::Context) {
        if !self.connected || !self.live_logs {
            return;
        }
        self.start_feed(
            ctx,
            Feed::Logs,
            "docker compose exec -i -T api node dist/adminStream.js logs",
        );
    }

    fn start_bot(&mut self, ctx: &egui::Context) {
        self.bot = None;
        self.start_feed(
            ctx,
            Feed::Bot,
            "docker compose exec -i -T api node dist/adminStream.js status",
        );
    }

    fn inventory(&mut self, ctx: &egui::Context) {
        if self.inventory_pending {
            self.inventory_again = true;
            return;
        }
        self.inventory_pending = true;
        let connection = self.connection.clone();
        let tx = self.tx.clone();
        let ctx = ctx.clone();
        let generation = self.generation;
        thread::spawn(move || {
            let result = (|| {
                let source = connection.run(
                    "date +%s && docker compose config --format json --no-interpolate",
                    None,
                )?;
                let (timestamp, source) =
                    source.split_once('\n').ok_or("Missing server timestamp")?;
                let since = timestamp
                    .trim()
                    .parse::<u64>()
                    .map_err(|e| format!("Invalid server timestamp: {e}"))?;
                let config: Value = serde_json::from_str(source)
                    .map_err(|e| format!("Invalid Compose configuration: {e}"))?;
                let project = config["name"]
                    .as_str()
                    .ok_or("Compose project name unavailable")?
                    .to_owned();
                if project.is_empty()
                    || !project
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
                {
                    return Err("Invalid Compose project name".into());
                }
                Ok((docker::inventory(&connection)?, project, since))
            })();
            emit(&tx, &ctx, Event::Inventory(generation, result));
        });
    }

    fn disk(&mut self, ctx: &egui::Context) {
        if self.disk_pending || self.inventory_pending {
            return;
        }
        self.disk_pending = true;
        let connection = self.connection.clone();
        let containers = self.containers.clone();
        let tx = self.tx.clone();
        let ctx = ctx.clone();
        let generation = self.generation;
        let revision = self.revision;
        thread::spawn(move || {
            emit(
                &tx,
                &ctx,
                Event::Disk(generation, revision, docker::disk(&connection, &containers)),
            )
        });
    }

    fn browse(&mut self, ctx: &egui::Context, table: Table, offset: usize, filter: String) {
        self.table = Some(table.clone());
        self.page = None;
        self.editor = None;
        self.offset = offset;
        self.applied_filter = filter.clone();
        self.job(ctx, Job::Browse, json!({"action":"browse","schema":table.schema,"table":table.name,"offset":offset,"filter":filter}));
    }

    fn act(&mut self, ctx: &egui::Context, action: Pending) {
        if self.editor.as_ref().is_some_and(Editor::dirty) && !matches!(action, Pending::Save(_)) {
            self.pending = Some(action);
            return;
        }
        self.perform(ctx, action);
    }

    fn perform(&mut self, ctx: &egui::Context, action: Pending) {
        match action {
            Pending::Connect => {
                if let Err(error) = self.connection.validate() {
                    self.message = error;
                    return;
                }
                self.generation += 1;
                self.streams.clear();
                self.connected = false;
                self.bot = None;
                self.containers.clear();
                self.stats.clear();
                self.disks = Value::Null;
                self.feed_errors.clear();
                self.tables.clear();
                self.table = None;
                self.page = None;
                self.editor = None;
                self.logs.clear();
                self.inventory_pending = false;
                self.inventory_again = false;
                self.disk_pending = false;
                self.inventory_error = None;
                self.disk_error = None;
                self.job(ctx, Job::Connect, json!({"action":"status"}));
            }
            Pending::Browse(table, offset, filter) => self.browse(ctx, table, offset, filter),
            Pending::Select(index) => {
                if let Some(page) = &self.page {
                    match Editor::new(&page.columns, &page.rows[index]) {
                        Ok(editor) => self.editor = Some(editor),
                        Err(error) => self.message = error,
                    }
                }
            }
            Pending::Save(payload) => self.job(ctx, Job::Save, payload),
            Pending::Exit => {
                self.exiting = true;
                ctx.send_viewport_cmd(egui::ViewportCommand::Close);
            }
        }
    }

    fn events(&mut self, ctx: &egui::Context) {
        // Limit each frame so a busy log stream cannot starve native input.
        for index in 0..256 {
            let Ok(event) = self.rx.try_recv() else {
                break;
            };
            if index == 255 {
                ctx.request_repaint();
            }
            match event {
                Event::Wake => {
                    ctx.send_viewport_cmd(egui::ViewportCommand::Visible(true));
                    ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(false));
                    ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
                }
                #[cfg(windows)]
                Event::Exit => self.act(ctx, Pending::Exit),
                Event::Job(generation, job, result) if generation == self.generation => {
                    self.busy = false;
                    match result {
                        Err(error) => self.message = error,
                        Ok(value) => {
                            self.message = "Connected over SSH.".into();
                            let parsed: Result<(), String> = match job {
                                Job::Connect => {
                                    self.connected = true;
                                    self.start_bot(ctx);
                                    self.start_logs(ctx);
                                    self.inventory(ctx);
                                    self.job(ctx, Job::Tables, json!({"action":"tables"}));
                                    Ok(())
                                }
                                Job::Tables => serde_json::from_value(value)
                                    .map(|tables| self.tables = tables)
                                    .map_err(|e| e.to_string()),
                                Job::Browse => serde_json::from_value::<Page>(value)
                                    .map_err(|e| e.to_string())
                                    .and_then(|page| {
                                        if page.rows.iter().any(|r| r.len() != page.columns.len()) {
                                            return Err("Invalid server row shape".into());
                                        }
                                        self.page = Some(page);
                                        Ok(())
                                    }),
                                Job::Save => {
                                    self.editor = None;
                                    if let Some(table) = self.table.clone() {
                                        self.browse(
                                            ctx,
                                            table,
                                            self.offset,
                                            self.applied_filter.clone(),
                                        );
                                    }
                                    self.message = "Saved. Reloading the table...".into();
                                    Ok(())
                                }
                                Job::History => self.history(value),
                            };
                            if let Err(error) = parsed {
                                self.message = format!("Invalid server response: {error}");
                            }
                        }
                    }
                }
                Event::Inventory(generation, result) if generation == self.generation => {
                    self.inventory_pending = false;
                    match result {
                        Ok((containers, project, since)) => {
                            self.inventory_error = None;
                            self.revision += 1;
                            self.streams.remove(&Feed::Stats);
                            self.containers = containers;
                            self.stats.clear();
                            self.disks = Value::Null;
                            self.disk_pending = false;
                            if !self.streams.contains_key(&Feed::Events) {
                                self.start_feed(
                                    ctx,
                                    Feed::Events,
                                    &docker::events_command(&project, since),
                                );
                            }
                            if let Some(command) = docker::stats_command(&self.containers) {
                                self.start_feed(ctx, Feed::Stats, &command);
                            }
                            self.disk(ctx);
                        }
                        Err(error) => {
                            self.inventory_error = Some(error);
                            self.containers.clear();
                            self.stats.clear();
                            self.disks = Value::Null;
                            self.streams.remove(&Feed::Stats);
                        }
                    }
                    if self.inventory_again {
                        self.inventory_again = false;
                        self.inventory(ctx);
                    }
                }
                Event::Disk(generation, revision, result)
                    if generation == self.generation && revision == self.revision =>
                {
                    self.disk_pending = false;
                    match result {
                        Ok(value) => {
                            self.disks = value;
                            self.disk_error = None;
                        }
                        Err(error) => {
                            self.disks = Value::Null;
                            self.disk_error = Some(error);
                        }
                    }
                }
                Event::Wire(generation, epoch, feed, result)
                    if generation == self.generation
                        && self.streams.contains_key(&feed)
                        && self.feed_epochs.get(&feed) == Some(&epoch) =>
                {
                    let result = result.and_then(|line| self.wire(ctx, feed, &line));
                    if let Err(error) = result {
                        self.feed_errors.insert(feed, error);
                        self.streams.remove(&feed);
                        if feed == Feed::Bot {
                            self.bot = None;
                        }
                        if feed == Feed::Stats {
                            self.stats.clear();
                        }
                    }
                }
                _ => {}
            }
        }
    }

    fn wire(&mut self, ctx: &egui::Context, feed: Feed, line: &str) -> Result<(), String> {
        let value: Value =
            serde_json::from_str(line).map_err(|e| format!("Invalid live stream JSON: {e}"))?;
        match feed {
            Feed::Bot => match value["kind"].as_str() {
                Some("status") => {
                    // Deserialize the required shape before considering the bot live.
                    #[derive(serde::Deserialize)]
                    #[serde(rename_all = "camelCase")]
                    struct Bot {
                        uptime_seconds: f64,
                        ready: bool,
                        guild_count: u64,
                    }
                    let bot: Bot = serde_json::from_value(value["result"]["bot"].clone())
                        .map_err(|e| e.to_string())?;
                    if !bot.uptime_seconds.is_finite() || bot.uptime_seconds < 0.0 {
                        return Err("Invalid bot uptime".into());
                    }
                    let _ = (bot.ready, bot.guild_count);
                    self.bot = Some((value["result"].clone(), Instant::now()));
                    self.feed_errors.remove(&Feed::Bot);
                }
                Some("unavailable") => {
                    self.bot = None;
                    self.feed_errors.insert(
                        Feed::Bot,
                        value["error"]
                            .as_str()
                            .ok_or("Missing status error")?
                            .into(),
                    );
                }
                _ => return Err("Unknown status stream message".into()),
            },
            Feed::Logs => {
                if value["kind"] == "log-waiting" {
                    self.message = value["error"]
                        .as_str()
                        .ok_or("Missing log rotation notice")?
                        .into();
                    return Ok(());
                }
                if value["kind"] != "logs" {
                    return Err("Unknown log stream message".into());
                }
                let lines = value["result"]["lines"]
                    .as_array()
                    .ok_or("Invalid log stream lines")?;
                if value["result"]["reset"].as_bool() == Some(true) {
                    self.logs.clear();
                }
                for line in lines {
                    self.push_log(line.as_str().ok_or("Invalid log line")?.to_owned());
                }
            }
            Feed::Stats => {
                let id = value["ID"]
                    .as_str()
                    .ok_or("Missing Docker stats ID")?
                    .to_owned();
                if self.containers.iter().any(|c| c.id.starts_with(&id)) && !id.is_empty() {
                    self.stats.insert(id, value);
                    self.disk(ctx);
                } else {
                    return Err("Docker returned statistics for an unknown container".into());
                }
            }
            Feed::Events => {
                self.inventory(ctx);
            }
        }
        Ok(())
    }

    fn push_log(&mut self, line: String) {
        if self.logs.len() >= 10_000 {
            self.logs.pop_front();
        }
        self.logs.push_back(line);
    }

    fn history(&mut self, value: Value) -> Result<(), String> {
        self.history_offset = value["offset"].as_u64().ok_or("Missing log offset")?;
        self.history_more = value["more"].as_bool().ok_or("Missing log pagination")?;
        for line in value["lines"].as_array().ok_or("Missing log lines")? {
            self.push_log(line.as_str().ok_or("Invalid log line")?.to_owned());
        }
        Ok(())
    }

    fn connection_ui(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        card().show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.horizontal(|ui| {
                ui.label(egui::RichText::new("Server connection").size(18.0).strong());
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    badge(ui, "TRUSTED SSH", ACCENT);
                });
            });
            if self.connected {
                ui.label(
                    egui::RichText::new(format!(
                        "{}@{}  /  {}",
                        self.connection.user, self.connection.host, self.connection.directory
                    ))
                    .color(MUTED),
                );
            }
            egui::CollapsingHeader::new("Connection settings")
                .id_salt(("connection-settings", self.connected))
                .default_open(!self.connected)
                .show(ui, |ui| {
                    ui.add_enabled_ui(!self.busy && !self.connected, |ui| {
                        ui.columns(2, |columns| {
                            columns[0].label(egui::RichText::new("HOST").small().color(MUTED));
                            columns[0].add(
                                egui::TextEdit::singleline(&mut self.connection.host)
                                    .hint_text("your-server")
                                    .desired_width(f32::INFINITY),
                            );
                            columns[1].label(egui::RichText::new("USER").small().color(MUTED));
                            columns[1].add(
                                egui::TextEdit::singleline(&mut self.connection.user)
                                    .hint_text("deploy")
                                    .desired_width(f32::INFINITY),
                            );
                        });
                        ui.horizontal(|ui| {
                            ui.vertical(|ui| {
                                ui.label(egui::RichText::new("PORT").small().color(MUTED));
                                ui.add_sized(
                                    [72.0, 34.0],
                                    egui::DragValue::new(&mut self.connection.port)
                                        .range(1..=65535),
                                );
                            });
                            ui.vertical(|ui| {
                                ui.label(
                                    egui::RichText::new("PROJECT DIRECTORY")
                                        .small()
                                        .color(MUTED),
                                );
                                ui.add(
                                    egui::TextEdit::singleline(&mut self.connection.directory)
                                        .hint_text("/srv/prestigious")
                                        .desired_width(ui.available_width()),
                                );
                            });
                        });
                    });
                });
            ui.add_enabled_ui(!self.busy, |ui| {
                ui.horizontal_wrapped(|ui| {
                    if ui
                        .add(
                            egui::Button::new(
                                egui::RichText::new(if self.connected {
                                    "Reconnect streams"
                                } else {
                                    "Connect to server"
                                })
                                .strong()
                                .color(BACKGROUND),
                            )
                            .fill(ACCENT),
                        )
                        .clicked()
                    {
                        self.act(ctx, Pending::Connect);
                    }
                    if self.connected && ui.button("Disconnect / edit connection").clicked() {
                        if self.editor.as_ref().is_some_and(Editor::dirty) {
                            self.message = "Save or discard the row before disconnecting.".into();
                        } else {
                            self.generation += 1;
                            self.streams.clear();
                            self.connected = false;
                            self.bot = None;
                            self.stats.clear();
                            self.containers.clear();
                            self.editor = None;
                            self.page = None;
                        }
                    }
                });
            });
            ui.horizontal_wrapped(|ui| {
                if self.busy {
                    ui.spinner();
                }
                ui.label(egui::RichText::new(&self.message).size(12.0).color(MUTED));
            });
        });
    }

    fn shell(&mut self, ctx: &egui::Context) {
        egui::SidePanel::left("navigation")
            .exact_width(210.0)
            .resizable(false)
            .frame(egui::Frame::new().fill(SIDEBAR).inner_margin(18))
            .show(ctx, |ui| {
                ui.add_space(10.0);
                ui.horizontal(|ui| {
                    egui::Frame::new()
                        .fill(ACCENT)
                        .corner_radius(10)
                        .inner_margin(10)
                        .show(ui, |ui| {
                            ui.label(
                                egui::RichText::new("P")
                                    .size(24.0)
                                    .strong()
                                    .color(BACKGROUND),
                            );
                        });
                    ui.vertical(|ui| {
                        ui.label(egui::RichText::new("Prestigious").size(19.0).strong());
                        ui.label(egui::RichText::new("ADMIN CONSOLE").size(10.0).color(MUTED));
                    });
                });
                ui.add_space(30.0);
                ui.label(
                    egui::RichText::new("WORKSPACE")
                        .size(10.0)
                        .strong()
                        .color(MUTED),
                );
                ui.add_space(4.0);
                for (view, label) in [
                    (View::Database, "Database explorer"),
                    (View::Logs, "Live logs"),
                    (View::Status, "System status"),
                ] {
                    let selected = self.view == view;
                    let button =
                        egui::Button::new(egui::RichText::new(label).strong().color(if selected {
                            ACCENT
                        } else {
                            MUTED
                        }))
                        .fill(if selected {
                            egui::Color32::from_rgb(23, 48, 70)
                        } else {
                            SIDEBAR
                        })
                        .stroke(egui::Stroke::new(
                            1.0_f32,
                            if selected {
                                egui::Color32::from_rgb(44, 85, 113)
                            } else {
                                SIDEBAR
                            },
                        ));
                    if ui.add_sized([ui.available_width(), 46.0], button).clicked() {
                        self.view = view;
                    }
                }
                ui.with_layout(egui::Layout::bottom_up(egui::Align::Min), |ui| {
                    ui.add_space(8.0);
                    if ui
                        .add_sized(
                            [ui.available_width(), 34.0],
                            egui::Button::new("Exit application"),
                        )
                        .clicked()
                    {
                        self.act(ctx, Pending::Exit);
                    }
                    ui.add_space(8.0);
                    ui.label(
                        egui::RichText::new("Native Rust / persistent streams")
                            .size(10.0)
                            .color(MUTED),
                    );
                    badge(
                        ui,
                        if self.connected {
                            "SSH CONNECTED"
                        } else {
                            "NOT CONNECTED"
                        },
                        if self.connected { SUCCESS } else { MUTED },
                    );
                });
            });
        egui::CentralPanel::default()
            .frame(egui::Frame::new().fill(BACKGROUND).inner_margin(26))
            .show(ctx, |ui| {
                let (title, description) = match self.view {
                    View::Database => (
                        "Database explorer",
                        "Browse your tables and safely edit live data.",
                    ),
                    View::Logs => (
                        "Live logs",
                        "Follow your services in real time, without polling.",
                    ),
                    View::Status => ("System status", "Your bot and infrastructure, at a glance."),
                };
                ui.horizontal(|ui| {
                    ui.label(
                        egui::RichText::new(format!("WORKSPACE  /  {}", title.to_uppercase()))
                            .size(10.0)
                            .strong()
                            .color(MUTED),
                    );
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        badge(ui, "SSH ADMIN", ACCENT);
                    });
                });
                ui.add_space(12.0);
                ui.label(egui::RichText::new(title).size(30.0).strong());
                ui.label(egui::RichText::new(description).color(MUTED));
                ui.add_space(12.0);
                egui::ScrollArea::vertical()
                    .id_salt("workspace")
                    .show(ui, |ui| {
                        self.connection_ui(ui, ctx);
                        ui.add_space(12.0);
                        card().show(ui, |ui| {
                            ui.set_width(ui.available_width());
                            match self.view {
                                View::Database => self.database_ui(ui, ctx),
                                View::Logs => self.logs_ui(ui, ctx),
                                View::Status => self.status_ui(ui, ctx),
                            }
                        });
                    });
            });
    }

    fn database_ui(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        ui.label(egui::RichText::new("Explore tables").size(18.0).strong());
        ui.label(
            egui::RichText::new("Select a table, then open a row to inspect its fields.")
                .size(12.0)
                .color(MUTED),
        );
        ui.add_space(6.0);
        let mut browse = None;
        ui.add_enabled_ui(self.connected && !self.busy, |ui| {
            ui.horizontal_wrapped(|ui| {
                egui::ComboBox::from_id_salt("table")
                    .selected_text(
                        self.table
                            .as_ref()
                            .map(|t| format!("{}.{}", t.schema, t.name))
                            .unwrap_or("Select a table".into()),
                    )
                    .show_ui(ui, |ui| {
                        for table in &self.tables {
                            if ui
                                .button(format!("{}.{}", table.schema, table.name))
                                .clicked()
                            {
                                browse = Some(Pending::Browse(table.clone(), 0, String::new()));
                                ui.close();
                            }
                        }
                    });
                if ui.button("Reload tables").clicked() {
                    self.job(ctx, Job::Tables, json!({"action":"tables"}));
                }
                ui.label("Find");
                ui.add(
                    egui::TextEdit::singleline(&mut self.row_filter)
                        .hint_text("Player ID or text")
                        .desired_width(170.0),
                );
                if let Some(table) = &self.table {
                    if ui.button("Find").clicked() {
                        browse = Some(Pending::Browse(table.clone(), 0, self.row_filter.clone()));
                    }
                    if ui.button("Refresh").clicked() {
                        browse = Some(Pending::Browse(
                            table.clone(),
                            self.offset,
                            self.applied_filter.clone(),
                        ));
                    }
                    if ui
                        .add_enabled(self.offset > 0, egui::Button::new("Previous"))
                        .clicked()
                    {
                        browse = Some(Pending::Browse(
                            table.clone(),
                            self.offset.saturating_sub(50),
                            self.applied_filter.clone(),
                        ));
                    }
                    if ui
                        .add_enabled(
                            self.page.as_ref().is_some_and(|p| p.more),
                            egui::Button::new("Next"),
                        )
                        .clicked()
                    {
                        browse = Some(Pending::Browse(
                            table.clone(),
                            self.offset + 50,
                            self.applied_filter.clone(),
                        ));
                    }
                }
            });
        });
        if let Some(action) = browse {
            self.act(ctx, action);
        }
        if self.page.is_none() {
            ui.add_space(24.0);
            ui.vertical_centered(|ui| {
                badge(ui, "DATABASE", ACCENT);
                ui.add_space(10.0);
                ui.label(
                    egui::RichText::new(if self.connected {
                        "Your data, ready to explore"
                    } else {
                        "Connect to explore your data"
                    })
                    .size(20.0)
                    .strong(),
                );
                ui.label(
                    egui::RichText::new(if self.connected {
                        "Choose a table above to browse its rows."
                    } else {
                        "Set up your server connection above to get started."
                    })
                    .color(MUTED),
                );
            });
            ui.add_space(24.0);
        }
        let mut selected = None;
        if let Some(page) = &self.page {
            ui.label(format!(
                "Rows {} - {}",
                self.offset + usize::from(!page.rows.is_empty()),
                self.offset + page.rows.len()
            ));
            egui::ScrollArea::both()
                .id_salt("rows")
                .max_height(240.0)
                .show(ui, |ui| {
                    egui::Grid::new("rows-grid").striped(true).show(ui, |ui| {
                        ui.label("Edit");
                        for column in &page.columns {
                            ui.strong(&column.name);
                        }
                        ui.end_row();
                        for (index, row) in page.rows.iter().enumerate() {
                            if ui
                                .add_enabled(!self.busy, egui::Button::new("Open"))
                                .clicked()
                            {
                                selected = Some(index);
                            }
                            for value in row {
                                let text = value.as_deref().unwrap_or("NULL");
                                let short: String = text.chars().take(180).collect();
                                ui.label(if text.chars().count() > 180 {
                                    format!("{short}...")
                                } else {
                                    short
                                });
                            }
                            ui.end_row();
                        }
                    });
                });
        }
        if let Some(index) = selected {
            self.act(ctx, Pending::Select(index));
        }
        if let (Some(page), Some(editor)) = (&self.page, &mut self.editor) {
            ui.separator();
            ui.heading("Row editor");
            ui.colored_label(WARNING, "Direct edits bypass application rules and caches. Back up and coordinate with running services.");
            let can_edit = page.columns.iter().any(|c| c.primary);
            if !can_edit {
                ui.label("No primary key: this table is read-only.");
            }
            for (i, (column, field)) in page.columns.iter().zip(&mut editor.fields).enumerate() {
                ui.push_id(i, |ui| {
                    egui::Frame::new()
                        .fill(INPUT)
                        .stroke(egui::Stroke::new(1.0_f32, BORDER))
                        .corner_radius(10)
                        .inner_margin(14)
                        .show(ui, |ui| {
                            ui.set_width(ui.available_width());
                            let editable =
                                can_edit && !column.primary && !column.generated && !self.busy;
                            ui.horizontal(|ui| {
                                ui.strong(&column.name);
                                ui.label(format!(
                                    "{}{}",
                                    column.kind,
                                    if editable { "" } else { " (read-only)" }
                                ));
                                if column.nullable || field.null {
                                    ui.add_enabled(
                                        editable,
                                        egui::Checkbox::new(&mut field.null, "SQL NULL"),
                                    );
                                }
                            });
                            if let Some(warning) = &field.warning {
                                ui.colored_label(WARNING, warning);
                            }
                            if let Some(tree) = &mut field.tree {
                                field.changed |= tree.ui(ui, editable && !field.null, 0);
                            } else {
                                field.changed |= ui
                                    .add_enabled(
                                        editable && !field.null,
                                        egui::TextEdit::multiline(&mut field.raw)
                                            .desired_rows(2)
                                            .desired_width(f32::INFINITY),
                                    )
                                    .changed();
                            }
                        });
                });
            }
            let mut save = false;
            let mut discard = false;
            ui.horizontal(|ui| {
                save = ui
                    .add_enabled(
                        can_edit && !self.busy,
                        egui::Button::new(
                            egui::RichText::new("Save to live database")
                                .strong()
                                .color(BACKGROUND),
                        )
                        .fill(ACCENT),
                    )
                    .clicked();
                discard = ui
                    .add_enabled(!self.busy, egui::Button::new("Discard row edits"))
                    .clicked();
            });
            if save && let Some(table) = &self.table {
                match editor.update(table, &page.columns) {
                    Ok(payload) => self.pending = Some(Pending::Save(payload)),
                    Err(error) => self.message = error,
                }
            }
            if discard {
                self.editor = None;
            }
        }
    }

    fn logs_ui(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        ui.horizontal(|ui| {
            ui.label(egui::RichText::new("Combined logs").size(18.0).strong());
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                badge(ui, &format!("{} ENTRIES", self.logs.len()), MUTED);
            });
        });
        ui.label(
            egui::RichText::new(
                "Persistent output from your services. Latest 10,000 entries retained.",
            )
            .size(12.0)
            .color(MUTED),
        );
        ui.horizontal_wrapped(|ui| {
            ui.label("Filter");
            ui.add(
                egui::TextEdit::singleline(&mut self.log_filter)
                    .hint_text("Search service output")
                    .desired_width(170.0),
            );
            if ui.checkbox(&mut self.live_logs, "Live").changed() {
                if self.live_logs {
                    self.start_logs(ctx);
                } else {
                    self.streams.remove(&Feed::Logs);
                }
            }
            if ui
                .add_enabled(self.connected, egui::Button::new("Reconnect logs"))
                .clicked()
            {
                self.live_logs = true;
                self.start_logs(ctx);
            }
            if ui
                .add_enabled(
                    self.connected && !self.busy,
                    egui::Button::new("Browse from start"),
                )
                .clicked()
            {
                self.live_logs = false;
                self.streams.remove(&Feed::Logs);
                self.logs.clear();
                self.history_offset = 0;
                self.job(
                    ctx,
                    Job::History,
                    json!({"action":"logs","offset":0,"filter":self.log_filter}),
                );
            }
            if ui
                .add_enabled(
                    self.connected && !self.busy && !self.live_logs,
                    egui::Button::new("More / refresh"),
                )
                .clicked()
            {
                self.job(
                    ctx,
                    Job::History,
                    json!({"action":"logs","offset":self.history_offset,"filter":self.log_filter}),
                );
            }
        });
        if let Some(error) = self.feed_errors.get(&Feed::Logs) {
            ui.colored_label(ERROR, error);
        } else {
            ui.label(
                egui::RichText::new(if self.streams.contains_key(&Feed::Logs) {
                    "Live stream connected / waiting for output."
                } else {
                    "Live stream paused."
                })
                .size(12.0)
                .color(MUTED),
            );
        }
        if self.history_more {
            ui.label("More historical entries available.");
        }
        let filter = self.log_filter.to_lowercase();
        egui::Frame::new()
            .fill(INPUT)
            .stroke(egui::Stroke::new(1.0_f32, BORDER))
            .corner_radius(10)
            .inner_margin(14)
            .show(ui, |ui| {
                ui.set_width(ui.available_width());
                ui.set_min_height(180.0);
                egui::ScrollArea::both()
                    .id_salt("log-lines")
                    .stick_to_bottom(self.live_logs)
                    .max_height((ctx.content_rect().height() * 0.5).max(180.0))
                    .show(ui, |ui| {
                        if self.logs.is_empty() {
                            ui.label(
                                egui::RichText::new("No log entries yet.")
                                    .monospace()
                                    .color(MUTED),
                            );
                        }
                        for line in &self.logs {
                            if filter.is_empty() || line.to_lowercase().contains(&filter) {
                                ui.add(
                                    egui::Label::new(
                                        egui::RichText::new(format_log(line)).monospace().color(
                                            if line.contains("] [stderr] ") {
                                                ERROR
                                            } else if line.contains("[debug:") {
                                                ACCENT
                                            } else {
                                                TEXT
                                            },
                                        ),
                                    )
                                    .selectable(true),
                                );
                            }
                        }
                    });
            });
    }

    fn status_ui(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        ui.label(egui::RichText::new("Bot overview").size(18.0).strong());
        ui.label(
            egui::RichText::new("Persistent status streams. No desktop refresh timer.")
                .size(12.0)
                .color(MUTED),
        );
        if ui
            .add_enabled(
                self.connected,
                egui::Button::new("Reconnect status / Docker streams"),
            )
            .clicked()
        {
            self.streams.remove(&Feed::Events);
            self.streams.remove(&Feed::Stats);
            self.start_bot(ctx);
            self.inventory(ctx);
        }
        if let Some(error) = self.feed_errors.get(&Feed::Bot) {
            ui.colored_label(ERROR, format!("Bot unavailable: {error}"));
        }
        let metrics = if let Some((summary, received)) = &self.bot {
            let seconds = summary["bot"]["uptimeSeconds"].as_f64().unwrap_or(0.0)
                + received.elapsed().as_secs_f64();
            if let Some(error) = summary["members"]["error"].as_str() {
                ui.colored_label(WARNING, error);
            }
            // This only animates the local uptime display, never fetches remote data.
            ctx.request_repaint_after(Duration::from_secs(1));
            [
                ("BOT UPTIME", uptime(seconds), ACCENT),
                (
                    "DISCORD",
                    if summary["bot"]["ready"] == true {
                        "Online"
                    } else {
                        "Reconnecting"
                    }
                    .into(),
                    if summary["bot"]["ready"] == true {
                        SUCCESS
                    } else {
                        WARNING
                    },
                ),
                ("SERVERS", summary["bot"]["guildCount"].to_string(), TEXT),
                (
                    "HUMAN MEMBERS",
                    summary["members"]["value"]
                        .as_u64()
                        .map(|v| v.to_string())
                        .unwrap_or("Unavailable".into()),
                    ACCENT,
                ),
            ]
        } else {
            [
                ("BOT UPTIME", "Unavailable".into(), MUTED),
                ("DISCORD", "Unavailable".into(), MUTED),
                ("SERVERS", "Unavailable".into(), MUTED),
                ("HUMAN MEMBERS", "Unavailable".into(), MUTED),
            ]
        };
        ui.add_space(8.0);
        let per_row = if ui.available_width() < 760.0 { 2 } else { 4 };
        for row in metrics.chunks(per_row) {
            ui.columns(row.len(), |columns| {
                for (column, (label, value, color)) in columns.iter_mut().zip(row) {
                    metric(column, label, value, *color);
                }
            });
        }
        ui.add_space(14.0);
        for error in [
            self.inventory_error.as_ref(),
            self.disk_error.as_ref(),
            self.feed_errors.get(&Feed::Stats),
            self.feed_errors.get(&Feed::Events),
        ]
        .into_iter()
        .flatten()
        {
            ui.colored_label(ERROR, error);
        }
        if self.disk_pending {
            ui.label("Measuring disk usage...");
        }
        ui.separator();
        ui.label(
            egui::RichText::new("Container resources")
                .size(18.0)
                .strong(),
        );
        ui.label(
            egui::RichText::new(
                "All services in your Compose project, including stopped containers.",
            )
            .size(12.0)
            .color(MUTED),
        );
        if self.containers.is_empty() {
            ui.label("No Compose containers found / inventory unavailable.");
        }
        egui::ScrollArea::both()
            .id_salt("containers")
            .show(ui, |ui| {
                egui::Grid::new("container-grid")
                    .striped(true)
                    .show(ui, |ui| {
                        for title in [
                            "Service / container",
                            "State",
                            "CPU",
                            "RAM",
                            "Disk",
                            "Disk I/O",
                        ] {
                            ui.strong(title);
                        }
                        ui.end_row();
                        for container in &self.containers {
                            let stats = if container.state == "running" {
                                self.stats
                                    .iter()
                                    .find(|(id, _)| container.id.starts_with(id.as_str()))
                                    .map(|(_, v)| v)
                            } else {
                                None
                            };
                            ui.label(format!("{}\n{}", container.service, container.name));
                            ui.label(&container.state);
                            ui.label(
                                stats
                                    .and_then(|v| v["CPUPerc"].as_str())
                                    .unwrap_or("Unavailable"),
                            );
                            ui.label(
                                stats
                                    .and_then(|v| {
                                        v["MemUsage"].as_str().map(|usage| {
                                            match v["MemPerc"].as_str() {
                                                Some(percent) => format!("{usage} ({percent})"),
                                                None => usage.to_owned(),
                                            }
                                        })
                                    })
                                    .unwrap_or("Unavailable".into()),
                            );
                            let disk = &self.disks[&container.id];
                            let mut text = format!("Layer: {}", bytes(disk["bytes"].as_u64()));
                            if let Some(mounts) = disk["mounts"].as_array() {
                                for mount in mounts {
                                    text.push_str(&format!(
                                        "\n{}: {}",
                                        mount["destination"].as_str().unwrap_or("?"),
                                        mount["error"]
                                            .as_str()
                                            .map(|e| format!("Unavailable ({e})"))
                                            .unwrap_or_else(|| bytes(mount["bytes"].as_u64()))
                                    ));
                                }
                            }
                            ui.label(text);
                            ui.label(
                                stats
                                    .and_then(|v| v["BlockIO"].as_str())
                                    .unwrap_or("Unavailable"),
                            );
                            ui.end_row();
                        }
                    });
        egui::CollapsingHeader::new("Metric definitions and limitations").show(ui, |ui| {
                    ui.label(egui::RichText::new("CPU: 100% = one core. RAM: usage / limit. Disk I/O: cumulative reads / writes. GPU: unavailable (not exposed by Docker).").size(12.0).color(MUTED));
                    ui.label(egui::RichText::new("Disk measurements run on resource/lifecycle events, not a timer. Shared mounts must not be summed; images and Docker logs excluded.").size(12.0).color(MUTED));
        });
            });
    }

    fn confirmation(&mut self, ctx: &egui::Context) {
        if self.pending.is_none() {
            return;
        }
        let saving = matches!(self.pending, Some(Pending::Save(_)));
        let mut accept = false;
        let mut cancel = false;
        egui::Modal::new(egui::Id::new("confirm")).show(ctx, |ui| {
            ui.heading(if saving { "Save changes to the live database?" } else { "Discard unsaved changes?" });
            ui.label(if saving { "Application rules and caches are not automatically updated. Concurrent row changes will be rejected." }
                else { "The current row has unsaved changes." });
            ui.horizontal(|ui| {
                cancel = ui.button("Cancel / keep editing").clicked();
                accept = ui.button(if saving { "Save changes" } else { "Discard and continue" }).clicked();
            });
        });
        if cancel {
            self.pending = None;
        }
        if accept && let Some(action) = self.pending.take() {
            self.perform(ctx, action);
        }
    }

    #[cfg(windows)]
    fn create_tray(&mut self, ctx: &egui::Context) -> Result<(), String> {
        use tray_icon::{
            Icon, TrayIconBuilder, TrayIconEvent,
            menu::{Menu, MenuEvent, MenuItem},
        };
        let menu = Menu::new();
        let open = MenuItem::new("Open Prestigious Admin", true, None);
        let exit = MenuItem::new("Exit", true, None);
        menu.append(&open).map_err(|e| e.to_string())?;
        menu.append(&exit).map_err(|e| e.to_string())?;
        let open_id = open.id().clone();
        let exit_id = exit.id().clone();
        let tx = self.tx.clone();
        let ctx_menu = ctx.clone();
        MenuEvent::set_event_handler(Some(move |event: MenuEvent| {
            if event.id == open_id {
                emit(&tx, &ctx_menu, Event::Wake);
            } else if event.id == exit_id {
                emit(&tx, &ctx_menu, Event::Exit);
            }
        }));
        let tx = self.tx.clone();
        let ctx_tray = ctx.clone();
        TrayIconEvent::set_event_handler(Some(move |event| {
            if matches!(
                event,
                TrayIconEvent::Click { .. } | TrayIconEvent::DoubleClick { .. }
            ) {
                emit(&tx, &ctx_tray, Event::Wake);
            }
        }));
        let image = image::load_from_memory(include_bytes!("../icon.ico"))
            .map_err(|e| e.to_string())?
            .into_rgba8();
        let (width, height) = image.dimensions();
        let icon = Icon::from_rgba(image.into_raw(), width, height).map_err(|e| e.to_string())?;
        self.tray = Some(
            TrayIconBuilder::new()
                .with_menu(Box::new(menu))
                .with_tooltip(APP)
                .with_icon(icon)
                .build()
                .map_err(|e| e.to_string())?,
        );
        Ok(())
    }
}

impl eframe::App for Admin {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        ctx.set_theme(egui::Theme::Dark);
        self.events(ctx);
        if ctx.input(|i| i.viewport().close_requested()) && !self.exiting {
            #[cfg(windows)]
            let hide_to_tray = self.tray.is_some();
            #[cfg(not(windows))]
            let hide_to_tray = false;
            if hide_to_tray {
                ctx.send_viewport_cmd(egui::ViewportCommand::CancelClose);
                ctx.send_viewport_cmd(egui::ViewportCommand::Visible(false));
            } else if self.editor.as_ref().is_some_and(Editor::dirty) {
                ctx.send_viewport_cmd(egui::ViewportCommand::CancelClose);
                self.pending = Some(Pending::Exit);
            }
        }
        self.shell(ctx);
        self.confirmation(ctx);
    }

    fn save(&mut self, storage: &mut dyn eframe::Storage) {
        eframe::set_value(storage, "connection", &self.connection);
    }
}

fn bytes(value: Option<u64>) -> String {
    let Some(value) = value else {
        return "Unavailable".into();
    };
    let mut value = value as f64;
    let mut unit = 0;
    while value >= 1024.0 && unit < 4 {
        value /= 1024.0;
        unit += 1;
    }
    format!("{value:.1} {}", ["B", "KiB", "MiB", "GiB", "TiB"][unit])
}

fn uptime(seconds: f64) -> String {
    let s = seconds as u64;
    format!(
        "{}d {}h {}m {}s",
        s / 86400,
        s / 3600 % 24,
        s / 60 % 60,
        s % 60
    )
}

fn format_log(line: &str) -> String {
    let Some((prefix, source)) = line.split_once("] {") else {
        return line.into();
    };
    if !prefix.contains("[debug:") {
        return line.into();
    }
    let Ok(Value::Object(mut entry)) = serde_json::from_str::<Value>(&format!("{{{source}")) else {
        return line.into();
    };
    let Some(Value::String(message)) = entry.shift_remove("message") else {
        return line.into();
    };
    let timestamp = prefix
        .strip_prefix('[')
        .and_then(|s| s.split_once(']').map(|(value, _)| value));
    let topic = prefix.rsplit_once("[debug:").map(|(_, value)| value);
    if entry.get("timestamp").and_then(Value::as_str) == timestamp {
        entry.shift_remove("timestamp");
    }
    if entry.get("topic").and_then(Value::as_str) == topic {
        entry.shift_remove("topic");
    }
    let metadata = entry
        .iter()
        .map(|(k, v)| {
            format!(
                "{k}: {}",
                v.as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| v.to_string())
            )
        })
        .collect::<Vec<_>>();
    format!(
        "{prefix}] {message}{}",
        if metadata.is_empty() {
            String::new()
        } else {
            format!("\n    {}", metadata.join(" | "))
        }
    )
}

fn instance(
    tx: SyncSender<Event>,
    repaint: std::sync::Arc<std::sync::Mutex<Option<egui::Context>>>,
) -> Result<Option<File>, String> {
    use fs2::FileExt;
    let base = if cfg!(windows) {
        std::env::var_os("APPDATA").map(std::path::PathBuf::from)
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(std::path::PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME").map(|home| std::path::PathBuf::from(home).join(".config"))
            })
    }
    .ok_or("User configuration directory unavailable")?
    .join("prestigious-admin");
    std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let port = 40000
        + base
            .to_string_lossy()
            .bytes()
            .fold(0u16, |sum, byte| sum.wrapping_add(u16::from(byte)))
            % 20000;
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(base.join("instance.lock"))
        .map_err(|e| e.to_string())?;
    match file.try_lock_exclusive() {
        Ok(()) => {
            let socket = UdpSocket::bind(("127.0.0.1", port))
                .map_err(|e| format!("Cannot listen for second instance: {e}"))?;
            thread::spawn(move || {
                let mut buffer = [0; 16];
                loop {
                    match socket.recv(&mut buffer) {
                        Ok(count) if &buffer[..count] == b"open" => match repaint.lock() {
                            Ok(context) => {
                                if let Some(ctx) = context.as_ref() {
                                    emit(&tx, ctx, Event::Wake);
                                } else if tx.send(Event::Wake).is_err() {
                                    break;
                                }
                            }
                            Err(error) => {
                                eprintln!("Second-instance repaint failed: {error}");
                                break;
                            }
                        },
                        Ok(_) => {}
                        Err(error) => {
                            eprintln!("Second-instance listener failed: {error}");
                            break;
                        }
                    }
                }
            });
            Ok(Some(file))
        }
        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
            UdpSocket::bind("127.0.0.1:0")
                .and_then(|s| s.send_to(b"open", ("127.0.0.1", port)))
                .map_err(|e| e.to_string())?;
            Ok(None)
        }
        Err(error) => Err(format!("Cannot lock desktop instance: {error}")),
    }
}

fn run_app() -> Result<(), Box<dyn std::error::Error>> {
    let (tx, rx) = mpsc::sync_channel(1024);
    let repaint = std::sync::Arc::new(std::sync::Mutex::new(None));
    let Some(guard) = instance(tx.clone(), repaint.clone()).map_err(std::io::Error::other)? else {
        return Ok(());
    };
    let image = image::load_from_memory(include_bytes!("../icon.ico"))
        .map_err(std::io::Error::other)?
        .into_rgba8();
    let icon = egui::IconData {
        width: image.width(),
        height: image.height(),
        rgba: image.into_raw(),
    };
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([1200.0, 800.0])
            .with_min_inner_size([800.0, 600.0])
            .with_icon(icon),
        ..Default::default()
    };
    eframe::run_native(
        APP,
        options,
        Box::new(move |cc| {
            *repaint
                .lock()
                .map_err(|e| std::io::Error::other(e.to_string()))? = Some(cc.egui_ctx.clone());
            let app = Admin::new(cc, tx, rx);
            // The lock lives as long as the app, including when hidden to the Windows tray.
            Ok(Box::new(InstanceApp {
                app,
                _guard: Some(guard),
            }))
        }),
    )
    .map_err(Into::into)
}

fn main() {
    if let Err(error) = run_app() {
        #[cfg(windows)]
        {
            use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW};
            let message: Vec<u16> = format!("Could not start Prestigious Admin:\n{error}")
                .encode_utf16()
                .chain([0])
                .collect();
            let title: Vec<u16> = APP.encode_utf16().chain([0]).collect();
            unsafe {
                MessageBoxW(
                    std::ptr::null_mut(),
                    message.as_ptr(),
                    title.as_ptr(),
                    MB_OK | MB_ICONERROR,
                );
            }
        }
        #[cfg(not(windows))]
        eprintln!("Could not start {APP}: {error}");
        std::process::exit(1);
    }
}

struct InstanceApp {
    app: Admin,
    _guard: Option<File>,
}
impl eframe::App for InstanceApp {
    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        self.app.update(ctx, frame);
    }
    fn save(&mut self, storage: &mut dyn eframe::Storage) {
        self.app.save(storage);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_debug_metadata_without_hiding_malformed_logs() {
        let prefix = "[2026-12-13] [bot] [stdout] [debug:chance]";
        assert_eq!(
            format_log(&format!(
                "{prefix} {{\"message\":\"47/1000\",\"userId\":\"123\"}}"
            )),
            format!("{prefix} 47/1000\n    userId: 123")
        );
        let invalid = format!("{prefix} {{bad json");
        assert_eq!(format_log(&invalid), invalid);
        assert!(
            format_log(&format!(
                "{prefix} {{\"message\":\"ok\",\"timestamp\":\"other\",\"topic\":\"other\"}}"
            ))
            .contains("timestamp: other | topic: other")
        );
    }

    fn app() -> Admin {
        let (tx, rx) = mpsc::sync_channel(1024);
        Admin::with_connection(Connection::default(), tx, rx)
    }

    #[test]
    fn applies_live_messages_immediately_and_clears_expired_bot_status() {
        let ctx = egui::Context::default();
        let mut app = app();
        app.wire(
            &ctx,
            Feed::Bot,
            &json!({
                "kind": "status", "result": {
                    "bot": {"uptimeSeconds":42.0, "ready":true, "guildCount":2},
                    "members":{"value":7,"error":null}
                }
            })
            .to_string(),
        )
        .unwrap();
        assert_eq!(app.bot.as_ref().unwrap().0["members"]["value"], 7);
        app.wire(
            &ctx,
            Feed::Logs,
            r#"{"kind":"logs","result":{"lines":["one","two"],"reset":true}}"#,
        )
        .unwrap();
        app.wire(
            &ctx,
            Feed::Logs,
            r#"{"kind":"logs","result":{"lines":["three"],"reset":false}}"#,
        )
        .unwrap();
        assert_eq!(
            app.logs.iter().map(String::as_str).collect::<Vec<_>>(),
            ["one", "two", "three"]
        );
        app.wire(
            &ctx,
            Feed::Bot,
            r#"{"kind":"unavailable","error":"heartbeat expired"}"#,
        )
        .unwrap();
        assert!(app.bot.is_none());
        assert_eq!(
            app.feed_errors.get(&Feed::Bot).unwrap(),
            "heartbeat expired"
        );
    }

    #[test]
    fn ignores_requests_from_old_connections_and_paused_log_streams() {
        let ctx = egui::Context::default();
        let mut app = app();
        app.generation = 2;
        app.tx
            .send(Event::Job(
                1,
                Job::Tables,
                Ok(json!([{"schema":"public","name":"old"}])),
            ))
            .unwrap();
        app.tx
            .send(Event::Wire(
                2,
                1,
                Feed::Logs,
                Ok(r#"{"kind":"logs","result":{"lines":["late"],"reset":true}}"#.into()),
            ))
            .unwrap();
        app.events(&ctx);
        assert!(app.tables.is_empty());
        assert!(app.logs.is_empty());
    }

    #[test]
    fn renders_native_views_and_typed_row_editor() {
        let mut app = app();
        let page: Page = serde_json::from_value(json!({
            "columns":[
                {"name":"id","type":"text","primary":true,"generated":false,"nullable":false},
                {"name":"data","type":"jsonb","primary":false,"generated":false,"nullable":true}
            ],
            "rows":[["123","{\"amount\":900719925474099312345}"]],
            "more":false
        }))
        .unwrap();
        app.editor = Some(Editor::new(&page.columns, &page.rows[0]).unwrap());
        app.table = Some(Table {
            schema: "public".into(),
            name: "players".into(),
        });
        app.page = Some(page);
        app.connected = true;
        app.logs.push_back("a live log line".into());
        for size in [egui::vec2(1200.0, 800.0), egui::vec2(800.0, 600.0)] {
            let ctx = egui::Context::default();
            configure_theme(&ctx);
            for view in [View::Database, View::Logs, View::Status] {
                app.view = view;
                let output = ctx.run(
                    egui::RawInput {
                        screen_rect: Some(egui::Rect::from_min_size(egui::Pos2::ZERO, size)),
                        ..Default::default()
                    },
                    |ctx| app.shell(ctx),
                );
                let text: Vec<_> = output
                    .shapes
                    .iter()
                    .filter_map(|shape| {
                        if let egui::Shape::Text(text) = &shape.shape {
                            Some(text.galley.text())
                        } else {
                            None
                        }
                    })
                    .collect();
                for label in ["Database explorer", "Live logs", "System status"] {
                    assert!(text.contains(&label), "Missing navigation: {label}");
                }
                if view == View::Status {
                    let labels: &[&str] = if size.x >= 1200.0 {
                        &["BOT UPTIME", "DISCORD", "SERVERS", "HUMAN MEMBERS"]
                    } else {
                        &["BOT UPTIME", "DISCORD"]
                    };
                    for label in labels {
                        assert!(text.contains(label), "Missing status card: {label}");
                    }
                }
                assert!(
                    ctx.used_rect().max.x <= size.x + 1.0,
                    "Layout exceeds window width for {view:?} at {size:?}: {:?}",
                    ctx.used_rect()
                );
                assert!(
                    ctx.used_rect().max.y <= size.y + 1.0,
                    "Layout exceeds window height"
                );
            }
        }
        assert!(!app.editor.as_ref().unwrap().dirty());
    }

    #[test]
    fn keeps_the_rendered_dashboard_dark_when_the_system_uses_light_mode() {
        let ctx = egui::Context::default();
        ctx.set_theme(egui::Theme::Light);
        configure_theme(&ctx);
        let mut app = app();
        let output = ctx.run(
            egui::RawInput {
                system_theme: Some(egui::Theme::Light),
                screen_rect: Some(egui::Rect::from_min_size(
                    egui::Pos2::ZERO,
                    egui::vec2(1200.0, 800.0),
                )),
                ..Default::default()
            },
            |ctx| app.shell(ctx),
        );
        assert_eq!(ctx.theme(), egui::Theme::Dark);
        let backgrounds: Vec<_> = output
            .shapes
            .iter()
            .filter_map(|shape| {
                if let egui::Shape::Rect(rect) = &shape.shape
                    && rect.rect.width() >= 500.0
                    && rect.rect.height() >= 500.0
                {
                    return Some(rect.fill);
                }
                None
            })
            .collect();
        assert!(!backgrounds.is_empty(), "No dashboard background rendered");
        assert!(
            backgrounds
                .iter()
                .all(|color| color.r() < 40 && color.g() < 40 && color.b() < 40)
        );
    }
}
