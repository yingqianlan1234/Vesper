// A nonactivating AppKit panel keeps playback and keyboard focus in the current app.
#import <AppKit/AppKit.h>
#include <stdbool.h>

typedef void (*Notify)(bool playback, const char *json);
static NSString *const StyleKey = @"VesperDesktopLyricStyle";
static NSString *const EnabledKey = @"VesperDesktopLyricEnabled";
static NSString *const LockedKey = @"VesperDesktopLyricLocked";
static NSString *const OriginKey = @"VesperDesktopLyricOrigin";

static BOOL validSavedColors(id colors) {
    if (![colors isKindOfClass:NSDictionary.class] || [colors count] != 4) return NO;
    id gradient = colors[@"gradient"];
    if (![gradient isKindOfClass:NSNumber.class] ||
        CFGetTypeID((__bridge CFTypeRef)gradient) != CFBooleanGetTypeID()) return NO;
    for (NSString *key in @[@"solid", @"top", @"bottom"]) {
        id value = colors[key];
        if (![value isKindOfClass:NSNumber.class] ||
            CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID() ||
            CFNumberIsFloatType((__bridge CFNumberRef)value) ||
            [value longLongValue] < 0 || [value longLongValue] > 0xffffff) return NO;
    }
    return YES;
}

static void restoreStyle(NSMutableDictionary *style, NSDictionary *saved) {
    NSDictionary *ranges = @{
        @"fontSize": @[@18, @48],
        @"width": @[@460, @1200],
        @"panelOpacity": @[@40, @100],
    };
    for (NSString *key in ranges) {
        NSNumber *value = saved[key];
        if (![value isKindOfClass:NSNumber.class]) continue;
        NSArray<NSNumber *> *range = ranges[key];
        double number = value.doubleValue;
        if (number >= range.firstObject.doubleValue && number <= range.lastObject.doubleValue &&
            number == value.integerValue) style[key] = @(value.integerValue);
    }
    for (NSString *key in @[@"karaoke", @"showTranslation", @"showRomaji"]) {
        NSNumber *value = saved[key];
        if ([value isKindOfClass:NSNumber.class]) style[key] = @(value.boolValue);
    }
    NSDictionary *choices = @{
        @"theme": @[@"night", @"contrast", @"warm", @"accent", @"custom"],
        @"layout": @[@"dual", @"single"],
        @"align": @[@"center", @"left"],
    };
    for (NSString *key in choices) {
        NSString *value = saved[key];
        if ([value isKindOfClass:NSString.class] && [choices[key] containsObject:value]) style[key] = value;
    }
    if (validSavedColors(saved[@"colors"])) style[@"colors"] = saved[@"colors"];
    // 存量迁移：旧版本 colors 与 theme 并行，带 colors 的都是用户亲手选过的
    // 颜色，主题一律迁到自定义，原颜色和其他样式原样保留。
    if (style[@"colors"] && ![style[@"theme"] isEqual:@"custom"]) style[@"theme"] = @"custom";
}

static NSString *jsonString(id value) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
    return [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
}

static NSPanel *floatingPanel(NSString *title) {
    NSPanel *panel = [[NSPanel alloc] initWithContentRect:NSMakeRect(0, 0, 100, 100)
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:NO];
    panel.title = title;
    if (@available(macOS 10.14, *)) panel.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    panel.level = NSFloatingWindowLevel;
    panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
    panel.hidesOnDeactivate = NO;
    panel.opaque = NO;
    panel.hasShadow = NO;
    panel.backgroundColor = NSColor.clearColor;
    panel.releasedWhenClosed = NO;
    return panel;
}

static NSColor *rgb(unsigned hex) {
    return [NSColor colorWithSRGBRed:((hex >> 16) & 255) / 255.0
        green:((hex >> 8) & 255) / 255.0 blue:(hex & 255) / 255.0 alpha:1];
}

