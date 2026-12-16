import 'dart:async';
import 'dart:convert';
import 'dart:io';

/// A new version from GitHub Releases.
class PupuUpdate {
  const PupuUpdate({
    required this.version,
    required this.url,
    required this.sha256,
    required this.size,
  });

  /// Like `0.1.2`, no v.
  final String version;
  final String url;

  /// SHA-256 from release notes; empty = skip verification.
  final String sha256;
  final int size;
}

/// Check, download, install — manual only, no background polling.
///
/// Public GitHub releases only; no token.
class UpdateChecker {
  UpdateChecker({this.repo = 'singrain/pupuagent'});

  final String repo;

  /// New version, or null if current. [current] like `0.1.1`.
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

  /// Pick the asset for this platform from the release JSON (public for tests).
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
    // GitHub's asset digest first (notes may be empty); old uploads lack it,
    // fall back to the notes line.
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

  /// Download to the cache dir reporting progress (0–1); -1 when size unknown.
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

  /// Use the system shasum (one less dependency); null = skip verification.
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

  /// A separate script swaps the app after this process exits; a running bundle
  /// cannot replace itself.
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
# Wait for the main process to exit, up to 30s; on timeout give up rather than delete the old version.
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

/// Compare numbers per segment: `0.1.10` > `0.1.9`; missing segments count as 0.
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
