import '../l10n/pupu_localizations.dart';

import 'dart:async';

import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import '../ui/pupu_ui.dart';
import 'pupu_icon.dart';

/// The model setups the user has completed, each one clickable.
///
/// Lives inside the settings page rather than behind its own route: switching is a data
/// operation with nothing to show but the list, and a separate page would need its own back
/// handling for no gain. Nothing is sent to the model and no turn starts, so the chat draft
/// survives the tap.
///
/// The key is read from the system keychain at tap time and never kept here. A setup that was
/// remembered but whose key is gone says so, instead of failing later against the service.
class ModelSection extends StatefulWidget {
  const ModelSection({super.key, required this.harness, this.onAdd});
  final CompanionHarness harness;

  /// 列表末尾的「＋ 连接新模型」。
  ///
  /// 模型以前有两个入口：上面一个导航行“设置模型”，下面一份列表，
  /// 两处都叫模型，用户分不清哪个是哪个。现在只剩列表，
  /// 新建就接在列表尾部——同一个东西的两个状态放在一起。
  final VoidCallback? onAdd;

  @override
  State<ModelSection> createState() => _ModelSectionState();
}

class _ModelSectionState extends State<ModelSection> {
  List<Map<String, dynamic>> _profiles = [];
  String? _error;
  String? _switching;
  String? _removing;
  bool _loading = true;
  bool _loaded = false;
  int _generation = 0;
  /// 分身用的模型（已连接模型的 id）。空就是跟主对话一样。
  String _helperProfileId = '';

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    final generation = ++_generation;
    setState(() {
      _loading = !_loaded;
      _error = null;
    });
    // 分身用的模型是另一件事，不需要、也不应该拦着模型列表：
    // 两个请求串在一起时，后一个慢就会把整个面板卡在「加载中」。
    unawaited(_loadHelperModel());
    try {
      final state = await widget.harness.modelProfiles();
      if (!mounted || generation != _generation) return;
      setState(() {
        _profiles = [
          for (final item in (state['profiles'] as List? ?? const []))
            if (item is Map) Map<String, dynamic>.from(item),
        ];
        _loading = false;
        _loaded = true;
      });
    } catch (_) {
      if (!mounted || generation != _generation) return;
      setState(() {
        _loading = false;
        _error = tr("模型列表暂时没读到，请重试。");
      });
    }
  }

  /// 读「分身用的模型」。读不到就当跟随，不影响面板能不能用。
  Future<void> _loadHelperModel() async {
    try {
      final prefs = await widget.harness.uiPrefs();
      if (!mounted) return;
      final value = (prefs['helperProfileId'] as String?)?.trim() ?? '';
      if (value != _helperProfileId) setState(() => _helperProfileId = value);
    } catch (_) {
      /* 读不到就按跟随处理，不报错 */
    }
  }

  Future<void> _switch(Map<String, dynamic> profile) async {
    if (_switching != null) return;
    final id = profile['id'] as String?;
    if (id == null || id.isEmpty) return;
    setState(() {
      _switching = id;
      _error = null;
    });
    try {
      final account = profile['account'] as String?;
      final key = account == null || account.isEmpty
          ? null
          : await widget.harness.keyFor(account);
      if (key == null || key.isEmpty) {
        if (!mounted) return;
        setState(() {
          _switching = null;
          _error = tr("这个服务没有可用的密钥，重新设置一次就好。");
        });
        return;
      }
      final result = await widget.harness.switchModel(id, key);
      if (!mounted) return;
      if (result == null) {
        setState(() {
          _switching = null;
          _error = tr("没有切换成功，请稍后重试。");
        });
        return;
      }
      await _load();
      if (!mounted) return;
      setState(() => _switching = null);
    } catch (error) {
      if (!mounted) return;
      // A refused switch and a dead key both arrive here, and they need different words: one is
      // "wait a moment", the other is "set it up again".
      final reason = error.toString();
      setState(() {
        _switching = null;
        _error = reason.contains('MODEL_BUSY')
            ? tr("Pupu 正在做任务，完成后再切换；当前任务会继续。")
            : reason.contains('MODEL_KEY_MISSING')
            ? tr("这个服务没有可用的密钥，重新设置一次就好。")
            : tr("这个密钥没能连上服务，可能已经失效。可以重新设置一次。");
      });
    }
  }

  /// 忘掉一条设置。
  ///
  /// 二次确认：这条记录一没，下次就得重新填地址、型号和密钥。
  /// 正在用的那条不能删：删完就没有“当前模型”了，对话会直接停住。
  /// 想换掉它，先切到另一条，再删旧的。
  Future<void> _remove(Map<String, dynamic> profile) async {
    if (_switching != null || _removing != null) return;
    final id = profile['id'] as String?;
    if (id == null || id.isEmpty) return;
    if (profile['current'] == true) {
      setState(() => _error = tr("正在用的这个不能删。先切到另一个，再来删它。"));
      return;
    }
    final model = (profile['model'] as String?) ?? '';
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(tr("删掉这个模型设置？")),
        content: Text(
          tr("只会从列表里拿掉“{0}”，系统钥匙串里的密钥不动。下次要用得重新填一遍。", [model.isEmpty ? tr("未命名模型") : model]),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: Text(tr("取消")),
          ),
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            child: Text(tr("删掉")),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() {
      _removing = id;
      _error = null;
    });
    try {
      await widget.harness.forgetModelProfile(id);
      if (!mounted) return;
      setState(() => _removing = null);
      await _load();
    } catch (error) {
      if (!mounted) return;
      // 后端也拦了“删当前这条”，界面提前拦一次是为了不让请求白白发出去；
      // 两边都拦是因为后端状态可能比界面新（比如在另一个窗口里切换过）。
      final inUse = error.toString().contains('MODEL_PROFILE_IN_USE');
      setState(() {
        _removing = null;
        _error = inUse
            ? tr("正在用的这个不能删。先切到另一个，再来删它。")
            : tr("没删成功，请重试。");
      });
    }
  }

  /// The service, not the model: two setups sharing an endpoint share a key, and showing the
  /// host is what tells them apart when the model names are similar.
  String _service(Map<String, dynamic> profile) {
    final baseUrl = profile['baseUrl'] as String?;
    if (baseUrl == null || baseUrl.isEmpty) {
      return (profile['provider'] as String?) ?? '';
    }
    return Uri.tryParse(baseUrl)?.host ?? baseUrl;
  }

  @override
  Widget build(BuildContext context) {
    final colors = PupuColors.of(context);
    return Column(
      key: const ValueKey('model-section'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_loading) const LinearProgressIndicator(),
        if (_error != null)
          Padding(
            // 这个组件现在直接嵌在零内边距的面板里，每一段要自己带左右留白，
            // 否则文字会贴着面板边缘。
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 4),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(_error!, style: PupuType.hint(context).copyWith(color: colors.error)),
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton(onPressed: _load, child: Text(tr("重试"))),
                ),
              ],
            ),
          ),
        if (!_loading && _profiles.isEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 4),
            child: Text(
              tr("还没有设置过模型。点下面的「连接新模型」连好一个，之后就会一直留在这里。"),
              style: PupuType.hint(context),
            ),
          ),
        for (final profile in _profiles)
          Padding(
            padding: EdgeInsets.zero,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                _row(context, profile),
                // 行和行之间一条线，而不是每行各套一个圆角框：
                // 外面已经有一层面板了，再套一层就是框里套框。
                Divider(
                  height: 1,
                  thickness: 1,
                  indent: 16,
                  endIndent: 16,
                  color: colors.border,
                ),
              ],
            ),
          ),
        // 新建接在列表后面，而不是另占一个入口：模型就这一个地方，
        // 已有哪些、怎么再加一个，一眼能看完。
        if (widget.onAdd != null)
          PupuNavigationTile(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            leading: const PupuIcon(PupuSymbol.plus, size: 17),
            title: Text(tr("连接新模型"), style: PupuType.label(context)),
            onTap: widget.onAdd,
          ),
        // 分身可以单独用一个更便宜的模型：找文件、认代码这类活不需要最强的那个。
        // 只能换同一个服务下的模型名——换服务商要另一套密钥，那是另一件事。
        Divider(height: 1, thickness: 1, indent: 16, endIndent: 16, color: colors.border),
        PupuNavigationTile(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          leading: const PupuIcon(PupuSymbol.spark, size: 17),
          title: Text(tr("分身用的模型"), style: PupuType.label(context)),
          subtitle: Text(
            _helperModelLabel,
            style: PupuType.hint(context),
          ),
          onTap: _pickHelperModel,
        ),
        if (_profiles.isNotEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 6, 16, 12),
            child: Text(
              tr("密钥按服务分别保存在系统钥匙串里；这里只记录你选过什么。"),
              style: PupuType.hint(context),
            ),
          ),
      ],
    );
  }

  /// 选分身用的模型：从已经连好的里面选，不让人手输。
  ///
  /// 手输的问题是输错了不报错：模型名写错一个字，分身就跟主对话一样跑，
  /// 用户以为自己配过了。只列同一个服务下的模型，因为分身这一路只带主对话那把钥匙——
  /// 换服务商要另一套密钥，选过去只会拿错钥匙。
  Future<void> _pickHelperModel() async {
    final chosen = await showDialog<String>(
      context: context,
      builder: (dialogContext) => SimpleDialog(
        title: Text(tr("分身用的模型")),
        children: [
          _helperChoice(
            dialogContext,
            value: '',
            label: tr("跟主对话一样"),
            selected: _helperProfileId.isEmpty,
          ),
          // 所有连接过的都能选。以前只列同一个端点的，因为那时分身只带着主对话
          // 那把钥匙；现在选中时会把那个模型自己的钥匙取出来一起交给后端。
          for (final item in _profiles)
            _helperChoice(
              dialogContext,
              value: item['id'] as String? ?? '',
              label: '${item['model'] ?? ''}${item['current'] == true ? ' · ${tr("当前")}' : ''}',
              selected: (item['id'] as String? ?? '') == _helperProfileId,
            ),
        ],
      ),
    );
    if (chosen == null || !mounted) return;
    try {
      // 换端点就得拿那一家的钥匙：只带主对话那把的话，请求会安静地打到别人家。
      String? key;
      if (chosen.isNotEmpty) {
        for (final item in _profiles) {
          if ((item['id'] as String? ?? '') != chosen) continue;
          final account = item['account'] as String?;
          if (account != null && account.isNotEmpty) key = await widget.harness.keyFor(account);
          break;
        }
        // 拿不到钥匙就别存：存下去只会变成「界面写着默认、实际还是主模型」——
        // 后端拿不到那一把就会退回主模型，用户看到的是设置生效了，其实没有。
        if (key == null || key.isEmpty) {
          if (mounted) setState(() => _error = tr("这个模型的密钥没取到，分身用不了它"));
          return;
        }
      }
      await widget.harness.setUiPref('helperProfileId', chosen);
      await widget.harness.setHelperProfile(profileId: chosen, key: key);
      if (mounted) {
        setState(() {
          _helperProfileId = chosen;
          _error = null;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _error = tr("模型列表暂时没读到，请重试。"));
    }
  }

  /// 弹窗里的一项。选中那个要有标记——否则用户不知道分身现在到底用哪个，
  /// 只能靠外面那行去猜。
  Widget _helperChoice(
    BuildContext dialogContext, {
    required String value,
    required String label,
    required bool selected,
  }) {
    final colors = PupuColors.of(context);
    return SimpleDialogOption(
      onPressed: () => Navigator.pop(dialogContext, value),
      child: Row(
        children: [
          SizedBox(
            width: 18,
            child: selected ? PupuIcon(PupuSymbol.check, size: 14, color: colors.accent) : null,
          ),
          Expanded(child: Text(label, overflow: TextOverflow.ellipsis)),
        ],
      ),
    );
  }

  /// 分身现在用的是哪个模型名。空或找不到就是跟随。
  String get _helperModelLabel {
    if (_helperProfileId.isEmpty) return tr("跟主对话一样");
    for (final item in _profiles) {
      if ((item['id'] as String? ?? '') == _helperProfileId) return '${item['model'] ?? ''}';
    }
    return tr("跟主对话一样");
  }

  Widget _row(BuildContext context, Map<String, dynamic> profile) {    final colors = PupuColors.of(context);
    final id = profile['id'] as String? ?? '';
    final current = profile['current'] == true;
    final busy = _switching == id;
    final removing = _removing == id;
    final model = (profile['model'] as String?) ?? '';
    return Material(
      // 当前那条用一层的选中色标出来，不用再画一个边框：
      // 边框留给面板，行只靠底色和文字区分。
      color: current ? colors.selected : Colors.transparent,
      child: InkWell(
        onTap: current || _switching != null ? null : () => _switch(profile),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      model.isEmpty ? tr("未命名模型") : model,
                      style: PupuType.label(context),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    const SizedBox(height: 2),
                    Text(
                      _service(profile),
                      style: PupuType.hint(context),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 10),
              if (busy || removing)
                const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2),
                )
              else ...[
                // 行本身就是“点击切换”，所以删除只能是另一个独立的钮，
                // 不能也挂在整行点击上——两个动作塞进一个手势，一定会误触。
                IconButton(
                  tooltip: tr("删掉"),
                  visualDensity: VisualDensity.compact,
                  onPressed: _switching != null ? null : () => _remove(profile),
                  icon: PupuIcon(PupuSymbol.trash, size: 15, color: colors.muted),
                ),
                if (current)
                  Text(
                    tr("使用中"),
                    style: PupuType.hint(context).copyWith(color: colors.text),
                  )
                else
                  PupuIcon(
                    PupuSymbol.chevronRight,
                    size: 16,
                    color: colors.muted,
                  ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
