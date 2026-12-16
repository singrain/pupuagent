import 'companion_harness.dart';

/// Which historical cards are over and not clickable.
///
/// A card belongs to its turn; any later user message means they moved on.
/// Position only — answered is memory-only, so on reload old cards would look fresh.
///
/// Cards before the latest user message are past; after it may be waiting.
Set<String> staleChoiceIds(List<CompanionMessage> thread) {
  var latestUser = -1;
  for (var index = 0; index < thread.length; index += 1) {
    if (thread[index].role == 'user') latestUser = index;
  }
  return {
    for (var index = 0; index < latestUser; index += 1)
      if (thread[index].choice != null && thread[index].id != null)
        thread[index].id!,
  };
}