static void setControlFace(NSButton *button, NSString *symbol, NSString *fallback, NSColor *tint) {
    if (@available(macOS 11.0, *)) {
        NSImage *image = [NSImage imageWithSystemSymbolName:symbol accessibilityDescription:button.toolTip];
        if (image) {
            button.image = image;
            button.imagePosition = NSImageOnly;
            button.contentTintColor = tint;
            return;
        }
    }
    button.attributedTitle = [[NSAttributedString alloc] initWithString:fallback attributes:@{
        NSForegroundColorAttributeName:tint, NSFontAttributeName:[NSFont boldSystemFontOfSize:13]
    }];
}

typedef struct {
    CGFloat size, width;
} LyricMetrics;

static LyricMetrics measureLine(NSString *text, CGFloat size, BOOL primary, CGFloat available) {
    NSFontWeight weight = primary ? NSFontWeightBold : NSFontWeightMedium;
    CGFloat width = ceil([text sizeWithAttributes:@{
        NSFontAttributeName:[NSFont systemFontOfSize:size weight:weight]
    }].width) + 1;
    if (width > available) {
        size *= MAX(0.82, (available - 4) / width);
        width = ceil([text sizeWithAttributes:@{
            NSFontAttributeName:[NSFont systemFontOfSize:size weight:weight]
        }].width) + 1;
    }
    return (LyricMetrics){size, width};
}

@interface LyricView : NSView {
    LyricMetrics _rows[3];
}
@property(nonatomic, strong) NSMutableDictionary *style;
@property(nonatomic, copy) NSDictionary *content;
@property(nonatomic, strong) NSStackView *toolbar;
@property(nonatomic, strong) NSPanel *unlockPanel;
@property(nonatomic, strong) NSTimer *animation, *lockProbe;
@property(nonatomic, strong) NSTrackingArea *tracking;
@property(nonatomic) Notify notify;
@property(nonatomic) BOOL enabled, locked, hovered;
@property(nonatomic) NSTimeInterval updated;
- (void)refresh;
- (void)fitPanel;
- (NSDictionary *)status;
@end

@implementation LyricView
- (BOOL)isFlipped { return YES; }
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }

- (instancetype)initWithFrame:(NSRect)frame {
    if ((self = [super initWithFrame:frame])) {
        _content = @{};
        _toolbar = [[NSStackView alloc] initWithFrame:NSZeroRect];
        _toolbar.orientation = NSUserInterfaceLayoutOrientationHorizontal;
        _toolbar.spacing = 2;
        NSArray *labels = @[@"上一首", @"播放或暂停", @"下一首", @"切换翻译", @"切换单双行", @"减小字号", @"增大字号", @"锁定歌词", @"关闭歌词"];
        NSArray *icons = @[@"◀", @"▶", @"▶|", @"译", @"行", @"A−", @"A+", @"锁", @"×"];
        NSArray *symbols = @[@"backward.end.fill", @"play.fill", @"forward.end.fill", @"captions.bubble",
            @"text.alignleft", @"textformat.size.smaller", @"textformat.size.larger", @"lock", @"xmark"];
        for (NSUInteger i = 0; i < labels.count; i++) {
            NSButton *button = [NSButton buttonWithTitle:icons[i] target:self action:@selector(control:)];
            button.tag = i;
            button.toolTip = labels[i];
            [button setAccessibilityLabel:labels[i]];
            button.bordered = NO;
            setControlFace(button, symbols[i], icons[i], rgb(0xf0f4fa));
            [button.widthAnchor constraintEqualToConstant:32].active = YES;
            [_toolbar addArrangedSubview:button];
        }
        [self addSubview:_toolbar];
    }
    return self;
}

- (BOOL)showsTranslation {
    return [_style[@"showTranslation"] boolValue] && [_content[@"translation"] length];
}

