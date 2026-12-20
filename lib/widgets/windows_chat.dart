import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import '../agent/desktop_host.dart';
import '../agent/pi_harness.dart';
import '../l10n/pupu_localizations.dart';
import 'message_markdown.dart';

class WindowsChat extends StatefulWidget {
  const WindowsChat({super.key, this.harness});
  final CompanionHarness? harness;

  @override
  State<WindowsChat> createState() => _WindowsChatState();
}

class _WindowsChatState extends State<WindowsChat> {
  late final CompanionHarness harness =
      widget.harness ?? PiHarness(host: DesktopHost.windows);
  final input = TextEditingController();
  final focus = FocusNode();
  final scroll = ScrollController();
  final messages = <CompanionMessage>[];
  bool loading = true, busy = false, failed = false;
  String partial = '';

  @override
  void initState() {
    super.initState();
    harness.onPartial = (delta) {
      if (mounted && busy && !harness.sensitiveInput) {
        setState(() => partial += delta);
      }
    };
    restore();
  }

  Future<void> restore() async {
    try {
      await harness.initialize();
      if (!mounted) return;
      final id = (await harness.listSessions()).activeId;
      if (!mounted) return;
      if (id != null) {
        final page = await harness.openSessionWindow(id, limit: 100);
        messages.addAll(
          page.messages.where((m) => m.role == 'user' || m.role == 'assistant'),
        );
      }
      if (messages.isEmpty || harness.sensitiveInput) {
        messages.add(CompanionMessage('assistant', harness.initialReply));
      }
    } catch (_) {
      failed = true;
    }
    if (!mounted) return;
    setState(() => loading = false);
    focus.requestFocus();
  }

  Future<void> send(String value) async {
    final text = value.trim();
    if (busy || loading || failed || text.isEmpty) return;
    final secret = harness.sensitiveInput;
    input.clear();
    if (scroll.hasClients) scroll.jumpTo(0);
    setState(() {
      if (!secret) messages.add(CompanionMessage('user', text));
      busy = true;
    });
    try {
      final reply = await harness.respond(text);
      if (!mounted) return;
      messages.add(CompanionMessage('assistant', reply.text));
    } catch (_) {
      messages.add(CompanionMessage('assistant', tr('连接未就绪')));
    } finally {
      if (mounted) {
        setState(() {
          partial = '';
          busy = false;
        });
        focus.requestFocus();
      }
    }
  }

  @override
  void dispose() {
    harness.onPartial = null;
    harness.dispose();
    scroll.dispose();
    input.dispose();
    focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final secret = harness.sensitiveInput;
    return Scaffold(
      body: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 840),
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              children: [
                Row(
                  children: [
                    Image.asset(
                      'assets/design/pupu-states/idle.png',
                      width: 44,
                      height: 44,
                    ),
                    const SizedBox(width: 12),
                    Text('Pupu', style: Theme.of(context).textTheme.titleLarge),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Text(
                        harness.label,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  ],
                ),
                const Divider(),
                if (loading)
                  const Expanded(
                    child: Center(child: CircularProgressIndicator()),
                  )
                else if (failed)
                  Expanded(
                    child: Center(
                      child: Text(tr('我的连接模块暂时没启动起来。请重新打开 Pupu，我会再试一次。')),
                    ),
                  )
                else ...[
                  Expanded(
                    child: ListView.builder(
                      controller: scroll,
                      reverse: true,
                      itemCount: messages.length + (busy ? 1 : 0),
                      itemBuilder: (context, i) {
                        if (busy && i == 0) {
                          return Padding(
                            padding: const EdgeInsets.symmetric(vertical: 16),
                            child: partial.isEmpty
                                ? const LinearProgressIndicator()
                                : SelectableText(partial),
                          );
                        }
                        final m =
                            messages[messages.length - 1 - i + (busy ? 1 : 0)];
                        return Padding(
                          padding: const EdgeInsets.symmetric(vertical: 12),
                          child: m.role == 'user'
                              ? Align(
                                  alignment: Alignment.centerRight,
                                  child: Container(
                                    decoration: BoxDecoration(
                                      color: colors.surfaceContainerHigh,
                                      borderRadius: BorderRadius.circular(18),
                                    ),
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 16,
                                      vertical: 10,
                                    ),
                                    child: SelectableText(m.text),
                                  ),
                                )
                              : MessageMarkdown(data: m.text),
                        );
                      },
                    ),
                  ),
                  if (!busy)
                    Align(
                      alignment: Alignment.centerLeft,
                      child: Wrap(
                        spacing: 8,
                        children: [
                          for (final action in harness.suggestions)
                            ActionChip(
                              label: Text(tr(action)),
                              onPressed: () => send(action),
                            ),
                        ],
                      ),
                    ),
                  const SizedBox(height: 10),
                  TextField(
                    key: ValueKey(secret),
                    controller: input,
                    focusNode: focus,
                    readOnly: busy,
                    obscureText: secret,
                    enableSuggestions: !secret,
                    autocorrect: !secret,
                    enableIMEPersonalizedLearning: !secret,
                    textInputAction: TextInputAction.send,
                    onSubmitted: send,
                    decoration: InputDecoration(
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(18),
                      ),
                      hintText: secret ? tr('API 密钥') : tr('给 Pupu 发消息'),
                      suffixIcon: IconButton(
                        tooltip: busy ? tr('停止') : tr('发送'),
                        onPressed: busy
                            ? harness.cancel
                            : () => send(input.text),
                        icon: Icon(
                          busy
                              ? Icons.stop_rounded
                              : Icons.arrow_upward_rounded,
                        ),
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}
