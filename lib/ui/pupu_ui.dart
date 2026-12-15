import 'package:flutter/material.dart';

/// 共享视觉词汇。布局可以不同，交互状态不能。
/// 中性灰阶：不靠彩色点缀，靠明度差和字重分层次，只有错误/成功保留语义色。
///
/// 一套配色。亮色和深色各有自己的一份，界面只问语义，不问现在是哪一档。
///
/// 以前这些是 static const，编译期就定死了，所以只可能有一种外观。改成按主题
/// 提供之后，同一个名字在深色下自然换成深色那一档，调用处不必自己判断。
class PupuColors extends ThemeExtension<PupuColors> {
  const PupuColors({
    required this.text,
    required this.secondary,
    required this.muted,
    required this.disabled,
    required this.accent,
    required this.accentSoft,
    required this.surface,
    required this.sidebar,
    required this.canvas,
    required this.panel,
    required this.border,
    required this.hover,
    required this.pressed,
    required this.selected,
    required this.focus,
    required this.error,
    required this.errorSoft,
    required this.success,
    required this.successSoft,
  });

  final Color text;
  final Color secondary;
  final Color muted;
  final Color disabled;
  final Color accent;
  final Color accentSoft;
  final Color surface;
  final Color sidebar;
  final Color canvas;
  final Color panel;
  final Color border;
  final Color hover;
  final Color pressed;

  /// 选中行的底色（侧栏当前会话）。
  ///
  /// 亮色下是一层比侧栏亮的灰，让选中那一行浮起来；深色下得反过来比侧栏亮一
  /// 档才对。之前这里写死成 0xFFE9EDF1，深色下就是一块白底压着浅色字，标题
  /// 直接看不见。
  final Color selected;
  final Color focus;
  final Color error;
  final Color errorSoft;
  final Color success;
  final Color successSoft;

  /// 压在 [accent] 上的前景（图标、字符）。亮色下强调是深灰，写白；深色下强调
  /// 是浅灰，写深——不然浅底白图标就看不见了。
  Color get onAccent => text.computeLuminance() > 0.5
      ? const Color(0xFF1C1E20)
      : const Color(0xFFFFFFFF);

  /// 亮色：白底，靠明度差和字重分层次，只有错误/成功保留语义色。
  static const light = PupuColors(
    text: Color(0xFF28313A),
    secondary: Color(0xFF6A6E73),
    muted: Color(0xFF747980),
    disabled: Color(0xFFB0B3B7),
    accent: Color(0xFF2E3338),
    accentSoft: Color(0xFFF0F1F3),
    surface: Color(0xFFFFFFFF),
    sidebar: Color(0xFFF6F7F9),
    canvas: Color(0xFFFCFDFE),
    panel: Color(0xFFF7F9FA),
    border: Color(0xFFE7EBEF),
    hover: Color(0x0E000000),
    pressed: Color(0x18000000),
    selected: Color(0xFFE9EDF1),
    focus: Color(0xFF5A6169),
    error: Color(0xFFAA514D),
    errorSoft: Color(0xFFFCF0EE),
    success: Color(0xFF39754F),
    successSoft: Color(0xFFECF5EF),
  );

  /// 深色：不是把亮色反相，而是另定一组中性灰。
  ///
  /// 背景从外到内分三层（canvas < surface < panel），相邻两档只差一点明度——
  /// 和亮色下的做法一样，靠层次而不是靠描边区分。文字用近白而不是纯白，
  /// 长时间盯着不刺眼；accent 反过来用浅灰，否则深底上的按钮和选中态会糊成一团。
  static const dark = PupuColors(
    text: Color(0xFFE3E5E7),
    secondary: Color(0xFFA8ACB0),
    muted: Color(0xFF92979D),
    disabled: Color(0xFF5C6064),
    accent: Color(0xFFD5D8DB),
    accentSoft: Color(0xFF2A2D30),
    surface: Color(0xFF1C1E20),
    sidebar: Color(0xFF151718),
    canvas: Color(0xFF191B1D),
    panel: Color(0xFF232527),
    border: Color(0xFF2E3134),
    hover: Color(0x14FFFFFF),
    pressed: Color(0x24FFFFFF),
    // 比 sidebar 亮两档：深底上「选中」要和「悬停」拉开，不能只差一点点。
    selected: Color(0xFF32363A),
    focus: Color(0xFF9AA0A6),
    error: Color(0xFFE0807B),
    errorSoft: Color(0xFF3A2A29),
    success: Color(0xFF73B98D),
    successSoft: Color(0xFF22302A),
  );