- (NSString *)secondary {
    if (self.showsTranslation) return _content[@"translation"];
    return [_style[@"layout"] isEqual:@"dual"] ? _content[@"nextText"] : nil;
}

- (NSDictionary *)status {
    NSString *saved = [NSUserDefaults.standardUserDefaults stringForKey:OriginKey];
    NSPoint p = self.window.visible ? self.window.frame.origin : NSPointFromString(saved ?: @"");
    id position = (self.window.visible || saved) ? @{@"x":@(round(p.x)), @"y":@(round(p.y))} : NSNull.null;
    return @{@"enabled":@(_enabled), @"locked":@(_locked), @"style":_style, @"position":position};
}

- (void)publish {
    _notify(false, jsonString(self.status).UTF8String);
}

- (void)windowMoved:(NSNotification *)note {
    if (self.window.visible) [self saveOrigin];
}

- (void)saveOrigin {
    [NSUserDefaults.standardUserDefaults setObject:NSStringFromPoint(self.window.frame.origin) forKey:OriginKey];
}

- (void)saveState {
    [NSUserDefaults.standardUserDefaults setBool:_enabled forKey:EnabledKey];
    [NSUserDefaults.standardUserDefaults setBool:_locked forKey:LockedKey];
}

- (void)control:(NSButton *)button {
    switch (button.tag) {
        case 0: case 1: case 2: {
            NSString *action = @[@"prevTrack", @"togglePlayback", @"nextTrack"][button.tag];
            _notify(true, jsonString(@{@"action":action}).UTF8String);
            return;
        }
        case 3: _style[@"showTranslation"] = @(![_style[@"showTranslation"] boolValue]); break;
        case 4: _style[@"layout"] = [_style[@"layout"] isEqual:@"dual"] ? @"single" : @"dual"; break;
        case 5: case 6:
            _style[@"fontSize"] = @(MAX(18, MIN(48, [_style[@"fontSize"] intValue] + (button.tag == 5 ? -2 : 2))));
            break;
        case 7: _locked = !_locked; break;
        case 8:
            _enabled = NO;
            [self.window orderOut:nil];
            break;
    }
    [NSUserDefaults.standardUserDefaults setObject:_style forKey:StyleKey];
    [self saveState];
    [self refresh];
    [self publish];
}

- (void)fitPanel {
    NSWindow *panel = self.window;
    NSString *saved = [NSUserDefaults.standardUserDefaults stringForKey:OriginKey];
    NSPoint p = panel.visible ? panel.frame.origin : NSPointFromString(saved ?: @"");
    NSScreen *screen = NSApp.mainWindow.screen ?: NSScreen.mainScreen;
    if (saved || panel.visible) {
        for (NSScreen *candidate in NSScreen.screens) {
            if (NSPointInRect(p, candidate.frame)) { screen = candidate; break; }
        }
    }
    NSRect area = screen.visibleFrame;
    CGFloat width = MIN([_style[@"width"] doubleValue], NSWidth(area));
    CGFloat size = [_style[@"fontSize"] doubleValue];
    CGFloat height = 42 + ceil(size * 1.4);
    if (self.secondary.length) height += ceil(size * 0.92) + 2;
    if ([_style[@"showRomaji"] boolValue] && [_content[@"romaji"] length]) height += 23;
    if (!panel.visible && !saved) p = NSMakePoint(NSMidX(area) - width / 2, NSMinY(area) + 48);
    p.x = MAX(NSMinX(area), MIN(p.x, NSMaxX(area) - width));
    p.y = MAX(NSMinY(area), MIN(p.y, NSMaxY(area) - height));
    NSRect frame = NSMakeRect(p.x, p.y, width, height);
    if (!NSEqualRects(frame, panel.frame)) [panel setFrame:frame display:YES];
    _toolbar.frame = NSMakeRect(width - 318, 2, 306, 28);
    _rows[0] = measureLine(_content[@"text"], size, YES, width - 36);
    _rows[1] = measureLine(self.secondary, size * 0.66, NO, width - 36);
    _rows[2] = measureLine(_content[@"romaji"], 15, NO, width - 36);
}

