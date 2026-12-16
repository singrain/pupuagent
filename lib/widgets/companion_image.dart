import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import '../l10n/pupu_localizations.dart';
import '../ui/pupu_ui.dart';

/// An image in a history message.
///
/// Bytes are not in the list; fetched on demand when this row is built, cached once
/// fetched. Missing says so.
class CompanionImage extends StatefulWidget {
  const CompanionImage({
    super.key,
    required this.sessionId,
    required this.messageId,
    required this.index,
    this.onOpen,
    this.initialBytes,
  });

  final String sessionId;
  final String messageId;
  final int index;

  /// The just-sent local image; use it directly.
  final Uint8List? initialBytes;

  /// Open full size; null = not clickable.
  final void Function(Uint8List bytes)? onOpen;

  @override
  State<CompanionImage> createState() => _CompanionImageState();
}

class _CompanionImageState extends State<CompanionImage> {
  Uint8List? _bytes;
  bool _failed = false;
  bool _loading = false;
  int _attempt = 0;

  /// Max wait per request.
  ///
  /// Image fetch used to queue behind a whole turn; a lost reply made it permanent.
  /// On timeout, show retry.
  static const _loadTimeout = Duration(seconds: 15);

  /// One automatic retry: a miss is usually the image just written and the index
  ///
  /// not yet caught up.
  static const _retryDelay = Duration(milliseconds: 1200);
  static const _attempts = 2;

  @override
  void initState() {
    super.initState();
    final initial = widget.initialBytes;
    if (initial != null) {
      _bytes = initial;
    } else {
      _load();
    }
  }

  @override
  void didUpdateWidget(covariant CompanionImage oldWidget) {
    super.didUpdateWidget(oldWidget);
    final changed = oldWidget.messageId != widget.messageId ||
        oldWidget.index != widget.index ||
        oldWidget.sessionId != widget.sessionId;
    if (!changed) return;
    // Same message swapping from local (bytes, empty id) to stored (id, no bytes):
    // already on screen.
    final adopted = oldWidget.initialBytes != null &&
        widget.initialBytes == null &&
        oldWidget.messageId.isEmpty &&
        widget.messageId.isNotEmpty &&
        _bytes != null;
    if (adopted) return;
    // Otherwise it is another image: the list reuses this State, so clear the old one.
    _bytes = widget.initialBytes;
    _failed = false;
    _attempt = 0;
    _loading = false;
    if (_bytes == null) _load();
  }

  Future<void> _load() async {
    if (_loading || _bytes != null) return;
    // A fresh message has no id yet; asking with an empty id would fail and flash
    // cannot-open. Keep the placeholder.
    if (widget.messageId.isEmpty) return;
    _loading = true;
    _attempt += 1;
    final data = await CompanionImageLoader.load(
      widget.sessionId,
      widget.messageId,
      widget.index,
    ).timeout(_loadTimeout, onTimeout: () => null);
    _loading = false;
    if (!mounted) return;
    if (data == null && _attempt < _attempts) {
      // One miss is not final: retry shortly.
      await Future<void>.delayed(_retryDelay);
      if (!mounted || _bytes != null) return;
      return _load();
    }
    setState(() {
      if (data == null) {
        _failed = true;
      } else {
        _bytes = data.bytes;
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    if (_failed) {
      // Not final: tap to retry (network, busy, file still being written).
      return GestureDetector(
        onTap: () => setState(() {
          _failed = false;
          _attempt = 0;
          _load();
        }),
        child: MouseRegion(
          cursor: SystemMouseCursors.click,
          child: Container(
            margin: const EdgeInsets.only(bottom: 6),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            decoration: BoxDecoration(
              color: PupuColors.of(context).panel,
              borderRadius: BorderRadius.circular(10),
            ),
            child: Text(tr('这张图暂时打不开'), style: PupuType.caption(context)),
          ),
        ),
      );
    }
    final bytes = _bytes;
    if (bytes == null) {
      // Placeholder keeps a fixed size so text does not jump when the image arrives.
      return Container(
        margin: const EdgeInsets.only(bottom: 6),
        width: 220,
        height: 140,
        decoration: BoxDecoration(
          color: PupuColors.of(context).panel,
          borderRadius: BorderRadius.circular(10),
        ),
      );
    }
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: GestureDetector(
        onTap: widget.onOpen == null ? null : () => widget.onOpen!(bytes),
        child: MouseRegion(
          cursor: widget.onOpen == null
              ? MouseCursor.defer
              : SystemMouseCursors.click,
          child: ClipRRect(
            borderRadius: BorderRadius.circular(10),
            child: Image.memory(
              bytes,
              fit: BoxFit.contain,
              width: 260,
              errorBuilder: (_, _, _) => Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                color: PupuColors.of(context).panel,
                child: Text(tr('这张图暂时打不开'), style: PupuType.caption(context)),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Image fetching is delegated to the real harness, registered once at startup
///
/// (deep widgets shouldn't take a harness param).
class CompanionImageLoader {
  static Future<CompanionImageData?> Function(
    String sessionId,
    String messageId,
    int index,
  )?
  _fetch;

  static void register(
    Future<CompanionImageData?> Function(
      String sessionId,
      String messageId,
      int index,
    )?
    fetch,
  ) {
    _fetch = fetch;
  }

  static Future<CompanionImageData?> load(
    String sessionId,
    String messageId,
    int index,
  ) async {
    final fetch = _fetch;
    if (fetch == null) return null;
    return fetch(sessionId, messageId, index);
  }
}
