import 'dart:async';
import 'dart:convert';
import 'dart:io';

/// 一个新版本，来自 GitHub Releases。
class PupuUpdate {
  const PupuUpdate({
    required this.version,
    required this.url,
    required this.sha256,
    required this.size,
  });

  /// 形如 `0.1.2`，不带 v。
  final String version;
  final String url;

  /// 发布说明里写的 SHA-256；没写就是空串，校验时跳过。
  final String sha256;
  final int size;
}

/// 检查、下载、安装。只由用户手动触发，不做后台轮询。
///
/// 只认 GitHub 上的公开 Release：仓库公开，不需要令牌。
class UpdateChecker {
  UpdateChecker({this.repo = 'singrain/pupuagent'});

  final String repo;

  /// 有新版本就返回它，已是最新返回 null。[current] 形如 `0.1.1`。
  Future<PupuUpdate?> latest({required String current}) async {
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 12);
    try {
      final request = await client.getUrl(
        Uri.parse('https://api.github.com/repos/$repo/releases/latest'),
      );
      request.headers.set('Accept', 'application/vnd.github+json');
      request.headers.set('User-Agent', 'pupu-updater');
      final response = await request.close();
      if (response.statusCode != 200) {
        throw UpdateFailure('GITHUB_HTTP_${response.statusCode}');
      }
      final body = await response.transform(utf8.decoder).join();
      return parse(jsonDecode(body) as Map<String, dynamic>, current);
    } on UpdateFailure {
      rethrow;
    } catch (error) {
      throw UpdateFailure('CHECK_FAILED', cause: error);
    } finally {
      client.close(force: true);
    }
  }

  /// 从 Release JSON 里挑出当前平台那一个包。公开出来是为了单测。
  PupuUpdate? parse(Map<String, dynamic> json, String current) {
    final tag = '${json['tag_name'] ?? ''}'.replaceFirst(RegExp('^v'), '');
    if (tag.isEmpty) throw UpdateFailure('NO_TAG');
    if (compareVersions(tag, current) <= 0) return null;
    final assets = (json['assets'] as List? ?? const [])
        .whereType<Map>()
        .where((asset) => '${asset['name'] ?? ''}'.endsWith('.dmg'))
        .toList();
    if (assets.isEmpty) throw UpdateFailure('NO_DMG');
    final asset = assets.first;
    // GitHub 自己在 asset 上带着摘要，优先用它：发布说明可以留空，校验照旧。
    // 早期上传的包没有这个字段，再回退到说明里的那一行。
    final digest = '${asset['digest'] ?? ''}';
    final fromAsset = digest.startsWith('sha256:')
        ? digest.substring('sha256:'.length).toLowerCase()
        : '';
    final notes = '${json['body'] ?? ''}';
    final match = RegExp(r'SHA-?256[:\s`]*([0-9a-fA-F]{64})').firstMatch(notes);
    return PupuUpdate(
      version: tag,
      url: '${asset['browser_download_url'] ?? ''}',
      sha256: fromAsset.isNotEmpty
          ? fromAsset
          : (match?.group(1)?.toLowerCase() ?? ''),
      size: (asset['size'] as num?)?.toInt() ?? 0,
    );
  }

  /// 下载到缓存目录，边下边报进度（0–1），大小未知时回调 -1。
  Future<File> download(
    PupuUpdate update, {
    void Function(double progress)? onProgress,
  }) async {
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 12);
    final target = File('${Directory.systemTemp.path}/pupu-${update.version}.dmg');
    try {
      final request = await client.getUrl(Uri.parse(update.url));
      request.headers.set('User-Agent', 'pupu-updater');
      final response = await request.close();
      if (response.statusCode != 200) {
        throw UpdateFailure('DOWNLOAD_HTTP_${response.statusCode}');
      }
      final total = response.contentLength > 0 ? response.contentLength : update.size;
      final sink = target.openWrite();
      var received = 0;
      await for (final chunk in response) {
        received += chunk.length;
        sink.add(chunk);
        onProgress?.call(total > 0 ? received / total : -1);
      }
      await sink.flush();
      await sink.close();
      if (total > 0 && received != total) {
        throw UpdateFailure('DOWNLOAD_TRUNCATED');
      }
      if (update.sha256.isNotEmpty) {
        final actual = await sha256Of(target);
        if (actual != null && actual != update.sha256) {
          throw UpdateFailure('CHECKSUM_MISMATCH');
        }
      }
      return target;
    } on UpdateFailure {
      rethrow;
    } catch (error) {
      throw UpdateFailure('DOWNLOAD_FAILED', cause: error);
    } finally {
      client.close(force: true);
    }
  }

  /// 用系统自带的 shasum，省一个依赖；取不到就返回 null，调用方跳过校验。
  Future<String?> sha256Of(File file) async {
    try {
      final result = await Process.run('shasum', ['-a', '256', file.path]);
      if (result.exitCode != 0) return null;
      final text = '${result.stdout}'.trim().split(RegExp(r'\s+')).first;
      return text.toLowerCase();
    } catch (_) {
      return null;
    }
  }

  /// 真正替换由一段独立脚本完成：它等本进程退出，再挂载 DMG、换掉 .app、重新打开。
  /// 主进程不自己覆盖自己——运行中的 bundle 改不了。
  Future<void> install(File dmg, String appPath) async {
    final work = Directory.systemTemp.createTempSync('pupu-update-');
    final script = File('${work.path}/install.sh');
    script.writeAsStringSync(_installScript);
    await Process.start(
      '/bin/sh',
      [script.path, '$pid', work.path, dmg.path, appPath],
      mode: ProcessStartMode.detached,
    );
  }

  static const _installScript = '''
#!/bin/sh
# 等主进程退出，最多 30 秒；超时就放弃，别把用户的旧版本删了。
pid=\$1
i=0
while kill -0 "\$pid" 2>/dev/null; do
  i=\$((i+1))
  [ "\$i" -gt 150 ] && exit 2
  sleep 0.2
done
mnt="\$2/mnt"
mkdir -p "\$mnt"
hdiutil attach "\$3" -nobrowse -quiet -mountpoint "\$mnt" || exit 3
rm -rf "\$4"
cp -R "\$mnt/pupu.app" "\$4" || exit 4
hdiutil detach "\$mnt" -quiet
open "\$4"
exit 0
''';
}

class UpdateFailure implements Exception {
  UpdateFailure(this.code, {this.cause});
  final String code;
  final Object? cause;

  @override
  String toString() => 'UpdateFailure($code)';
}

/// 逐段比数字：`0.1.10` 大于 `0.1.9`。缺的段按 0 算。
int compareVersions(String a, String b) {
  List<int> parts(String v) =>
      v.split(RegExp(r'[.+-]')).map((piece) => int.tryParse(piece) ?? 0).toList();
  final left = parts(a);
  final right = parts(b);
  final length = left.length > right.length ? left.length : right.length;
  for (var i = 0; i < length; i++) {
    final l = i < left.length ? left[i] : 0;
    final r = i < right.length ? right[i] : 0;
    if (l != r) return l > r ? 1 : -1;
  }
  return 0;
}