  /// 当前主题的那一套。找不到扩展就退回亮色——宁可颜色旧一点，也不要为了
  /// 一个没挂上扩展的测试环境把界面画成透明。
  static PupuColors of(BuildContext context) =>
      Theme.of(context).extension<PupuColors>() ?? light;

  @override
  PupuColors copyWith({
    Color? text,
    Color? secondary,
    Color? muted,
    Color? disabled,
    Color? accent,
    Color? accentSoft,
    Color? surface,
    Color? sidebar,
    Color? canvas,
    Color? panel,
    Color? border,
    Color? hover,
    Color? pressed,
    Color? selected,
    Color? focus,
    Color? error,
    Color? errorSoft,
    Color? success,
    Color? successSoft,
  }) => PupuColors(
    text: text ?? this.text,
    secondary: secondary ?? this.secondary,
    muted: muted ?? this.muted,
    disabled: disabled ?? this.disabled,
    accent: accent ?? this.accent,
    accentSoft: accentSoft ?? this.accentSoft,
    surface: surface ?? this.surface,
    sidebar: sidebar ?? this.sidebar,
    canvas: canvas ?? this.canvas,
    panel: panel ?? this.panel,
    border: border ?? this.border,
    hover: hover ?? this.hover,
    pressed: pressed ?? this.pressed,
    selected: selected ?? this.selected,
    focus: focus ?? this.focus,
    error: error ?? this.error,
    errorSoft: errorSoft ?? this.errorSoft,
    success: success ?? this.success,
    successSoft: successSoft ?? this.successSoft,
  );

  /// 主题切换的过渡。外观是跟着系统走的，系统一变就该顺过来，不该有一帧
  /// 亮色配深色文字。
  @override
  PupuColors lerp(covariant ThemeExtension<PupuColors>? other, double t) {
    if (other is! PupuColors) return this;
    Color mix(Color a, Color b) => Color.lerp(a, b, t)!;
    return PupuColors(
      text: mix(text, other.text),
      secondary: mix(secondary, other.secondary),
      muted: mix(muted, other.muted),
      disabled: mix(disabled, other.disabled),
      accent: mix(accent, other.accent),
      accentSoft: mix(accentSoft, other.accentSoft),
      surface: mix(surface, other.surface),
      sidebar: mix(sidebar, other.sidebar),
      canvas: mix(canvas, other.canvas),
      panel: mix(panel, other.panel),
      border: mix(border, other.border),
      hover: mix(hover, other.hover),
      pressed: mix(pressed, other.pressed),
      selected: mix(selected, other.selected),
      focus: mix(focus, other.focus),
      error: mix(error, other.error),
      errorSoft: mix(errorSoft, other.errorSoft),
      success: mix(success, other.success),
      successSoft: mix(successSoft, other.successSoft),
    );
  }
}

/// 字号、行高、字重不随主题变，只有颜色变。
///
/// 所以尺寸留在常量上，文字颜色从当前配色里取——每个样式因此变成一个拿 context
/// 的函数。这样深色下不用去每个调用点改颜色，样式自己就是对的。
abstract final class PupuType {
  static const fontFamily = '.AppleSystemUIFont';
  static const fallback = [
    'PingFang SC',
    'PingFang TC',
    'Hiragino Sans',
    'Apple SD Gothic Neo',
    'Helvetica Neue',
    'Arial',
  ];

  // 调用点只写 PupuType.hint(context)：颜色从当前主题里取，不必各自判断深浅。
  static TextStyle caption(BuildContext context) =>
      captionFrom(PupuColors.of(context));
  static TextStyle hint(BuildContext context) =>
      hintFrom(PupuColors.of(context));
  static TextStyle body(BuildContext context) =>
      bodyFrom(PupuColors.of(context));
  static TextStyle label(BuildContext context) =>
      labelFrom(PupuColors.of(context));
  static TextStyle section(BuildContext context) =>
      sectionFrom(PupuColors.of(context));
  static TextStyle chat(BuildContext context) =>
      chatFrom(PupuColors.of(context));
  static TextStyle title(BuildContext context) =>
      titleFrom(PupuColors.of(context));

