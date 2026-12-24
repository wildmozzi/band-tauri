//! 창 바탕색(웹뷰가 첫 화면을 그리기 전, P2-42 ⑥). 테마 고르기는 웹뷰의 localStorage에 있어 Rust가 시작할 때 읽을 수 없다 —
//! 그래서 프론트가 고른 값이 바뀔 때마다 `app_set_theme`으로 알려 주고(앱 설정 폴더 `theme.json`), 다음 시작 때 창을 그 색으로 만든다.
//! 규칙은 `client/src/shared/lib/theme.ts`와 같다: 'light'·'dark'는 그대로, 그 밖(없음·모르는 값·'system')은 시스템 설정.
//! 색은 그 파일의 `THEME_COLOR`(= 테마 바탕 --ui-bg)와 같아야 한다 — `contract_tests::window_colors_match_frontend_theme`가 본다.

use std::path::{Path, PathBuf};
use tauri::window::Color;
use tauri::Theme;

/// 앱 설정 폴더 안의 파일 이름
pub const THEME_FILE: &str = "theme.json";

/// 다크 바탕 `#0e0f11`
pub const DARK_BG: Color = Color(0x0e, 0x0f, 0x11, 0xff);
/// 라이트 바탕 `#f6f6fa`
pub const LIGHT_BG: Color = Color(0xf6, 0xf6, 0xfa, 0xff);

/// 고른 값. 저장 파일·커맨드 인자 모두 이 세 낱말이다
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemePreference {
    System,
    Dark,
    Light,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct ThemeFile {
    preference: ThemePreference,
}

/// 저장된 고른 값. 파일이 없거나 깨졌으면 `System`(프론트의 기본값과 같다)
pub fn load(path: Option<&Path>) -> ThemePreference {
    path.and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<ThemeFile>(&s).ok())
        .map_or(ThemePreference::System, |f| f.preference)
}

/// 고른 값을 남긴다(폴더가 없으면 만든다). 같은 값이면 쓰지 않는다
pub fn save(path: &Path, preference: ThemePreference) -> std::io::Result<()> {
    if load(Some(path)) == preference && path.exists() {
        return Ok(());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let body = serde_json::to_string(&ThemeFile { preference }).map_err(std::io::Error::other)?;
    std::fs::write(path, body)
}

/// 고른 값 + 시스템 테마(모르면 `None` → 다크, 프론트의 "matchMedia 없음"과 같다) → 바탕색
pub fn background(preference: ThemePreference, system: Option<Theme>) -> Color {
    let light = match preference {
        ThemePreference::Light => true,
        ThemePreference::Dark => false,
        ThemePreference::System => matches!(system, Some(Theme::Light)),
    };
    if light {
        LIGHT_BG
    } else {
        DARK_BG
    }
}

pub fn file_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    app.path().app_config_dir().ok().map(|d| d.join(THEME_FILE))
}

/// 설정(`tauri.conf.json`, `create: false`)의 첫 창을 저장된 테마의 바탕색으로 만든다. `lib.rs` setup에서 부른다.
/// 직접 고른 값이면 그 색으로 바로 만든다. 시스템 따르기면 시스템 테마를 창에서만 알 수 있어(tao) 숨긴 채 만들고 색을 정한 뒤 보인다.
pub fn create_main_window(app: &tauri::App) -> tauri::Result<()> {
    let Some(config) = app.config().app.windows.first().cloned() else { return Ok(()) };
    let preference = load(file_path(app.handle()).as_deref());
    let builder = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?;
    match preference {
        ThemePreference::System => {
            let window = builder.background_color(DARK_BG).visible(false).build()?;
            let color = background(preference, window.theme().ok());
            if color != DARK_BG {
                window.set_background_color(Some(color))?;
            }
            if config.visible {
                window.show()?;
            }
        }
        _ => {
            builder.background_color(background(preference, None)).build()?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn background_follows_preference_then_system() {
        assert_eq!(background(ThemePreference::Light, Some(Theme::Dark)), LIGHT_BG);
        assert_eq!(background(ThemePreference::Dark, Some(Theme::Light)), DARK_BG);
        assert_eq!(background(ThemePreference::System, Some(Theme::Light)), LIGHT_BG);
        assert_eq!(background(ThemePreference::System, Some(Theme::Dark)), DARK_BG);
        assert_eq!(background(ThemePreference::System, None), DARK_BG);
    }

    #[test]
    fn save_then_load_and_bad_file_is_system() {
        let dir = std::env::temp_dir().join(format!("band-theme-test-{}", std::process::id()));
        let path = dir.join("sub").join(THEME_FILE);
        assert_eq!(load(Some(&path)), ThemePreference::System, "없는 파일");
        assert_eq!(load(None), ThemePreference::System, "설정 폴더 없음");
        save(&path, ThemePreference::Light).unwrap();
        assert_eq!(load(Some(&path)), ThemePreference::Light);
        save(&path, ThemePreference::Dark).unwrap();
        assert_eq!(load(Some(&path)), ThemePreference::Dark);
        std::fs::write(&path, "{\"preference\":\"sepia\"}").unwrap();
        assert_eq!(load(Some(&path)), ThemePreference::System, "모르는 값");
        std::fs::write(&path, "not json").unwrap();
        assert_eq!(load(Some(&path)), ThemePreference::System, "깨진 파일");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
