import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import 'pupu_face_sprite.dart';
import 'pupu_motion.dart';

/// One work pose shared by desktop, edge, island and expanded chat surfaces.
class PupuCharacter extends StatefulWidget {
  const PupuCharacter({
    super.key,
    required this.size,
    required this.time,
    required this.mood,
    this.working = false,
    this.gaze = Offset.zero,
    this.press = 0,
    this.dockSide,
    this.drag,
    this.island = false,
    this.canDoze = false,
    this.completed = false,
    this.listening = false,
  });
  final Size size;
  final double time, press;
  final PupuMood mood;
  final bool working;
  final Offset gaze;
  final Offset? drag;
  final bool island, canDoze, completed, listening;
  final String? dockSide;

  @override
  State<PupuCharacter> createState() => _PupuCharacterState();
}

class _PupuCharacterState extends State<PupuCharacter> {
  double _elapsed = 0, _quiet = 0, _attention = 0;
  double _release = double.infinity, _success = double.infinity;
  double _wake = double.infinity;
  late double _lastTime = widget.time;
  bool _hovering = false, _asleep = false;
  Offset _pointer = Offset.zero, _look = Offset.zero;
  Offset _body = Offset.zero, _lag = Offset.zero;

  @override
  void didUpdateWidget(covariant PupuCharacter oldWidget) {
    super.didUpdateWidget(oldWidget);
    if ((oldWidget.press > 0 && widget.press == 0) ||
        (oldWidget.drag != null && widget.drag == null)) {
      _release = 0;
    }
    if ((!oldWidget.completed && widget.completed) ||
        (oldWidget.mood != PupuMood.happy && widget.mood == PupuMood.happy)) {
      _success = 0;
    }
    if (oldWidget.mood == PupuMood.sleep && widget.mood != PupuMood.sleep) {
      _wake = 0;
    }
  }