  // 建 ThemeData 的时候还没有 Theme widget，拿不到 context，所以另给一份
  // 直接收配色的版本。两者算出来的是同一个样式，不存在两套字号。
  static TextStyle captionFrom(PupuColors colors) =>
      _base(11, 1.45).copyWith(color: colors.muted);
  static TextStyle hintFrom(PupuColors colors) =>
      _base(12, 1.5).copyWith(color: colors.secondary);
  static TextStyle bodyFrom(PupuColors colors) =>
      _base(13, 1.5).copyWith(color: colors.text);
  static TextStyle labelFrom(PupuColors colors) => _base(13, 1.4).copyWith(
    color: colors.text,
    fontWeight: FontWeight.w500,
  );
  static TextStyle sectionFrom(PupuColors colors) => _base(13, 1.4).copyWith(
    color: colors.text,
    fontWeight: FontWeight.w600,
  );
  static TextStyle chatFrom(PupuColors colors) =>
      _base(14, 1.65).copyWith(color: colors.text);
  static TextStyle titleFrom(PupuColors colors) => _base(18, 1.35).copyWith(
    color: colors.text,
    fontWeight: FontWeight.w600,
  );

  static TextStyle _base(double size, double height) => TextStyle(
    fontFamily: fontFamily,
    fontFamilyFallback: fallback,
    fontSize: size,
    height: height,
  );
}

abstract final class PupuTheme {
  static const controlRadius = BorderRadius.all(Radius.circular(10));
  static const controlShape = RoundedRectangleBorder(
    borderRadius: controlRadius,
  );

  /// 交互叠加层。跟着当前配色走，深色下用白色的低透明度，否则按下去会“变黑洞”。
  static Color? overlay(BuildContext context, Set<WidgetState> states) {
    final colors = PupuColors.of(context);
    if (states.contains(WidgetState.disabled)) return Colors.transparent;
    if (states.contains(WidgetState.pressed)) return colors.pressed;
    if (states.contains(WidgetState.focused)) return colors.accentSoft;
    if (states.contains(WidgetState.hovered)) return colors.hover;
    return null;
  }

  static ThemeData light() => _build(Brightness.light, PupuColors.light);
  static ThemeData dark() => _build(Brightness.dark, PupuColors.dark);