- (void)updateTrackingAreas {
    [super updateTrackingAreas];
    if (_tracking) [self removeTrackingArea:_tracking];
    _tracking = [[NSTrackingArea alloc] initWithRect:NSZeroRect options:NSTrackingMouseEnteredAndExited |
        NSTrackingActiveAlways | NSTrackingInVisibleRect owner:self userInfo:nil];
    [self addTrackingArea:_tracking];
}
- (void)setHovered:(BOOL)hovered {
    _hovered = hovered;
    _toolbar.hidden = !hovered || _locked;
    self.needsDisplay = YES;
}
- (void)mouseEntered:(NSEvent *)event { self.hovered = YES; }
- (void)mouseExited:(NSEvent *)event { self.hovered = NO; }
- (void)mouseDown:(NSEvent *)event {
    NSRect start = self.window.frame;
    CGFloat x = event.locationInWindow.x;
    if (x > 9 && x < NSWidth(start) - 9) {
        [self.window performWindowDragWithEvent:event];
    } else {
        BOOL left = x <= 9;
        CGFloat mouseStart = NSEvent.mouseLocation.x;
        while (YES) {
            NSEvent *drag = [self.window nextEventMatchingMask:NSEventMaskLeftMouseDragged | NSEventMaskLeftMouseUp];
            if (drag.type == NSEventTypeLeftMouseUp) break;
            CGFloat delta = NSEvent.mouseLocation.x - mouseStart;
            CGFloat width = MAX(460, MIN(1200, NSWidth(start) + (left ? -delta : delta)));
            _style[@"width"] = @(round(width));
            if (left) [self.window setFrameOrigin:NSMakePoint(NSMaxX(start) - width, NSMinY(start))];
            [self fitPanel];
        }
        [NSUserDefaults.standardUserDefaults setObject:_style forKey:StyleKey];
    }
    [self refresh];
    [self saveOrigin];
    [self publish];
}

- (double)progress {
    double duration = [_content[@"durationMs"] doubleValue];
    if (duration <= 0) return 0;
    double elapsed = [_content[@"elapsedMs"] doubleValue];
    if ([_content[@"playing"] boolValue]) {
        elapsed += (NSProcessInfo.processInfo.systemUptime - _updated) * 1000 * [_content[@"rate"] doubleValue];
    }
    return MIN(1., MAX(0., elapsed / duration));
}

- (NSColor *)accent {
    NSString *theme = _style[@"theme"];
    if ([theme isEqual:@"custom"]) {
        NSDictionary *colors = _style[@"colors"];
        if (validSavedColors(colors))
            return rgb([colors[[colors[@"gradient"] boolValue] ? @"top" : @"solid"] unsignedIntValue]);
        return rgb(0xf0f4fa);
    }
    if ([theme isEqual:@"accent"]) {
        NSString *hex = _content[@"accentColor"];
        if ([hex isKindOfClass:NSString.class] && hex.length == 7 && [hex hasPrefix:@"#"]) {
            unsigned value;
            NSScanner *scanner = [NSScanner scannerWithString:[hex substringFromIndex:1]];
            if ([scanner scanHexInt:&value] && scanner.isAtEnd) return rgb(value);
        }
    }
    return rgb([theme isEqual:@"contrast"] ? 0xffb85c : [theme isEqual:@"warm"] ? 0xf5b762 : 0xf2a65a);
}

