import '../agent/companion_harness.dart';

/// Complete original-image cutouts. Never reconstruct the colored character.
abstract final class PupuArtwork {
  static String stateAsset(PupuMood mood) =>
      'assets/design/pupu-states/${mood.name}.png';
}