  static ThemeData _build(Brightness brightness, PupuColors colors) {
    // fromSeed 会自己派生一整套调色板，其中 secondary/tertiary/secondaryContainer 都带种子的色相；
    // 只改 primary 不够，Material 组件（选中项、下拉高亮、Chip）会继续渗出蓝色。所以派生色也全部压成中性灰。
    final scheme =
        ColorScheme.fromSeed(
          seedColor: colors.focus,
          brightness: brightness,
        ).copyWith(
          primary: colors.accent,
          // 按钮上的字压在 accent 上：亮色是深底白字，深色是浅底深字。
          onPrimary: brightness == Brightness.light
              ? Colors.white
              : const Color(0xFF1C1E20),
          primaryContainer: colors.accentSoft,
          onPrimaryContainer: colors.text,
          secondary: colors.secondary,
          onSecondary: brightness == Brightness.light
              ? Colors.white
              : const Color(0xFF1C1E20),
          secondaryContainer: colors.accentSoft,
          onSecondaryContainer: colors.text,
          tertiary: colors.secondary,
          onTertiary: brightness == Brightness.light
              ? Colors.white
              : const Color(0xFF1C1E20),
          tertiaryContainer: colors.accentSoft,
          onTertiaryContainer: colors.text,
          surface: colors.surface,
          onSurface: colors.text,
          surfaceContainerHighest: colors.panel,
          onSurfaceVariant: colors.secondary,
          outline: colors.border,
          outlineVariant: colors.border,
          error: colors.error,
        );

    const shape = controlShape;
    final button = ButtonStyle(
      minimumSize: const WidgetStatePropertyAll(Size(32, 32)),
      visualDensity: VisualDensity.standard,
      tapTargetSize: MaterialTapTargetSize.shrinkWrap,
      padding: const WidgetStatePropertyAll(
        EdgeInsets.symmetric(horizontal: 10, vertical: 7),
      ),
      textStyle: WidgetStatePropertyAll(PupuType.labelFrom(colors)),
      overlayColor: WidgetStateProperty.resolveWith(
        (states) => _overlayFor(colors, states),
      ),
      shape: WidgetStatePropertyAll(shape),
      animationDuration: const Duration(milliseconds: 140),
    );
    final border = OutlineInputBorder(
      borderRadius: const BorderRadius.all(Radius.circular(10)),
      borderSide: BorderSide(color: colors.border),
    );
    return ThemeData(
      useMaterial3: true,
      brightness: brightness,
      colorScheme: scheme,
      extensions: <ThemeExtension<dynamic>>[colors],
      scaffoldBackgroundColor: colors.canvas,
      fontFamily: '.AppleSystemUIFont',
      fontFamilyFallback: const [
        'PingFang SC',
        'PingFang TC',
        'Hiragino Sans',
        'Apple SD Gothic Neo',
        'Helvetica Neue',
        'Arial',
      ],
      textTheme: TextTheme(
        bodyLarge: PupuType.chatFrom(colors),
        bodyMedium: PupuType.bodyFrom(colors),
        bodySmall: PupuType.hintFrom(colors),
        labelLarge: PupuType.labelFrom(colors),
        labelMedium: PupuType.hintFrom(colors),
        labelSmall: PupuType.captionFrom(colors),
        titleLarge: PupuType.titleFrom(colors),
        titleMedium: PupuType.sectionFrom(colors),
        titleSmall: PupuType.sectionFrom(colors),
      ),
      iconTheme: IconThemeData(size: 18, color: colors.secondary),
      hoverColor: colors.hover,
      focusColor: colors.accentSoft,
      splashFactory: NoSplash.splashFactory,
      textButtonTheme: TextButtonThemeData(style: button),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: button.copyWith(
          side: WidgetStatePropertyAll(BorderSide(color: colors.border)),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(style: button),
      // 选中段的底色和描边默认取 secondaryContainer / secondary，不显式指定就仍会带旧色相。
      segmentedButtonTheme: SegmentedButtonThemeData(
        style: button.copyWith(
          backgroundColor: WidgetStateProperty.resolveWith(
            (states) => states.contains(WidgetState.selected)
                ? colors.accentSoft
                : Colors.transparent,
          ),
          foregroundColor: WidgetStateProperty.resolveWith(
            (states) => states.contains(WidgetState.selected)
                ? colors.text
                : colors.secondary,
          ),
        ),
      ),
      iconButtonTheme: IconButtonThemeData(
        style: button.copyWith(
          padding: const WidgetStatePropertyAll(EdgeInsets.all(7)),
        ),
      ),
      listTileTheme: ListTileThemeData(
        shape: controlShape,
        dense: true,
        titleTextStyle: PupuType.labelFrom(colors),
        subtitleTextStyle: PupuType.hintFrom(colors),
        iconColor: colors.secondary,
        minVerticalPadding: 8,
      ),
      chipTheme: ChipThemeData(
        labelStyle: PupuType.hintFrom(colors),
        backgroundColor: colors.panel,
        side: BorderSide.none,
        shape: shape,
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 5),
      ),
      inputDecorationTheme: InputDecorationTheme(
        isDense: true,
        filled: true,
        fillColor: colors.surface,
        contentPadding: const EdgeInsets.symmetric(
          horizontal: 12,
          vertical: 11,
        ),
        hintStyle: PupuType.hintFrom(colors).copyWith(color: colors.muted),
        labelStyle: PupuType.hintFrom(colors),
        errorStyle: PupuType.hintFrom(colors).copyWith(color: colors.error),
        border: border,
        enabledBorder: border,
        focusedBorder: border.copyWith(
          borderSide: BorderSide(color: colors.focus, width: 1.5),
        ),
        disabledBorder: border.copyWith(
          borderSide: BorderSide(color: colors.border),
        ),
        errorBorder: border.copyWith(
          borderSide: BorderSide(color: colors.error),
        ),
        focusedErrorBorder: border.copyWith(
          borderSide: BorderSide(color: colors.error, width: 1.5),
        ),
      ),
      textSelectionTheme: TextSelectionThemeData(
        cursorColor: colors.accent,
        selectionColor: colors.focus.withValues(alpha: 0.20),
      ),
      tooltipTheme: TooltipThemeData(
        waitDuration: const Duration(milliseconds: 450),
        showDuration: const Duration(seconds: 3),
        // 提示条一直是「深底浅字」：亮色下是深灰，深色下要比底色更深才分得开。
        textStyle: PupuType.hintFrom(colors).copyWith(color: const Color(0xFFF4F5F6)),
        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 6),
        decoration: BoxDecoration(
          color: brightness == Brightness.light
              ? colors.text
              : const Color(0xFF35393D),
          borderRadius: BorderRadius.circular(7),
        ),
      ),
      snackBarTheme: SnackBarThemeData(
        behavior: SnackBarBehavior.floating,
        backgroundColor: brightness == Brightness.light
            ? colors.text
            : const Color(0xFF35393D),
        contentTextStyle: PupuType.bodyFrom(
          colors,
        ).copyWith(color: const Color(0xFFF4F5F6), fontSize: 13, height: 1.45),
        closeIconColor: const Color(0xFFDBDFE3),
        actionTextColor: const Color(0xFFB6DEFF),
        shape: shape,
        elevation: 3,
      ),
      dividerTheme: DividerThemeData(
        color: colors.border,
        thickness: 1,
        space: 24,
      ),
      expansionTileTheme: ExpansionTileThemeData(
        iconColor: colors.secondary,
        collapsedIconColor: colors.secondary,
        shape: controlShape,
        collapsedShape: controlShape,
        clipBehavior: Clip.antiAlias,
      ),
      switchTheme: SwitchThemeData(
        thumbColor: WidgetStateProperty.resolveWith(
          (states) => states.contains(WidgetState.disabled)
              ? colors.disabled
              // 亮色下白色滑块压在深色轨道上；深色下反过来，滑块要暗，
              // 否则浅色轨道配白滑块就分不出开没开。
              : brightness == Brightness.light
              ? Colors.white
              : const Color(0xFF1C1E20),
        ),
        trackColor: WidgetStateProperty.resolveWith(
          (states) => states.contains(WidgetState.selected)
              ? colors.accent
              : brightness == Brightness.light
              ? const Color(0xFFCCD3DA)
              : const Color(0xFF3A3E42),
        ),
        trackOutlineColor: const WidgetStatePropertyAll(Colors.transparent),
        materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: colors.surface,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(18),
          side: BorderSide(color: colors.border),
        ),
        titleTextStyle: PupuType.titleFrom(colors).copyWith(fontSize: 18),
        contentTextStyle: PupuType.bodyFrom(colors),
      ),
      progressIndicatorTheme: ProgressIndicatorThemeData(
        color: colors.accent,
        linearTrackColor: colors.accentSoft,
      ),
    );
  }

  static Color? _overlayFor(PupuColors colors, Set<WidgetState> states) {
    if (states.contains(WidgetState.disabled)) return Colors.transparent;
    if (states.contains(WidgetState.pressed)) return colors.pressed;
    if (states.contains(WidgetState.focused)) return colors.accentSoft;
    if (states.contains(WidgetState.hovered)) return colors.hover;
    return null;
  }
}


