import 'package:flutter/material.dart';

/// 共享视觉词汇。布局可以不同，交互状态不能。
/// 中性灰阶：白底上不用冷色点缀，靠明度差和字重分层次，只有错误/成功保留语义色。
abstract final class PupuColors {
  static const text = Color(0xFF28313A);
  static const secondary = Color(0xFF6A6E73);
  static const muted = Color(0xFF8C9095);
  static const disabled = Color(0xFFB0B3B7);
  static const accent = Color(0xFF2E3338);
  static const accentSoft = Color(0xFFF0F1F3);
  static const surface = Colors.white;
  static const sidebar = Color(0xFFF6F7F9);
  static const canvas = Color(0xFFFCFDFE);
  static const panel = Color(0xFFF7F9FA);
  static const border = Color(0xFFE7EBEF);
  static const hover = Color(0x0E000000);
  static const pressed = Color(0x18000000);
  static const focus = Color(0xFF5A6169);
  static const error = Color(0xFFAA514D);
  static const errorSoft = Color(0xFFFCF0EE);
  static const success = Color(0xFF39754F);
  static const successSoft = Color(0xFFECF5EF);
}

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
  static const caption = TextStyle(
    fontFamily: fontFamily,
    fontFamilyFallback: fallback,
    fontSize: 11,
    height: 1.45,
    color: PupuColors.muted,
  );
  static const hint = TextStyle(
    fontFamily: fontFamily,
    fontFamilyFallback: fallback,
    fontSize: 12,
    height: 1.5,
    color: PupuColors.secondary,
  );
  static const body = TextStyle(
    fontFamily: fontFamily,
    fontFamilyFallback: fallback,
    fontSize: 13,
    height: 1.5,
    color: PupuColors.text,
  );
  static const label = TextStyle(
    fontFamily: fontFamily,
    fontFamilyFallback: fallback,
    fontSize: 13,
    height: 1.4,
    fontWeight: FontWeight.w500,
    color: PupuColors.text,
  );
  static const section = TextStyle(
    fontFamily: fontFamily,
    fontFamilyFallback: fallback,
    fontSize: 13,
    height: 1.4,
    fontWeight: FontWeight.w600,
    color: PupuColors.text,
  );
  static const chat = TextStyle(
    fontFamily: fontFamily,
    fontFamilyFallback: fallback,
    fontSize: 14,
    height: 1.65,
    color: PupuColors.text,
  );
  static const title = TextStyle(
    fontFamily: fontFamily,
    fontFamilyFallback: fallback,
    fontSize: 18,
    height: 1.35,
    fontWeight: FontWeight.w600,
    color: PupuColors.text,
  );
}

abstract final class PupuTheme {
  static const controlRadius = BorderRadius.all(Radius.circular(10));
  static const controlShape = RoundedRectangleBorder(
    borderRadius: controlRadius,
  );
  static Color? overlay(Set<WidgetState> states) {
    if (states.contains(WidgetState.disabled)) return Colors.transparent;
    if (states.contains(WidgetState.pressed)) return PupuColors.pressed;
    if (states.contains(WidgetState.focused)) return PupuColors.accentSoft;
    if (states.contains(WidgetState.hovered)) return PupuColors.hover;
    return null;
  }