- (void)drawLine:(NSString *)text y:(CGFloat)y row:(NSUInteger)row color:(NSColor *)color {
    if (!text.length) return;
    BOOL primary = row == 0;
    CGFloat size = _rows[row].size, width = _rows[row].width;
    CGFloat available = NSWidth(self.bounds) - 36;
    CGFloat x = 18;
    if (width > available) {
        if (row != 1 || self.showsTranslation) {
            CGFloat hold = MIN(0.12, 0.45 * available / width);
            x -= (width - available) * MIN(1, MAX(0, (self.progress - hold) / (1 - 2 * hold)));
        }
    } else if (![_style[@"align"] isEqual:@"left"]) {
        x = (NSWidth(self.bounds) - width) / 2;
    }
    [NSGraphicsContext saveGraphicsState];
    NSRectClip(NSMakeRect(18, 0, available, NSHeight(self.bounds)));
    NSShadow *shadow = [NSShadow new];
    shadow.shadowColor = NSColor.blackColor;
    shadow.shadowBlurRadius = 3;
    shadow.shadowOffset = NSMakeSize(0, -1);
    NSMutableParagraphStyle *paragraph = [NSMutableParagraphStyle new];
    paragraph.lineBreakMode = NSLineBreakByClipping;
    NSMutableDictionary *attrs = [@{NSFontAttributeName:[NSFont systemFontOfSize:size weight:primary ? NSFontWeightBold : NSFontWeightMedium],
        NSForegroundColorAttributeName:color, NSShadowAttributeName:shadow, NSParagraphStyleAttributeName:paragraph} mutableCopy];
    NSRect rect = NSMakeRect(x, y, width, ceil(size * 1.45));
    // 只有自定义主题才用用户颜色，其余主题走主题 palette。
    NSDictionary *colors = [_style[@"theme"] isEqual:@"custom"] ? _style[@"colors"] : nil;
    if (colors) {
        CGContextRef context = NSGraphicsContext.currentContext.CGContext;
        [shadow set];
        CGContextBeginTransparencyLayer(context, NULL);
        [attrs removeObjectForKey:NSShadowAttributeName];
        attrs[NSForegroundColorAttributeName] = rgb([colors[@"solid"] unsignedIntValue]);
        [text drawInRect:rect withAttributes:attrs];
        if ([colors[@"gradient"] boolValue]) {
            NSGradient *gradient = [[NSGradient alloc]
                initWithStartingColor:rgb([colors[@"top"] unsignedIntValue])
                endingColor:rgb([colors[@"bottom"] unsignedIntValue])];
            CGContextSetBlendMode(context, kCGBlendModeSourceIn);
            [gradient drawFromPoint:NSMakePoint(x, y) toPoint:NSMakePoint(x, y + size * 1.2)
                options:NSGradientDrawsAfterEndingLocation];
        }
        CGFloat progress = primary && [_style[@"karaoke"] boolValue] ? self.progress : 0;
        if (progress > 0 && progress < 1) {
            CGContextSetBlendMode(context, kCGBlendModeDestinationIn);
            CGContextSetRGBFillColor(context, 0, 0, 0, 0.62);
            CGContextFillRect(context, NSMakeRect(x + width * progress, y,
                width * (1 - progress), NSHeight(rect)));
        }
        CGContextEndTransparencyLayer(context);
        [NSGraphicsContext restoreGraphicsState];
        return;
    }
    [text drawInRect:rect withAttributes:attrs];
    if (primary && [_style[@"karaoke"] boolValue] && self.progress > 0) {
        [NSGraphicsContext saveGraphicsState];
        NSRectClip(NSMakeRect(x, y, width * self.progress, NSHeight(rect)));
        attrs[NSForegroundColorAttributeName] = self.accent;
        [text drawInRect:rect withAttributes:attrs];
        [NSGraphicsContext restoreGraphicsState];
    }
    [NSGraphicsContext restoreGraphicsState];
}

