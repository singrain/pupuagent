import 'dart:io';

import 'package:flutter/material.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../agent/update_checker.dart';
import '../l10n/pupu_localizations.dart';
import '../ui/pupu_ui.dart';
import 'pupu_icon.dart';

/// 设置页顶部那一行：手动检查新版本。
///
/// 不做后台轮询——只有用户点它才发请求。点一次走完 检查 → 下载 → 安装，
/// 每一步都用同一行显示当前状态，不弹额外窗口。
class UpdateRow extends StatefulWidget {
  const UpdateRow({super.key, this.checker});

  /// 测试里换成假的，省掉真实网络。
  final UpdateChecker? checker;

  @override
  State<UpdateRow> createState() => _UpdateRowState();
}

enum _Stage { idle, checking, latest, found, downloading, ready, failed }

class _UpdateRowState extends State<UpdateRow> {
  late final UpdateChecker _checker = widget.checker ?? UpdateChecker();
  _Stage _stage = _Stage.idle;
  String _current = '';
  PupuUpdate? _update;
  File? _file;
  double _progress = 0;
  String _error = '';

  @override
  void initState() {
    super.initState();
    PackageInfo.fromPlatform().then((info) {
      if (!mounted) return;
      setState(() => _current = info.version);
    }).catchError((_) => null);
  }

  /// 从可执行文件反推 .app 路径：/x/pupu.app/Contents/MacOS/pupu。
  String get _appPath {
    final exe = Platform.resolvedExecutable;
    final index = exe.indexOf('.app/');
    return index > 0 ? exe.substring(0, index + 4) : exe;
  }

  Future<void> _check() async {
    if (_stage == _Stage.found) return _download();
    if (_stage == _Stage.ready) return _install();
    setState(() {
      _stage = _Stage.checking;
      _error = '';
    });
    try {
      final found = await _checker.latest(current: _current);
      if (!mounted) return;
      setState(() {
        _update = found;
        _stage = found == null ? _Stage.latest : _Stage.found;
      });
    } on UpdateFailure catch (error) {
      if (!mounted) return;
      setState(() {
        _stage = _Stage.failed;
        _error = error.code;
      });
    }
  }

  Future<void> _download() async {
    final update = _update;
    if (update == null) return;
    setState(() {
      _stage = _Stage.downloading;
      _progress = 0;
    });
    try {
      final file = await _checker.download(
        update,
        onProgress: (value) {
          if (!mounted) return;
          setState(() => _progress = value);
        },
      );
      if (!mounted) return;
      setState(() {
        _file = file;
        _stage = _Stage.ready;
      });
    } on UpdateFailure catch (error) {
      if (!mounted) return;
      setState(() {
        _stage = _Stage.failed;
        _error = error.code;
      });
    }
  }

  Future<void> _install() async {
    final file = _file;
    if (file == null) return;
    // 先把替换脚本挂出去，再退出；脚本会等这个 pid 消失后才动手。
    await _checker.install(file, _appPath);
    exit(0);
  }

  String get _trailing {
    switch (_stage) {
      case _Stage.idle:
        return _current.isEmpty ? '' : _current;
      case _Stage.checking:
        return tr("检查中…");
      case _Stage.latest:
        return tr("已是最新");
      case _Stage.found:
        return tr("有新版本 {0}", [_update?.version ?? '']);
      case _Stage.downloading:
        return _progress < 0 ? tr("下载中…") : '${(_progress * 100).round()}%';
      case _Stage.ready:
        return tr("可以安装 {0}", [_update?.version ?? '']);
      case _Stage.failed:
        return _error.isEmpty ? tr("检查失败") : _error;
    }
  }

  String get _title {
    switch (_stage) {
      case _Stage.found:
        return tr("下载新版本");
      case _Stage.ready:
        return tr("安装并重启");
      case _Stage.downloading:
        return tr("正在下载新版本");
      default:
        return tr("检查新版本");
    }
  }

  @override
  Widget build(BuildContext context) {
    final busy = _stage == _Stage.checking || _stage == _Stage.downloading;
    return PupuNavigationTile(
      leading: const PupuIcon(PupuSymbol.refresh, size: 17),
      title: Text(_title, style: PupuType.label(context)),
      trailing: Text(_trailing, style: PupuType.caption(context)),
      onTap: busy ? null : _check,
    );
  }
}