  static ThemeData light() {
    // fromSeed 会自己派生一整套调色板，其中 secondary/tertiary/secondaryContainer 都带种子的色相；
    // 只改 primary 不够，Material 组件（选中项、下拉高亮、Chip）会继续渗出蓝色。所以派生色也全部压成中性灰。
    final scheme = ColorScheme.fromSeed(seedColor: PupuColors.focus).copyWith(
      primary: PupuColors.accent,
      onPrimary: Colors.white,
      primaryContainer: PupuColors.accentSoft,
      onPrimaryContainer: PupuColors.text,
      secondary: PupuColors.secondary,
      onSecondary: Colors.white,
      secondaryContainer: PupuColors.accentSoft,
      onSecondaryContainer: PupuColors.text,
      tertiary: PupuColors.secondary,
      onTertiary: Colors.white,
      tertiaryContainer: PupuColors.accentSoft,
      onTertiaryContainer: PupuColors.text,
      surface: PupuColors.surface,
      onSurface: PupuColors.text,
      surfaceContainerHighest: PupuColors.panel,
      onSurfaceVariant: PupuColors.secondary,
      outline: PupuColors.border,
      outlineVariant: PupuColors.border,
      error: PupuColors.error,
    );
    const shape = controlShape;
    final button = ButtonStyle(
      minimumSize: const WidgetStatePropertyAll(Size(32, 32)),
      visualDensity: VisualDensity.standard,
      tapTargetSize: MaterialTapTargetSize.shrinkWrap,
      padding: const WidgetStatePropertyAll(
        EdgeInsets.symmetric(horizontal: 10, vertical: 7),
      ),
      textStyle: const WidgetStatePropertyAll(PupuType.label),
      overlayColor: WidgetStateProperty.resolveWith(overlay),
      shape: WidgetStatePropertyAll(shape),
      animationDuration: const Duration(milliseconds: 140),
    );
    const border = OutlineInputBorder(
      borderRadius: BorderRadius.all(Radius.circular(10)),
      borderSide: BorderSide(color: PupuColors.border),
    );
    return ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      fontFamily: '.AppleSystemUIFont',
      fontFamilyFallback: const [
        'PingFang SC',
        'PingFang TC',
        'Hiragino Sans',
        'Apple SD Gothic Neo',
        'Helvetica Neue',
        'Arial',
      ],
      textTheme: const TextTheme(
        bodyLarge: PupuType.chat,
        bodyMedium: PupuType.body,
        bodySmall: PupuType.hint,
        labelLarge: PupuType.label,
        labelMedium: PupuType.hint,
        labelSmall: PupuType.caption,
        titleLarge: PupuType.title,
        titleMedium: PupuType.section,
        titleSmall: PupuType.section,
      ),
      iconTheme: const IconThemeData(size: 18, color: PupuColors.secondary),
      hoverColor: PupuColors.hover,
      focusColor: PupuColors.accentSoft,
      splashFactory: NoSplash.splashFactory,
      textButtonTheme: TextButtonThemeData(style: button),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: button.copyWith(
          side: const WidgetStatePropertyAll(
            BorderSide(color: PupuColors.border),
          ),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(style: button),
      // 选中段的底色和描边默认取 secondaryContainer / secondary，不显式指定就仍会带旧色相。
      segmentedButtonTheme: SegmentedButtonThemeData(
        style: button.copyWith(
          backgroundColor: WidgetStateProperty.resolveWith(
            (states) => states.contains(WidgetState.selected)
                ? PupuColors.accentSoft
                : Colors.transparent,
          ),
          foregroundColor: WidgetStateProperty.resolveWith(
            (states) => states.contains(WidgetState.selected)
                ? PupuColors.text
                : PupuColors.secondary,
          ),
        ),
      ),
      iconButtonTheme: IconButtonThemeData(
        style: button.copyWith(
          padding: const WidgetStatePropertyAll(EdgeInsets.all(7)),
        ),
      ),
      listTileTheme: const ListTileThemeData(
        shape: controlShape,
        dense: true,
        titleTextStyle: PupuType.label,
        subtitleTextStyle: PupuType.hint,
        iconColor: PupuColors.secondary,
        minVerticalPadding: 8,
      ),
      chipTheme: ChipThemeData(
        labelStyle: PupuType.hint,
        backgroundColor: PupuColors.panel,
        side: BorderSide.none,
        shape: shape,
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 5),
      ),
      inputDecorationTheme: InputDecorationTheme(
        isDense: true,
        filled: true,
        fillColor: PupuColors.surface,
        contentPadding: const EdgeInsets.symmetric(
          horizontal: 12,
          vertical: 11,
        ),
        hintStyle: PupuType.hint.copyWith(color: PupuColors.muted),
        labelStyle: PupuType.hint,
        errorStyle: PupuType.hint.copyWith(color: PupuColors.error),
        border: border,
        enabledBorder: border,
        focusedBorder: border.copyWith(
          borderSide: const BorderSide(color: PupuColors.focus, width: 1.5),
        ),
        disabledBorder: border.copyWith(
          borderSide: const BorderSide(color: PupuColors.border),
        ),
        errorBorder: border.copyWith(
          borderSide: const BorderSide(color: PupuColors.error),
        ),
        focusedErrorBorder: border.copyWith(
          borderSide: const BorderSide(color: PupuColors.error, width: 1.5),
        ),
      ),
      textSelectionTheme: const TextSelectionThemeData(
        cursorColor: PupuColors.accent,
        selectionColor: Color(0x335A6169),
      ),
      tooltipTheme: TooltipThemeData(
        waitDuration: const Duration(milliseconds: 450),
        showDuration: const Duration(seconds: 3),
        textStyle: PupuType.hint.copyWith(color: Colors.white),
        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 6),
        decoration: BoxDecoration(
          color: PupuColors.text,
          borderRadius: BorderRadius.circular(7),
        ),
      ),
      snackBarTheme: SnackBarThemeData(
        behavior: SnackBarBehavior.floating,
        backgroundColor: PupuColors.text,
        contentTextStyle: PupuType.body.copyWith(color: Colors.white),
        shape: shape,
        elevation: 0,
      ),
      dividerTheme: const DividerThemeData(
        color: PupuColors.border,
        thickness: 1,
        space: 24,
      ),
      expansionTileTheme: const ExpansionTileThemeData(
        iconColor: PupuColors.secondary,
        collapsedIconColor: PupuColors.secondary,
        shape: controlShape,
        collapsedShape: controlShape,
        clipBehavior: Clip.antiAlias,
      ),
      switchTheme: SwitchThemeData(
        thumbColor: WidgetStateProperty.resolveWith(
          (states) => states.contains(WidgetState.disabled)
              ? PupuColors.disabled
              : Colors.white,
        ),
        trackColor: WidgetStateProperty.resolveWith(
          (states) => states.contains(WidgetState.selected)
              ? PupuColors.accent
              : const Color(0xFFCCD3DA),
        ),
        trackOutlineColor: const WidgetStatePropertyAll(Colors.transparent),
        materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: PupuColors.surface,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(18),
          side: const BorderSide(color: PupuColors.border),
        ),
        titleTextStyle: PupuType.title.copyWith(fontSize: 18),
        contentTextStyle: PupuType.body,
      ),
      progressIndicatorTheme: const ProgressIndicatorThemeData(
        color: PupuColors.accent,
        linearTrackColor: PupuColors.accentSoft,
      ),
    );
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
      color: PupuColors.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: const BorderSide(color: PupuColors.border),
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
        ? PupuColors.error
        : tone == PupuTone.success
        ? PupuColors.success
        : PupuColors.secondary;
    return Semantics(
      liveRegion: tone == PupuTone.error,
      child: Container(
        width: double.infinity,
        padding: tone == PupuTone.neutral
            ? EdgeInsets.zero
            : const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: tone == PupuTone.error
              ? PupuColors.errorSoft
              : tone == PupuTone.success
              ? PupuColors.successSoft
              : tone == PupuTone.information
              ? PupuColors.accentSoft
              : null,
          borderRadius: BorderRadius.circular(8),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(text, style: PupuType.hint.copyWith(color: color)),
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
        PupuTone.error => PupuColors.errorSoft,
        PupuTone.success => PupuColors.successSoft,
        PupuTone.information => PupuColors.accentSoft,
        _ => const Color(0xFFEDF0F3),
      },
      borderRadius: BorderRadius.circular(6),
    ),
    child: Text(
      text,
      style: PupuType.caption.copyWith(
        color: switch (tone) {
          PupuTone.error => PupuColors.error,
          PupuTone.success => PupuColors.success,
          PupuTone.information => PupuColors.accent,
          _ => PupuColors.secondary,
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
          color: widget.enabled ? PupuColors.surface : PupuColors.panel,
          boxShadow: _focused && widget.enabled
              ? const [
                  BoxShadow(
                    color: Color(0x0F000000),
                    blurRadius: 10,
                    spreadRadius: 1,
                  ),
                ]
              : null,
          borderRadius: BorderRadius.circular(widget.radius),
          border: Border.all(
            color: _focused && widget.enabled
                ? PupuColors.focus
                : _hover && widget.enabled
                ? const Color(0xFFB6C3CE)
                : PupuColors.border,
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
          color: enabled ? PupuColors.secondary : PupuColors.disabled,
        ),
        child: icon,
      ),
      label: Text(
        label,
        style: PupuType.hint.copyWith(
          color: enabled ? PupuColors.secondary : PupuColors.disabled,
        ),
      ),
      onPressed: onPressed,
      color: WidgetStateProperty.resolveWith(
        (states) => Color.alphaBlend(
          PupuTheme.overlay(states) ?? Colors.transparent,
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
  });
  final Widget title, leading;
  final Widget? subtitle, trailing;
  final bool selected, enabled;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) => ListTile(
    dense: true,
    visualDensity: const VisualDensity(vertical: -1),
    contentPadding: const EdgeInsets.symmetric(horizontal: 12),
    minLeadingWidth: 16,
    horizontalTitleGap: 10,
    shape: PupuTheme.controlShape,
    hoverColor: PupuColors.hover,
    selectedTileColor: const Color(0xFFE9EDF1),
    textColor: PupuColors.secondary,
    selectedColor: PupuColors.text,
    title: title,
    leading: leading,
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
    style: PupuType.body,
    dropdownColor: PupuColors.surface,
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
    padding: const EdgeInsets.only(top: 6, bottom: 24),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.center,
          children: [
            Expanded(child: Text(title, style: PupuType.title)),
            ?action,
          ],
        ),
        const SizedBox(height: 8),
        Text(subtitle, style: PupuType.hint),
      ],
    ),
  );
}

class PupuSectionLabel extends StatelessWidget {
  const PupuSectionLabel(this.text, {super.key});
  final String text;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(left: 2, top: 8, bottom: 10),
    child: Text(
      text,
      style: PupuType.caption.copyWith(
        fontWeight: FontWeight.w600,
        letterSpacing: 0.3,
      ),
    ),
  );
}
