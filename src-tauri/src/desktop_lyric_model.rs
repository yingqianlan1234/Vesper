#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum LyricTheme {
    #[default]
    Night,
    Contrast,
    Warm,
    Accent,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum LyricLayout {
    #[default]
    Dual,
    Single,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum LyricAlign {
    #[default]
    Center,
    Left,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct LyricColors {
    gradient: bool,
    solid: u32,
    top: u32,
    bottom: u32,
}

impl LyricColors {
    fn valid(&self) -> bool {
        self.solid.max(self.top).max(self.bottom) <= 0xffffff
    }
}

// Only saved styles may recover from invalid colors. Command patches remain strict.
fn saved_colors<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<LyricColors>, D::Error> {
    let value = serde_json::Value::deserialize(d)?;
    if !value.is_object() {
        return Ok(None);
    }
    Ok(serde_json::from_value::<LyricColors>(value)
        .ok()
        .filter(LyricColors::valid))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
struct LyricStyle {
    font_size: i32,
    theme: LyricTheme,
    #[serde(
        default,
        deserialize_with = "saved_colors",
        skip_serializing_if = "Option::is_none"
    )]
    colors: Option<LyricColors>,
    layout: LyricLayout,
    align: LyricAlign,
    panel_opacity: u8,
    karaoke: bool,
    show_translation: bool,
    show_romaji: bool,
    width: i32,
}

impl Default for LyricStyle {
    fn default() -> Self {
        Self {
            font_size: 28,
            theme: LyricTheme::Night,
            colors: None,
            layout: LyricLayout::Dual,
            align: LyricAlign::Center,
            panel_opacity: 82,
            karaoke: true,
            show_translation: true,
            show_romaji: false,
            width: 720,
        }
    }
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct LyricStylePatch {
    font_size: Option<i64>,
    theme: Option<LyricTheme>,
    colors: Option<LyricColors>,
    layout: Option<LyricLayout>,
    align: Option<LyricAlign>,
    panel_opacity: Option<i64>,
    karaoke: Option<bool>,
    show_translation: Option<bool>,
    show_romaji: Option<bool>,
    width: Option<i64>,
}

impl LyricStyle {
    fn validate_numbers(font_size: i64, panel_opacity: i64, width: i64) -> Result<()> {
        for (valid, message) in [
            (
                (18..=48).contains(&font_size),
                "桌面歌词字号必须在 18–48 之间",
            ),
            (
                (40..=100).contains(&panel_opacity),
                "桌面歌词底板不透明度必须在 40–100 之间",
            ),
            (
                (460..=1200).contains(&width),
                "桌面歌词宽度必须在 460–1200 之间",
            ),
        ] {
            if !valid {
                return Err(err("validation", message));
            }
        }
        Ok(())
    }

    #[cfg(windows)]
    fn validate(self) -> Result<Self> {
        Self::validate_numbers(
            self.font_size.into(),
            self.panel_opacity.into(),
            self.width.into(),
        )?;
        Ok(self)
    }

    fn merge(self, patch: LyricStylePatch) -> Result<Self> {
        let font_size = patch.font_size.unwrap_or(self.font_size.into());
        let panel_opacity = patch.panel_opacity.unwrap_or(self.panel_opacity.into());
        let width = patch.width.unwrap_or(self.width.into());
        Self::validate_numbers(font_size, panel_opacity, width)?;
        let colors = patch.colors.or(self.colors);
        if let Some(c) = colors {
            if !c.valid() {
                return Err(err("validation", "桌面歌词颜色无效"));
            }
        }
        Ok(Self {
            colors,
            font_size: font_size as i32,
            theme: patch.theme.unwrap_or(self.theme),
            layout: patch.layout.unwrap_or(self.layout),
            align: patch.align.unwrap_or(self.align),
            panel_opacity: panel_opacity as u8,
            karaoke: patch.karaoke.unwrap_or(self.karaoke),
            show_translation: patch.show_translation.unwrap_or(self.show_translation),
            show_romaji: patch.show_romaji.unwrap_or(self.show_romaji),
            width: width as i32,
        })
    }
}

fn line(value: String) -> Result<String> {
    if value.len() > 2048 || value.chars().count() > 512 {
        return Err(err("validation", "桌面歌词文字过长"));
    }
    Ok(value
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect())
}
