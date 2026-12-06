import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import '../l10n/pupu_localizations.dart';
import '../ui/pupu_ui.dart';

/// 历史消息里的一张图。
///
/// 图片正文不在消息列表里（一条近 1MB，跟着每次轮询传会把列表拖死），所以这里自己按需取：
/// 只在这一行真的被建出来时才请求，取过一次就记住。取不到就说取不到，不画空框充数。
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

  /// 刚发出去的那张图本身。有就直接用，不必先去后端取一遍。
  final Uint8List? initialBytes;

  /// 点开看大图。为空时整块不可点。
  final void Function(Uint8List bytes)? onOpen;

  @override
  State<CompanionImage> createState() => _CompanionImageState();
}

class _CompanionImageState extends State<CompanionImage> {
  Uint8List? _bytes;
  bool _failed = false;
  bool _loading = false;
  int _attempt = 0;

  /// 一次请求最多等这么久。
  ///
  /// 后端以前把取图排在一整轮回答后面，那一轮跑多久，屏幕上就是多久的灰块；
  /// 万一应答还会丢，那个灰块就是永久的。等不到就当这次没取到，给人一个能重点的地方。
  static const _loadTimeout = Duration(seconds: 15);

  /// 没取到就先自己再试一次，不用等人去滑动或切会话。
  ///
  /// 第一次落空多半是赶上了：图片刚写进会话，索引或文件还没跟上。
  /// 以前这种一次性的失败会一直挂在屏幕上，非得把这一行重建一次才会重新取。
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
    // 同一条消息刚从本地版换成后端版：本地带字节、id 还是空的，后端版有了真 id
    // 但不带字节。那张图已经在屏上了，重取就是白白闪一下。
    final adopted = oldWidget.initialBytes != null &&
        widget.initialBytes == null &&
        oldWidget.messageId.isEmpty &&
        widget.messageId.isNotEmpty &&
        _bytes != null;
    if (adopted) return;
    // 其余情况一律当成了另一张图。列表会复用这个 State，旧图要是不清，
    // 新消息就会先显示上一张，得等重建一次才换过来。
    _bytes = widget.initialBytes;
    _failed = false;
    _attempt = 0;
    _loading = false;
    if (_bytes == null) _load();
  }

  Future<void> _load() async {
    if (_loading || _bytes != null) return;
    // 刚发出的消息还没有 id——id 要等落盘后才有。拿空 id 去要图必然落空，
    // 而一旦落空就会被当成「取不到」写死，屏幕上就先跳一句"暂时打不开"，
    // 等真 id 到了再消失。看不清的东西就继续占位，不要去问一个问不出答案的问题。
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
      // 一次落空不是定论：隔一小会儿自己再问一遍。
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
      // 取不到不是终局：点一下重试。网络、忙、文件正在写都可能是一次性的。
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
      // 占位保持固定尺寸，图到了不会把下面的文字顶下去。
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

/// 取图这件事交给真正的 harness。
///
/// 消息气泡是深在树里的普通组件，不想为了一张图把整个 harness 一路传下去，
/// 所以开屏时注册一次。没注册时说“取不到”，不会抛。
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
