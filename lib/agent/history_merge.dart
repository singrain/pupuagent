import 'companion_harness.dart';

/// Hydrate a running chat without dropping messages delivered during the read.
/// Stored messages may already include some or all of the visible live tail.
List<CompanionMessage> mergeChatHistory(
  List<CompanionMessage> stored,
  List<CompanionMessage> live,
) {
  var overlap = 0;
  for (var start = 0; start < stored.length; start++) {
    var matched = 0;
    while (start + matched < stored.length &&
        matched < live.length &&
        stored[start + matched].role == live[matched].role &&
        stored[start + matched].text == live[matched].text) {
      matched++;
    }
    if (matched == live.length) return stored;
    if (start + matched == stored.length && matched > overlap) {
      overlap = matched;
    }
  }
  return [...stored, ...live.skip(overlap)];
}
