import 'dart:io';

import 'package:flutter/material.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../agent/mac_update.dart';
import '../agent/update_checker.dart';
import '../l10n/pupu_localizations.dart';
import '../ui/pupu_ui.dart';
import 'pupu_icon.dart';

/// Top row in settings: manual update check.
///
/// No background polling; one click does check -> download -> install with state
/// in the same row.
class UpdateRow extends StatefulWidget {
  const UpdateRow({super.key, this.checker});

  /// Tests swap in a fake to skip the network.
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

  bool _installing = false;

  Future<void> _check() async {
    if (_installing) return;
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
    setState(() => _installing = true);
    try {
      final app = macBundlePath(Platform.resolvedExecutable);
      if (app == null) throw UpdateFailure('INSTALL_FAILED');
      await _checker.install(file, app);
      exit(0);
    } on UpdateFailure {
      if (!mounted) return;
      setState(() {
        _installing = false;
        _stage = _Stage.failed;
        _error = tr('安装失败，已保留当前版本');
      });
    }
  }

  String get _trailing {
    if (_installing) return tr('正在验证更新…');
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
    final busy = _installing || _stage == _Stage.checking || _stage == _Stage.downloading;
    return PupuNavigationTile(
      leading: const PupuIcon(PupuSymbol.refresh, size: 17),
      title: Text(_title, style: PupuType.label(context)),
      trailing: Text(_trailing, style: PupuType.caption(context)),
      onTap: busy ? null : _check,
    );
  }
}