- (void)drawRect:(NSRect)dirty {
    [NSColor.clearColor setFill];
    NSRectFillUsingOperation(dirty, NSCompositingOperationCopy);
    if (_hovered && !_locked) {
        [[rgb(0x0e1624) colorWithAlphaComponent:[_style[@"panelOpacity"] doubleValue] / 100] setFill];
        [[NSBezierPath bezierPathWithRoundedRect:self.bounds xRadius:14 yRadius:14] fill];
        NSString *title = _content[@"title"] ?: @"Vesper";
        [title drawInRect:NSMakeRect(16, 8, MAX(0, NSWidth(self.bounds) - 344), 20)
            withAttributes:@{NSForegroundColorAttributeName:self.accent, NSFontAttributeName:[NSFont systemFontOfSize:12]}];
    }
    CGFloat font = [_style[@"fontSize"] doubleValue];
    BOOL warm = [_style[@"theme"] isEqual:@"warm"];
    NSColor *color = [_content[@"playing"] boolValue] ? rgb(warm ? 0xfff4e0 : 0xffffff) : rgb(warm ? 0xc7b299 : 0xcbd5e1);
    CGFloat y = 32;
    [self drawLine:_content[@"text"] y:y row:0 color:color];
    y += ceil(font * 1.4);
    if (self.secondary.length) {
        if (self.showsTranslation) {
            [self drawLine:self.secondary y:y row:1 color:self.accent];
        } else {
            // Composite each complete line, including its gradient and shadow.
            CGContextRef ctx = NSGraphicsContext.currentContext.CGContext;
            static const CGPoint offsets[] = {{-1,0}, {1,0}, {0,-1}, {0,1}, {0,0}};
            for (NSUInteger i = 0; i < 5; i++) {
                CGContextSaveGState(ctx);
                CGContextTranslateCTM(ctx, offsets[i].x, offsets[i].y);
                CGContextSetAlpha(ctx, i == 4 ? 0.45 : 0.25);
                CGContextBeginTransparencyLayer(ctx, NULL);
                [self drawLine:self.secondary y:y row:1 color:self.accent];
                CGContextEndTransparencyLayer(ctx);
                CGContextRestoreGState(ctx);
            }
        }
        y += ceil(font * 0.92) + 2;
    }
    if ([_style[@"showRomaji"] boolValue]) [self drawLine:_content[@"romaji"] y:y row:2 color:rgb(0xcbd5e1)];
}

- (void)probeLock {
    NSRect frame = self.window.frame;
    if (NSPointInRect(NSEvent.mouseLocation, frame)) {
        if (!_unlockPanel) {
            _unlockPanel = floatingPanel(@"解除桌面歌词锁定");
            NSButton *button = [NSButton buttonWithTitle:@"解锁" target:self action:@selector(control:)];
            button.tag = 7;
            _unlockPanel.contentView = button;
        }
        [_unlockPanel setFrame:NSMakeRect(NSMidX(frame) - 27, NSMaxY(frame) - 28, 54, 26) display:YES];
        if (!_unlockPanel.visible) [_unlockPanel orderFrontRegardless];
    } else {
        [_unlockPanel orderOut:nil];
    }
}

