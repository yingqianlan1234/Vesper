#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum LyricTheme {
    #[default]
    Night,
    Contrast,
    Warm,
    Accent,
    Custom,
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

    // 自定义主题的主色：渐变取上色，纯色取 solid。
    fn primary(&self) -> u32 {
        if self.gradient {
            self.top
        } else {
            self.solid
        }
    }
}

impl Default for LyricColors {
    // 与前端 normalizeLyricColors 的默认值保持一致。
    fn default() -> Self {
        Self {
            gradient: false,
            solid: 0xf0f4fa,
            top: 0xf0f4fa,
            bottom: 0x73b3e6,
        }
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
        if let Some(c) = patch.colors {
            if !c.valid() {
                return Err(err("validation", "桌面歌词颜色无效"));
            }
        }
        let theme = patch.theme.unwrap_or(self.theme);
        // 配色只有一个入口：theme 决定歌词颜色来源。非自定义主题一律走主题
        // palette，补丁/存量里的 colors 直接清掉；自定义主题用 colors，
        // 从没给过就补默认值，保证自定义档永远有色可用。
        let colors = if theme == LyricTheme::Custom {
            Some(patch.colors.or(self.colors).unwrap_or_default())
        } else {
            None
        };
        if let Some(c) = colors {
            if !c.valid() {
                return Err(err("validation", "桌面歌词颜色无效"));
            }
        }
        Ok(Self {
            colors,
            font_size: font_size as i32,
            theme,
            layout: patch.layout.unwrap_or(self.layout),
            align: patch.align.unwrap_or(self.align),
            panel_opacity: panel_opacity as u8,
            karaoke: patch.karaoke.unwrap_or(self.karaoke),
            show_translation: patch.show_translation.unwrap_or(self.show_translation),
            show_romaji: patch.show_romaji.unwrap_or(self.show_romaji),
            width: width as i32,
        })
    }

    // 渲染端唯一取色口：只有自定义主题才返回用户颜色，其余主题走 palette。
    fn effective_colors(&self) -> Option<LyricColors> {
        if self.theme == LyricTheme::Custom {
            self.colors
        } else {
            None
        }
    }

    // 存量迁移：旧版本里 colors 与 theme 是两套并行设置，凡落盘带 colors 的
    // 都是用户亲手选过的颜色，主题一律迁到自定义，原颜色和其他样式原样保留。
    fn migrated(mut self) -> Self {
        if self.colors.is_some() && self.theme != LyricTheme::Custom {
            self.theme = LyricTheme::Custom;
        }
        self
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