/// Material is intentional: ListTile ink must remain visible inside the panel.
class PupuPanel extends StatelessWidget {
  const PupuPanel({
    super.key,
    required this.child,
    this.padding = const EdgeInsets.all(16),
    this.margin = EdgeInsets.zero,
  });
  final Widget child;
  final EdgeInsetsGeometry padding, margin;
  @override
  Widget build(BuildContext context) => Padding(
    padding: margin,
    child: Material(
      color: PupuColors.of(context).surface,
      shape: RoundedRectangleBorder(
        // 12 而不是 14：docs/ui-system.md 里面板和输入区就是 10 和 12，
        // 14 既不在规范里，又和里面 10 的控件贴不匀——两个半径相差太少，
        // 嵌在一起时四个角的缝隙看着就是“没对齐”。
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: PupuColors.of(context).border),
      ),
      clipBehavior: Clip.antiAlias,
      child: Padding(padding: padding, child: child),
    ),
  );
}

enum PupuTone { neutral, information, success, error }

class PupuHint extends StatelessWidget {
  const PupuHint(
    this.text, {
    super.key,
    this.tone = PupuTone.neutral,
    this.onRetry,
  });
  final String text;
  final PupuTone tone;
  final VoidCallback? onRetry;
  @override
  Widget build(BuildContext context) {
    final color = tone == PupuTone.error
        ? PupuColors.of(context).error
        : tone == PupuTone.success
        ? PupuColors.of(context).success
        : PupuColors.of(context).secondary;
    return Semantics(
      liveRegion: tone == PupuTone.error,
      child: Container(
        width: double.infinity,
        padding: tone == PupuTone.neutral
            ? EdgeInsets.zero
            : const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: tone == PupuTone.error
              ? PupuColors.of(context).errorSoft
              : tone == PupuTone.success
              ? PupuColors.of(context).successSoft
              : tone == PupuTone.information
              ? PupuColors.of(context).accentSoft
              : null,
          borderRadius: BorderRadius.circular(8),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(text, style: PupuType.hint(context).copyWith(color: color)),
            if (onRetry != null)
              TextButton(onPressed: onRetry, child: const Text('重试')),
          ],
        ),
      ),
    );
  }
}