- (void)refresh {
    [self fitPanel];
    self.window.ignoresMouseEvents = _locked;
    self.hovered = NSPointInRect(NSEvent.mouseLocation, self.window.frame);
    NSButton *play = (NSButton *)_toolbar.arrangedSubviews[1];
    BOOL playing = [_content[@"playing"] boolValue];
    setControlFace(play, playing ? @"pause.fill" : @"play.fill", playing ? @"Ⅱ" : @"▶", rgb(0xf0f4fa));
    setControlFace((NSButton *)_toolbar.arrangedSubviews[3], @"captions.bubble", @"译",
        [_style[@"showTranslation"] boolValue] ? self.accent : rgb(0xf0f4fa));
    setControlFace((NSButton *)_toolbar.arrangedSubviews[4], @"text.alignleft", @"行",
        [_style[@"layout"] isEqual:@"dual"] ? self.accent : rgb(0xf0f4fa));
    [_animation invalidate];
    _animation = nil;
    CGFloat available = NSWidth(self.bounds) - 36;
    BOOL scrolling = _rows[0].width > available || (self.showsTranslation && _rows[1].width > available)
        || ([_style[@"showRomaji"] boolValue] && _rows[2].width > available);
    if (self.window.visible && [_content[@"playing"] boolValue] && ([_style[@"karaoke"] boolValue] || scrolling) &&
        [_content[@"durationMs"] doubleValue] > 0 && self.progress < 1) {
        _animation = [NSTimer scheduledTimerWithTimeInterval:1./30 repeats:YES block:^(NSTimer *timer) {
            self.needsDisplay = YES;
            if (self.progress >= 1) [timer invalidate];
        }];
    }
    if (_locked && self.window.visible) {
        if (!_lockProbe) _lockProbe = [NSTimer scheduledTimerWithTimeInterval:0.12 repeats:YES block:^(NSTimer *__unused timer) {
            [self probeLock];
        }];
    } else {
        [_lockProbe invalidate];
        _lockProbe = nil;
        [_unlockPanel orderOut:nil];
    }
}

- (void)applyVisibility {
    if (_enabled) {
        [self fitPanel];
        if (!self.window.visible) [self.window orderFrontRegardless];
    } else {
        [self.window orderOut:nil];
    }
    [self refresh];
}
@end

// Called synchronously on the main thread. The caller owns the returned C string.
char *vesper_lyric_request(const char *raw, Notify notify) {
    static NSPanel *panel;
    static LyricView *view;
    NSDictionary *request = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:raw length:strlen(raw)] options:0 error:nil];
    if (!view) {
        panel = floatingPanel(@"Vesper 桌面歌词");
        view = [[LyricView alloc] initWithFrame:panel.contentView.bounds];
        panel.contentView = view;
        view.style = [request[@"defaults"] mutableCopy];
        NSDictionary *saved = [NSUserDefaults.standardUserDefaults dictionaryForKey:StyleKey];
        if (saved) restoreStyle(view.style, saved);
        view.notify = notify;
        [NSNotificationCenter.defaultCenter addObserver:view selector:@selector(windowMoved:)
            name:NSWindowDidMoveNotification object:panel];
        view.locked = [NSUserDefaults.standardUserDefaults boolForKey:LockedKey];
        view.enabled = [NSUserDefaults.standardUserDefaults boolForKey:EnabledKey];
        if (view.enabled && ![request[@"op"] isEqual:@"set"]) [view applyVisibility];
    }
    if ([request[@"op"] isEqual:@"set"]) {
        if ([request[@"style"] count]) {
            [view.style addEntriesFromDictionary:request[@"style"]];
            // 配色只有一个入口：非自定义主题清掉 colors；自定义没给过颜色
            // 就补默认值（与 Rust merge / 前端 normalize 的默认值一致）。
            if (![view.style[@"theme"] isEqual:@"custom"]) {
                [view.style removeObjectForKey:@"colors"];
            } else if (!validSavedColors(view.style[@"colors"])) {
                view.style[@"colors"] = @{@"gradient": @NO, @"solid": @0xf0f4fa,
                    @"top": @0xf0f4fa, @"bottom": @0x73b3e6};
            }
            [NSUserDefaults.standardUserDefaults setObject:view.style forKey:StyleKey];
        }
        if ([request[@"locked"] isKindOfClass:NSNumber.class]) view.locked = [request[@"locked"] boolValue];
        view.enabled = [request[@"enabled"] boolValue];
        [view saveState];
        [view applyVisibility];
        [view publish];
    } else if ([request[@"op"] isEqual:@"update"] && view.enabled) {
        view.content = request[@"content"];
        [view setAccessibilityLabel:view.content[@"text"]];
        view.updated = NSProcessInfo.processInfo.systemUptime;
        [view refresh];
    }
    return strdup(jsonString(view.status).UTF8String);
}