  @override
  Widget build(BuildContext context) {
    final size = widget.size;
    final reduced = MediaQuery.disableAnimationsOf(context);
    final dt = (widget.time - _lastTime) % 86400;
    _lastTime = widget.time;
    final step = math.min(dt, .1);
    _elapsed += dt;
    _release += dt;
    _success += dt;
    _wake += dt;
    final near = _hovering || widget.gaze != Offset.zero;
    final busy = widget.working;
    final idle =
        widget.canDoze &&
        !widget.island &&
        !busy &&
        widget.mood == PupuMood.idle &&
        !widget.listening &&
        !near &&
        widget.drag == null &&
        widget.press == 0 &&
        !reduced;
    _quiet = idle ? _quiet + dt : 0;
    if (_asleep && !idle) _wake = 0;
    _asleep = _quiet >= 90;
    final side = widget.dockSide;
    final edge = side == null ? 0.0 : (side == 'left' ? 1.0 : -1.0);
    final celebrating = _success < .85 && widget.completed && !busy;
    final mood = busy
        ? PupuMood.think
        : widget.listening
        ? PupuMood.listen
        : celebrating
        ? PupuMood.happy
        : _asleep
        ? PupuMood.sleep
        : widget.mood;
    final desired = _hovering ? _pointer - Offset(edge * .4, 0) : widget.gaze;
    final target = desired / math.max(1.0, desired.distance);
    final awake = mood != PupuMood.sleep;
    final attention = near && awake && !reduced && widget.drag == null;
    _attention +=
        ((attention ? 1.0 : 0.0) - _attention) *
        (1 - math.exp(-step * (attention ? 10 : 5)));
    _look = Offset.lerp(_look, target, 1 - math.exp(-step * 24))!;
    _body = Offset.lerp(_body, _look, 1 - math.exp(-step * 7))!;
    _lag = Offset.lerp(
      _lag,
      widget.drag ?? Offset.zero,
      1 - math.exp(-step * 10),
    )!;
    final motion = PupuMotion.sample(
      time: _elapsed,
      mood: mood,
      gaze: _look,
      attention: _attention,
      press: widget.press,
      clickAge: _release,
      happyAge: _success,
      reduced: reduced,
      quiet: _quiet,
      wakeAge: _wake,
      drag: _lag,
      body: _body,
    );
    final small = widget.island;
    final beat = busy ? motion.typing : 0.0;
    final reach = reduced || busy ? 0.0 : _attention;
    final docked = edge != 0;
    final mirror = edge < 0;
    final angle = docked
        ? edge * (busy ? .05 : math.pi / 2 - .06 * reach)
        : 0.0;
    // Convert the gaze from screen coordinates to the artwork's local axes.
    final eyes = motion.eyes;
    final localLook = Offset(
      eyes.dx * math.cos(angle) + eyes.dy * math.sin(angle),
      eyes.dy * math.cos(angle) - eyes.dx * math.sin(angle),
    );
    final pose = motion.yawn > .12 ? PupuMood.sleep : mood;
    final sprite = PupuFaceSprite(
      key: ValueKey(busy ? 'pupu-working' : 'pupu-state-${pose.name}'),
      artworkKey: busy ? 'working' : null,
      mood: pose,
      size: size,
      look: busy && !near && !reduced
          ? const Offset(0, 2.5)
          : mirror
          ? Offset(-localLook.dx, localLook.dy)
          : localLook,
      blink: motion.blink,
      yawn: motion.yawn,
    );
    // Keep the full face inside the visible half of the desktop clip.
    // The island uses a closer crop of the same artwork, including the laptop.
    final scale = small
        ? (busy ? 1.04 : 1.18)
        : edge != 0
        ? (busy ? .60 : .75)
        : 1.0;
    final liftScale = small ? .38 : (edge != 0 ? .25 : 1.0);
    final baseline = small ? 1.5 : (edge != 0 ? 2.0 : 0.0);
    // The shadow stays on a fixed plane. A slightly different period from
    // breathing keeps the lower contour from appearing glued to the shadow.
    final free = !small && !docked;
    final hover = free && !reduced
        ? 2.5 * math.sin(_elapsed * 2 * math.pi / 4.6)
        : 0.0;
    final displacement = motion.lift * liftScale - beat.abs() * .55;
    final height = free ? 2.5 + hover - displacement : 0.0;
    final face = Transform.translate(
      key: ValueKey(busy),
      offset: Offset(
        edge * (busy ? 22 : 19 + 5 * reach) +
            (small || reduced ? 0 : -_lag.dx * 3),
        free ? -height : baseline + displacement,
      ),
      child: Transform.rotate(
        angle: motion.lean + beat * .012 + angle,
        child: Transform.scale(
          scaleX: (mirror ? -scale : scale) * motion.scaleX,
          scaleY: scale * motion.scaleY,
          child: docked
              ? sprite
              : AnimatedSwitcher(
                  duration: reduced
                      ? Duration.zero
                      : const Duration(milliseconds: 145),
                  child: sprite,
                ),
        ),
      ),
    );
    return MouseRegion(
      onEnter: (_) => setState(() => _hovering = true),
      onExit: (_) => setState(() => _hovering = false),
      onHover: (event) {
        _pointer =
            (event.localPosition - size.center(Offset.zero)) /
            (size.shortestSide / 2);
      },
      child: Semantics(
        label: busy ? 'Pupu 正在电脑前工作' : null,
        child: SizedBox.fromSize(
          size: size,
          child: ClipRect(
            child: docked && !reduced
                ? AnimatedSwitcher(
                    duration: const Duration(milliseconds: 280),
                    transitionBuilder: edge > 0 ? _fromLeft : _fromRight,
                    child: face,
                  )
                : free
                ? CustomPaint(painter: _HoverShadow(height), child: face)
                : face,
          ),
        ),
      ),
    );
  }
}

// Each pose clears the visible half before its replacement peeks out.
// Keep the transition builders stable across clock ticks.
Widget _fromLeft(Widget child, Animation<double> progress) =>
    _peekTransition(child, progress, -1);
Widget _fromRight(Widget child, Animation<double> progress) =>
    _peekTransition(child, progress, 1);

Widget _peekTransition(Widget child, Animation<double> progress, double side) =>
    SlideTransition(
      position: Tween<Offset>(begin: Offset(side * .5, 0), end: Offset.zero)
          .chain(
            CurveTween(
              curve: const Interval(.5, 1, curve: Curves.easeOutCubic),
            ),
          )
          .animate(progress),
      child: child,
    );

class _HoverShadow extends CustomPainter {
  const _HoverShadow(this.height);
  final double height;

  @override
  void paint(Canvas canvas, Size size) {
    final distance = (height / 7).clamp(0.0, 1.0);
    final width = size.width * (.66 - .12 * distance);
    canvas.save();
    canvas.translate(size.width / 2, size.height * .94);
    canvas.scale(width / 2, size.height * .055);
    const bounds = Rect.fromLTWH(-1, -1, 2, 2);
    const ink = Color(0xFF050F1F);
    final opacity = .21 - .105 * distance;
    final gradient = RadialGradient(
      colors: [
        ink.withValues(alpha: opacity),
        ink.withValues(alpha: opacity * .48),
        ink.withValues(alpha: 0),
      ],
      stops: const [0, .48, 1],
    );
    canvas.drawOval(bounds, Paint()..shader = gradient.createShader(bounds));
    canvas.restore();
  }

  @override
  bool shouldRepaint(_HoverShadow old) => height != old.height;
}