class PupuBadge extends StatelessWidget {
  const PupuBadge(this.text, {super.key, this.tone = PupuTone.neutral});
  final String text;
  final PupuTone tone;
  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
    decoration: BoxDecoration(
      color: switch (tone) {
        PupuTone.error => PupuColors.of(context).errorSoft,
        PupuTone.success => PupuColors.of(context).successSoft,
        PupuTone.information => PupuColors.of(context).accentSoft,
        _ => const Color(0xFFEDF0F3),
      },
      borderRadius: BorderRadius.circular(6),
    ),
    child: Text(
      text,
      style: PupuType.caption(context).copyWith(
        color: switch (tone) {
          PupuTone.error => PupuColors.of(context).error,
          PupuTone.success => PupuColors.of(context).success,
          PupuTone.information => PupuColors.of(context).accent,
          _ => PupuColors.of(context).secondary,
        },
      ),
    ),
  );
}

/// Composer border follows descendant focus, including multiline editing.
class PupuInputSurface extends StatefulWidget {
  const PupuInputSurface({
    super.key,
    required this.child,
    this.radius = 12,
    this.enabled = true,
  });
  final Widget child;
  final double radius;
  final bool enabled;
  @override
  State<PupuInputSurface> createState() => _PupuInputSurfaceState();
}

class _PupuInputSurfaceState extends State<PupuInputSurface> {
  bool _hover = false, _focused = false;
  @override
  Widget build(BuildContext context) => MouseRegion(
    onEnter: (_) {
      if (widget.enabled) setState(() => _hover = true);
    },
    onExit: (_) => setState(() => _hover = false),
    child: Focus(
      canRequestFocus: false,
      onFocusChange: (value) => setState(() => _focused = value),
      child: AnimatedContainer(
        duration: MediaQuery.disableAnimationsOf(context)
            ? Duration.zero
            : const Duration(milliseconds: 140),
        decoration: BoxDecoration(
          color: widget.enabled ? PupuColors.of(context).surface : PupuColors.of(context).panel,
          boxShadow: _focused && widget.enabled
              ? [
                  BoxShadow(
                    color: PupuColors.of(context).focus.withValues(alpha: 0.10),
                    blurRadius: 4,
                    spreadRadius: 2,
                  ),
                ]
              : null,
          borderRadius: BorderRadius.circular(widget.radius),
          border: Border.all(
            color: _focused && widget.enabled
                ? PupuColors.of(context).focus
                : _hover && widget.enabled
                ? Color.lerp(
                    PupuColors.of(context).border,
                    PupuColors.of(context).focus,
                    0.35,
                  )!
                : PupuColors.of(context).border,
          ),
        ),
        child: widget.child,
      ),
    ),
  );
}

/// Compact action entries share their shape and states across window modes.
class PupuQuickAction extends StatelessWidget {
  const PupuQuickAction({
    super.key,
    required this.label,
    required this.icon,
    this.onPressed,
  });
  final String label;
  final Widget icon;
  final VoidCallback? onPressed;
  @override
  Widget build(BuildContext context) {
    final enabled = onPressed != null;
    return ActionChip(
      avatar: IconTheme(
        data: IconThemeData(
          size: 14,
          color: enabled ? PupuColors.of(context).secondary : PupuColors.of(context).disabled,
        ),
        child: icon,
      ),
      label: Text(
        label,
        style: PupuType.hint(context).copyWith(
          color: enabled ? PupuColors.of(context).secondary : PupuColors.of(context).disabled,
        ),
      ),
      onPressed: onPressed,
      color: WidgetStateProperty.resolveWith(
        (states) => Color.alphaBlend(
          PupuTheme.overlay(context, states) ?? Colors.transparent,
          Colors.transparent,
        ),
      ),
      side: BorderSide.none,
      shape: PupuTheme.controlShape,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      shadowColor: Colors.transparent,
    );
  }
}

