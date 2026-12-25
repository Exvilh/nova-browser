//! The glass of the window: a Chromium theme drawn from the start page's colours.
//!
//! The NOVA page sends a few colours sampled along the top of its wallpaper.
//! Here they become a toolbar lit from above, tabs with a bright rim and a
//! capsule behind the navigation buttons. Chromium reads the result at start.
use std::io::Write;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::install::{read_json, write_json};
use crate::{prefs, shell};

pub const THEME_ID: &str = env!("NOVA_WINDOW_ID");
const THEME_KEY: &str = env!("NOVA_WINDOW_KEY");
/// Goes up when the drawing changes, so that it is made again.
const REVISION: u32 = 3;

/// The colours of the default wallpaper, left to right.
const DARK: [&str; 8] = ["#101b39", "#1e2c4d", "#27395e", "#2a3d65", "#304062", "#444a64", "#4e4a5b", "#4f4559"];
const LIGHT: [&str; 8] = ["#c9d8e3", "#d0dae9", "#cfdeef", "#cfe2f0", "#d1e2ee", "#d8e1ea", "#dddde5", "#dddedf"];

type Rgb = [f32; 3];
const WHITE: Rgb = [255.0; 3];
const BLACK: Rgb = [0.0; 3];

fn mix(a: Rgb, b: Rgb, t: f32) -> Rgb {
    let t = t.clamp(0.0, 1.0);
    std::array::from_fn(|i| a[i] + (b[i] - a[i]) * t)
}
fn smooth(from: f32, to: f32, x: f32) -> f32 {
    let t = ((x - from) / (to - from)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}
fn luma(c: Rgb) -> f32 {
    (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255.0
}
fn hex(text: &str) -> Option<Rgb> {
    let v = text.strip_prefix('#').filter(|h| h.len() == 6 && h.bytes().all(|b| b.is_ascii_hexdigit()))?;
    let n = u32::from_str_radix(v, 16).ok()?;
    Some([(n >> 16) as f32, (n >> 8 & 255) as f32, (n & 255) as f32])
}
/// Relative luminance, as the engine measures contrast.
fn luminance(c: Rgb) -> f32 {
    let [r, g, b] = c.map(|v| {
        let v = v / 255.0;
        if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
    });
    0.2126 * r + 0.7152 * g + 0.0722 * b
}
/// Moves a colour towards black or white until it is dark or light enough.
fn limit(c: Rgb, dark: bool, luminance: f32) -> Rgb {
    let l = luma(c);
    if dark {
        mix(c, BLACK, (l - luminance) / l.max(0.01))
    } else {
        mix(c, WHITE, (luminance - l) / (1.0 - l).max(0.01))
    }
}
fn list(c: Rgb) -> Value {
    json!(c.map(|v| v.round() as u8))
}

/// Colours sent by the page: between 2 and 32 for each appearance.
pub fn stops(value: &Value) -> Option<Vec<Rgb>> {
    let items = value.as_array().filter(|a| (2..=32).contains(&a.len()))?;
    items.iter().map(|c| c.as_str().and_then(hex)).collect()
}

/// The colour with its hue kept and the given luminance.
fn tinted(c: Rgb, target: f32) -> Rgb {
    let end = if luminance(c) > target { mix(BLACK, c, 0.35) } else { WHITE };
    let (mut from, mut to) = (0.0, 1.0);
    for _ in 0..20 {
        let half = (from + to) / 2.0;
        if (luminance(mix(c, end, half)) > target) == (luminance(c) > target) { from = half } else { to = half }
    }
    mix(c, end, to)
}

struct Palette {
    stops: Vec<Rgb>,
    dark: bool,
    frame: Rgb,
    /// The lane where the tabs lie.
    lane: Rgb,
    active: Rgb,
    /// What the engine is told that the toolbar is. It paints notices with it, and
    /// makes the address bar from it: white needs a light tint, not a white toolbar.
    base: Rgb,
    field: Rgb,
    text: Rgb,
    soft: Rgb,
}

impl Palette {
    fn new(stops: Vec<Rgb>, dark: bool) -> Self {
        let n = stops.len() as f32;
        let average: Rgb = std::array::from_fn(|i| stops.iter().map(|s| s[i]).sum::<f32>() / n);
        // Text must stay readable over any wallpaper, so the tint has a limit.
        let frame = if dark {
            limit(mix([22.0, 27.0, 36.0], average, 0.50), true, 0.13)
        } else {
            limit(mix([236.0, 239.0, 244.0], average, 0.55), false, 0.80)
        };
        let (lane, active, field, text) = if dark {
            (mix(frame, WHITE, 0.085), mix(frame, WHITE, 0.23), mix(frame, WHITE, 0.12), [245.0, 247.0, 250.0])
        } else {
            (mix(frame, BLACK, 0.055), mix(frame, WHITE, 0.86), mix(frame, WHITE, 0.72), [22.0, 26.0, 33.0])
        };
        let base = if dark { active } else { tinted(frame, 0.71) };
        let stops = stops.into_iter().map(|s| limit(s, dark, if dark { 0.34 } else { 0.62 })).collect();
        Self { stops, dark, frame, lane, active, base, field, text, soft: mix(text, lane, 0.20) }
    }
    fn across(&self, x: f32) -> Rgb {
        // There and back, so that the picture has no seam where it repeats.
        let at = (1.0 - (x * 2.0 - 1.0).abs()) * (self.stops.len() - 1) as f32;
        let i = (at as usize).min(self.stops.len() - 2);
        mix(self.stops[i], self.stops[i + 1], smooth(0.0, 1.0, at - i as f32))
    }
}

/// Signed distance to a rounded rectangle: left, top, right, bottom, radius.
fn slab(x: f32, y: f32, [l, t, r, b, radius]: [f32; 5]) -> f32 {
    let qx = (x - (l + r) / 2.0).abs() - (r - l) / 2.0 + radius;
    let qy = (y - (t + b) / 2.0).abs() - (b - t) / 2.0 + radius;
    qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - radius
}

const WIDTH: usize = 3840;
/// The picture repeats down the edges of a window with a rounded frame, so there it
/// is taller, to space out the tab that would show in them.
const HEIGHT: usize = 96;
const TALL: usize = 640;
/// Theme pictures start 16 pixels above the window's contents.
const TOP: f32 = 16.0;

/// Where the engine puts things, in pixels from the top left of the window's contents.
#[derive(Clone, Copy)]
struct Places {
    bar: f32,
    /// Top and bottom of the tabs.
    tabs: (f32, f32),
    /// Left, top, right, bottom and radius of the capsule behind the navigation buttons.
    capsule: Option<[f32; 5]>,
}

fn places(spacious: bool, buttons: i64) -> Places {
    let (bar, tabs, left, pitch, top, height) =
        if spacious { (40.0, (TOP + 40.0, TOP + 72.0), 6.0, 36.0, 4.0, 32.0) } else { (32.0, (TOP + 35.0, TOP + 62.0), 3.0, 31.6, 4.0, 27.0) };
    let right = left + buttons as f32 * pitch + if spacious { 4.0 } else { 0.0 };
    Places { bar, tabs, capsule: (buttons > 0).then_some([left, TOP + top, right, TOP + top + height, height / 2.0]) }
}

/// Toolbar and, below it, the tab in front: the engine takes both from here.
fn bar(p: &Palette, at: &Places, x: f32, y: f32) -> Rgb {
    let tabs = at.tabs;
    if y > tabs.0 - 1.5 && y < tabs.1 + 2.0 {
        // The slab of the tab in front: light gathers at its upper edge.
        let depth = (y - tabs.0) / (tabs.1 - tabs.0);
        let sheen = if p.dark { 0.07 } else { 0.55 };
        let rim = smooth(tabs.0 + 1.3, tabs.0 + 0.3, y) * if p.dark { 0.22 } else { 0.9 };
        return mix(mix(p.active, WHITE, sheen * (1.0 - depth).max(0.0)), WHITE, rim);
    }
    if !(TOP - 1.0..TOP + at.bar).contains(&y) {
        return p.frame;
    }
    let depth = (y - TOP) / at.bar;
    let tint = mix(p.across(x / WIDTH as f32), if p.dark { p.frame } else { WHITE }, if p.dark { 0.55 } else { 0.45 });
    let mut c = mix(tint, p.frame, smooth(0.0, 1.0, depth));
    c = mix(c, WHITE, smooth(0.35, 0.0, depth) * if p.dark { 0.05 } else { 0.30 });
    if let Some(edges) = at.capsule {
        let d = slab(x, y, edges);
        let shadow = smooth(4.0, 0.0, d) * if p.dark { 0.20 } else { 0.07 };
        c = mix(c, BLACK, shadow);
        let inside = smooth(0.5, -0.5, d);
        let up = 1.0 - (y - edges[1]) / (edges[3] - edges[1]);
        let body = mix(mix(c, p.field, 0.85), WHITE, up * if p.dark { 0.05 } else { 0.35 });
        let rim = smooth(-1.6, -0.4, d) * (0.30 + 0.70 * up) * if p.dark { 0.30 } else { 0.95 };
        c = mix(c, mix(body, WHITE, rim), inside);
    }
    c
}

/// The lane behind the tabs, one long piece of glass. The tabs in the background are
/// painted with it too, so between them only the engine's separators show.
fn lane(p: &Palette, at: &Places, _: f32, y: f32) -> Rgb {
    let (top, bottom) = at.tabs;
    let inside = smooth(top - 0.5, top + 0.5, y) * smooth(bottom + 0.5, bottom - 0.5, y);
    let rim = (smooth(bottom - 1.4, bottom - 0.4, y) + 0.35 * smooth(top + 1.4, top + 0.4, y)) * if p.dark { 0.10 } else { 0.55 };
    mix(p.frame, mix(p.lane, WHITE, rim), inside)
}

type Paint = fn(&Palette, &Places, f32, f32) -> Rgb;

fn png(p: &Palette, at: &Places, paint: Paint, width: usize, height: usize, scale: usize) -> std::io::Result<Vec<u8>> {
    let (w, h) = (width * scale, height * scale);
    let mut raw = Vec::with_capacity(h * (w * 3 + 1));
    let mut above = vec![0u8; w * 3];
    for j in 0..h {
        raw.push(2); // each row holds its difference with the one above
        let y = (j as f32 + 0.5) / scale as f32;
        for i in 0..w {
            let c = paint(p, at, (i as f32 + 0.5) / scale as f32, y);
            for k in 0..3 {
                let v = c[k].round() as u8;
                raw.push(v.wrapping_sub(above[i * 3 + k]));
                above[i * 3 + k] = v;
            }
        }
    }
    let mut zip = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
    zip.write_all(&raw)?;
    let data = zip.finish()?;
    let mut head = Vec::new();
    head.extend((w as u32).to_be_bytes());
    head.extend((h as u32).to_be_bytes());
    head.extend([8, 2, 0, 0, 0]);
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    for (name, body) in [(b"IHDR", &head), (b"IDAT", &data), (b"IEND", &Vec::new())] {
        let mut crc = flate2::Crc::new();
        crc.update(name);
        crc.update(body);
        out.extend((body.len() as u32).to_be_bytes());
        out.extend(name);
        out.extend(body.iter());
        out.extend(crc.sum().to_be_bytes());
    }
    Ok(out)
}

/// What the drawing depends on besides the colours.
struct Shape {
    dark: bool,
    layout: i64,
    buttons: i64,
    spacious: bool,
    rounded: bool,
}

fn write_theme(dir: &Path, colours: Vec<Rgb>, shape: &Shape) -> std::io::Result<()> {
    let p = Palette::new(colours, shape.dark);
    let _ = std::fs::remove_dir_all(dir);
    std::fs::create_dir_all(dir)?;
    let mut images = json!({});
    // Only here are the address on top and the tabs below, where the pictures fit.
    if shape.layout == 3 {
        let at = places(shape.spacious, shape.buttons);
        let scales: &[usize] = if shape.rounded { &[1] } else { &[1, 2] };
        let height = if shape.rounded { TALL } else { HEIGHT };
        for scale in scales {
            let percent = format!("{}", scale * 100);
            for (image, name, paint, width) in [("theme_toolbar", "bar", bar as Paint, WIDTH), ("theme_tab_background", "lane", lane, 64), ("theme_frame", "lane", lane, 64)] {
                let file = format!("{name}-{percent}.png");
                std::fs::write(dir.join(&file), png(&p, &at, paint, width, height, *scale)?)?;
                images[image][percent.as_str()] = json!(file);
            }
        }
    }
    let (frame, base, text, soft) = (list(p.frame), list(p.base), list(p.text), list(p.soft));
    let manifest = json!({
        "manifest_version": 3, "name": "NOVA Glass", "version": "1", "key": THEME_KEY,
        "description": "El cristal de la ventana, con los colores de tu página de inicio.",
        "theme": {"images": images, "colors": {
            "frame": frame, "frame_inactive": frame, "frame_incognito": [28, 26, 36], "frame_incognito_inactive": [28, 26, 36],
            "background_tab": list(p.lane), "background_tab_inactive": list(p.lane),
            "toolbar": base, "toolbar_text": text, "toolbar_button_icon": text, "bookmark_text": text,
            "tab_text": text, "tab_background_text": soft, "tab_background_text_inactive": soft,
            "omnibox_background": list(p.field), "omnibox_text": text,
            "ntp_background": frame, "ntp_text": text
        }}
    });
    write_json(&dir.join("manifest.json"), &manifest)
}

fn state_path(user_data: &Path) -> PathBuf {
    user_data.join("nova-window.json")
}
fn theme_dir(user_data: &Path) -> PathBuf {
    user_data.join("nova-window")
}

/// Keeps the colours that the start page sends. They are used at the next start.
pub fn save(user_data: &Path, body: &Value) -> Result<(), String> {
    stops(&body["dark"]).and(stops(&body["light"])).ok_or("colores no válidos")?;
    let mut state = read_json(&state_path(user_data)).filter(Value::is_object).unwrap_or(json!({}));
    if state["dark"] == body["dark"] && state["light"] == body["light"] {
        return Ok(());
    }
    state["dark"] = body["dark"].clone();
    state["light"] = body["light"].clone();
    write_json(&state_path(user_data), &state).map_err(|e| e.to_string())
}

/// Whether the glass goes on, given the theme that the browser has now.
fn decide(state: &mut Value, current: &str, own_colour: bool) -> bool {
    if state["glass"].is_null() {
        // A colour chosen before this existed is a choice too.
        state["glass"] = json!(!own_colour);
    }
    if current == THEME_ID {
        state["applied"] = json!(true);
    } else if state["applied"] == true {
        // It was in use and someone removed it from Chromium's settings.
        state["applied"] = json!(false);
        state["glass"] = json!(false);
    }
    // A theme from the store wins, but the glass comes back if that one goes away.
    state["glass"] == true && (current.is_empty() || current == THEME_ID)
}

/// Brings the theme up to date before the engine starts.
pub fn prepare(user_data: &Path) {
    let mut state = read_json(&state_path(user_data)).filter(Value::is_object).unwrap_or(json!({}));
    let before = state.clone();
    // Once, also for profiles made by older versions. After that, the user decides.
    if state["bar"].is_null() {
        prefs::new_bar(user_data, state["glass"].is_null());
        state["bar"] = json!(true);
    }
    let look = prefs::look(user_data);
    if decide(&mut state, &look.theme, look.own_colour) {
        let dark = if look.scheme == 0 { shell::dark_apps() } else { look.scheme == 2 };
        let colours = stops(&state[if dark { "dark" } else { "light" }])
            .unwrap_or_else(|| if dark { DARK } else { LIGHT }.iter().filter_map(|c| hex(c)).collect());
        let shape = Shape { dark, layout: look.layout, buttons: look.buttons, spacious: look.spacious, rounded: look.rounded };
        let made = json!([REVISION, dark, shape.layout, shape.buttons, shape.spacious, shape.rounded, colours.iter().map(|c| list(*c)).collect::<Vec<_>>()]);
        if state["made"] != made || !theme_dir(user_data).join("manifest.json").exists() {
            state["made"] = if write_theme(&theme_dir(user_data), colours, &shape).is_ok() { made } else { Value::Null };
        }
    } else {
        let _ = std::fs::remove_dir_all(theme_dir(user_data));
        state["made"] = Value::Null;
        if look.theme == THEME_ID {
            state["applied"] = json!(false);
            prefs::forget_theme(user_data);
        }
    }
    if state != before {
        let _ = write_json(&state_path(user_data), &state);
    }
}

/// The theme to load, if the glass is on.
pub fn theme(user_data: &Path) -> Option<PathBuf> {
    Some(theme_dir(user_data)).filter(|d| d.join("manifest.json").exists())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn contrast(a: Rgb, b: Rgb) -> f32 {
        let (a, b) = (luminance(a) + 0.05, luminance(b) + 0.05);
        a.max(b) / a.min(b)
    }

    #[test]
    fn text_is_readable_over_any_wallpaper() {
        for c in ["#000000", "#ffffff", "#ff0000", "#00ff00", "#0000ff", "#ffff00", "#808080"] {
            for dark in [true, false] {
                let p = Palette::new(vec![hex(c).unwrap(); 2], dark);
                let at = places(true, 0);
                for back in [p.active, p.base, p.field, p.frame, bar(&p, &at, 500.0, TOP + 16.0), lane(&p, &at, 0.0, at.tabs.0 + 14.0)] {
                    assert!(contrast(p.text, back) > 4.5, "{c} dark={dark} {back:?} {}", contrast(p.text, back));
                }
                assert!(contrast(p.soft, lane(&p, &at, 0.0, at.tabs.0 + 14.0)) > 4.5, "{c} dark={dark}");
            }
        }
    }

    /// The engine takes the address bar towards white only if there is room for the
    /// contrast it wants (1.3 or so); from a lighter toolbar it goes grey.
    #[test]
    fn light_windows_get_a_white_address_bar() {
        for c in ["#000000", "#ffffff", "#ff0000", "#00ff00", "#0000ff", "#c9ddf4"] {
            let p = Palette::new(vec![hex(c).unwrap(); 2], false);
            let room = contrast(WHITE, p.base);
            assert!((1.34..1.42).contains(&room), "{c} {room}");
        }
    }

    #[test]
    fn accepts_only_lists_of_colours() {
        assert!(stops(&json!(["#102030", "#ffffff"])).is_some());
        for bad in [json!(null), json!([]), json!(["#fff", "#000000"]), json!(["red", "#000000"]), json!([1, 2]), json!(vec!["#000000"; 33])] {
            assert!(stops(&bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn respects_the_users_choice() {
        let mut new = json!({});
        assert!(decide(&mut new, "", false));
        let mut coloured = json!({});
        assert!(!decide(&mut coloured, "", true));
        // On, applied, and then replaced by the default from Chromium's settings.
        let mut state = json!({"glass": true});
        assert!(decide(&mut state, THEME_ID, false) && state["applied"] == true);
        assert!(!decide(&mut state, "", false) && state["glass"] == false);
        // With a theme from the store.
        assert!(!decide(&mut json!({"glass": true}), "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", false));
    }

    #[test]
    fn draws_a_theme() {
        let dir = std::env::temp_dir().join(format!("nova-window-{}", std::process::id()));
        let colours = LIGHT.iter().filter_map(|c| hex(c)).collect();
        write_theme(&dir, colours, &Shape { dark: false, layout: 3, buttons: 3, spacious: true, rounded: false }).unwrap();
        let manifest = read_json(&dir.join("manifest.json")).unwrap();
        for image in ["theme_toolbar", "theme_tab_background", "theme_frame"] {
            for percent in ["100", "200"] {
                let file = manifest["theme"]["images"][image][percent].as_str().unwrap();
                assert!(std::fs::read(dir.join(file)).unwrap().starts_with(b"\x89PNG"));
            }
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
