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
  });
  final Size size;
  final double time, press;
  final PupuMood mood;
  final bool working;
  final Offset gaze;
  final String? dockSide;

  @override
  State<PupuCharacter> createState() => _PupuCharacterState();
}

class _PupuCharacterState extends State<PupuCharacter> {
  late double _bornAt, _lastTime, _happyAt;
  double _releasedAt = double.negativeInfinity;
  bool _hovering = false;
  double _attention = 0;
  Offset _pointer = Offset.zero, _look = Offset.zero;

  @override
  void initState() {
    super.initState();
    _bornAt = _lastTime = widget.time;
    _happyAt = widget.mood == PupuMood.happy
        ? widget.time
        : double.negativeInfinity;
  }

  @override
  void didUpdateWidget(covariant PupuCharacter oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.press > 0 && widget.press == 0) _releasedAt = widget.time;
    if (oldWidget.mood != PupuMood.happy && widget.mood == PupuMood.happy) {
      _happyAt = widget.time;
    }
    // The app clock wraps after a day; do not retain an invalid event age.
    if (widget.time < _lastTime) {
      _bornAt = _lastTime = widget.time;
      _releasedAt = _happyAt = double.negativeInfinity;
    }
  }

  @override
  Widget build(BuildContext context) {
    final size = widget.size;
    final time = widget.time;
    final mood = widget.mood;
    final dockSide = widget.dockSide;
    final reduced = MediaQuery.disableAnimationsOf(context);
    final dt = (time - _lastTime).clamp(0.0, .10);
    _lastTime = time;
    final tracking = _hovering || widget.gaze != Offset.zero;
    final response = 1 - math.exp(-dt * 12);
    _attention += ((tracking ? 1.0 : 0.0) - _attention) * response;
    final desired = _hovering ? _pointer : widget.gaze;
    _look = Offset.lerp(_look, desired, response)!;
    final motion = PupuMotion.sample(
      time: time - _bornAt,
      mood: mood,
      gaze: _look,
      attention: _attention,
      press: widget.press,
      clickAge: time - _releasedAt,
      happyAge: time - _happyAt,
      reduced: reduced,
    );
    if (!widget.working) {
      return MouseRegion(
        onEnter: (_) => setState(() => _hovering = true),
        onExit: (_) => setState(() {
          _hovering = false;
          _pointer = Offset.zero;
        }),
        onHover: (event) => setState(
          () => _pointer = Offset(
            ((event.localPosition.dx - size.width / 2) / (size.width / 2))
                .clamp(-1, 1),
            ((event.localPosition.dy - size.height / 2) / (size.height / 2))
                .clamp(-1, 1),
          ),
        ),
        child: SizedBox.fromSize(
          size: size,
          child: Transform.rotate(
            angle:
                (dockSide == 'left'
                    ? math.pi / 2
                    : dockSide == 'right'
                    ? -math.pi / 2
                    : 0) +
                motion.lean,
            child: Transform.translate(
              offset: Offset(0, motion.lift),
              child: Transform(
                alignment: Alignment.bottomCenter,
                transform: Matrix4.diagonal3Values(
                  motion.scaleX,
                  motion.scaleY,
                  1,
                ),
                child: AnimatedSwitcher(
                  duration: reduced
                      ? Duration.zero
                      : const Duration(milliseconds: 160),
                  child: PupuFaceSprite(
                    key: ValueKey('pupu-state-${mood.name}'),
                    mood: mood,
                    size: size,
                    look: motion.eyes,
                    blink: motion.blink,
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    }
    // Respect Reduce Motion. Tiny alternating tilts suggest typing without
    // moving the pointer hit target or the native window.
    final beat = motion.typing;
    return Semantics(
      label: 'Pupu 正在电脑前工作',
      child: SizedBox.fromSize(
        size: size,
        child: Transform.rotate(
          angle:
              (dockSide == 'left'
                  ? math.pi / 2
                  : dockSide == 'right'
                  ? -math.pi / 2
                  : 0) +
              beat * .006 +
              motion.lean * .3,
          child: Transform.translate(
            offset: Offset(0, beat.abs() * -.4),
            child: PupuFaceSprite(
              key: const ValueKey('pupu-working'),
              artworkKey: 'working',
              mood: mood,
              size: size,
              look: reduced
                  ? Offset.zero
                  : tracking
                  ? motion.eyes
                  : const Offset(0, 2.5),
              blink: motion.blink,
            ),
          ),
        ),
      ),
    );
  }
}