/// Session rows and settings navigation intentionally share the same ink geometry.
class PupuNavigationTile extends StatelessWidget {
  const PupuNavigationTile({
    super.key,
    required this.title,
    required this.leading,
    this.subtitle,
    this.trailing,
    this.selected = false,
    this.enabled = true,
    this.onTap,
    this.padding = const EdgeInsets.symmetric(horizontal: 12),
  });
  final Widget title, leading;
  final Widget? subtitle, trailing;
  final bool selected, enabled;
  final VoidCallback? onTap;

  /// 行内水平留白。默认 12 是给“面板内再缩一层”的场合；
  /// 设置页里行直接嵌在组面板里，用 16 才和同组的其他行对齐。
  final EdgeInsetsGeometry padding;
  @override
  Widget build(BuildContext context) => ListTile(
    dense: true,
    visualDensity: const VisualDensity(vertical: -1),
    contentPadding: padding,
    minLeadingWidth: 18,
    horizontalTitleGap: 8,
    shape: PupuTheme.controlShape,
    hoverColor: PupuColors.of(context).hover,
    selectedTileColor: PupuColors.of(context).selected,
    textColor: PupuColors.of(context).secondary,
    selectedColor: PupuColors.of(context).text,
    title: title,
    leading: SizedBox(width: 18, child: Center(heightFactor: 1, child: leading)),
    subtitle: subtitle,
    trailing: trailing,
    selected: selected,
    enabled: enabled,
    onTap: onTap,
  );
}

/// Closed selector and its popup use the same rounded interaction boundary.
class PupuSelect<T> extends StatelessWidget {
  const PupuSelect({
    super.key,
    required this.value,
    required this.items,
    required this.onChanged,
    required this.icon,
  });
  final T? value;
  final List<DropdownMenuItem<T>> items;
  final ValueChanged<T?>? onChanged;
  final Widget icon;
  @override
  Widget build(BuildContext context) => DropdownButton<T>(
    value: value,
    items: items,
    onChanged: onChanged,
    icon: icon,
    isExpanded: true,
    borderRadius: PupuTheme.controlRadius,
    padding: const EdgeInsets.symmetric(horizontal: 12),
    underline: const SizedBox.shrink(),
    style: PupuType.body(context),
    dropdownColor: PupuColors.of(context).surface,
    menuMaxHeight: 320,
  );
}

class PupuDisclosure extends StatelessWidget {
  const PupuDisclosure({
    super.key,
    required this.title,
    required this.children,
    this.trailing,
    this.onExpansionChanged,
    this.initiallyExpanded = false,
  });
  final bool initiallyExpanded;
  final Widget title;
  final List<Widget> children;
  final Widget? trailing;
  final ValueChanged<bool>? onExpansionChanged;
  @override
  Widget build(BuildContext context) => ExpansionTile(
    initiallyExpanded: initiallyExpanded,
    title: title,
    trailing: trailing,
    onExpansionChanged: onExpansionChanged,
    shape: PupuTheme.controlShape,
    collapsedShape: PupuTheme.controlShape,
    clipBehavior: Clip.antiAlias,
    tilePadding: const EdgeInsets.symmetric(horizontal: 12),
    childrenPadding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
    children: children,
  );
}

/// A consistent heading hierarchy for informational pages in either window size.
class PupuPageHeader extends StatelessWidget {
  const PupuPageHeader({
    super.key,
    required this.title,
    required this.subtitle,
    this.action,
  });
  final String title, subtitle;
  final Widget? action;
  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.only(
      top: 4,
      bottom: MediaQuery.sizeOf(context).width < 500 ? 12 : 16,
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.center,
          children: [
            Expanded(child: Text(title, style: PupuType.title(context))),
            ?action,
          ],
        ),
        const SizedBox(height: 4),
        Text(subtitle, style: PupuType.hint(context)),
      ],
    ),
  );
}

class PupuSectionLabel extends StatelessWidget {
  const PupuSectionLabel(this.text, {super.key, this.inset = 2});
  final String text;
  final double inset;
  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.only(left: inset, top: 8, bottom: 8),
    child: Text(
      text,
      style: PupuType.caption(context).copyWith(
        fontWeight: FontWeight.w600,
        letterSpacing: 0.3,
      ),
    ),
  );
}
